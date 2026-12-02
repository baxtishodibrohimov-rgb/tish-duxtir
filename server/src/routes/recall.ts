// Sozlamalar → Bemor chaqirish: biznes akkauntni bog'lash, xabar oladigan xodimlar, ro'yxatni ko'rish va sinov.
import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { pool, one, many } from '../db.js';
import { requireMember } from '../auth.js';
import { can } from '../perms.js';
import { bad, forbidden } from '../errors.js';
import { enabled } from './telegram.js';
import { buildRecall, recallRows, sendRecall, tashkentNow, FOOTER } from '../recall.js';

export async function recallRoutes(app: FastifyInstance) {
  const guard = (req: any) => { const m = requireMember(req); if (!can(m, 'settings.edit')) throw forbidden(); return m; };

  app.get('/api/recall/status', async (req) => {
    const m = guard(req);
    const o = await one<any>(pool, 'select tg_owner_user_id owner, tg_biz_code code from orgs where id = $1', [m.org_id]);
    const conn = o?.owner ? await one<any>(pool, 'select id, enabled, can_reply, updated_at from tg_business_connections where owner_user_id = $1 order by updated_at desc limit 1', [o.owner]) : null;
    const chats = await many(pool, `select c.chat_id::text chat_id, c.name, c.username, c.last_in_at, c.recall, c.last_error, c.last_sent_at, b.chat_id is not null as bot
                                      from tg_chats c left join tg_bot_users b on b.chat_id = c.chat_id where c.org_id = $1 order by c.recall desc, c.last_in_at desc nulls last`, [m.org_id]);
    const t = await tashkentNow();
    const { rows, tomorrow } = await recallRows(m.org_id, t.d);
    // Diagnostika: bot biznes akkauntdan umuman xabar olganmi (egasi bog'lanmagan bo'lsa ham).
    const anyConn = await one<any>(pool, 'select count(*)::int n, max(updated_at) last from tg_business_connections');
    return { bot: enabled(), owner_linked: !!o?.owner, code: o?.code ?? null, connection: conn, chats, pending: rows.length, tomorrow: tomorrow.length,
      conn_seen: anyConn?.n ?? 0, owner_id: o?.owner ? String(o.owner) : null };
  });

  app.post('/api/recall/code', async (req) => {
    const m = guard(req);
    if (!enabled()) throw bad('Telegram bot sozlanmagan');
    const code = randomBytes(5).toString('hex');
    await pool.query('update orgs set tg_biz_code = $2 where id = $1', [m.org_id, code]);
    return { code };
  });

  app.patch<{ Params: { chat: string } }>('/api/recall/chats/:chat', async (req) => {
    const m = guard(req);
    const b = z.object({ recall: z.boolean() }).parse(req.body);
    await pool.query('update tg_chats set recall = $3 where org_id = $1 and chat_id = $2', [m.org_id, req.params.chat, b.recall]);
    return { ok: true };
  });

  // Ro'yxatni ko'rish (dasturda) — hozirgi holat bo'yicha xabar matnlari.
  app.get('/api/recall/preview', async (req) => {
    const m = guard(req);
    const t = await tashkentNow();
    const [daily, tomorrow] = await Promise.all([buildRecall(m.org_id, t.d, 'daily'), buildRecall(m.org_id, t.d, 'tomorrow')]);
    return { daily, tomorrow, footer: FOOTER };
  });

  // Sinov: hozirgi ro'yxatni darhol yuborish (yoki bitta xodimga sinov xabari).
  app.post('/api/recall/test', async (req) => {
    const m = guard(req);
    const t = await tashkentNow();
    const msgs = [await buildRecall(m.org_id, t.d, 'daily'), await buildRecall(m.org_id, t.d, 'tomorrow')].filter(Boolean) as string[];
    if (!msgs.length) msgs.push('✅ Sinov xabari: hozircha chaqirish kerak bo‘lgan bemor yo‘q.');
    let sent = 0, total = 0;
    for (const x of msgs) { const r = await sendRecall(m.org_id, x); sent = Math.max(sent, r.sent); total = r.total; }
    if (!total) throw bad('Xabar oladigan xodim belgilanmagan');
    return { sent, total };
  });
}
