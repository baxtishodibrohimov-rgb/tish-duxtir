// Shifokorlarga kunlik Telegram hisobot: shu kungi ishlari, kassaga tushgan pul va ulushi, oy boshidan hisoblangan, qarz.
//   Kassa yopilganda yuboriladi; yopilmagan kun uchun — 23:00 (Toshkent) da. Har bir shifokor/filial/kun — bir marta.
import { pool, tx, one, many, type Db } from './db.js';
import { enabled, tg, sendDocument } from './routes/telegram.js';
import { staffSummary, staffLines } from './ledger.js';
import { buildXlsx, fileSafe, type XCell } from './xlsx.js';

const som = (n: number) => `${Math.round(n).toLocaleString('ru-RU').replace(/\s/g, ' ')}`;
const dmyIso = (s: string) => s.split('-').reverse().join('.');
const hmT = (d: string | Date) => new Date(d).toLocaleTimeString('ru-RU', { timeZone: 'Asia/Tashkent', hour: '2-digit', minute: '2-digit' });

/** Bitta shifokorning kunlik hisoboti. Ish ham, to'lov ham bo'lmasa — null. */
export async function buildDaily(c: Db, org: string, branch: string, cp: { id: string; name: string; type: string; member_user_id: string }, day: string) {
  const works = await many<any>(c, `
    select a.id, p.full_name who, p.card_number card,
           string_agg(ai.name || case when ai.tooth is not null and ai.tooth <> '' then ' (' || ai.tooth || ')' else '' end
                      || case when ai.qty > 1 then ' ×' || ai.qty else '' end, ', ' order by ai.id) items,
           greatest(0, sum(ai.qty * ai.price) - a.discount)::bigint total
      from acts a join patients p on p.id = a.patient_id join act_items ai on ai.act_id = a.id
     where a.org_id = $1 and a.branch_id = $2 and a.doctor_id = $3 and a.status = 'closed' and a.act_date = $4::date
     group by a.id, p.full_name, p.card_number, a.discount, a.created_at order by a.created_at`, [org, branch, cp.member_user_id, day]);
  const lines = await staffLines(c, org, branch, cp, day, day);
  if (!works.length && !lines.length) return null;
  const orgName = (await one<any>(c, 'select name from orgs where id = $1', [org]))?.name ?? '';
  const br = (await one<any>(c, 'select name from branches where id = $1', [branch]))?.name ?? '';
  const s = await staffSummary(c, org, branch, cp);
  const monthStart = `${day.slice(0, 7)}-01`;
  const mFrom = monthStart > s.start ? monthStart : s.start;
  const month = mFrom <= day ? (await staffLines(c, org, branch, cp, mFrom, day)).reduce((a, l) => a + Number(l.share), 0) : 0;
  const workSum = works.reduce((a, w) => a + Number(w.total), 0);
  const paid = lines.reduce((a, l) => a + (l.kind === 'refund' ? -1 : 1) * Number(l.amount), 0);
  const share = lines.reduce((a, l) => a + Number(l.share), 0);

  let text = `${orgName} · ${br}\n📅 ${dmyIso(day)} — kunlik hisobot\n${cp.name}\n`;
  if (works.length) {
    const list = works.slice(0, 15).map((w) => `• ${w.who} — ${w.items} — ${som(Number(w.total))}`);
    if (works.length > 15) list.push(`… yana ${works.length - 15} ta (Excel faylda)`);
    text += `\nBugun qilingan ishlar:\n${list.join('\n')}\nJami ish: ${som(workSum)} so‘m\n`;
  } else text += `\nBugun yozilgan ish yo‘q\n`;
  text += `\nBemorlaringizdan kassaga tushgan: ${som(paid)} so‘m\nSizga hisoblandi: ${som(share)} so‘m\n`
    + `\nOy boshidan hisoblangan: ${som(month)} so‘m\nBerilgan (${dmyIso(s.start)} dan): ${som(s.paid)} so‘m\nQoldiq qarz: ${som(s.debt)} so‘m`;

  const wHdr: XCell[] = ['№ karta', 'Bemor', 'Ishlar', 'Summa'];
  const pHdr: XCell[] = ['Vaqt', 'Bemor', 'To‘lov usuli', 'To‘langan', 'Ish (ulush)', 'Sizga'];
  const xlsx = buildXlsx([
    { name: 'Ishlar', rows: [[`${cp.name} · ${br} · ${dmyIso(day)}`], [], wHdr, ...works.map((w) => [w.card ?? '', w.who, w.items, Number(w.total)]), ['Jami', '', '', workSum]], bold: [0, 2, works.length + 3] },
    { name: 'To‘lovlar', rows: [pHdr, ...lines.map((l) => [hmT(l.at), l.who ?? '', l.box, l.kind === 'refund' ? -Number(l.amount) : Number(l.amount),
      l.base === 'default' ? 'umumiy foiz' : l.works ?? '', Number(l.share)]), ['Jami', '', '', paid, '', share]], bold: [0, lines.length + 1] },
  ]);
  return { text, xlsx, filename: `${fileSafe(cp.name)}_${day}.xlsx` };
}

/** Filialning shu kungi hisobotini Telegram ulangan barcha shifokorlarga yuborish (allaqachon yuborilganlarga — yo'q). */
export async function sendDailyReports(org: string, branch: string, day: string) {
  if (!enabled()) return { sent: 0 };
  const docs = await many<any>(pool, `
    select k.id, k.name, k.type, k.member_user_id, k.telegram_chat_id chat from counterparties k
     where k.org_id = $1 and k.type = 'doctor' and k.telegram_chat_id is not null and k.member_user_id is not null and not k.archived`, [org]);
  let sent = 0;
  for (const d of docs) {
    const claim = await one(pool, `insert into tg_daily_sent (org_id, branch_id, day, counterparty_id) values ($1, $2, $3, $4)
                                   on conflict (branch_id, day, counterparty_id) do nothing returning id`, [org, branch, day, d.id]);
    if (!claim) continue;
    try {
      const rep = await tx(null, (c) => buildDaily(c, org, branch, d, day));
      if (!rep) { await pool.query(`update tg_daily_sent set status = 'empty' where id = $1`, [claim.id]); continue; }
      try { await sendDocument(d.chat, rep.filename, rep.xlsx, rep.text); }
      catch { await tg('sendMessage', { chat_id: d.chat, text: rep.text }); }      // matn 1000 belgidan uzun bo'lsa ham yetib borsin
      await pool.query(`update tg_daily_sent set status = 'sent' where id = $1`, [claim.id]);
      sent++;
      await new Promise((r) => setTimeout(r, 300));
    } catch (e) {
      await pool.query(`update tg_daily_sent set status = 'error', error = $2 where id = $1`, [claim.id, String((e as Error).message).slice(0, 500)]);
    }
  }
  return { sent };
}

/** 23:00 dan keyin: kassasi yopilmagan filiallar uchun bugungi hisobot. */
export function startDailyScheduler(log: { info: (o: any, m?: string) => void; error: (o: any, m?: string) => void }) {
  if (!enabled()) return;
  const tick = async () => {
    try {
      const t = (await one<any>(pool, `select ((now() at time zone 'Asia/Tashkent')::date)::text d, extract(hour from now() at time zone 'Asia/Tashkent')::int h`))!;
      if (t.h < 23) return;
      const brs = await many<any>(pool, `select distinct b.org_id, b.id from branches b
                                           join counterparties k on k.org_id = b.org_id and k.type = 'doctor' and k.telegram_chat_id is not null`);
      for (const b of brs) {
        const r = await sendDailyReports(b.org_id, b.id, t.d);
        if (r.sent) log.info({ branch: b.id, ...r }, 'Kunlik hisobot (23:00)');
      }
    } catch (e) { log.error(e, 'Kunlik hisobot xatosi'); }
  };
  setInterval(() => void tick(), 10 * 60 * 1000);
}
