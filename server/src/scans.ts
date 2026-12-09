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
  return j.result?.message_id as number | undefined;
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
  let msg: { chat: string; id: number } | null = null;
  for (const [i, chat] of targets.entries()) {
    try {
      const id = await withFlood(() => sendText(chat, text)); sent++;
      if (chat === t.channel && id) msg = { chat, id };
    } catch (e) { if (i === 0 && t.channel) throw e; }
  }
  return { sent, msg };
}

/** Agent yuborgan ismdan («Eski skan · Ism Familiya · 19.11.2026», «Handy: ...») faqat bemor ismini ajratish. */
export function scanName(label: string | null | undefined) {
  const n = (label ?? '').replace(/^\s*eski skan\s*[·:—-]?\s*/i, '').replace(/^\s*handy:\s*/i, '')
    .replace(/\s*[·—-]\s*\d{1,2}\.\d{1,2}\.\d{2,4}\s*$/, '').trim();
  // Skaner ish nomi ko'pincha faqat sana/raqam («2026-12-03_100_302_dw») — bu ism emas.
  return /\p{L}{3,}/u.test(n) ? n : '';
}

/** Ism bo'yicha dasturdagi bemor: ismning hamma so'zlari F.I.O.da bo'lsa (tartibi muhim emas) va FAQAT BITTA bemor mos kelsa. */
export async function findPatientByName(orgId: string, name: string) {
  // Tutuq belgisi e'tiborsiz: «Qochqorova» = «Qo‘chqorova».
  const norm = (x: string) => x.toLowerCase().replace(/[ʻʼ‘’`'%_\\]/g, '');
  const words = norm(name).split(/\s+/).filter((w) => w.length >= 2).slice(0, 4);
  if (words.length < 2) return null;   // bitta so'z (faqat ism) — adashish xavfi katta
  const rows = await many<any>(pool, `
    select p.id, p.full_name, p.card_number, p.phone from patients p
     where p.org_id = $1 and p.deleted_at is null
       and translate(lower(p.full_name), 'ʻʼ‘’\`''', '') like all ($2::text[])
     limit 2`, [orgId, words.map((w) => `%${w}%`)]);
  return rows.length === 1 ? rows[0] as { id: string; full_name: string; card_number: string | null; phone: string | null } : null;
}

/** Telegram heshtegi: #Axmedova_Gulsora (harf, raqam va _ dan boshqasi olib tashlanadi). */
export function hashtag(name: string) {
  const t = name.replace(/[ʻʼ‘’`']/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean).join('_');
  return t && !/^\d+$/.test(t) ? `#${t}` : '';
}

type Pat = { id: string; full_name: string; card_number: string | null; phone: string | null };

/** Izohdagi bemor qatorlari: «👤 Ism · karta 123 · +998 ..» va keyingi qatorda #heshteg (Tish Duxtir'dagi ism bilan). */
export function patientBlock(p: Pat) {
  const d = (p.phone ?? '').replace(/\D/g, '').replace(/^998/, '');
  const phone = d.length === 9 ? `+998 ${d.slice(0, 2)} ${d.slice(2, 5)} ${d.slice(5, 7)} ${d.slice(7)}` : p.phone ?? '';
  const who = [p.full_name, p.card_number ? `karta ${p.card_number}` : '', phone].filter(Boolean).join(' · ');
  const tag = hashtag(p.full_name);
  return `👤 ${who}${tag ? `\n${tag}` : ''}`;
}

/** Agent yuborgan ism bo'yicha izoh qatorlari; bitta aniq bemor mos kelsa — uning ma'lumotlari (taklif sifatida saqlanadi). */
export async function patientLines(orgId: string, label: string | null | undefined) {
  const name = scanName(label);
  if (!name) return { text: '', patientId: null as string | null };
  const p = await findPatientByName(orgId, name).catch(() => null);
  if (p) return { text: patientBlock(p), patientId: p.id };
  const tag = hashtag(name);
  return { text: `👤 ${name}${tag ? `\n${tag}` : ''}`, patientId: null };
}

/** Izohdagi bemor qatorlarini (👤 … va #…) almashtirish — birinchi qatordan keyin qo'yiladi. */
export function withPatient(caption: string, block: string) {
  const lines = caption.split('\n').filter((l) => !l.startsWith('👤') && !/^#\S/.test(l));
  if (block) lines.splice(1, 0, ...block.split('\n'));
  return lines.join('\n').slice(0, 1024);
}

const STOP = new Set(['rentgen', 'rar', 'zip', 'skan', 'skaner', 'tayyor', 'fayl', 'file', 'bemor', 'tel', 'telefon', 'nomer', 'cbct', 'dicom', 'kt']);

/** 3D rentgen izohi/fayl nomidan bemor takliflari: telefon (kuchli), familiya, ism va bosh harf (masalan «Axmedova G»). */
export async function suggestPatients(orgId: string, text: string) {
  const t = text.toLowerCase().replace(/[ʻʼ‘’`']/g, '');
  const phones = [...t.matchAll(/\+?\d[\d\s().-]{7,}\d/g)].map((m) => m[0].replace(/\D/g, '')).filter((d) => d.length >= 9).map((d) => d.slice(-9));
  const toks = t.split(/[^\p{L}]+/u).filter(Boolean);
  const words = [...new Set(toks.filter((w) => w.length >= 3 && !STOP.has(w)))].slice(0, 6);
  const inits = [...new Set(toks.filter((w) => w.length === 1))];
  if (!phones.length && !words.length) return [];
  const rows = await many<Pat>(pool, `
    select id, full_name, card_number, phone from patients
     where org_id = $1 and deleted_at is null
       and (translate(lower(full_name), 'ʻʼ‘’\`''', '') like any ($2::text[])
            or right(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), 9) = any ($3::text[]))
     limit 300`, [orgId, words.map((w) => `%${w}%`), phones]);
  const scored = rows.map((p) => {
    const nm = p.full_name.toLowerCase().replace(/[ʻʼ‘’`']/g, '');
    const nw = nm.split(/[^\p{L}]+/u).filter(Boolean);
    let sc = phones.includes((p.phone ?? '').replace(/\D/g, '').slice(-9)) ? 3 : 0;
    const hit = words.filter((w) => nm.includes(w)).length;
    sc += hit;
    if (hit) sc += inits.filter((i) => nw.some((x) => x.startsWith(i))).length * 0.5;
    return { p, sc };
  }).filter((x) => x.sc > 0).sort((a, b) => b.sc - a.sc);
  if (!scored.length) return [];
  const top = scored.filter((x) => x.sc === scored[0]!.sc);
  if (scored[0]!.sc < 2 && top.length > 3) return [];
  return top.slice(0, 3).map(({ p }) => ({ id: p.id, full_name: p.full_name, card_number: p.card_number }));
}

/** Telegram so'rovi; 429 bo'lsa retryAfter bilan xato (withFlood kutadi). */
async function tgf<T = any>(method: string, body: Record<string, unknown>): Promise<T> {
  return tg<T>(method, body).catch((e: any) => {
    const m = /retry after (\d+)/i.exec(String(e?.message)); throw Object.assign(e, { retryAfter: m ? Number(m[1]) : undefined });
  });
}

/** Skan/3D rentgenni bemorga biriktirish (patientId=null — bekor qilish). Kanaldagi izoh Tish Duxtir'dagi ism bilan yangilanadi. */
export async function assignScan(orgId: string, id: string, patientId: string | null, userId: string) {
  const s = await one<any>(pool, 'select * from capture_scans where id = $1 and org_id = $2', [id, orgId]);
  if (!s) return null;
  let block = '';
  if (patientId) {
    const p = await one<Pat>(pool, 'select id, full_name, card_number, phone from patients where id = $1 and org_id = $2 and deleted_at is null', [patientId, orgId]);
    if (!p) return null;
    block = patientBlock(p);
  }
  const caption = !patientId && s.kind === 'cbct' ? cbctCaption(s) : withPatient(s.caption ?? s.name, block);
  await pool.query(`update capture_scans set patient_id = $3, assigned_at = case when $3::uuid is null then null else now() end, assigned_by = $4, caption = $5
                     where id = $1 and org_id = $2`, [id, orgId, patientId, userId, caption]);
  let edited = false;
  if (s.msg_chat && s.msg_id) {
    try { await withFlood(() => tgf('editMessageCaption', { chat_id: s.msg_chat, message_id: Number(s.msg_id), caption })); edited = true; } catch (e: any) { edited = /not modified/i.test(String(e?.message)); }
  }
  return { ok: true, edited, queued: !s.sent_at };
}

/** 3D rentgen: rentgenchi yozgan ism (telefon va ortiqcha so'zlarsiz) yoki fayl nomidagi ism — heshteg uchun. */
export function cbctName(hint: string | null | undefined, file: string) {
  const pick = (t: string) => t.replace(/[ʻʼ‘’`']/g, '').split(/[^\p{L}]+/u).filter((w) => w && !STOP.has(w.toLowerCase()));
  const h = pick(hint ?? '');
  if (h.some((w) => w.length >= 3)) return h.slice(0, 4).join(' ');
  const f = pick(file.replace(/\.[^.]+$/, ''));
  return f.some((w) => w.length >= 3) ? f.slice(0, 4).join(' ') : '';
}

/** 3D rentgen izohi (biriktirilmagan holatda): ism heshtegi rentgenchi yozgan ism bo'yicha. */
function cbctCaption(r: { name: string; hint: string | null; sender: string | null; taken_at: Date | string | null }) {
  const tag = hashtag(cbctName(r.hint, r.name)) || '#biriktirilmagan';
  const when = r.taken_at ? new Date(r.taken_at).toLocaleString('ru-RU', tz) : '';
  return `🦷 3D rentgen: ${r.name}${r.hint ? `\n✍️ ${r.hint}` : ''}\n${tag}\n📅 ${when}${r.sender ? ` · ${r.sender}` : ''}`.slice(0, 1024);
}

// ---- 3D rentgen: Telegram guruhidan (yoki guruhdan botga forward qilingan) fayllar ----
const recent = new Map<string, { text: string; at: number }>();
const tz = { timeZone: 'Asia/Tashkent' } as const;

const isArchive = (d: any) => !!d && (/\.(rar|zip|7z)$/i.test(String(d.file_name ?? '')) || /(zip|rar|7z)/i.test(String(d.mime_type ?? '')));

/** Guruh/forward xabari: fayl bo'lsa — ro'yxatga va kanal navbatiga; matn bo'lsa — keyingi (yoki hozirgina kelgan) faylga izoh. */
export async function cbctMessage(orgId: string, m: any, log: { error: (o: any, m?: string) => void }) {
  const key = `${m.chat?.id}:${m.from?.id ?? 0}`;
  // Faqat arxiv (RAR/ZIP/7z) — 3D rentgen shunday keladi. Rasm, ekran rasmi (fayl qilib yuborilgan bo'lsa ham), PDF, video olinmaydi;
  // ularning izohi (ism/telefon) esa oddiy matn sifatida keyingi faylga yoziladi.
  const f = isArchive(m.document) ? m.document : null;
  const text = String(m.caption ?? m.text ?? '').trim();
  if (!f) {
    if (!text || text.startsWith('/')) return false;
    // Fayl ismdan oldin tashlangan bo'lsa — eng oxirgi (2 daqiqa ichidagi) fayl izohsiz bo'lsa, unga yoziladi.
    const back = await one<any>(pool, `update capture_scans set hint = $3 where id = (
                                         select id from capture_scans where org_id = $1 and kind = 'cbct' and src_chat = $2 and created_at > now() - interval '2 minutes'
                                          order by created_at desc, src_msg desc limit 1) and hint is null returning id`, [orgId, String(m.chat.id), text.slice(0, 500)]);
    if (!back) recent.set(key, { text, at: Date.now() });
    else {
      // Izoh keyin keldi: ism heshtegini yangilaymiz (kanalga yuborilgan bo'lsa — u yerda ham).
      const row = await one<any>(pool, 'select * from capture_scans where id = $1', [back.id]);
      if (row && !row.patient_id) {
        const caption = cbctCaption(row);
        await pool.query('update capture_scans set caption = $2 where id = $1', [row.id, caption]);
        if (row.msg_chat && row.msg_id) await withFlood(() => tgf('editMessageCaption', { chat_id: row.msg_chat, message_id: Number(row.msg_id), caption })).catch(() => {});
      }
    }
    return false;
  }
  const r = recent.get(key);
  const prev = r && Date.now() - r.at < 30 * 60_000 ? r.text : null;
  if (prev) recent.delete(key);
  const hint = [text, prev].filter(Boolean).join(' · ').slice(0, 500) || null;
  const name = String(f.file_name ?? (m.video ? 'video.mp4' : 'fayl')).slice(0, 150);
  const o = m.forward_origin;
  const sender = (o?.sender_user ? [o.sender_user.first_name, o.sender_user.last_name].filter(Boolean).join(' ') : o?.sender_user_name ?? o?.chat?.title)
    || [m.from?.first_name, m.from?.last_name].filter(Boolean).join(' ') || null;
  const when = new Date(((o?.date ?? m.forward_date ?? m.date) || Date.now() / 1000) * 1000);
  const caption = cbctCaption({ name, hint, sender, taken_at: when });
  const row = await one<any>(pool, `insert into capture_scans (org_id, kind, name, size_bytes, caption, hint, sender, src_chat, src_msg, file_uid, taken_at, old)
                                    values ($1, 'cbct', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
                                    on conflict (org_id, file_uid) where file_uid is not null do nothing returning id`,
    [orgId, name, Number(f.file_size) || 0, caption.slice(0, 1024), hint, sender, String(m.chat.id), m.message_id, f.file_unique_id ?? null, when, m.chat.type === 'private']);   // botga forward — eski fayllar importi: bulutga chiqmaydi
  if (row) void processScans(log);
  return !!row;
}

async function sendCbct(s: any) {
  const t = await scanTargets(s.org_id);
  const attempts = s.attempts + 1;
  if (!t.channel) { await pool.query('update capture_scans set attempts = $2, error = $3 where id = $1', [s.id, attempts, 'Skaner kanali ulanmagan']); return; }
  try {
    const r = await withFlood(() => tgf<{ message_id: number }>('copyMessage', { chat_id: t.channel, from_chat_id: s.src_chat, message_id: Number(s.src_msg), caption: s.caption }));
    await pool.query('update capture_scans set sent_to = 1, sent_at = now(), error = null, attempts = $2, msg_chat = $3, msg_id = $4 where id = $1', [s.id, attempts, t.channel, r.message_id]);
  } catch (e: any) {
    await pool.query('update capture_scans set attempts = $2, error = $3 where id = $1', [s.id, attempts, String(e?.message ?? e).slice(0, 300)]);
  }
}

async function sendOne(s: any, log: { error: (o: any, m?: string) => void }) {
  if (s.kind === 'cbct') return sendCbct(s);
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
                                           where sent_at is null and (storage_path is not null or (kind = 'cbct' and src_msg is not null)) and attempts < $1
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
