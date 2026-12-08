// Skaner fayllari (ZIP) navbati: agent yuborgan fayl serverda saqlanadi, fonda Telegram kanalga va tanlangan
// xodimlarga jo'natiladi. Katta fayl (o'zimizning Bot API serverda 2 GB gacha) bir necha daqiqa yuklanishi mumkin,
// shuning uchun agent javobni kutmaydi; yuborib bo'lmasa — 5 daqiqadan keyin qayta urinadi (6 martagacha).
import fs from 'node:fs';
import path from 'node:path';
import { Agent, FormData, fetch } from 'undici';
import { config } from './config.js';
import { pool, one, many } from './db.js';
import { API, enabled, tg } from './routes/telegram.js';

const MAX_ATTEMPTS = 6;
// Katta faylni Telegramga yuklash uzoq davom etadi: javob kutish vaqti cheklanmaydi.
const slow = new Agent({ headersTimeout: 0, bodyTimeout: 0, connectTimeout: 30_000 });
let running = false;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Telegram «juda ko'p so'rov» (429) desa — aytgan vaqtcha kutib, qayta urinadi (urinish hisoblanmaydi). */
async function withFlood<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e: any) {
      const wait = Number(e?.retryAfter);
      if (!wait || i >= 5) throw e;
      await sleep((wait + 1) * 1000);
    }
  }
}

async function upload(chat: string, abs: string, name: string, caption: string): Promise<{ fileId: string | null; msgId: number | null }> {
  const fd = new FormData();
  fd.set('chat_id', chat);
  fd.set('caption', caption.slice(0, 1000));
  fd.set('document', await fs.openAsBlob(abs, { type: 'application/zip' }), name);
  const r = await fetch(`${API()}/sendDocument`, { method: 'POST', body: fd, dispatcher: slow });
  const j: any = await r.json().catch(() => ({}));
  if (!j.ok) throw Object.assign(new Error(`Telegram sendDocument: ${j.description ?? r.status}`), { retryAfter: j.parameters?.retry_after });
  return { fileId: j.result?.document?.file_id ?? null, msgId: j.result?.message_id ?? null };
}

/** Bot orqali matn (fayl o'rniga) — skaner eslatmasi uchun. */
async function sendText(chat: string, text: string) {
  const r = await fetch(`${API()}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text: text.slice(0, 4000) }) });
  const j: any = await r.json().catch(() => ({}));
  if (!j.ok) throw Object.assign(new Error(`Telegram sendMessage: ${j.description ?? r.status}`), { retryAfter: j.parameters?.retry_after });
}

/** Skaner fayllari boradigan manzillar: kanal (bo'lsa) va tanlangan xodimlar. */
export async function scanTargets(orgId: string) {
  const o = await one<any>(pool, `select o.scan_chat_id chat,
                                         coalesce((select array_agg(c.telegram_chat_id) from counterparties c where c.id = any(o.scan_staff) and c.org_id = o.id and c.telegram_chat_id is not null), '{}') staff
                                    from orgs o where o.id = $1`, [orgId]);
  return { channel: o?.chat ? String(o.chat) : null, staff: (o?.staff ?? []).map(String) as string[] };
}

/** Matnni kanal va xodimlarga yuborish; nechta manzilga ketganini qaytaradi (kanalga ketmasa — xato). */
export async function broadcastText(orgId: string, text: string) {
  const t = await scanTargets(orgId);
  const targets = [...(t.channel ? [t.channel] : []), ...t.staff];
  let sent = 0;
  for (const [i, chat] of targets.entries()) {
    try { await withFlood(() => sendText(chat, text)); sent++; } catch (e) { if (i === 0 && t.channel) throw e; }
  }
  return sent;
}

async function sendOne(s: any, log: { error: (o: any, m?: string) => void }) {
  const abs = path.join(config.filesDir, s.storage_path);
  const drop = () => fs.rmSync(abs, { force: true });
  if (!fs.existsSync(abs)) { await pool.query(`update capture_scans set storage_path = null, error = 'Fayl serverda topilmadi' where id = $1`, [s.id]); return; }
  const t = await scanTargets(s.org_id);
  // Eski skanlar (agent kuzatuvidan oldingilar) — faqat kanalga; xodimlarga yuborilmaydi.
  const targets: string[] = s.old ? (t.channel ? [t.channel] : []) : [...(t.channel ? [t.channel] : []), ...t.staff];
  const o = { chat: t.channel };
  let fileId: string | null = null;
  let msgId: number | null = null;
  let sent = 0;
  let err: string | null = targets.length ? null : s.old ? 'Eski skan — faqat kanalga boradi, kanal ulanmagan' : 'Kimga yuborish sozlanmagan';
  for (const [i, chat] of targets.entries()) {
    try {
      if (fileId) await withFlood(() => tg('sendDocument', { chat_id: chat, document: fileId, caption: s.caption }).catch((e: any) => {
        const m = /retry after (\d+)/i.exec(String(e?.message)); throw Object.assign(e, { retryAfter: m ? Number(m[1]) : undefined });
      }));
      else {
        const u = await withFlood(() => upload(chat, abs, s.name, s.caption));
        fileId = u.fileId;
        if (chat === t.channel) msgId = u.msgId;   // birinchi manzil — kanal: ro'yxatdagi «Telegramdan topish» havolasi uchun
      }
      sent++;
    } catch (e: any) {
      err = String(e?.message ?? e).slice(0, 300);
      log.error(e, 'skaner fayli');
      if (i === 0 && o?.chat) break;   // kanalga ketmadi — keyinroq butunlay qayta urinadi
    }
  }
  const attempts = s.attempts + 1;
  if (sent > 0 || attempts >= MAX_ATTEMPTS) {
    drop();
    await pool.query(`update capture_scans set sent_to = $2, error = $3, attempts = $4, sent_at = case when $2 > 0 then now() end, storage_path = null,
                             msg_chat = $5, msg_id = $6 where id = $1`,
      [s.id, sent, sent ? null : err, attempts, msgId ? t.channel : null, msgId]);
  } else {
    await pool.query('update capture_scans set attempts = $2, error = $3 where id = $1', [s.id, attempts, err]);
  }
}

/** Navbatdagi fayllarni yuborish (bir vaqtda bitta jarayon). */
export async function processScans(log: { error: (o: any, m?: string) => void }) {
  if (running || !enabled()) return;
  running = true;
  try {
    for (;;) {
      const rows = await many<any>(pool, `select * from capture_scans
                                           where sent_at is null and storage_path is not null and attempts < $1
                                             and (attempts = 0 or created_at < now() - make_interval(mins => 5 * attempts))
                                           order by created_at limit 5`, [MAX_ATTEMPTS]);
      if (!rows.length) break;
      let progressed = false;
      for (const s of rows) {
        const before = s.attempts;
        await sendOne(s, log).catch((e) => log.error(e, 'skaner navbati'));
        if (before === 0) progressed = true;
        await sleep(3000);   // Telegram cheklovi: kanalga daqiqasiga ~20 ta xabar
      }
      if (!progressed) break;   // faqat qayta urinishlar qoldi — keyingi tekshiruvda
    }
  } finally {
    running = false;
  }
}

export function startScanQueue(log: { error: (o: any, m?: string) => void }) {
  if (!enabled()) return;
  setTimeout(() => void processScans(log), 10_000);
  setInterval(() => void processScans(log), 5 * 60_000).unref();
}
