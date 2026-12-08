// Rasmlar arxivi: bemor fayllari (Handy rentgen, kamera foto, yuklangan hujjat) biriktirilgach ~10–25 daqiqada yopiq Telegram kanalga
// yuboriladi (arxiv kanali ulanmagan bo'lsa — skaner kanaliga). Telegram — asosiy ombor; serverda faqat kichik nusxa (480px WEBP) qoladi.
//   * Serverda hech narsa qolmaydi: arxivdagi rasm o'rnida "Rasm" kartochkasi, bosilsa Telegramdan olinadi.
//   * Asl fayl kanalga yuborilgandan keyin orgs.archive_keep_days kun o'tib serverdan o'chiriladi.
//   * Asl fayl kerak bo'lsa — server uni Telegramdan olib beradi (bot 20 MB gacha faylni qaytara oladi).
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { ensureThumb, thumbable } from './thumb.js';
import { config } from './config.js';
import { pool, one, many } from './db.js';
import { API, enabled, tg } from './routes/telegram.js';
import { hashtag } from './scans.js';

// Telegram'ning umumiy serveri: bot 50 MB yuboradi, 20 MB qaytarib oladi. O'zimizning Bot API serverda — 2 GB / cheklovsiz.
const TG_LOCAL_DIR = '/var/lib/telegram-bot-api';
export const TG_DOWNLOAD_MAX = config.telegramLocal ? Number.MAX_SAFE_INTEGER : 20 * 1024 * 1024;
export const TG_UPLOAD_MAX = (config.telegramLocal ? 2000 : 50) * 1024 * 1024;

export const absOf = (rel: string) => {
  const abs = path.join(config.filesDir, rel);
  if (!abs.startsWith(config.filesDir + path.sep)) throw new Error('Noto‘g‘ri yo‘l');
  return abs;
};

const tashkentToday = async () => (await one<any>(pool, `select ((now() at time zone 'Asia/Tashkent')::date)::text d, extract(hour from now() at time zone 'Asia/Tashkent')::int h`))!;
const hm = (d: Date) => d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tashkent' });

/** Bitta paket (1–10 fayl) kanalga: hujjat sifatida (asl sifat saqlanadi). Har bir fayl uchun Telegram file_id qaytadi. */
async function sendBatch(chat: number, files: { abs: string; name: string; mime: string; caption: string }[]) {
  const fd = new FormData();
  fd.set('chat_id', String(chat));
  const blob = (f: (typeof files)[number]) => new Blob([fs.readFileSync(f.abs)], { type: f.mime || 'application/octet-stream' });
  if (files.length === 1) {
    const f = files[0]!;
    fd.set('document', blob(f), f.name);
    fd.set('caption', f.caption.slice(0, 1000));
    fd.set('disable_content_type_detection', 'true');
    const j: any = await (await fetch(`${API()}/sendDocument`, { method: 'POST', body: fd })).json().catch(() => ({}));
    if (!j.ok) throw new Error(j.description ?? 'sendDocument');
    return [{ file_id: j.result.document?.file_id as string, message_id: j.result.message_id as number }];
  }
  fd.set('media', JSON.stringify(files.map((f, i) => ({ type: 'document', media: `attach://f${i}`, caption: f.caption.slice(0, 1000), disable_content_type_detection: true }))));
  files.forEach((f, i) => fd.set(`f${i}`, blob(f), f.name));
  const j: any = await (await fetch(`${API()}/sendMediaGroup`, { method: 'POST', body: fd })).json().catch(() => ({}));
  if (!j.ok) throw new Error(j.description ?? 'sendMediaGroup');
  return (j.result as any[]).map((m) => ({ file_id: m.document?.file_id as string, message_id: m.message_id as number }));
}

/** Kanalga yuborish: kunlar bo'yicha (sarlavha + 10 tadan paketlar). allDays — bugungi fayllar ham. */
export async function archiveOrg(orgId: string, allDays = false) {
  if (!enabled()) throw new Error('Telegram bot sozlanmagan');
  const org = await one<any>(pool, 'select coalesce(telegram_archive_chat_id, scan_chat_id) chat from orgs where id = $1', [orgId]);
  if (!org?.chat) throw new Error('Arxiv kanali ulanmagan');
  const lock = await pool.connect();
  try {
    const got = await one<any>(lock, `select pg_try_advisory_lock(hashtext('archive:' || $1)) ok`, [orgId]);
    if (!got?.ok) return { sent: 0, busy: true };
    const rows = await many<any>(pool, `
      select f.id, f.storage_path, f.thumb_path, f.name, f.mime, f.size_bytes, f.kind, coalesce(f.taken_at, f.created_at) created_at,
             (f.created_at at time zone 'Asia/Tashkent')::date::text as day, p.full_name as who, p.card_number as card
        from record_files f join patients p on p.id = f.patient_id
       where f.org_id = $1 and f.archived_at is null and f.local_deleted_at is null
         and ($2 or f.created_at < now() - interval '10 minutes')
       order by f.created_at limit 500`, [orgId, allDays]);
    let sent = 0;
    const days = new Map<string, any[]>();
    for (const r of rows) days.set(r.day, [...(days.get(r.day) ?? []), r]);
    for (const list of days.values()) {
      const ok: any[] = [];
      for (const r of list) {
        let abs: string;
        try { abs = absOf(r.storage_path); } catch { continue; }
        if (!fs.existsSync(abs)) { await pool.query(`update record_files set archive_error = 'Fayl serverda topilmadi' where id = $1`, [r.id]); continue; }
        if (Number(r.size_bytes) > TG_UPLOAD_MAX) { await pool.query(`update record_files set archive_error = 'Fayl Telegram chegarasidan katta' where id = $1`, [r.id]); continue; }
        ok.push({ ...r, abs });
      }
      if (!ok.length) continue;
      for (let i = 0; i < ok.length; i += 10) {
        const batch = ok.slice(i, i + 10);
        try {
          const res = await sendBatch(org.chat, batch.map((r) => ({ abs: r.abs, mime: r.mime, name: r.name || path.basename(r.storage_path),
            caption: `${r.kind === 'xray' ? '🦷 Rentgen' : r.kind === 'image' ? '📷 Foto' : '📄 Fayl'} · ${new Date(r.created_at).toLocaleDateString('ru-RU', { timeZone: 'Asia/Tashkent' })} ${hm(new Date(r.created_at))}\n👤 ${r.who}${r.card ? ` · karta ${r.card}` : ''}${hashtag(r.who) ? `\n${hashtag(r.who)}` : ''}` })));
          for (let k = 0; k < batch.length; k++) {
            await pool.query(`update record_files set tg_file_id = $2, tg_message_id = $3, tg_chat_id = $4, archived_at = now(), archive_error = null where id = $1`,
              [batch[k].id, res[k]?.file_id ?? null, res[k]?.message_id ?? null, org.chat]);
          }
          sent += batch.length;
        } catch (e) {
          const msg = String((e as Error).message).slice(0, 300);
          await pool.query('update record_files set archive_error = $2 where id = any($1)', [batch.map((r) => r.id), msg]);
          // "Too Many Requests" — biroz kutib, keyingi kechada davom etadi
          if (/Too Many Requests|retry after/i.test(msg)) return { sent, error: msg };
        }
        await new Promise((r) => setTimeout(r, 1500));   // Telegram cheklovi: kanalga daqiqasiga ~20 xabar
      }
    }
    return { sent };
  } finally {
    await lock.query(`select pg_advisory_unlock(hashtext('archive:' || $1))`, [orgId]).catch(() => {});
    lock.release();
  }
}

/** Kanalga yuborilganiga N kun bo'lgan asl fayllarni serverdan o'chirish (kichik nusxa qoladi — ro'yxatlarda ko'rinadi). */
export async function cleanupOrg(orgId: string) {
  const rows = await many<any>(pool, `
    select f.id, f.storage_path, f.thumb_path, f.mime from record_files f join orgs o on o.id = f.org_id
     where f.org_id = $1 and f.tg_file_id is not null and f.local_deleted_at is null
       and f.archived_at < now() - make_interval(days => o.archive_keep_days) and coalesce(f.size_bytes, 0) <= $2`, [orgId, TG_DOWNLOAD_MAX]);
  let freed = 0;
  for (const r of rows) {
    try {
      const abs = absOf(r.storage_path);
      let thumb: string | null = r.thumb_path;
      if (!thumb && thumbable(r.mime) && fs.existsSync(abs)) thumb = await ensureThumb(r.storage_path, abs);
      if (fs.existsSync(abs)) { freed += fs.statSync(abs).size; fs.rmSync(abs, { force: true }); }
      await pool.query('update record_files set local_deleted_at = now(), thumb_path = $2 where id = $1', [r.id, thumb]);
    } catch { /* keyingi safar */ }
  }
  return { deleted: rows.length, freed };
}

/** Asl faylni Telegramdan olib berish (serverda o'chirilgan bo'lsa). */
export async function fetchFromTelegram(fileId: string): Promise<Response> {
  const f = await tg<{ file_path: string }>('getFile', { file_id: fileId });
  // O'zimizning Bot API server (--local) faylni o'z diskiga yuklab, to'liq yo'lini qaytaradi (umumiy volume orqali o'qiladi).
  if (f.file_path.startsWith('/')) {
    const lp = path.resolve(f.file_path);
    if (!lp.startsWith(TG_LOCAL_DIR + '/') || !fs.existsSync(lp)) throw new Error('Telegram fayl: lokal yo‘l topilmadi');
    return new Response(Readable.toWeb(fs.createReadStream(lp)) as any);
  }
  const base = API().replace(/\/bot/, '/file/bot');
  const r = await fetch(`${base}/${f.file_path}`);
  if (!r.ok || !r.body) throw new Error(`Telegram fayl: ${r.status}`);
  return r;
}

/** Har 15 daqiqada: yangi fayllarni kanalga yuborish va yuborilganlarning asl nusxasini serverdan o'chirish. */
export function startArchiveScheduler(log: { info: (o: any, m?: string) => void; error: (o: any, m?: string) => void }) {
  if (!enabled()) return;
  const tick = async () => {
    try {
      const t = await tashkentToday();
      const orgs = await many<any>(pool, `select id from orgs where coalesce(telegram_archive_chat_id, scan_chat_id) is not null`);
      for (const o of orgs) {
        const a = await archiveOrg(o.id);
        if ((a as any).busy) continue;
        const c = await cleanupOrg(o.id);
        await pool.query('update orgs set archive_last_run = $2 where id = $1', [o.id, t.d]);
        if (a.sent || c.deleted) log.info({ org: o.id, ...a, ...c }, 'Rasmlar arxivi');
      }
    } catch (e) { log.error(e, 'Rasmlar arxivi xatosi'); }
  };
  setInterval(() => void tick(), 15 * 60 * 1000);
  setTimeout(() => void tick(), 60 * 1000);
}
