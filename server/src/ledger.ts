// Xodim va texnik hisob-kitobi (Kassa → Kontragentlar va Telegram hisobot uchun umumiy).
import { one, many, type Db } from './db.js';
import { ownDebt, waiting, waitSums } from './photos.js';

export type StaffKind = 'doctor' | 'assistant';

/** payroll_start dan avtomatik hisoblangan: shifokorga — to'lovlardagi ulush, hamshiraga — kunlik + obed. user_id → summa. */
export async function accruals(c: Db, org: string, branch: string, kind: StaffKind, from: string, to: string) {
  const map = new Map<string, number>();
  if (from > to) return map;
  const rows = kind === 'doctor'
    ? await many<any>(c, `select coalesce(mm.doctor_id, a.doctor_id) uid, sum(s.o_share)::bigint v
                            from payment_shares($1, $2, $3::date, $4::date) s join money_moves mm on mm.id = s.o_move
                            left join acts a on a.id = mm.act_id group by 1`, [org, branch, from, to])
    : await many<any>(c, `select user_id uid, sum(daily_rate + lunch)::bigint v from staff_attendance
                           where org_id = $1 and branch_id = $2 and work_date between $3 and $4 and confirmed_at is not null group by 1`, [org, branch, from, to]);
  for (const r of rows) if (r.uid) map.set(r.uid, Number(r.v));
  return map;
}

export const today = async (c: Db) => (await one<any>(c, `select ((now() at time zone 'Asia/Tashkent')::date)::text d`))!.d as string;

/** Bitta shifokor / hamshira: eski qoldiq, hisoblangan, berilgan (payroll_start dan), qarz — filial bo'yicha.
 *  Xodimning o'ziga yuboriladigan hisobot uchun: rasm kutayotgan ulush (wait) hisoblanganga qo'shilmaydi. */
export async function staffSummary(c: Db, org: string, branch: string, cp: { id: string; type: string; member_user_id: string | null }) {
  const start = (await one<any>(c, 'select payroll_start::text s from orgs where id = $1', [org]))!.s as string;
  const t = await today(c);
  const acc = cp.member_user_id ? (await accruals(c, org, branch, cp.type as StaffKind, start, t)).get(cp.member_user_id) ?? 0 : 0;
  const r = await one<any>(c, `select
      coalesce((select sum(amount) from counterparty_invoices where counterparty_id = $1 and branch_id = $2 and inv_date < $3::date), 0)::bigint inv_old,
      coalesce((select sum(amount) from counterparty_invoices where counterparty_id = $1 and branch_id = $2 and inv_date >= $3::date), 0)::bigint inv_new,
      coalesce((select sum(amount) from money_moves where counterparty_id = $1 and kind = 'expense' and branch_id = $2 and moved_at < $3::date), 0)::bigint paid_old,
      coalesce((select sum(amount) from money_moves where counterparty_id = $1 and kind = 'expense' and branch_id = $2 and moved_at >= $3::date), 0)::bigint paid_new`,
  [cp.id, branch, start]);
  const old = Number(r.inv_old) - Number(r.paid_old);
  const w = cp.type === 'doctor' && cp.member_user_id ? waitSums(await waiting(c, org, branch, cp.member_user_id)).get(cp.member_user_id) : undefined;
  const { held, soft } = w ?? { held: 0, soft: 0 };
  const accrued = acc + Number(r.inv_new) - held;
  const paid = Number(r.paid_new);
  return { start, old, accrued: accrued - soft, paid, debt: ownDebt(old + accrued - paid, soft), wait: held + soft };
}

/** Davrdagi hisob qatorlari: shifokor — to'lovlar va ulush, hamshira — ishlagan kunlar.
 *  wait — rasm kutayotgan ulush: own (xodimning o'ziga) yoki held bo'lsa, share dan ayirilgan. */
export async function staffLines(c: Db, org: string, branch: string, cp: { type: string; member_user_id: string | null }, from: string, to: string, own = true) {
  if (!cp.member_user_id || from > to) return [];
  if (cp.type === 'doctor') {
    const lines = await many<any>(c, `select mm.id, mm.moved_at at, mm.kind, mm.amount, pt.full_name who, cb.name box, s.o_works works, s.o_base base, s.o_share share
                      from payment_shares($1, $2, $3::date, $4::date) s join money_moves mm on mm.id = s.o_move
                      left join acts a on a.id = mm.act_id left join patients pt on pt.id = mm.patient_id join cashboxes cb on cb.id = mm.cashbox_id
                     where coalesce(mm.doctor_id, a.doctor_id) = $5 order by mm.moved_at`, [org, branch, from, to, cp.member_user_id]);
    const w = await waiting(c, org, branch, cp.member_user_id);
    return lines.map((l) => { const x = w.get(l.id); return x ? { ...l, wait: x.amount, held: x.held, share: Number(l.share) - (own || x.held ? x.amount : 0) } : l; });
  }
  return many<any>(c, `select id, work_date, daily_rate, lunch from staff_attendance where org_id = $1 and branch_id = $2 and user_id = $5
                       and work_date between $3 and $4 and confirmed_at is not null order by work_date`, [org, branch, from, to, cp.member_user_id]);
}

/** Texnik: filial bo'yicha barcha ko'rsatkichlar (SQL bo'lagi: $1 — texnik, $2 — filial). */
export const TECH_SQL = `
  coalesce((select sum(o.tech_amount) from lab_orders o where o.technician_id = $1 and o.branch_id = $2 and o.status <> 'cancelled'), 0)::bigint planned,
  coalesce((select sum(e.earned) from lab_order_earned e join lab_orders o on o.id = e.order_id where e.technician_id = $1 and o.branch_id = $2), 0)::bigint earned,
  coalesce((select sum(amount) from counterparty_invoices where counterparty_id = $1 and branch_id = $2), 0)::bigint invoices,
  coalesce((select sum(mm.amount) from money_moves mm join cashboxes cb on cb.id = mm.to_cashbox_id and cb.purpose = 'tech_fund'
             where mm.counterparty_id = $1 and mm.kind = 'transfer' and mm.branch_id = $2), 0)::bigint reserved,
  coalesce((select sum(mm.amount) from money_moves mm join cashboxes cb on cb.id = mm.cashbox_id and cb.purpose = 'tech_fund'
             where mm.counterparty_id = $1 and mm.kind = 'expense' and mm.branch_id = $2), 0)::bigint sent,
  coalesce((select sum(amount) from money_moves where counterparty_id = $1 and kind = 'expense' and branch_id = $2), 0)::bigint paid`;

export function techCalc(r: any) {
  const n = (k: string) => Number(r[k] ?? 0);
  return {
    planned: n('planned'), earned: n('earned'), invoices: n('invoices'), reserved: n('reserved'), sent: n('sent'), paid: n('paid'),
    to_reserve: Math.max(0, n('earned') - n('reserved')),            // bemor to'lagan, hali ajratilmagan
    held: n('reserved') - n('sent'),                                   // ajratilgan, hali texnikka berilmagan
    debt: n('planned') + n('invoices') - n('paid'),                    // klinika texnikdan qarz
  };
}

/** Texnik: qarz, ajratilgan va h.k. — filial bo'yicha. */
export async function techSummary(c: Db, branch: string, techId: string) {
  return techCalc(await one<any>(c, `select ${TECH_SQL}`, [techId, branch]));
}
