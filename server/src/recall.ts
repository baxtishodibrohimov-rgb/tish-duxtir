// Bemor chaqirish eslatmalari: eslatish statusi bor bemorlar ro'yxati xodimlarga Telegram orqali
// (egasining biznes akkauntidan; bormasa — botning o'zidan).
//   * Yakshanba 07:00 — keyingi hafta chaqirish kerak bo'lganlar (+ o'tgan haftadan qolganlar)
//   * Har kuni 07:00, 12:00, 17:00 — hali yozilmaganlar (hammasi yozilsa — xabar yo'q)
//   * Har kuni 07:00 — ertaga keladigan bemorlar
import { pool, one, many } from './db.js';
import { enabled, tg } from './routes/telegram.js';

export const FOOTER = '\n\nℹ️ Eslatmalar kelib turishi uchun kuniga kamida bir marta shu chatga istalgan belgi (masalan, nuqta) yuboring.';
const MORNING = 7;                 // yakshanba rejasi va «ertaga keladiganlar» shu soatda
const SLOTS = [MORNING, 12, 17];   // Toshkent vaqti
const dm = (d: string) => d.slice(8, 10) + '.' + d.slice(5, 7);
const phone = (p: string | null) => {
  const d = (p ?? '').replace(/\D/g, '').replace(/^998/, '');
  return d.length === 9 ? `+998 ${d.slice(0, 2)} ${d.slice(2, 5)} ${d.slice(5, 7)} ${d.slice(7)}` : p ?? '—';
};
const hmT = (s: string | Date) => new Date(s).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tashkent' });

export const tashkentNow = async () => (await one<any>(pool, `select ((now() at time zone 'Asia/Tashkent')::date)::text d,
  extract(hour from now() at time zone 'Asia/Tashkent')::int h, extract(isodow from now() at time zone 'Asia/Tashkent')::int dow`))!;

interface Row { patient_id: string; branch_id: string | null; full_name: string; phone: string | null; card_number: string; months: number | null; due: string; wk: string; late: boolean; next_visit: string | null }

export async function recallRows(org: string, today: string) {
  const [rows, tomorrow, branches] = await Promise.all([
    many<Row>(pool, `select patient_id, branch_id, full_name, phone, card_number, months, due::text due, wk::text wk, late, next_visit from recall_list($1, $2::date)`, [org, today]),
    many<any>(pool, 'select * from recall_tomorrow($1, $2::date)', [org, today]),
    many<any>(pool, 'select id, name from branches where org_id = $1', [org]),
  ]);
  const bn = (id: string | null) => (branches.length > 1 ? branches.find((b) => b.id === id)?.name ?? '' : '');
  return { rows, tomorrow, bn };
}

const line = (r: Row, i: number, bn: (id: string | null) => string) =>
  `${i + 1}. ${r.full_name} — ${phone(r.phone)} — ${dm(r.due)} (${r.months ? `${r.months} oy` : 'belgilangan sana'})${bn(r.branch_id) ? ` · ${bn(r.branch_id)}` : ''}${r.late ? ' ⚠️ 3 haftadan keyinga yozilgan' : ''}`;

/** Xabar matnlari. kind: weekly (yakshanba), daily (hali yozilmaganlar), tomorrow. */
export async function buildRecall(org: string, today: string, kind: 'weekly' | 'daily' | 'tomorrow') {
  const { rows, tomorrow, bn } = await recallRows(org, today);
  if (kind === 'tomorrow') {
    if (!tomorrow.length) return null;
    return `📅 Ertaga keladigan bemorlar: ${tomorrow.length} ta — qo‘ng‘iroq qilib eslating\n\n`
      + tomorrow.map((t, i) => `${i + 1}. ${hmT(t.starts_at)} — ${t.full_name} — ${phone(t.phone)}${bn(t.branch_id) ? ` · ${bn(t.branch_id)}` : ''}`).join('\n');
  }
  if (!rows.length) return null;
  if (kind === 'weekly') {
    const nm = new Date(today + 'T00:00:00Z'); nm.setUTCDate(nm.getUTCDate() + 1);
    const nextMon = nm.toISOString().slice(0, 10);
    const fresh = rows.filter((r) => r.wk === nextMon), old = rows.filter((r) => r.wk !== nextMon);
    const sun = new Date(nextMon + 'T00:00:00Z'); sun.setUTCDate(sun.getUTCDate() + 6);
    let t = `📋 Bu hafta (${dm(nextMon)} – ${dm(sun.toISOString().slice(0, 10))}) chaqirish kerak: ${fresh.length} ta bemor` + (fresh.length ? '\n\n' + fresh.map((r, i) => line(r, i, bn)).join('\n') : '');
    if (old.length) t += `\n\n⏳ Oldingi haftalardan hali yozilmagan: ${old.length} ta\n` + old.map((r, i) => line(r, i, bn)).join('\n');
    return t + '\n\nBemor jadvalga yozilsa (shu yoki keyingi haftaga) — ro‘yxatdan o‘zi chiqadi.';
  }
  return `⏰ Hali yozilmagan bemorlar: ${rows.length} ta — bu hafta yozilishi kerak\n\n` + rows.map((r, i) => line(r, i, bn)).join('\n');
}

const addDays = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

/**
 * Bir oylik chaqiruv rejasi: o'tgan haftalardan qolganlar, bu hafta, keyingi 4 hafta (sanasi bo'yicha), ertaga keladiganlar, jami.
 * «Hozir yuborish» tugmasi, yakshanba 07:00 va xodim botga «chaqiruv» deb yozganda shu yuboriladi.
 */
export async function buildPlan(org: string, today: string) {
  const dow = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7;   // 0 — dushanba
  const mon = addDays(today, -dow);
  const last = addDays(mon, 28);
  const [rows, tomorrow, branches] = await Promise.all([
    many<Row>(pool, `select patient_id, branch_id, full_name, phone, card_number, months, due::text due, wk::text wk, late, next_visit from recall_list($1, $2::date)`, [org, addDays(mon, 34)]),
    many<any>(pool, 'select * from recall_tomorrow($1, $2::date)', [org, today]),
    many<any>(pool, 'select id, name from branches where org_id = $1', [org]),
  ]);
  const bn = (id: string | null) => (branches.length > 1 ? branches.find((b) => b.id === id)?.name ?? '' : '');
  const ln = (r: Row, i: number) => `${i + 1}. ${dm(r.due)} — ${r.full_name} — ${phone(r.phone)}${bn(r.branch_id) ? ` · ${bn(r.branch_id)}` : ''}${r.months ? ` (${r.months} oy)` : ' (belgilangan sana)'}${r.late ? ' ⚠️ kech yozilgan' : ''}`;
  const list = rows.filter((r) => r.wk <= last);
  let t = `📋 Chaqiruv rejasi — ${dm(today)} holatiga\n`;
  const old = list.filter((r) => r.wk < mon);
  if (old.length) t += `\n⏳ O‘tgan haftalardan hali yozilmagan: ${old.length} ta\n` + old.map(ln).join('\n') + '\n';
  const names = ['🔴 Bu hafta', '🟡 Keyingi hafta', '🟢 2 haftadan keyin', '🟢 3 haftadan keyin', '🟢 4 haftadan keyin'];
  names.forEach((nm, k) => {
    const w = addDays(mon, k * 7);
    const g = list.filter((r) => r.wk === w);
    t += `\n${nm} (${dm(w)} – ${dm(addDays(w, 6))}): ${g.length} ta\n` + (g.length ? g.map(ln).join('\n') + '\n' : '');
  });
  t += `\n📅 Ertaga keladiganlar: ${tomorrow.length} ta\n` + tomorrow.map((x, i) => `${i + 1}. ${hmT(x.starts_at)} — ${x.full_name} — ${phone(x.phone)}${bn(x.branch_id) ? ` · ${bn(x.branch_id)}` : ''}`).join('\n');
  t += `\n\nJami chaqiriladigan (1 oy ichida): ${list.length} ta.\nBemor jadvalga yozilsa — ro‘yxatdan o‘zi chiqadi.`;
  return t;
}

/** Bitta xodimga: avval egasining biznes akkauntidan, bormasa — bot orqali. */
export async function sendTo(org: string, chatId: number, text: string, conn: string | null) {
  const parts: string[] = [];
  let rest = text + FOOTER;
  while (rest.length > 3900) { const cut = rest.lastIndexOf('\n', 3900); parts.push(rest.slice(0, cut > 0 ? cut : 3900)); rest = rest.slice(cut > 0 ? cut + 1 : 3900); }
  parts.push(rest);
  let err: string | null = null;
  for (const p of parts) {
    try {
      if (!conn) throw new Error('Biznes akkaunt ulanmagan');
      await tg('sendMessage', { business_connection_id: conn, chat_id: chatId, text: p });
    } catch (e) {
      err = (e as Error).message;
      const bot = await one(pool, 'select 1 from tg_bot_users where chat_id = $1', [chatId]);
      if (!bot) break;
      try { await tg('sendMessage', { chat_id: chatId, text: p }); err = null; } catch (e2) { err = (e2 as Error).message; break; }
    }
  }
  await pool.query('update tg_chats set last_error = $3, last_sent_at = case when $3::text is null then now() else last_sent_at end where org_id = $1 and chat_id = $2', [org, chatId, err]);
  return err;
}

export async function sendRecall(org: string, text: string) {
  const conn = (await one<any>(pool, `select c.id from tg_business_connections c join orgs o on o.tg_owner_user_id = c.owner_user_id
                                        where o.id = $1 and c.enabled order by c.updated_at desc limit 1`, [org]))?.id ?? null;
  const to = await many<any>(pool, 'select chat_id from tg_chats where org_id = $1 and recall', [org]);
  let ok = 0;
  for (const r of to) { if (!(await sendTo(org, Number(r.chat_id), text, conn))) ok++; }
  return { sent: ok, total: to.length };
}

/** Joriy soat uchun xabarlarni yuborish (bir soatga bir marta). */
export async function runRecallSlot(org: string, force = false) {
  const t = await tashkentNow();
  if (!force && !SLOTS.includes(t.h)) return null;
  const slot = `${t.d} ${t.h}`;
  if (!force) {
    const ins = await one(pool, 'insert into tg_recall_sent (org_id, slot) values ($1, $2) on conflict do nothing returning slot', [org, slot]);
    if (!ins) return null;
  }
  const out: string[] = [];
  if (t.dow === 7 && t.h === MORNING) out.push(await buildPlan(org, t.d));   // yakshanba: bir oylik reja (ertangilar ichida)
  else {
    const main = await buildRecall(org, t.d, 'daily');
    if (main) out.push(main);
    if (t.h === MORNING || force) { const tm = await buildRecall(org, t.d, 'tomorrow'); if (tm) out.push(tm); }
  }
  let sent = 0, total = 0;
  for (const m of out) { const r = await sendRecall(org, m); sent += r.sent; total = r.total; }
  return { messages: out.length, sent, total };
}

export function startRecallScheduler(log: { info: (o: any, m?: string) => void; error: (o: any, m?: string) => void }) {
  if (!enabled()) return;
  const tick = async () => {
    try {
      const orgs = await many<any>(pool, 'select distinct org_id from tg_chats where recall');
      for (const o of orgs) { const r = await runRecallSlot(o.org_id); if (r) log.info({ org: o.org_id, ...r }, 'Bemor chaqirish eslatmasi'); }
    } catch (e) { log.error(e, 'Bemor chaqirish eslatmasi xatosi'); }
  };
  setInterval(() => void tick(), 5 * 60 * 1000);
  setTimeout(() => void tick(), 30 * 1000);
}
