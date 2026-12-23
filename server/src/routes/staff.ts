import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
import { pool, tx, one, many } from '../db.js';
import { devicesOf, deviceName, revokeDevice } from '../sessions.js';
import { rememberPassword, unseal } from '../pwview.js';
import { requireMember, hashPassword, parseLogin, setLogin } from '../auth.js';
import { can, PERMS, ROLES, type Perm } from '../perms.js';
import { bad, forbidden, notFound } from '../errors.js';

const permsSchema = z.record(z.string(), z.boolean()).refine((o) => Object.keys(o).every((k) => PERMS.includes(k as Perm)), 'Noma’lum ruxsat');
const roleSchema = z.enum(ROLES as [string, ...string[]]).refine((r) => r !== 'owner', 'Egasini bu yerda qo‘shib bo‘lmaydi');

const Create = z.object({
  full_name: z.string().trim().min(2),
  email: z.string().trim().email().optional().or(z.literal('')),
  phone: z.string().trim().optional().or(z.literal('')),
  password: z.string().min(8, 'Parol kamida 8 belgi'),
  role: roleSchema,
  color: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
  all_branches: z.boolean().default(false),
  branch_ids: z.array(z.string().uuid()).default([]),
  permissions: permsSchema.default({}),
});

const Update = z.object({
  full_name: z.string().trim().min(2).optional(),
  role: roleSchema.optional(),
  color: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
  is_active: z.boolean().optional(),
  all_branches: z.boolean().optional(),
  branch_ids: z.array(z.string().uuid()).optional(),
  permissions: permsSchema.optional(),
});

export async function staffRoutes(app: FastifyInstance) {
  // Akkauntlar holati (faqat egasi): login, Telegram, oxirgi faollik va qurilma. Parol bu yerda qaytarilmaydi.
  app.get('/api/staff', async (req) => {
    const m = requireMember(req);
    if (!can(m, 'staff.manage')) throw forbidden();
    const rows = await tx(m.user_id, (c) => many<any>(c, `
      select mm.id, mm.role <> 'owner' and u.password_enc is not null has_password, s.user_agent, s.model, s.ip, coalesce(s.n, 0)::int devices, u.email, u.phone, u.last_seen_at, coalesce(k.linked, u.telegram_id is not null) telegram, coalesce(k.name, u.telegram_name) telegram_name
        from members mm join users u on u.id = mm.user_id
        left join lateral (select bool_or(telegram_chat_id is not null) linked, max(telegram_name) name from counterparties
                            where org_id = mm.org_id and member_user_id = mm.user_id and not archived) k on true
        left join lateral (select user_agent, model, ip, count(*) over () n from user_sessions where user_id = u.id and revoked_at is null and token_version = u.token_version
                            and created_at > now() - interval '31 days' order by last_seen_at desc limit 1) s on true
       where mm.org_id = $1`, [m.org_id]));
    return rows.map(({ user_agent, model, ...r }) => ({ ...r, device: r.devices ? deviceName(user_agent, model) : null }));
  });

  // Klinika xodimining akkaunti (faqat egasi boshqaradi).
  const staffUser = async (req: import('fastify').FastifyRequest, id: string) => {
    const m = requireMember(req);
    if (!can(m, 'staff.manage')) throw forbidden();
    const cur = await one<any>(pool, 'select user_id, role from members where id = $1 and org_id = $2', [id, m.org_id]);
    if (!cur) throw notFound();
    return { m, cur };
  };

  app.get<{ Params: { id: string } }>('/api/staff/:id/devices', async (req) => devicesOf((await staffUser(req, req.params.id)).cur.user_id, req.sid));
  app.delete<{ Params: { id: string; sid: string } }>('/api/staff/:id/devices/:sid', async (req) => {
    const { cur } = await staffUser(req, req.params.id);
    if (!(await revokeDevice(cur.user_id, req.params.sid))) throw notFound('Qurilma topilmadi');
    return { ok: true };
  });

  // Xodim parolini ko'rish: egasi o'z parolini kiritadi, shu qurilmada 15 daqiqa qayta so'ralmaydi. Har ko'rish jurnalga yoziladi.
  app.post<{ Params: { id: string } }>('/api/staff/:id/password/show', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const { m, cur } = await staffUser(req, req.params.id);
    if (cur.role === 'owner') throw bad('Egasining paroli saqlanmaydi');
    const b = z.object({ current: z.string().optional() }).parse(req.body ?? {});
    if (b.current) {
      const me = await one<any>(pool, 'select password_hash from users where id = $1', [m.user_id]);
      if (!me || !(await bcrypt.compare(b.current, me.password_hash))) throw bad('Parolingiz noto‘g‘ri');
      await pool.query(`update user_sessions set unlocked_until = now() + interval '15 minutes' where id = $1`, [req.sid]);
    } else if (!(await one(pool, 'select 1 from user_sessions where id = $1 and unlocked_until > now()', [req.sid]))) return { locked: true, password: null };
    const u = await one<any>(pool, 'select password_enc, password_hash from users where id = $1', [cur.user_id]);
    const pw = unseal(cur.user_id, u.password_enc);
    // Nusxa eskirgan bo'lsa (parol terminaldan tiklangan) noto'g'ri parol ko'rsatilmaydi.
    const valid = pw !== null && await bcrypt.compare(pw, u.password_hash);
    if (valid) await tx(m.user_id, (c) => c.query(`insert into audit_log (org_id, entity, entity_id, action) values ($1, 'password', $2, 'view')`, [m.org_id, cur.user_id]));
    return { locked: false, password: valid ? pw : null };
  });

  // Xodim loginini almashtirish (faqat egasi). Egasi o'zinikini profilida, joriy parol bilan o'zgartiradi.
  app.post<{ Params: { id: string } }>('/api/staff/:id/login', async (req) => {
    const m = requireMember(req);
    if (!can(m, 'staff.manage')) throw forbidden();
    const b = z.object({ login: z.string().trim().min(3) }).parse(req.body);
    return tx(m.user_id, async (c) => {
      const cur = await one<any>(c, 'select user_id, role from members where id = $1 and org_id = $2', [req.params.id, m.org_id]);
      if (!cur) throw notFound();
      if (cur.role === 'owner') throw bad('Egasining logini «Mening profilim»da o‘zgartiriladi');
      await setLogin(c, cur.user_id, b.login);
      return { ok: true };
    });
  });

  app.post('/api/staff', async (req) => {
    const m = requireMember(req);
    if (!can(m, 'staff.manage')) throw forbidden();
    const b = Create.parse(req.body);
    if (!b.email && !b.phone) throw bad('Email yoki telefon kiriting');
    return tx(m.user_id, async (c) => {
      const { email, phone } = parseLogin(b.email || b.phone || '');
      // Foydalanuvchi boshqa klinikada bo'lsa — mavjud akkauntga biriktiramiz.
      let u = await one<any>(c, 'select id from users where ($1::text is not null and lower(email) = $1) or ($2::text is not null and phone = $2)', [email, phone]);
      if (!u) {
        u = await one<any>(c, 'insert into users (email, phone, password_hash, full_name) values ($1, $2, $3, $4) returning id',
          [email, phone, await hashPassword(b.password), b.full_name]);
        await rememberPassword(c, u.id, b.password);
      }
      const exists = await one(c, 'select 1 from members where org_id = $1 and user_id = $2', [m.org_id, u.id]);
      if (exists) throw bad('Bu xodim allaqachon qo‘shilgan');
      const mem = await one<any>(c, `insert into members (org_id, user_id, role, full_name, color, all_branches, permissions)
                                     values ($1, $2, $3, $4, coalesce($5, '#0ea5e9'), $6, $7) returning *`,
        [m.org_id, u.id, b.role, b.full_name, b.color ?? null, b.all_branches, JSON.stringify(b.permissions)]);
      await setBranches(c, m.org_id, mem.id, b.branch_ids);
      return mem;
    });
  });

  app.patch<{ Params: { id: string } }>('/api/staff/:id', async (req) => {
    const m = requireMember(req);
    if (!can(m, 'staff.manage')) throw forbidden();
    const b = Update.parse(req.body);
    return tx(m.user_id, async (c) => {
      const cur = await one<any>(c, 'select * from members where id = $1 and org_id = $2', [req.params.id, m.org_id]);
      if (!cur) throw notFound();
      if (cur.role === 'owner') throw bad('Egasining huquqlarini o‘zgartirib bo‘lmaydi');
      await c.query(`update members set full_name = coalesce($2, full_name), role = coalesce($3, role), color = coalesce($4, color),
                       is_active = coalesce($5, is_active), all_branches = coalesce($6, all_branches),
                       permissions = coalesce($7, permissions) where id = $1`,
        [cur.id, b.full_name ?? null, b.role ?? null, b.color ?? null, b.is_active ?? null, b.all_branches ?? null,
          b.permissions ? JSON.stringify(b.permissions) : null]);
      if (b.branch_ids) await setBranches(c, m.org_id, cur.id, b.branch_ids);
      return one(c, 'select * from members where id = $1', [cur.id]);
    });
  });

  // Xodim parolini tiklash (faqat egasi).
  app.post<{ Params: { id: string }; Body: { password: string } }>('/api/staff/:id/password', async (req) => {
    const m = requireMember(req);
    if (!can(m, 'staff.manage')) throw forbidden();
    const pw = z.string().min(8, 'Parol kamida 8 belgi').parse(req.body?.password);
    return tx(m.user_id, async (c) => {
      const cur = await one<any>(c, 'select user_id, role from members where id = $1 and org_id = $2', [req.params.id, m.org_id]);
      if (!cur) throw notFound();
      if (cur.role === 'owner' && cur.user_id !== m.user_id) throw forbidden();
      await c.query('update users set password_hash = $2, token_version = token_version + 1 where id = $1', [cur.user_id, await hashPassword(pw)]);
      await rememberPassword(c, cur.user_id, pw);
      return { ok: true };
    });
  });
}

async function setBranches(c: import('../db.js').Db, orgId: string, memberId: string, ids: string[]) {
  const valid = await c.query('select id from branches where org_id = $1 and id = any($2)', [orgId, ids]);
  await c.query('delete from member_branches where member_id = $1 and not (branch_id = any($2))', [memberId, valid.rows.map((r) => r.id)]);
  for (const r of valid.rows) {
    await c.query('insert into member_branches (member_id, branch_id) values ($1, $2) on conflict do nothing', [memberId, r.id]);
  }
}
