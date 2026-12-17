// Katta fayllar arxivi: agent bo'laklab yuklagan videolar va ZIP'larni bot orqali ARXIV KANALIGA joylash.
//   * Navbat qat'iy FIFO (seq bo'yicha), bitta tashkilotda bir vaqtda bittadan; sarlavha (note) ham shu navbatda.
//   * Izoh agentdan o'zgarishsiz olinadi (Bot API chegarasi — 1024 belgi, sarlavha — 4096).
//   * Telegram 429 → ko'rsatilgan vaqtcha kutadi; boshqa xato → oshib boruvchi kutish, 8 urinishdan keyin "failed".
//   * Joylangach vaqtinchalik fayl o'chiriladi.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Agent, FormData, fetch } from 'undici';
import { pool, one, many } from './db.js';
import { config } from './config.js';
import { API, enabled } from './routes/telegram.js';

const run = promisify(execFile);
const slow = new Agent({ headersTimeout: 0, bodyTimeout: 0, connectTimeout: 30_000 });
const MAX_ATTEMPTS = 8;
export const VAULT_CHUNK = 32 * 1024 * 1024;                                       // tavsiya etilgan bo'lak
export const VAULT_CHUNK_MAX = 128 * 1024 * 1024;                                  // bitta PUT eng ko'pi
export const VAULT_TEMP_MAX = Number(process.env.VAULT_TEMP_GB || 40) * 1024 ** 3;  // vaqtinchalik fayllar uchun joy
export const VAULT_DISK_RESERVE = 5 * 1024 ** 3;                                    // diskda doim bo'sh qoladigan joy

export const vaultAbs = (rel: string) => path.join(config.filesDir, rel);

/** Navbatdagi va yuklanayotgan fayllar band qilgan joy (bayt). */
export async function vaultUsed(orgId?: string) {
  const r = await one<any>(pool, `select coalesce(sum(size_bytes), 0)::bigint n from vault_items where path is not null and status in ('uploading', 'queued', 'failed')
                                     ${orgId ? 'and org_id = $1' : ''}`, orgId ? [orgId] : []);
  return Number(r?.n ?? 0);
}

export function diskFree() {
  try { const s = fs.statfsSync(config.filesDir); return Number(s.bavail) * Number(s.bsize); } catch { return Number.MAX_SAFE_INTEGER; }
}

async function tgForm(method: string, fd: FormData) {
  const r = await fetch(`${API()}/${method}`, { method: 'POST', body: fd, dispatcher: slow });
  const j: any = await r.json().catch(() => ({}));
  if (!j.ok) throw Object.assign(new Error(`Telegram ${method}: ${j.description ?? r.status}`), { retryAfter: j.parameters?.retry_after });
  return j.result;
}

/** ffprobe: davomiylik va o'lcham; ffmpeg: kichik rasm (≤320px). ffmpeg bo'lmasa — null. */
async function videoMeta(abs: string) {
  try {
    const { stdout } = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', abs], { timeout: 60_000 });
    const j = JSON.parse(stdout);
    const st = j.streams?.[0] ?? {};
    const duration = Math.round(Number(j.format?.duration) || 0);
    const tmp = path.join(os.tmpdir(), `vthumb-${process.pid}-${Date.now()}.jpg`);
    let thumb: string | null = null;
    try {
      await run('ffmpeg', ['-y', '-v', 'error', '-ss', String(Math.min(5, Math.max(0, duration / 10))), '-i', abs, '-frames:v', '1',
        '-vf', 'scale=320:320:force_original_aspect_ratio=decrease', '-q:v', '6', tmp], { timeout: 60_000 });
      if (fs.existsSync(tmp) && fs.statSync(tmp).size <= 200 * 1024) thumb = tmp; else fs.rmSync(tmp, { force: true });
    } catch { fs.rmSync(tmp, { force: true }); }
    return { duration, width: Number(st.width) || 0, height: Number(st.height) || 0, thumb };
  } catch { return null; }
}

async function postItem(it: any, chat: string): Promise<number[]> {
  if (it.kind === 'note') {
    const r = await fetch(`${API()}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text: String(it.caption ?? '').slice(0, 4096) || '—' }) });
    const j: any = await r.json().catch(() => ({}));
    if (!j.ok) throw Object.assign(new Error(`Telegram sendMessage: ${j.description ?? r.status}`), { retryAfter: j.parameters?.retry_after });
    return [j.result.message_id];
  }
  const abs = vaultAbs(it.path);
  if (!fs.existsSync(abs)) throw Object.assign(new Error('Fayl serverda topilmadi — agent qayta yuborishi kerak'), { fatal: true });
  const fd = new FormData();
  fd.set('chat_id', chat);
  fd.set('caption', String(it.caption ?? '').slice(0, 1024));
  const isMp4 = /\.(mp4|m4v|mov)$/i.test(it.name ?? '');
  if (it.kind === 'video' && isMp4) {
    const meta = await videoMeta(abs);
    fd.set('supports_streaming', 'true');
    if (meta?.duration) fd.set('duration', String(meta.duration));
    if (meta?.width) fd.set('width', String(meta.width));
    if (meta?.height) fd.set('height', String(meta.height));
    try {
      if (meta?.thumb) fd.set('thumbnail', await fs.openAsBlob(meta.thumb, { type: 'image/jpeg' }), 'thumb.jpg');
      fd.set('video', await fs.openAsBlob(abs, { type: 'video/mp4' }), it.name);
      const r = await tgForm('sendVideo', fd);
      return [r.message_id];
    } finally { if (meta?.thumb) fs.rmSync(meta.thumb, { force: true }); }
  }
  // Hujjat: ZIP va MP4 bo'lmagan videolar (Telegram ularni pleerda ochmaydi)
  fd.set('document', await fs.openAsBlob(abs), it.name ?? 'fayl');
  const r = await tgForm('sendDocument', fd);
  return [r.message_id];
}

let running = false;
let timer: NodeJS.Timeout | undefined;

/** Navbatni yurgizish: har tashkilotda eng kichik seq dagi elementni joylaydi; kutish kerak bo'lsa — keyingi aylanishda. */
export async function processVault(log: { info: (o: any, m?: string) => void; error: (o: any, m?: string) => void }) {
  if (running || !enabled()) return;
  running = true;
  try {
    for (let guard = 0; guard < 10_000; guard++) {
      const heads = await many<any>(pool, `
        select distinct on (v.org_id) v.*, o.vault_chat_id chat
          from vault_items v join orgs o on o.id = v.org_id
         where v.status = 'queued' and o.vault_chat_id is not null
         order by v.org_id, v.seq`);
      const ready = heads.filter((h) => !h.next_try_at || new Date(h.next_try_at) <= new Date());
      if (!ready.length) {
        // Hammasi kutmoqda (masalan, Telegram 429): eng yaqin vaqtga o'zi qaytadi (daqiqalik tekshiruvni kutmasdan).
        const wait = Math.min(...heads.map((h) => +new Date(h.next_try_at) - Date.now()));
        if (heads.length && wait < 60_000) { clearTimeout(timer); timer = setTimeout(() => void processVault(log), Math.max(1000, wait + 500)); }
        break;
      }
      for (const it of ready) {
        try {
          const ids = await postItem(it, it.chat);
          if (it.path) fs.rmSync(vaultAbs(it.path), { force: true });
          await pool.query(`update vault_items set status = 'posted', message_ids = $2, posted_at = now(), path = null, error = null, next_try_at = null, updated_at = now() where id = $1`, [it.id, ids]);
          log.info({ id: it.id, name: it.name ?? it.kind }, 'Arxiv kanaliga joylandi');
        } catch (e: any) {
          const msg = String(e?.message ?? e).slice(0, 400);
          if (e?.retryAfter) {
            await pool.query(`update vault_items set next_try_at = now() + make_interval(secs => $2), error = $3, updated_at = now() where id = $1`, [it.id, Number(e.retryAfter) + 1, msg]);
          } else {
            const attempts = it.attempts + 1;
            const fail = e?.fatal || attempts >= MAX_ATTEMPTS;
            await pool.query(`update vault_items set attempts = $2, error = $3, status = case when $4 then 'failed' else status end,
                                     next_try_at = now() + make_interval(secs => $5), updated_at = now() where id = $1`,
              [it.id, attempts, msg, fail, Math.min(1800, 30 * 2 ** attempts)]);
            log.error(e, 'Arxiv kanaliga joylash');
          }
        }
      }
    }
  } finally { running = false; }
}

/** 48 soat harakatsiz qolgan yuklashlar — o'chiriladi (agent init'ni qaytadan qiladi). */
async function expireStale() {
  const rows = await many<any>(pool, `update vault_items set status = 'expired', updated_at = now()
                                        where status = 'uploading' and updated_at < now() - interval '48 hours' returning path`);
  for (const r of rows) if (r.path) fs.rmSync(vaultAbs(r.path), { force: true });
  if (rows.length) await pool.query(`update vault_items set path = null where status = 'expired' and path is not null`);
}

export function startVaultScheduler(log: { info: (o: any, m?: string) => void; error: (o: any, m?: string) => void }) {
  if (!enabled()) return;
  const tick = () => { void expireStale().catch((e) => log.error(e, 'arxiv tozalash')); void processVault(log); };
  setInterval(tick, 60_000);
  setTimeout(tick, 20_000);
}
