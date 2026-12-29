// «Olish kerak» ro'yxati: filialdagi har bir xodim yozadi va «olindi» deb belgilaydi; o'chirish — yozgan odam yoki omborga mas'ul.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { pool, one, many } from '../db.js';
import { requireMember } from '../auth.js';
import { can, type MemberCtx } from '../perms.js';
import { forbidden, notFound } from '../errors.js';

const Id = z.string().uuid();
const COLS = 'id, branch_id, name, qty, created_by, created_at, bought_at, bought_by';

export async function shoppingRoutes(app: FastifyInstance) {
  const inBranch = (m: MemberCtx, id: string) => { if (!m.branch_ids.includes(id)) throw forbidden(); };
  const item = async (m: MemberCtx, id: string) => {
    const r = await one<any>(pool, 'select id, branch_id, created_by from shopping_items where id = $1 and org_id = $2', [Id.parse(id), m.org_id]);
    if (!r) throw notFound('Yozuv topilmadi');
    inBranch(m, r.branch_id);
    return r;
  };

  // Olinmaganlar hammasi, olinganlar — oxirgi 7 kun.
  app.get<{ Querystring: { branch_id: string } }>('/api/shopping', async (req) => {
    const m = requireMember(req);
    const b = Id.parse(req.query.branch_id);
    inBranch(m, b);
    return many(pool, `select ${COLS} from shopping_items where org_id = $1 and branch_id = $2 and (bought_at is null or bought_at > now() - interval '7 days')
                        order by bought_at desc nulls first, created_at desc limit 500`, [m.org_id, b]);
  });

  app.post('/api/shopping', async (req) => {
    const m = requireMember(req);
    const b = z.object({ branch_id: Id, name: z.string().trim().min(1, 'Nima kerakligini yozing').max(200), qty: z.string().trim().max(50).nullish() }).parse(req.body);
    inBranch(m, b.branch_id);
    return one(pool, `insert into shopping_items (org_id, branch_id, name, qty, created_by) values ($1, $2, $3, $4, $5) returning ${COLS}`,
      [m.org_id, b.branch_id, b.name, b.qty || null, m.user_id]);
  });

  app.patch<{ Params: { id: string } }>('/api/shopping/:id', async (req) => {
    const m = requireMember(req);
    const { bought } = z.object({ bought: z.boolean() }).parse(req.body);
    const r = await item(m, req.params.id);
    return one(pool, `update shopping_items set bought_at = case when $2 then coalesce(bought_at, now()) end, bought_by = case when $2 then coalesce(bought_by, $3) end
                       where id = $1 returning ${COLS}`, [r.id, bought, m.user_id]);
  });

  app.delete<{ Params: { id: string } }>('/api/shopping/:id', async (req) => {
    const m = requireMember(req);
    const r = await item(m, req.params.id);
    if (r.created_by !== m.user_id && !can(m, 'warehouse.edit', r.branch_id)) throw forbidden();
    await pool.query('delete from shopping_items where id = $1', [r.id]);
    return { ok: true };
  });
}
