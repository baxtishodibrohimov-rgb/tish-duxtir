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

async function upload(chat: string, abs: string, name: string, caption: string): Promise<string | null> {
  const fd = new FormData();
  fd.set('chat_id', chat);
  fd.set('caption', caption.slice(0, 1000));
  fd.set('document', await fs.openAsBlob(abs, { type: 'application/zip' }), name);
  const r = await fetch(`${API()}/sendDocument`, { method: 'POST', body: fd, dispatcher: slow });
  const j: any = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(`Telegram sendDocument: ${j.description ?? r.status}`);
  return j.result?.document?.file_id ?? null;
}

async function sendOne(s: any, log: { error: (o: any, m?: string) => void }) {
  const abs = path.join(config.filesDir, s.storage_path);
  const drop = () => fs.rmSync(abs, { force: true });
  if (!fs.existsSync(abs)) { await pool.query(`update capture_scans set storage_path = null, error = 'Fayl serverda topilmadi' where id = $1`, [s.id]); return; }
  const o = await one<any>(pool, `select o.scan_chat_id chat,
                                         coalesce((select array_agg(c.telegram_chat_id) from counterparties c where c.id = any(o.scan_staff) and c.org_id = o.id and c.telegram_chat_id is not null), '{}') staff
                                    from orgs o where o.id = $1`, [s.org_id]);
  const targets: string[] = [...(o?.chat ? [String(o.chat)] : []), ...(o?.staff ?? []).map(String)];
  let fileId: string | null = null;
  let sent = 0;
  let err: string | null = targets.length ? null : 'Kimga yuborish sozlanmagan';
  for (const [i, chat] of targets.entries()) {
    try {
      if (fileId) await tg('sendDocument', { chat_id: chat, document: fileId, caption: s.caption });
      else fileId = await upload(chat, abs, s.name, s.caption);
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
    await pool.query('update capture_scans set sent_to = $2, error = $3, attempts = $4, sent_at = case when $2 > 0 then now() end, storage_path = null where id = $1',
      [s.id, sent, sent ? null : err, attempts]);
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
