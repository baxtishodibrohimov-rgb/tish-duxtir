// Sozlamalar → Klinika → Rasmlar arxivi: kanalni ulash, holat, saqlash muddati, hozir yuborish.
import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { pool, one } from '../db.js';
import { requireMember } from '../auth.js';
import { can } from '../perms.js';
import { bad, forbidden } from '../errors.js';
import { enabled } from './telegram.js';
import { archiveOrg, cleanupOrg } from '../archive.js';

export async function archiveRoutes(app: FastifyInstance) {
  const guard = (req: any) => { const m = requireMember(req); if (!can(m, 'settings.edit')) throw forbidden(); return m; };

  app.get('/api/archive/status', async (req) => {
    const m = guard(req);
    const o = await one<any>(pool, `select telegram_archive_chat_id chat, scan_chat_id scan_chat, archive_link_code code, archive_keep_days keep, archive_last_run::text last_run from orgs where id = $1`, [m.org_id]);
    const s = await one<any>(pool, `select
        count(*) filter (where archived_at is null and local_deleted_at is null)::int pending,
        coalesce(sum(size_bytes) filter (where archived_at is null and local_deleted_at is null), 0)::bigint pending_bytes,
        count(*) filter (where archived_at is not null)::int archived,
        count(*) filter (where local_deleted_at is not null)::int deleted,
        coalesce(sum(size_bytes) filter (where local_deleted_at is not null), 0)::bigint freed_bytes,
        coalesce(sum(size_bytes) filter (where local_deleted_at is null), 0)::bigint local_bytes,
        count(*) filter (where archive_error is not null and archived_at is null)::int errors
      from record_files where org_id = $1`, [m.org_id]);
    return { bot: enabled(), linked: !!o?.chat, via_scan: !o?.chat && !!o?.scan_chat, code: o?.code ?? null, keep_days: o?.keep ?? 7, last_run: o?.last_run ?? null, ...s };
  });

  // Ulash kodi: kanalga "/arxiv <kod>" yoziladi.
  app.post('/api/archive/link', async (req) => {
    const m = guard(req);
    if (!enabled()) throw bad('Telegram bot sozlanmagan');
    const code = randomBytes(6).toString('hex');
    await pool.query('update orgs set archive_link_code = $2 where id = $1', [m.org_id, code]);
    return { code };
  });

  app.delete('/api/archive/link', async (req) => {
    const m = guard(req);
    await pool.query('update orgs set telegram_archive_chat_id = null, archive_link_code = null where id = $1', [m.org_id]);
    return { ok: true };
  });

  app.patch('/api/archive/settings', async (req) => {
    const m = guard(req);
    const b = z.object({ keep_days: z.number().int().min(0).max(365) }).parse(req.body);
    await pool.query('update orgs set archive_keep_days = $2 where id = $1', [m.org_id, b.keep_days]);
    return { ok: true };
  });

  // Hozir yuborish (bugungi fayllar ham) va muddati o'tganlarni tozalash.
  app.post('/api/archive/run', async (req) => {
    const m = guard(req);
    try {
      const a = await archiveOrg(m.org_id, true);
      const c = await cleanupOrg(m.org_id);
      return { ...a, ...c };
    } catch (e) { throw bad((e as Error).message); }
  });
}
