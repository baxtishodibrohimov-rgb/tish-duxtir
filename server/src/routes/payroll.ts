// Pul taqsimoti va maosh sozlamalari:
//   kassaga tushgan pul → shifokorlar, texniklar, hamshiralar (kunlik + obed), klinika fondi (%), foyda.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tx, one, many, type Db } from '../db.js';
import { requireMember } from '../auth.js';
import { can } from '../perms.js';
import { bad, forbidden, notFound } from '../errors.js';
import { accruals, staffLines } from '../ledger.js';
import { earnedOn, ownDebt, photoDays, photoSince, waiting, waitSums } from '../photos.js';
import { notifyPayout } from './telegram.js';

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export async function payrollRoutes(app: FastifyInstance) {
  // ---------- Sozlamalar → Maosh ----------
  app.get('/api/payroll/settings', async (req) => {
    const m = requireMember(req);
    if (!can(m, 'settings.edit') && !can(m, 'cashbox.view')) throw forbidden();
    return tx(m.user_id, async (c) => {
      const org = await one<any>(c, 'select doctor_share_percent, clinic_fund_percent, nurse_lunch from orgs where id = $1', [m.org_id]);
      const staff = await many(c, `select m.id, m.user_id, m.full_name, m.role, m.color, m.daily_rate, m.lunch, m.is_active, m.photo_since::text, m.photo_hold_since::text,
                                            exists (select 1 from counterparties k where k.org_id = m.org_id and k.member_user_id = m.user_id and k.type = 'doctor' and not k.archived and k.telegram_chat_id is not null) bot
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
      rates: z.array(z.object({ member_id: z.string().uuid(), daily_rate: z.number().int().min(0), lunch: z.number().int().min(0).optional() })).max(500).optional(),
      photos: z.array(z.object({ member_id: z.string().uuid(), since: DATE.nullable(), hold: DATE.nullable() })).max(500).optional(),
    }).parse(req.body);
    return tx(m.user_id, async (c) => {
      if (b.clinic_fund_percent !== undefined) await c.query('update orgs set clinic_fund_percent = $2 where id = $1', [m.org_id, b.clinic_fund_percent]);
      if (b.nurse_lunch !== undefined) await c.query('update orgs set nurse_lunch = $2 where id = $1', [m.org_id, b.nurse_lunch]);
      for (const r of b.rates ?? []) await c.query('update members set daily_rate = $3, lunch = coalesce($4, lunch) where id = $1 and org_id = $2', [r.member_id, m.org_id, r.daily_rate, r.lunch ?? null]);
      // To'xtatish eslatmasiz bo'lmaydi: eslatma sanasi undan keyin yoki bo'sh bo'lsa — o'sha kunga tenglashadi.
      for (const r of b.photos ?? []) await c.query('update members set photo_since = least($3::date, $4::date), photo_hold_since = $4 where id = $1 and org_id = $2', [r.member_id, m.org_id, r.since, r.hold]);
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
             a.id is not null as present, a.confirmed_at is not null as confirmed, a.confirmed_at,
             case when a.confirmed_at is not null then a.daily_rate else mm.daily_rate end rate,
             case when a.confirmed_at is not null then a.lunch else mm.lunch end lunch
        from members mm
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
      const mem = await one<any>(c, 'select daily_rate, lunch from members where user_id = $1 and org_id = $2', [b.user_id, m.org_id]);
      if (!mem) throw notFound('Xodim topilmadi');
      const cur = await one<any>(c, 'select confirmed_at from staff_attendance where branch_id = $1 and user_id = $2 and work_date = $3', [b.branch_id, b.user_id, b.date]);
      if (cur?.confirmed_at) throw bad('Tasdiqlangan — o‘zgartirib bo‘lmaydi');
      if (b.present) {
        await c.query(`insert into staff_attendance (org_id, branch_id, user_id, work_date, daily_rate, lunch, created_by)
                       values ($1, $2, $3, $4, $5, $6, $7)
                       on conflict (branch_id, user_id, work_date) do nothing`, [m.org_id, b.branch_id, b.user_id, b.date, mem.daily_rate, mem.lunch, m.user_id]);
      } else {
        await c.query('delete from staff_attendance where branch_id = $1 and user_id = $2 and work_date = $3 and confirmed_at is null', [b.branch_id, b.user_id, b.date]);
      }
      return { ok: true };
    });
  });

  // "Tasdiqlash": belgilangan hamshiralarga kunlik + obed — kassadan darhol xarajat (pul berildi).
  //   Pul hamshiraning kontragentiga yoziladi (bo'lmasa — avtomatik yaratiladi), "Naqd pul" kassasidan.
  app.post('/api/attendance/confirm', async (req) => {
    const m = requireMember(req);
    const b = z.object({ branch_id: z.string().uuid(), date: DATE, cashbox_id: z.string().uuid().optional() }).parse(req.body);
    if (!can(m, 'cashbox.edit', b.branch_id)) throw forbidden();
    const moves: string[] = [];
    const res = await tx(m.user_id, async (c) => {
      // Summa — tasdiqlash paytidagi kunlik va obed (belgi qo'yilgandan keyin o'zgargan bo'lsa ham).
      const rows = await many<any>(c, `select a.id, a.user_id, mm.daily_rate, mm.lunch, mm.full_name from staff_attendance a
                                          join members mm on mm.user_id = a.user_id and mm.org_id = a.org_id
                                         where a.org_id = $1 and a.branch_id = $2 and a.work_date = $3 and a.confirmed_at is null`, [m.org_id, b.branch_id, b.date]);
      if (!rows.length) throw bad('Tasdiqlanadigan belgi yo‘q');
      const box = b.cashbox_id
        ? await one<any>(c, 'select id from cashboxes where id = $1 and branch_id = $2', [b.cashbox_id, b.branch_id])
        : await one<any>(c, `select id from cashboxes where branch_id = $1 and not archived order by (method = 'cash') desc, position limit 1`, [b.branch_id]);
      if (!box) throw bad('Kassa topilmadi');
      let cat = await one<any>(c, `select id from expense_categories where org_id = $1 and lower(name) = 'hamshiralar'`, [m.org_id]);
      if (!cat) cat = await one<any>(c, `insert into expense_categories (org_id, name) values ($1, 'Hamshiralar') returning id`, [m.org_id]);
      const today = (await one<any>(c, `select ((now() at time zone 'Asia/Tashkent')::date)::text d`))!.d;
      const at = b.date === today ? new Date().toISOString() : `${b.date}T12:00:00+05:00`;
      let total = 0;
      for (const r of rows) {
        let cp = await one<any>(c, `select id from counterparties where org_id = $1 and member_user_id = $2`, [m.org_id, r.user_id]);
        if (!cp) cp = await one<any>(c, `insert into counterparties (org_id, type, name, member_user_id) values ($1, 'assistant', $2, $3) returning id`, [m.org_id, r.full_name, r.user_id]);
        const amount = Number(r.daily_rate) + Number(r.lunch);
        let moveId: string | null = null;
        if (amount > 0) {
          const mv = await one<any>(c, `insert into money_moves (org_id, kind, cashbox_id, amount, counterparty_id, category_id, note, moved_at, created_by)
                                        values ($1, 'expense', $2, $3, $4, $5, $6, $7, $8) returning id`,
            [m.org_id, box.id, amount, cp.id, cat.id, `Kunlik ${Number(r.daily_rate).toLocaleString('ru-RU')} + obed ${Number(r.lunch).toLocaleString('ru-RU')} · ${b.date.split('-').reverse().join('.')}`, at, m.user_id]);
          moveId = mv.id; total += amount; moves.push(mv.id);
        }
        await c.query('update staff_attendance set confirmed_at = now(), confirmed_by = $2, move_id = $3, daily_rate = $4, lunch = $5 where id = $1', [r.id, m.user_id, moveId, r.daily_rate, r.lunch]);
      }
      return { count: rows.length, total };
    });
    for (const id of moves) void notifyPayout(id);   // Telegram ulangan bo'lsa — hamshiraga xabar
    return res;
  });

  // Tasdiqni bekor qilish (faqat rahbar): xarajat ham o'chadi.
  app.post('/api/attendance/unconfirm', async (req) => {
    const m = requireMember(req);
    const b = z.object({ branch_id: z.string().uuid(), user_id: z.string().uuid(), date: DATE }).parse(req.body);
    if (m.role !== 'owner') throw forbidden('Faqat rahbar bekor qila oladi');
    return tx(m.user_id, async (c) => {
      const a = await one<any>(c, 'select id, move_id from staff_attendance where branch_id = $1 and user_id = $2 and work_date = $3 and org_id = $4', [b.branch_id, b.user_id, b.date, m.org_id]);
      if (!a) throw notFound();
      if (a.move_id) await c.query('delete from money_moves where id = $1', [a.move_id]);
      await c.query('update staff_attendance set confirmed_at = null, confirmed_by = null, move_id = null where id = $1', [a.id]);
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
                        from staff_attendance a where a.org_id = $1 and a.branch_id = $2 and a.work_date between $3 and $4 and a.confirmed_at is not null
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
  app.get<{ Querystring: Record<string, string> }>('/api/staff-ledger', async (req) => {
    const m = requireMember(req);
    const q = z.object({ branch_id: z.string().uuid(), kind: KIND }).parse(req.query);
    if (!can(m, 'cashbox.view', q.branch_id)) throw forbidden();
    return tx(m.user_id, (c) => ledgerSummary(c, m.org_id, q.branch_id, q.kind));
  });

  app.get<{ Params: { id: string }; Querystring: Record<string, string> }>('/api/staff-ledger/:id', async (req) => {
    const m = requireMember(req);
    const q = z.object({ branch_id: z.string().uuid(), from: DATE, to: DATE }).parse(req.query);
    if (!can(m, 'cashbox.view', q.branch_id)) throw forbidden();
    return tx(m.user_id, (c) => ledgerDetail(c, m.org_id, q.branch_id, req.params.id, q.from, q.to));
  });

  // «Mening hisobim»: xodim faqat o'zining hisoblangan va berilgan pulini ko'radi (kassa huquqi kerak emas).
  app.get<{ Querystring: Record<string, string> }>('/api/my-ledger', async (req) => {
    const m = requireMember(req);
    const q = z.object({ branch_id: z.string().uuid(), from: DATE, to: DATE }).parse(req.query);
    if (!m.branch_ids.includes(q.branch_id)) throw forbidden();
    return tx(m.user_id, async (c) => {
      const k = await one<any>(c, `select id, type from counterparties where org_id = $1 and member_user_id = $2 and type in ('doctor', 'assistant') and not archived
                                    order by (type = $3) desc, created_at limit 1`, [m.org_id, m.user_id, m.role]);
      if (!k) return { detail: null, sum: null };
      const all = await ledgerSummary(c, m.org_id, q.branch_id, k.type, true);
      return { detail: await ledgerDetail(c, m.org_id, q.branch_id, k.id, q.from, q.to, true), sum: all.rows.find((r) => r.id === k.id) ?? null };
    });
  });

  // ---------- Rasm va oylik ----------
  // Rasm kutayotgan bemorlar: shifokor o'zinikini, kassani ko'radiganlar — hammanikini.
  app.get<{ Querystring: Record<string, string> }>('/api/photo-status', async (req) => {
    const m = requireMember(req);
    const { user_id: uid } = z.object({ user_id: z.string().uuid().default(m.user_id) }).parse(req.query);
    if (uid !== m.user_id && !can(m, 'cashbox.view')) throw forbidden();
    return tx(m.user_id, async (c) => {
      const s = await photoSince(c, m.org_id, uid);
      if (!s?.since || s.since > s.today) return { on: false, hold: false, today: s?.today ?? null, missing: [], seen: 0, done: 0, earned: 0 };
      const days = await photoDays(c, m.org_id, uid, s.since, s.today);
      const td = days.filter((d) => d.day === s.today);
      return { on: true, hold: !!s.hold && s.hold <= s.today, today: s.today, missing: days.filter((d) => !d.ok),
        seen: td.length, done: td.filter((d) => d.ok).length, earned: await earnedOn(c, m.org_id, uid, s.today) };
    });
  });

  // «Rasmsiz hisoblash» (faqat rahbar): shu bemor-kun uchun rasm talab qilinmaydi. on=false — bekor qilish.
  app.post('/api/photo-waivers', async (req) => {
    const m = requireMember(req);
    if (m.role !== 'owner') throw forbidden('Faqat rahbar rasmsiz hisoblay oladi');
    const b = z.object({ patient_id: z.string().uuid(), user_id: z.string().uuid(), day: DATE, on: z.boolean().default(true) }).parse(req.body);
    return tx(m.user_id, async (c) => {
      if (!(await one(c, 'select 1 from patients p join members x on x.org_id = p.org_id and x.user_id = $2 where p.id = $1 and p.org_id = $3', [b.patient_id, b.user_id, m.org_id]))) throw notFound();
      if (b.on) await c.query('insert into photo_waivers (org_id, patient_id, doctor_id, day, created_by) values ($1, $2, $3, $4, $5) on conflict do nothing', [m.org_id, b.patient_id, b.user_id, b.day, m.user_id]);
      else await c.query('delete from photo_waivers where org_id = $1 and patient_id = $2 and doctor_id = $3 and day = $4', [m.org_id, b.patient_id, b.user_id, b.day]);
      return { ok: true };
    });
  });
}

/** Shifokorlar yoki hamshiralar bo'yicha jami: eski qoldiq, hisoblangan, berilgan, qarz.
 *  own — xodimning o'ziga: rasm kutayotgan hamma ulush ayiriladi; kassada — faqat to'xtatilgani (held). */
async function ledgerSummary(c: Db, org_id: string, branch: string, kind: 'doctor' | 'assistant', own = false) {
  const org = await one<any>(c, `select payroll_start::text start, ((now() at time zone 'Asia/Tashkent')::date)::text today from orgs where id = $1`, [org_id]);
  const acc = await accruals(c, org_id, branch, kind, org.start, org.today);
  const rows = await many<any>(c, `
    select k.id, k.name, k.archived, k.member_user_id, (select full_name from members where user_id = k.member_user_id and org_id = k.org_id) member_name,
           coalesce((select sum(amount) from counterparty_invoices i where i.counterparty_id = k.id and i.branch_id = $2 and i.inv_date < $3::date), 0)::bigint inv_old,
           coalesce((select sum(amount) from counterparty_invoices i where i.counterparty_id = k.id and i.branch_id = $2 and i.inv_date >= $3::date), 0)::bigint inv_new,
           coalesce((select sum(amount) from money_moves mm where mm.counterparty_id = k.id and mm.kind = 'expense' and mm.branch_id = $2 and mm.moved_at < $3::date), 0)::bigint paid_old,
           coalesce((select sum(amount) from money_moves mm where mm.counterparty_id = k.id and mm.kind = 'expense' and mm.branch_id = $2 and mm.moved_at >= $3::date), 0)::bigint paid_new
      from counterparties k where k.org_id = $1 and k.type = $4 order by k.archived, k.name`, [org_id, branch, org.start, kind]);
  const waits = kind === 'doctor' ? waitSums(await waiting(c, org_id, branch)) : new Map<string, { held: number; soft: number }>();
  const linked = new Set(rows.map((r) => r.member_user_id).filter(Boolean));
  const out = rows.map((r) => {
    const old = Number(r.inv_old) - Number(r.paid_old);
    const w = waits.get(r.member_user_id) ?? { held: 0, soft: 0 };
    const full = (r.member_user_id ? acc.get(r.member_user_id) ?? 0 : 0) + Number(r.inv_new) - w.held;
    const accrued = full - (own ? w.soft : 0);
    const paid = Number(r.paid_new);
    return { id: r.id, name: r.name, archived: r.archived, member_user_id: r.member_user_id, member_name: r.member_name, old_balance: old, accrued, paid, debt: own ? ownDebt(old + full - paid, w.soft) : old + full - paid, wait: w.held + w.soft, held: w.held,
      done_all: Number(r.inv_old) + accrued, paid_all: Number(r.paid_old) + paid };
  });
  // Hisob-kitobi bor, lekin kontragentga bog'lanmagan xodimlar — "kontragent yaratish" taklifi uchun.
  const free = [...acc.entries()].filter(([uid, v]) => !linked.has(uid) && v !== 0);
  const names = free.length ? await many<any>(c, 'select user_id, full_name from members where org_id = $1 and user_id = any($2)', [org_id, free.map(([u]) => u)]) : [];
  return { start: org.start, rows: out, unlinked: free.map(([uid, v]) => ({ user_id: uid, name: names.find((x) => x.user_id === uid)?.full_name ?? '—', accrued: v })) };
}

/** Bitta xodimning davr ichidagi hisobi: ishlar, berilgan pul, qo'lda kiritilgan hisoblar. */
async function ledgerDetail(c: Db, org_id: string, branch: string, id: string, fromQ: string, to: string, own = false) {
  const k = await one<any>(c, `select id, name, type, member_user_id, phone, (select full_name from members where user_id = k.member_user_id and org_id = k.org_id) member_name
                                 from counterparties k where id = $1 and org_id = $2 and type in ('doctor', 'assistant')`, [id, org_id]);
  if (!k) throw notFound('Kontragent topilmadi');
  const org = await one<any>(c, 'select payroll_start::text start from orgs where id = $1', [org_id]);
  const from = fromQ > org.start ? fromQ : org.start;
  const lines = await staffLines(c, org_id, branch, k, from, to, own);
  const [payments, invoices] = await Promise.all([
    many(c, `select mm.id, mm.moved_at, mm.amount, mm.note, cb.name box from money_moves mm join cashboxes cb on cb.id = mm.cashbox_id
              where mm.counterparty_id = $1 and mm.kind = 'expense' and mm.branch_id = $2 and mm.moved_at >= $3::date and mm.moved_at < $4::date + 1
              order by mm.moved_at`, [k.id, branch, fromQ, to]),
    many(c, `select id, inv_date, description, amount from counterparty_invoices where counterparty_id = $1 and branch_id = $2 and inv_date between $3 and $4
              order by inv_date`, [k.id, branch, fromQ, to]),
  ]);
  return { ...k, start: org.start, lines, payments, invoices };
}
