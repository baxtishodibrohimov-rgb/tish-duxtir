// Xodim va texnik hisob-kitobi (Kassa → Kontragentlar va Telegram hisobot uchun umumiy).
import { one, many, type Db } from './db.js';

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

/** Bitta shifokor / hamshira: eski qoldiq, hisoblangan, berilgan (payroll_start dan), qarz — filial bo'yicha. */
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
  const accrued = acc + Number(r.inv_new);
  const paid = Number(r.paid_new);
  return { start, old, accrued, paid, debt: old + accrued - paid };
}

/** Davrdagi hisob qatorlari: shifokor — to'lovlar va ulush, hamshira — ishlagan kunlar. */
export async function staffLines(c: Db, org: string, branch: string, cp: { type: string; member_user_id: string | null }, from: string, to: string) {
  if (!cp.member_user_id || from > to) return [];
  return cp.type === 'doctor'
    ? many<any>(c, `select mm.id, mm.moved_at at, mm.kind, mm.amount, pt.full_name who, cb.name box, s.o_works works, s.o_base base, s.o_share share
                      from payment_shares($1, $2, $3::date, $4::date) s join money_moves mm on mm.id = s.o_move
                      left join acts a on a.id = mm.act_id left join patients pt on pt.id = mm.patient_id join cashboxes cb on cb.id = mm.cashbox_id
                     where coalesce(mm.doctor_id, a.doctor_id) = $5 and s.o_base <> 'avans' order by mm.moved_at`, [org, branch, from, to, cp.member_user_id])
    : many<any>(c, `select id, work_date, daily_rate, lunch from staff_attendance where org_id = $1 and branch_id = $2 and user_id = $5
                       and work_date between $3 and $4 and confirmed_at is not null order by work_date`, [org, branch, from, to, cp.member_user_id]);
}

/** Texnik: laboratoriya buyurtmalari bo'yicha hisoblangan, berilgan, qarz — filial bo'yicha. */
export async function techSummary(c: Db, branch: string, techId: string) {
  const r = await one<any>(c, `select
      coalesce((select sum(e.earned) from lab_order_earned e join lab_orders o on o.id = e.order_id where e.technician_id = $1 and o.branch_id = $2), 0)::bigint earned,
      coalesce((select sum(amount) from money_moves where counterparty_id = $1 and kind = 'expense' and branch_id = $2), 0)::bigint paid`, [techId, branch]);
  return { earned: Number(r.earned), paid: Number(r.paid), debt: Number(r.earned) - Number(r.paid) };
}
