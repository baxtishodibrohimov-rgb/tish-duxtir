// Pul taqsimoti va maosh sozlamalari:
//   kassaga tushgan pul → shifokorlar, texniklar, hamshiralar (kunlik + obed), klinika fondi (%), foyda.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tx, one, many } from '../db.js';
import { requireMember } from '../auth.js';
import { can } from '../perms.js';
import { forbidden, notFound } from '../errors.js';

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export async function payrollRoutes(app: FastifyInstance) {
  // ---------- Sozlamalar → Maosh ----------
  app.get('/api/payroll/settings', async (req) => {
    const m = requireMember(req);
    if (!can(m, 'settings.edit') && !can(m, 'cashbox.view')) throw forbidden();
    return tx(m.user_id, async (c) => {
      const org = await one<any>(c, 'select doctor_share_percent, clinic_fund_percent, nurse_lunch from orgs where id = $1', [m.org_id]);
      const staff = await many(c, `select m.id, m.user_id, m.full_name, m.role, m.color, m.daily_rate, m.is_active
                                     from members m where m.org_id = $1 order by m.is_active desc, m.role = 'assistant' desc, m.full_name`, [m.org_id]);
      return { ...org, staff };
    });
  });

  app.patch('/api/payroll/settings', async (req) => {
    const m = requireMember(req);
    if (!can(m, 'settings.edit')) throw forbidden();
    const b = z.object({
      clinic_fund_percent: z.number().min(0).max(100).optional(),
      nurse_lunch: z.number().int().min(0).optional(),
      rates: z.array(z.object({ member_id: z.string().uuid(), daily_rate: z.number().int().min(0) })).max(500).optional(),
    }).parse(req.body);
    return tx(m.user_id, async (c) => {
      if (b.clinic_fund_percent !== undefined) await c.query('update orgs set clinic_fund_percent = $2 where id = $1', [m.org_id, b.clinic_fund_percent]);
      if (b.nurse_lunch !== undefined) await c.query('update orgs set nurse_lunch = $2 where id = $1', [m.org_id, b.nurse_lunch]);
      for (const r of b.rates ?? []) await c.query('update members set daily_rate = $3 where id = $1 and org_id = $2', [r.member_id, m.org_id, r.daily_rate]);
      return { ok: true };
    });
  });

  // ---------- "Bugun ishlaganlar" (davomat) ----------
  // Ro'yxat: shu filialda ishlaydigan, kunlik summasi bor yoki assistent bo'lgan faol xodimlar.
  app.get<{ Querystring: Record<string, string> }>('/api/attendance', async (req) => {
    const m = requireMember(req);
    const q = z.object({ branch_id: z.string().uuid(), date: DATE }).parse(req.query);
    if (!can(m, 'cashbox.view', q.branch_id)) throw forbidden();
    return tx(m.user_id, (c) => many(c, `
      select mm.user_id, mm.full_name, mm.color, mm.role, mm.daily_rate,
             a.id is not null as present, coalesce(a.daily_rate, mm.daily_rate) rate, coalesce(a.lunch, g.nurse_lunch) lunch
        from members mm join orgs g on g.id = mm.org_id
        left join staff_attendance a on a.user_id = mm.user_id and a.branch_id = $2 and a.work_date = $3
       where mm.org_id = $1 and mm.is_active and (mm.role = 'assistant' or mm.daily_rate > 0 or a.id is not null)
         and (mm.all_branches or exists (select 1 from member_branches mb where mb.member_id = mm.id and mb.branch_id = $2))
       order by mm.full_name`, [m.org_id, q.branch_id, q.date]));
  });

  app.post('/api/attendance', async (req) => {
    const m = requireMember(req);
    const b = z.object({ branch_id: z.string().uuid(), user_id: z.string().uuid(), date: DATE, present: z.boolean() }).parse(req.body);
    if (!can(m, 'cashbox.edit', b.branch_id)) throw forbidden();
    return tx(m.user_id, async (c) => {
      const mem = await one<any>(c, 'select daily_rate from members where user_id = $1 and org_id = $2', [b.user_id, m.org_id]);
      if (!mem) throw notFound('Xodim topilmadi');
      if (b.present) {
        await c.query(`insert into staff_attendance (org_id, branch_id, user_id, work_date, daily_rate, lunch, created_by)
                       values ($1, $2, $3, $4, $5, (select nurse_lunch from orgs where id = $1), $6)
                       on conflict (branch_id, user_id, work_date) do nothing`, [m.org_id, b.branch_id, b.user_id, b.date, mem.daily_rate, m.user_id]);
      } else {
        await c.query('delete from staff_attendance where branch_id = $1 and user_id = $2 and work_date = $3', [b.branch_id, b.user_id, b.date]);
      }
      return { ok: true };
    });
  });

  // ---------- Kassa → Pul taqsimoti ----------
  app.get<{ Querystring: Record<string, string> }>('/api/cash/distribution', async (req) => {
    const m = requireMember(req);
    const q = z.object({ branch_id: z.string().uuid(), from: DATE, to: DATE }).parse(req.query);
    if (!can(m, 'cashbox.view', q.branch_id)) throw forbidden();
    return tx(m.user_id, async (c) => {
      const p = [m.org_id, q.branch_id, q.from, q.to];
      const MEM = (col: string) => `(select full_name from members where user_id = ${col} and org_id = $1)`;
      const [inc, shares, nurses, org] = await Promise.all([
        one<any>(c, `select coalesce(sum(case when kind = 'income' then amount else -amount end), 0)::bigint income
                       from money_moves where org_id = $1 and branch_id = $2 and kind in ('income', 'refund')
                        and moved_at >= $3::date and moved_at < $4::date + 1`, p),
        many<any>(c, `select s.o_share share, s.o_tech tech, mm.doctor_id, coalesce(mm.doctor_id, a.doctor_id) doc_id
                        from payment_shares($1, $2, $3::date, $4::date) s join money_moves mm on mm.id = s.o_move
                        left join acts a on a.id = mm.act_id`, p),
        many<any>(c, `select a.user_id, ${MEM('a.user_id')} name, count(*)::int days,
                             sum(a.daily_rate)::bigint daily, sum(a.lunch)::bigint lunch
                        from staff_attendance a where a.org_id = $1 and a.branch_id = $2 and a.work_date between $3 and $4
                       group by a.user_id order by name`, p),
        one<any>(c, 'select clinic_fund_percent from orgs where id = $1', [m.org_id]),
      ]);
      // Fonddan ishlatilgan: davrdagi barcha xarajatlar, shifokor / hamshira / texnikka berilgan pul bundan mustasno.
      const used = await one<any>(c, `select coalesce(sum(mm.amount), 0)::bigint s from money_moves mm left join counterparties k on k.id = mm.counterparty_id
                                       where mm.org_id = $1 and mm.branch_id = $2 and mm.kind = 'expense'
                                         and mm.moved_at >= $3::date and mm.moved_at < $4::date + 1
                                         and (k.id is null or k.type not in ('doctor', 'assistant', 'technician'))`, p);
      const docs = new Map<string, number>(); const techs = new Map<string, number>();
      for (const s of shares) {
        const k = s.doc_id ?? '-';
        docs.set(k, (docs.get(k) ?? 0) + Number(s.share));
        for (const [tid, v] of Object.entries(s.tech ?? {})) techs.set(tid, (techs.get(tid) ?? 0) + Number(v));
      }
      const docNames = docs.size ? await many<any>(c, 'select user_id, full_name from members where org_id = $1 and user_id = any($2)', [m.org_id, [...docs.keys()].filter((k) => k !== '-')]) : [];
      const techNames = techs.size ? await many<any>(c, 'select id, name from counterparties where org_id = $1 and id = any($2)', [m.org_id, [...techs.keys()]]) : [];
      const income = Number(inc?.income ?? 0);
      const fundPct = Number(org?.clinic_fund_percent ?? 20);
      const doctors = [...docs.entries()].map(([id, amount]) => ({ id: id === '-' ? null : id, name: docNames.find((x) => x.user_id === id)?.full_name ?? 'Shifokor ko‘rsatilmagan', amount }))
        .filter((d) => d.amount !== 0).sort((a, b) => b.amount - a.amount);
      const technicians = [...techs.entries()].map(([id, amount]) => ({ id, name: techNames.find((x) => x.id === id)?.name ?? '—', amount }))
        .filter((d) => d.amount !== 0).sort((a, b) => b.amount - a.amount);
      const nurseRows = nurses.map((n) => ({ id: n.user_id, name: n.name ?? '—', days: n.days, daily: Number(n.daily), lunch: Number(n.lunch), amount: Number(n.daily) + Number(n.lunch) }));
      const sum = (r: { amount: number }[]) => r.reduce((a, x) => a + x.amount, 0);
      const fund = Math.round((income * fundPct) / 100);
      const profit = income - sum(doctors) - sum(technicians) - sum(nurseRows) - fund;
      return { income, doctors, technicians, nurses: nurseRows, fund_percent: fundPct, fund, fund_used: Number(used?.s ?? 0), profit };
    });
  });

  // ---------- Kontragentlar → Shifokorlar / Hamshiralar: hisoblangan, berilgan, qarz ----------
  // Hisoblangan (payroll_start dan): shifokorga — to'lovlardagi ulush, hamshiraga — kunlik + obed. Undan oldingi qo'lda
  // kiritilgan hisoblar va to'lovlar — "eski qoldiq". Hammasi joriy filial bo'yicha.
  const KIND = z.enum(['doctor', 'assistant']);
  const accruals = async (c: any, org: string, branch: string, kind: 'doctor' | 'assistant', from: string, to: string) => {
    const map = new Map<string, number>();
    if (from > to) return map;
    const rows = kind === 'doctor'
      ? await many<any>(c, `select coalesce(mm.doctor_id, a.doctor_id) uid, sum(s.o_share)::bigint v
                              from payment_shares($1, $2, $3::date, $4::date) s join money_moves mm on mm.id = s.o_move
                              left join acts a on a.id = mm.act_id group by 1`, [org, branch, from, to])
      : await many<any>(c, `select user_id uid, sum(daily_rate + lunch)::bigint v from staff_attendance
                             where org_id = $1 and branch_id = $2 and work_date between $3 and $4 group by 1`, [org, branch, from, to]);
    for (const r of rows) if (r.uid) map.set(r.uid, Number(r.v));
    return map;
  };

  app.get<{ Querystring: Record<string, string> }>('/api/staff-ledger', async (req) => {
    const m = requireMember(req);
    const q = z.object({ branch_id: z.string().uuid(), kind: KIND }).parse(req.query);
    if (!can(m, 'cashbox.view', q.branch_id)) throw forbidden();
    return tx(m.user_id, async (c) => {
      const org = await one<any>(c, `select payroll_start::text start, ((now() at time zone 'Asia/Tashkent')::date)::text today from orgs where id = $1`, [m.org_id]);
      const acc = await accruals(c, m.org_id, q.branch_id, q.kind, org.start, org.today);
      const rows = await many<any>(c, `
        select k.id, k.name, k.archived, k.member_user_id, (select full_name from members where user_id = k.member_user_id and org_id = k.org_id) member_name,
               coalesce((select sum(amount) from counterparty_invoices i where i.counterparty_id = k.id and i.branch_id = $2 and i.inv_date < $3::date), 0)::bigint inv_old,
               coalesce((select sum(amount) from counterparty_invoices i where i.counterparty_id = k.id and i.branch_id = $2 and i.inv_date >= $3::date), 0)::bigint inv_new,
               coalesce((select sum(amount) from money_moves mm where mm.counterparty_id = k.id and mm.kind = 'expense' and mm.branch_id = $2 and mm.moved_at < $3::date), 0)::bigint paid_old,
               coalesce((select sum(amount) from money_moves mm where mm.counterparty_id = k.id and mm.kind = 'expense' and mm.branch_id = $2 and mm.moved_at >= $3::date), 0)::bigint paid_new
          from counterparties k where k.org_id = $1 and k.type = $4 order by k.archived, k.name`, [m.org_id, q.branch_id, org.start, q.kind]);
      const linked = new Set(rows.map((r) => r.member_user_id).filter(Boolean));
      const out = rows.map((r) => {
        const old = Number(r.inv_old) - Number(r.paid_old);
        const accrued = (r.member_user_id ? acc.get(r.member_user_id) ?? 0 : 0) + Number(r.inv_new);
        const paid = Number(r.paid_new);
        return { id: r.id, name: r.name, archived: r.archived, member_user_id: r.member_user_id, member_name: r.member_name, old_balance: old, accrued, paid, debt: old + accrued - paid,
          done_all: Number(r.inv_old) + accrued, paid_all: Number(r.paid_old) + paid };
      });
      // Hisob-kitobi bor, lekin kontragentga bog'lanmagan xodimlar — "kontragent yaratish" taklifi uchun.
      const free = [...acc.entries()].filter(([uid, v]) => !linked.has(uid) && v !== 0);
      const names = free.length ? await many<any>(c, 'select user_id, full_name from members where org_id = $1 and user_id = any($2)', [m.org_id, free.map(([u]) => u)]) : [];
      return { start: org.start, rows: out, unlinked: free.map(([uid, v]) => ({ user_id: uid, name: names.find((x) => x.user_id === uid)?.full_name ?? '—', accrued: v })) };
    });
  });

  app.get<{ Params: { id: string }; Querystring: Record<string, string> }>('/api/staff-ledger/:id', async (req) => {
    const m = requireMember(req);
    const q = z.object({ branch_id: z.string().uuid(), from: DATE, to: DATE }).parse(req.query);
    if (!can(m, 'cashbox.view', q.branch_id)) throw forbidden();
    return tx(m.user_id, async (c) => {
      const k = await one<any>(c, `select id, name, type, member_user_id, phone, (select full_name from members where user_id = k.member_user_id and org_id = k.org_id) member_name
                                     from counterparties k where id = $1 and org_id = $2 and type in ('doctor', 'assistant')`, [req.params.id, m.org_id]);
      if (!k) throw notFound('Kontragent topilmadi');
      const org = await one<any>(c, 'select payroll_start::text start from orgs where id = $1', [m.org_id]);
      const from = q.from > org.start ? q.from : org.start;
      const uid = k.member_user_id;
      const lines = !uid || from > q.to ? [] : k.type === 'doctor'
        ? await many(c, `select mm.id, mm.moved_at at, mm.kind, mm.amount, pt.full_name who, cb.name box, s.o_works works, s.o_base base, s.o_share share
                           from payment_shares($1, $2, $3::date, $4::date) s join money_moves mm on mm.id = s.o_move
                           left join acts a on a.id = mm.act_id left join patients pt on pt.id = mm.patient_id join cashboxes cb on cb.id = mm.cashbox_id
                          where coalesce(mm.doctor_id, a.doctor_id) = $5 order by mm.moved_at`, [m.org_id, q.branch_id, from, q.to, uid])
        : await many(c, `select id, work_date, daily_rate, lunch from staff_attendance where org_id = $1 and branch_id = $2 and user_id = $5
                            and work_date between $3 and $4 order by work_date`, [m.org_id, q.branch_id, from, q.to, uid]);
      const [payments, invoices] = await Promise.all([
        many(c, `select mm.id, mm.moved_at, mm.amount, mm.note, cb.name box from money_moves mm join cashboxes cb on cb.id = mm.cashbox_id
                  where mm.counterparty_id = $1 and mm.kind = 'expense' and mm.branch_id = $2 and mm.moved_at >= $3::date and mm.moved_at < $4::date + 1
                  order by mm.moved_at`, [k.id, q.branch_id, q.from, q.to]),
        many(c, `select id, inv_date, description, amount from counterparty_invoices where counterparty_id = $1 and branch_id = $2 and inv_date between $3 and $4
                  order by inv_date`, [k.id, q.branch_id, q.from, q.to]),
      ]);
      return { ...k, start: org.start, lines, payments, invoices };
    });
  });
}
