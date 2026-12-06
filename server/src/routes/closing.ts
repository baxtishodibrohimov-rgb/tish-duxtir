// Kunlik kassani yopish va Kassa → Hisobot (yopilgan kunlar).
// Yopilgan kunga kirim/xarajat qo'shib, o'zgartirib, o'chirib bo'lmaydi (bazadagi trigger). Qayta ochish — faqat rahbar.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tx, one, many, type Db } from '../db.js';
import { requireMember } from '../auth.js';
import { can } from '../perms.js';
import { bad, forbidden, notFound } from '../errors.js';
import { sendDailyReports } from '../daily.js';

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** Kun bo'yicha har bir kassa: boshida, kirim, qaytarish, xarajat, boshqa kassaga, boshqa kassadan, oxirida. */
async function dayTotals(c: Db, branch: string, date: string) {
  const rows = await many<any>(c, `
    with d as (select ($2::date)::timestamp at time zone 'Asia/Tashkent' s, ($2::date + 1)::timestamp at time zone 'Asia/Tashkent' e)
    select cb.id, cb.name, cb.method,
      coalesce(sum(case when mm.moved_at < d.s then
        case when mm.kind = 'income' and mm.cashbox_id = cb.id then mm.amount
             when mm.kind in ('expense', 'refund') and mm.cashbox_id = cb.id then -mm.amount
             when mm.kind = 'transfer' and mm.cashbox_id = cb.id then -mm.amount
             when mm.kind = 'transfer' and mm.to_cashbox_id = cb.id then mm.amount else 0 end end), 0)::bigint opening,
      coalesce(sum(mm.amount) filter (where mm.moved_at >= d.s and mm.moved_at < d.e and mm.kind = 'income' and mm.cashbox_id = cb.id), 0)::bigint income,
      coalesce(sum(mm.amount) filter (where mm.moved_at >= d.s and mm.moved_at < d.e and mm.kind = 'refund' and mm.cashbox_id = cb.id), 0)::bigint refund,
      coalesce(sum(mm.amount) filter (where mm.moved_at >= d.s and mm.moved_at < d.e and mm.kind = 'expense' and mm.cashbox_id = cb.id), 0)::bigint expense,
      coalesce(sum(mm.amount) filter (where mm.moved_at >= d.s and mm.moved_at < d.e and mm.kind = 'transfer' and mm.cashbox_id = cb.id), 0)::bigint transfer_out,
      coalesce(sum(mm.amount) filter (where mm.moved_at >= d.s and mm.moved_at < d.e and mm.kind = 'transfer' and mm.to_cashbox_id = cb.id), 0)::bigint transfer_in,
      count(*) filter (where mm.moved_at >= d.s and mm.moved_at < d.e)::int ops
    from cashboxes cb cross join d
    left join money_moves mm on (mm.cashbox_id = cb.id or mm.to_cashbox_id = cb.id) and mm.moved_at < d.e
    where cb.branch_id = $1
    group by cb.id, cb.name, cb.method, cb.position, cb.archived
    having not cb.archived or count(mm.id) > 0
    order by cb.position`, [branch, date]);
  const boxes = rows.map((r) => {
    const v = (k: string) => Number(r[k]);
    return { id: r.id, name: r.name, method: r.method, opening: v('opening'), income: v('income'), refund: v('refund'), expense: v('expense'),
      transfer_out: v('transfer_out'), transfer_in: v('transfer_in'), ops: r.ops,
      closing: v('opening') + v('income') - v('refund') - v('expense') - v('transfer_out') + v('transfer_in') };
  });
  const sum = (k: keyof (typeof boxes)[number]) => boxes.reduce((a, b) => a + Number(b[k]), 0);
  return { boxes, total: { opening: sum('opening'), income: sum('income'), refund: sum('refund'), expense: sum('expense'), closing: sum('closing'), ops: sum('ops') } };
}

export async function closingRoutes(app: FastifyInstance) {
  // Yopilgan kunlar ro'yxati (davr bo'yicha) — Kassa → Hisobot va kun holati uchun.
  app.get<{ Querystring: Record<string, string> }>('/api/cash/closings', async (req) => {
    const m = requireMember(req);
    const q = z.object({ branch_id: z.string().uuid(), from: DATE, to: DATE }).parse(req.query);
    if (!can(m, 'cashbox.view', q.branch_id)) throw forbidden();
    return tx(m.user_id, (c) => many(c, `select k.id, k.close_date::text close_date, k.totals, k.closed_at,
                                                (select full_name from members where user_id = k.closed_by and org_id = k.org_id) closed_by_name
                                           from cash_closings k where k.org_id = $1 and k.branch_id = $2 and k.close_date between $3 and $4
                                          order by k.close_date desc`, [m.org_id, q.branch_id, q.from, q.to]));
  });

  // Yopishdan oldin ko'rish (kun yakuni).
  app.get<{ Querystring: Record<string, string> }>('/api/cash/day', async (req) => {
    const m = requireMember(req);
    const q = z.object({ branch_id: z.string().uuid(), date: DATE }).parse(req.query);
    if (!can(m, 'cashbox.view', q.branch_id)) throw forbidden();
    return tx(m.user_id, (c) => dayTotals(c, q.branch_id, q.date));
  });

  app.post('/api/cash/close', async (req) => {
    const m = requireMember(req);
    const b = z.object({ branch_id: z.string().uuid(), date: DATE }).parse(req.body);
    if (!can(m, 'cashbox.edit', b.branch_id)) throw forbidden();
    const r = await tx(m.user_id, async (c) => {
      const t = (await one<any>(c, `select ((now() at time zone 'Asia/Tashkent')::date)::text d`))!.d;
      if (b.date > t) throw bad('Kelajak kunini yopib bo‘lmaydi');
      const br = await one(c, 'select 1 from branches where id = $1 and org_id = $2', [b.branch_id, m.org_id]);
      if (!br) throw notFound('Filial topilmadi');
      const exists = await one(c, 'select 1 from cash_closings where branch_id = $1 and close_date = $2', [b.branch_id, b.date]);
      if (exists) throw bad('Bu kun allaqachon yopilgan');
      const totals = await dayTotals(c, b.branch_id, b.date);
      return one(c, `insert into cash_closings (org_id, branch_id, close_date, totals, closed_by) values ($1, $2, $3, $4, $5) returning id, close_date::text`,
        [m.org_id, b.branch_id, b.date, JSON.stringify(totals), m.user_id]);
    });
    // Kassa yopildi — shifokorlarga kunlik hisobot (fonda; xato yopishni to'xtatmaydi).
    void sendDailyReports(m.org_id, b.branch_id, b.date).catch((e) => req.log.error(e, 'kunlik hisobot'));
    return r;
  });

  // Qayta ochish — faqat rahbar.
  app.delete<{ Params: { id: string } }>('/api/cash/close/:id', async (req) => {
    const m = requireMember(req);
    if (m.role !== 'owner') throw forbidden('Kassani faqat rahbar qayta ochadi');
    return tx(m.user_id, async (c) => {
      const r = await one<any>(c, 'delete from cash_closings where id = $1 and org_id = $2 returning close_date', [req.params.id, m.org_id]);
      if (!r) throw notFound();
      await c.query(`insert into audit_log (org_id, entity, entity_id, action) values ($1, 'cash_closing', $2, 'reopen')`, [m.org_id, req.params.id]);
      return { ok: true };
    });
  });

  // Qo'ng'iroqcha: kassasi yopilmagan o'tgan kunlar (pul harakati bo'lgan), cash_close_start dan bugungacha (bugun emas).
  app.get<{ Querystring: Record<string, string> }>('/api/cash/unclosed', async (req) => {
    const m = requireMember(req);
    const br = z.string().uuid().parse(req.query.branch_id);
    if (!can(m, 'cashbox.edit', br)) return [];
    return tx(m.user_id, (c) => many(c, `
      select d::date::text as date, count(mm.id)::int ops
        from orgs o
        cross join generate_series(o.cash_close_start, (now() at time zone 'Asia/Tashkent')::date - 1, interval '1 day') d
        join money_moves mm on mm.branch_id = $2 and mm.moved_at >= d::date::timestamp at time zone 'Asia/Tashkent'
                            and mm.moved_at < (d::date + 1)::timestamp at time zone 'Asia/Tashkent'
       where o.id = $1 and not exists (select 1 from cash_closings k where k.branch_id = $2 and k.close_date = d::date)
       group by d order by d`, [m.org_id, br]));
  });
}
