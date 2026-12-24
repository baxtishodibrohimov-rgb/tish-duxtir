// Shifokorlarga kunlik Telegram hisobot — Kassa sahifasidagi "Shifokor — Excel" bilan bir xil fayl.
//   Faqat kassa yopilganda yuboriladi (yopilmasa — bormaydi). Har bir shifokor/filial/kun — bir marta.
import { pool, tx, one, many, type Db } from './db.js';
import { enabled, sendDocument } from './routes/telegram.js';
import { staffLines } from './ledger.js';
import { buildXlsx, fileSafe, type XCell } from './xlsx.js';

const som = (n: number) => `${Math.round(n).toLocaleString('ru-RU').replace(/\s/g, ' ')} so‘m`;
const dmyIso = (s: string) => s.split('-').reverse().join('.');
const dmyhm = (d: string | Date) => new Date(d).toLocaleString('ru-RU', { timeZone: 'Asia/Tashkent', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).replace(',', '');

/** Bitta shifokorning kunlik Excel hisoboti (shu kungi to'lovlar). To'lov bo'lmasa — null. */
export async function buildDaily(c: Db, org: string, branch: string, cp: { id: string; name: string; type: string; member_user_id: string }, day: string) {
  const lines = await staffLines(c, org, branch, cp, day, day);
  if (!lines.length) return null;
  const br = (await one<any>(c, 'select name from branches where id = $1', [branch]))?.name ?? '';
  const pct = Number((await one<any>(c, 'select doctor_share_percent p from orgs where id = $1', [org]))?.p ?? 30);
  const base = (l: any) => (l.base === 'price' ? l.works ?? 'prays' : l.base === 'mixed' ? `${l.works ?? ''} + umumiy ${pct}%` : `umumiy ${pct}%`);
  const signed = (l: any) => (l.kind === 'refund' ? -1 : 1) * Number(l.amount);
  const sum = lines.reduce((a, l) => a + signed(l), 0);
  const earned = lines.reduce((a, l) => a + Number(l.share), 0);
  const wait = lines.reduce((a, l) => a + Number(l.wait ?? 0), 0);
  const patients = new Set(lines.map((l) => l.who ?? '')).size;
  const rows: XCell[][] = [[`Shifokor: ${cp.name}`], [`${br} · ${dmyIso(day)}`], [],
    ['Vaqt', 'Bemor', 'To‘lov usuli', 'To‘langan', 'Ish (ulush)', 'Shifokorga'],
    ...lines.map((l) => [dmyhm(l.at), l.who ?? '', l.box, signed(l), base(l) + (l.wait ? ` · rasm yo‘q, kutilmoqda: ${som(l.wait)}` : ''), Number(l.share)]),
    ['Jami', `${patients} ta bemor`, '', sum, '', earned]];
  const xlsx = buildXlsx([{ name: cp.name.slice(0, 31), rows, bold: [0, 3, rows.length - 1], widths: [18, 26, 14, 14, 34, 14] }]);
  const caption = `📊 ${dmyIso(day)} · ${br}\n${cp.name}\nKassaga tushgan: ${som(sum)}\nShifokorga: ${som(earned)}${wait ? `\n📷 Rasm yuklansa: +${som(wait)}` : ''}`;
  return { caption, xlsx, filename: `${fileSafe(cp.name)}_${fileSafe(br)}_${day}.xlsx` };
}

/** Kassa yopilganda: filialning shu kungi hisobotini Telegram ulangan shifokorlarga yuborish (allaqachon yuborilganlarga — yo'q). */
export async function sendDailyReports(org: string, branch: string, day: string) {
  if (!enabled()) return { sent: 0 };
  const docs = await many<any>(pool, `
    select k.id, k.name, k.type, k.member_user_id, k.telegram_chat_id chat from counterparties k
     where k.org_id = $1 and k.type = 'doctor' and k.telegram_chat_id is not null and k.member_user_id is not null and not k.archived`, [org]);
  let sent = 0;
  for (const d of docs) {
    const claim = await one<any>(pool, `insert into tg_daily_sent (org_id, branch_id, day, counterparty_id) values ($1, $2, $3, $4)
                                        on conflict (branch_id, day, counterparty_id) do nothing returning id`, [org, branch, day, d.id]);
    if (!claim) continue;
    try {
      const rep = await tx(null, (c) => buildDaily(c, org, branch, d, day));
      if (!rep) { await pool.query(`update tg_daily_sent set status = 'empty' where id = $1`, [claim.id]); continue; }
      await sendDocument(d.chat, rep.filename, rep.xlsx, rep.caption);
      await pool.query(`update tg_daily_sent set status = 'sent' where id = $1`, [claim.id]);
      sent++;
      await new Promise((r) => setTimeout(r, 300));
    } catch (e) {
      await pool.query(`update tg_daily_sent set status = 'error', error = $2 where id = $1`, [claim.id, String((e as Error).message).slice(0, 500)]);
    }
  }
  return { sent };
}
