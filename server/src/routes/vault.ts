// Katta fayllar arxivi — agent endpointlari (bo'lakli, uzilsa davom etadigan yuklash) va Sozlamalar.
//   POST /api/agent/archive/init → PUT /api/agent/archive/:id?offset=N (bo'laklar) → POST .../complete → GET .../:id (holat)
//   POST /api/agent/archive/note — bo'lim sarlavhasi (faqat matn), xuddi shu navbatda.
import type { FastifyInstance, FastifyReply } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { pool, one, many } from '../db.js';
import { requireMember } from '../auth.js';
import { can } from '../perms.js';
import { forbidden, notFound } from '../errors.js';
import { enabled as tgEnabled } from './telegram.js';
import { TG_UPLOAD_MAX } from '../archive.js';
import { requireAgent } from './capture.js';
import { VAULT_CHUNK, VAULT_CHUNK_MAX, VAULT_DISK_RESERVE, VAULT_TEMP_MAX, diskFree, processVault, vaultAbs, vaultUsed } from '../vault.js';

const err = (reply: FastifyReply, status: number, code: string, error: string, extra: Record<string, unknown> = {}) =>
  reply.code(status).send({ error, code, ...extra });
const writing = new Set<string>();

export async function vaultRoutes(app: FastifyInstance) {
  // Bo'lak — xom baytlar (application/octet-stream), oqim sifatida diskka yoziladi.
  app.addContentTypeParser('application/octet-stream', (_req, payload, done) => done(null, payload));

  const ready = async (orgId: string) => tgEnabled() && !!(await one<any>(pool, 'select 1 from orgs where id = $1 and vault_chat_id is not null', [orgId]));

  app.post('/api/agent/archive/init', async (req, reply) => {
    const a = await requireAgent(req);
    const b = z.object({
      sha256: z.string().regex(/^[0-9a-fA-F]{64}$/),
      size: z.number().int().positive(),
      name: z.string().trim().min(1).max(255),
      kind: z.enum(['video', 'file']),
      collection: z.string().trim().max(200).optional().nullable(),
      section: z.string().trim().max(300).optional().nullable(),
      index: z.number().int().optional().nullable(),
      total: z.number().int().optional().nullable(),
      caption: z.string().max(4000).optional().nullable(),
    }).parse(req.body);
    const hash = b.sha256.toLowerCase();
    if (!(await ready(a.org_id))) return err(reply, 400, 'not_configured', 'Arxiv kanali sozlanmagan (Sozlamalar → Rasm agenti → Katta fayllar arxivi)');
    if (b.size > TG_UPLOAD_MAX) return err(reply, 400, 'too_large', `Fayl ${Math.round(TG_UPLOAD_MAX / 1024 / 1024)} MB dan katta — bo'laklarga bo'lib yuboring`, { max_bytes: TG_UPLOAD_MAX });

    const prev = await one<any>(pool, `select * from vault_items where org_id = $1 and sha256 = $2 and kind <> 'note' and status <> 'expired'
                                        order by created_at desc limit 1`, [a.org_id, hash]);
    if (prev?.status === 'posted' || prev?.status === 'queued') return { done: true, duplicate: true, upload_id: prev.id, status: prev.status };
    if (prev?.status === 'failed' && prev.path && fs.existsSync(vaultAbs(prev.path))) {
      await pool.query(`update vault_items set status = 'queued', attempts = 0, error = null, next_try_at = null, updated_at = now() where id = $1`, [prev.id]);
      void processVault(req.log);
      return { done: true, duplicate: true, upload_id: prev.id, status: 'queued' };
    }
    if (prev?.status === 'uploading' && prev.size_bytes === b.size) {
      await pool.query(`update vault_items set caption = $2, collection = $3, section = $4, idx = $5, total = $6, name = $7, updated_at = now() where id = $1`,
        [prev.id, b.caption ?? null, b.collection ?? null, b.section ?? null, b.index ?? null, b.total ?? null, b.name]);
      return { upload_id: prev.id, chunk_size: VAULT_CHUNK, received: Number(prev.received) };
    }
    // Joy: arxiv uchun ajratilgan chegara va diskdagi bo'sh joy.
    const used = await vaultUsed();
    if (used + b.size > VAULT_TEMP_MAX || diskFree() - b.size < VAULT_DISK_RESERVE) {
      return err(reply, 507, 'no_space', 'Serverda vaqtincha joy yo‘q — oldingi fayllar kanalga joylanguncha kuting', { retry_after: 300 });
    }
    const id = crypto.randomUUID();
    const rel = path.join(a.org_id, 'vault', `${id}.part`);
    fs.mkdirSync(path.dirname(vaultAbs(rel)), { recursive: true });
    fs.closeSync(fs.openSync(vaultAbs(rel), 'w'));
    await pool.query(`insert into vault_items (id, org_id, agent_id, kind, sha256, size_bytes, name, collection, section, idx, total, caption, path)
                      values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [id, a.org_id, a.id, b.kind, hash, b.size, b.name, b.collection ?? null, b.section ?? null, b.index ?? null, b.total ?? null, b.caption ?? null, rel]);
    return { upload_id: id, chunk_size: VAULT_CHUNK, received: 0 };
  });

  const load = async (orgId: string, id: string) => (z.string().uuid().safeParse(id).success
    ? one<any>(pool, `select * from vault_items where id = $1 and org_id = $2 and kind <> 'note'`, [id, orgId]) : null);

  app.put<{ Params: { id: string }; Querystring: { offset?: string } }>('/api/agent/archive/:id', { bodyLimit: VAULT_CHUNK_MAX }, async (req, reply) => {
    const a = await requireAgent(req);
    const body = req.body as NodeJS.ReadableStream | undefined;
    const drain = () => { (body as any)?.resume?.(); };
    const it = await load(a.org_id, req.params.id);
    if (!it || it.status === 'expired') { drain(); return err(reply, 409, 'expired', 'Yuklash topilmadi yoki eskirgan — init qaytadan'); }
    if (it.status !== 'uploading') { drain(); return err(reply, 409, 'not_uploading', 'Fayl allaqachon to‘liq qabul qilingan', { status: it.status, received: Number(it.received) }); }
    const offset = Number(req.query.offset);
    if (!Number.isSafeInteger(offset) || offset !== Number(it.received)) { drain(); return err(reply, 409, 'offset_mismatch', 'offset serverdagi holatga mos emas', { received: Number(it.received) }); }
    if (!body || typeof (body as any).pipe !== 'function') return err(reply, 400, 'bad_body', 'Content-Type: application/octet-stream bilan bo‘lak yuboring');
    if (writing.has(it.id)) { drain(); return err(reply, 409, 'busy', 'Shu fayl uchun boshqa bo‘lak yozilyapti', { received: Number(it.received) }); }
    writing.add(it.id);
    try {
      let n = 0;
      const max = Math.min(VAULT_CHUNK_MAX, Number(it.size_bytes) - offset);
      const count = new Transform({ transform(chunk, _e, cb) { n += chunk.length; if (n > max) cb(Object.assign(new Error('Bo‘lak juda katta'), { statusCode: 413 })); else cb(null, chunk); } });
      await pipeline(body as any, count, fs.createWriteStream(vaultAbs(it.path), { flags: 'r+', start: offset }));
      if (n === 0) return err(reply, 400, 'empty_chunk', 'Bo‘sh bo‘lak');
      const r = await one<any>(pool, `update vault_items set received = $2, updated_at = now() where id = $1 and received = $3 returning received`, [it.id, offset + n, offset]);
      if (!r) return err(reply, 409, 'offset_mismatch', 'offset o‘zgarib ketdi', { received: Number((await load(a.org_id, it.id))?.received ?? 0) });
      return { received: Number(r.received) };
    } catch (e: any) {
      if (e?.statusCode === 413) return err(reply, 413, 'chunk_too_large', `Bo‘lak ${VAULT_CHUNK_MAX / 1024 / 1024} MB dan yoki fayl qoldig‘idan katta`, { received: Number(it.received) });
      throw e;
    } finally { writing.delete(it.id); }
  });

  app.post<{ Params: { id: string } }>('/api/agent/archive/:id/complete', async (req, reply) => {
    const a = await requireAgent(req);
    const it = await load(a.org_id, req.params.id);
    if (!it || it.status === 'expired') return err(reply, 409, 'expired', 'Yuklash topilmadi yoki eskirgan — init qaytadan');
    if (it.status === 'queued' || it.status === 'posted') return { queued: true, id: it.id, status: it.status };
    if (it.status === 'failed') return err(reply, 409, 'failed', it.error ?? 'Joylab bo‘lmadi', { status: 'failed' });
    if (Number(it.received) !== Number(it.size_bytes)) return err(reply, 409, 'incomplete', 'Fayl to‘liq yuklanmagan', { received: Number(it.received) });
    if (writing.has(it.id)) return err(reply, 409, 'busy', 'Bo‘lak hali yozilyapti', { received: Number(it.received) });
    const h = crypto.createHash('sha256');
    await pipeline(fs.createReadStream(vaultAbs(it.path)), new Transform({ transform(c, _e, cb) { h.update(c); cb(); } }));
    if (h.digest('hex') !== it.sha256) {
      fs.closeSync(fs.openSync(vaultAbs(it.path), 'w'));   // fayl tozalanadi — boshidan qayta yuklanadi
      await pool.query(`update vault_items set received = 0, updated_at = now() where id = $1`, [it.id]);
      return err(reply, 400, 'hash_mismatch', 'sha256 mos kelmadi — fayl boshidan qayta yuklanadi', { received: 0 });
    }
    await pool.query(`update vault_items set status = 'queued', seq = nextval('vault_seq'), updated_at = now() where id = $1`, [it.id]);
    void processVault(req.log);
    return { queued: true, id: it.id };
  });

  app.get<{ Params: { id: string } }>('/api/agent/archive/:id', async (req, reply) => {
    const a = await requireAgent(req);
    const it = await load(a.org_id, req.params.id);
    if (!it || it.status === 'expired') return err(reply, 409, 'expired', 'Yuklash topilmadi yoki eskirgan — init qaytadan');
    const pos = it.status === 'queued' ? (await one<any>(pool, `select count(*)::int n from vault_items where org_id = $1 and status = 'queued' and seq < $2`, [a.org_id, it.seq]))?.n ?? 0 : null;
    return { status: it.status, received: Number(it.received), size: Number(it.size_bytes), message_ids: it.message_ids ?? [], error: it.error ?? null, queue_position: pos };
  });

  app.post('/api/agent/archive/note', async (req, reply) => {
    const a = await requireAgent(req);
    const b = z.object({ collection: z.string().trim().max(200).optional().nullable(), section: z.string().trim().max(300).optional().nullable(), text: z.string().trim().min(1).max(4096) }).parse(req.body);
    if (!(await ready(a.org_id))) return err(reply, 400, 'not_configured', 'Arxiv kanali sozlanmagan');
    const key = crypto.createHash('sha256').update(`${b.collection ?? ''}\n${b.section ?? ''}\n${b.text}`).digest('hex');
    const prev = await one<any>(pool, `select id, status from vault_items where org_id = $1 and kind = 'note' and sha256 = $2 and status <> 'expired' limit 1`, [a.org_id, key]);
    if (prev) return { queued: true, id: prev.id, duplicate: true, status: prev.status };
    const r = await one<any>(pool, `insert into vault_items (org_id, agent_id, kind, sha256, collection, section, caption, status, seq)
                                    values ($1, $2, 'note', $3, $4, $5, $6, 'queued', nextval('vault_seq')) returning id`,
      [a.org_id, a.id, key, b.collection ?? null, b.section ?? null, b.text]);
    void processVault(req.log);
    return { queued: true, id: r.id };
  });

  // ======================= Sozlamalar (dastur) =======================
  const guard = (req: any) => { const m = requireMember(req); if (!can(m, 'settings.edit')) throw forbidden(); return m; };

  app.get('/api/vault', async (req) => {
    const m = guard(req);
    const o = await one<any>(pool, 'select vault_chat_id, vault_link_code from orgs where id = $1', [m.org_id]);
    const counts = await one<any>(pool, `select count(*) filter (where status = 'uploading')::int uploading, count(*) filter (where status = 'queued')::int queued,
                                                count(*) filter (where status = 'posted')::int posted, count(*) filter (where status = 'failed')::int failed
                                           from vault_items where org_id = $1`, [m.org_id]);
    const items = await many(pool, `select id, kind, name, collection, section, caption, size_bytes, received, status, error, attempts, message_ids, created_at, posted_at
                                      from vault_items where org_id = $1 and status <> 'expired'
                                     order by case when status in ('uploading', 'queued', 'failed') then 0 else 1 end, coalesce(seq, 9e18) desc, created_at desc limit 100`, [m.org_id]);
    return { linked: !!o?.vault_chat_id, chat: o?.vault_chat_id ?? null, code: o?.vault_link_code ?? null, counts,
      used_bytes: await vaultUsed(m.org_id), limit_bytes: VAULT_TEMP_MAX, max_file_bytes: TG_UPLOAD_MAX, items };
  });

  app.post('/api/vault/code', async (req) => {
    const m = guard(req);
    const code = crypto.randomBytes(5).toString('hex');
    await pool.query('update orgs set vault_link_code = $2 where id = $1', [m.org_id, code]);
    return { code };
  });

  app.delete('/api/vault/link', async (req) => {
    const m = guard(req);
    await pool.query('update orgs set vault_chat_id = null where id = $1', [m.org_id]);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/vault/:id/retry', async (req) => {
    const m = guard(req);
    const r = await one(pool, `update vault_items set status = 'queued', attempts = 0, error = null, next_try_at = null, updated_at = now()
                                where id = $1 and org_id = $2 and status = 'failed' and (kind = 'note' or path is not null) returning id`, [req.params.id, m.org_id]);
    if (!r) throw notFound('Qayta urinib bo‘lmaydi — fayl serverda yo‘q, agent qayta yuborsin');
    void processVault(req.log);
    return { ok: true };
  });

  // Navbatdan olib tashlash (yuklanayotgan / navbatdagi / xato) — vaqtinchalik fayl o'chiriladi.
  app.delete<{ Params: { id: string } }>('/api/vault/:id', async (req) => {
    const m = guard(req);
    const r = await one<any>(pool, `update vault_items set status = 'expired', updated_at = now() where id = $1 and org_id = $2 and status <> 'posted' returning path`, [req.params.id, m.org_id]);
    if (!r) throw notFound();
    if (r.path) { fs.rmSync(vaultAbs(r.path), { force: true }); await pool.query('update vault_items set path = null where id = $1', [req.params.id]); }
    return { ok: true };
  });
}
