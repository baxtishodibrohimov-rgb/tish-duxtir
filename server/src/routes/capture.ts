// Rasm agenti: kompyuterdagi agent (Windows) rentgen va foto rasmlarini yuboradi, server ularni bemorga bog'laydi.
//   Agent so'rovlari: Authorization: Bearer <token> (/api/agent/*).
//   Dastur so'rovlari: "Rasm olish" sessiyasi, "Kelgan rasmlar" qutisi, Sozlamalar → Rasm agenti.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { pool, tx, one, many } from '../db.js';
import { requireMember } from '../auth.js';
import { can } from '../perms.js';
import { config } from '../config.js';
import { HttpError, bad, forbidden, notFound } from '../errors.js';

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const MIME: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.dcm': 'application/dicom' };

interface AgentCtx { id: string; org_id: string; branch_id: string; name: string }

async function requireAgent(req: FastifyRequest): Promise<AgentCtx> {
  const h = req.headers.authorization ?? '';
  const t = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (t.length < 20) throw new HttpError(401, 'Agent ulanmagan');
  const a = await one<AgentCtx>(pool,
    `update capture_agents set last_seen_at = now(), last_ip = $2, version = coalesce($3, version)
      where token_hash = $1 returning id, org_id, branch_id, name`,
    [sha(t), req.ip, typeof req.headers['x-agent-version'] === 'string' ? req.headers['x-agent-version'].slice(0, 30) : null]);
  if (!a) throw new HttpError(401, 'Agent o‘chirilgan yoki kalit noto‘g‘ri — qayta ulang');
  return a;
}

/** Filialdagi joriy sessiya (muddati o'tganini yopib qo'yadi). */
async function activeSession(branchId: string) {
  await pool.query(`update capture_sessions set ended_at = greatest(started_at, coalesce(last_file_at, started_at)) + interval '1 hour'
                     where branch_id = $1 and ended_at is null and greatest(started_at, coalesce(last_file_at, started_at)) + interval '1 hour' < now()`, [branchId]);
  return one<any>(pool, `
    select s.id, s.patient_id, s.started_at, s.started_by, p.full_name patient_name, p.card_number,
           (select count(*)::int from record_files f where f.patient_id = s.patient_id and f.agent_id is not null and f.kind = 'xray'
               and f.taken_at >= s.started_at - interval '2 minutes') xray,
           (select count(*)::int from record_files f where f.patient_id = s.patient_id and f.agent_id is not null and f.kind = 'image'
               and f.taken_at >= s.started_at - interval '2 minutes') photo
      from capture_sessions s join patients p on p.id = s.patient_id
     where s.branch_id = $1 and s.ended_at is null order by s.started_at desc limit 1`, [branchId]);
}

const newCode = async () => {
  for (let i = 0; i < 20; i++) {
    const c = String(crypto.randomInt(100000, 1000000));
    if (!(await one(pool, 'select 1 from capture_agents where pair_code = $1', [c]))) return c;
  }
  throw new Error('Kod yaratib bo‘lmadi');
};

export async function captureRoutes(app: FastifyInstance) {
  // ======================= Agent =======================
  app.post('/api/agent/pair', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const b = z.object({ code: z.string().trim().regex(/^\d{6}$/, 'Kod 6 ta raqam'), name: z.string().trim().max(80).optional(), version: z.string().max(30).optional() }).parse(req.body);
    const token = crypto.randomBytes(32).toString('base64url');
    const a = await one<any>(pool,
      `update capture_agents set token_hash = $2, pair_code = null, pair_expires = null, version = $3, last_seen_at = now(), last_ip = $4
        where pair_code = $1 and pair_expires > now() returning id, org_id, branch_id, name`, [b.code, sha(token), b.version ?? null, req.ip]);
    if (!a) throw bad('Kod noto‘g‘ri yoki muddati o‘tgan. Sozlamalar → Rasm agenti bo‘limidan yangi kod oling.');
    const info = await one<any>(pool, 'select o.name org, br.name branch from orgs o join branches br on br.id = $2 where o.id = $1', [a.org_id, a.branch_id]);
    return { token, agent: a.name, org: info?.org, branch: info?.branch };
  });

  app.get('/api/agent/status', async (req) => {
    const a = await requireAgent(req);
    const info = await one<any>(pool, 'select o.name org, br.name branch from orgs o join branches br on br.id = $2 where o.id = $1', [a.org_id, a.branch_id]);
    const s = await activeSession(a.branch_id);
    return { agent: a.name, org: info?.org, branch: info?.branch, server_time: new Date().toISOString(),
      session: s ? { patient_id: s.patient_id, patient_name: s.patient_name, card_number: s.card_number, started_at: s.started_at, xray: s.xray, photo: s.photo } : null };
  });

  // Internetsiz ishlash uchun: bemorlar ro'yxati va bugungi/ertangi jadval (agent saqlab qo'yadi).
  app.get('/api/agent/patients', async (req) => {
    const a = await requireAgent(req);
    const [patients, visits] = await Promise.all([
      many(pool, `select id, full_name, card_number, phone from patients where org_id = $1 and deleted_at is null order by full_name`, [a.org_id]),
      many(pool, `select v.patient_id, v.starts_at, v.ends_at, coalesce(m.full_name, '') doctor, coalesce(r.name, '') room
                    from visits v left join members m on m.user_id = v.doctor_id and m.org_id = v.org_id left join rooms r on r.id = v.room_id
                   where v.branch_id = $1 and v.status not in ('cancelled', 'no_show')
                     and (v.starts_at at time zone 'Asia/Tashkent')::date between (now() at time zone 'Asia/Tashkent')::date and (now() at time zone 'Asia/Tashkent')::date + 1
                   order by v.starts_at`, [a.branch_id]),
    ]);
    return { patients, visits, server_time: new Date().toISOString() };
  });

  // Fayl yuklash. Maydonlar (fayldan OLDIN): kind (xray|image), taken_at (ISO), patient_id?, label?, group?, name?
  app.post('/api/agent/upload', async (req) => {
    const a = await requireAgent(req);
    const part = await req.file();
    if (!part) throw bad('Fayl yo‘q');
    const f = (k: string) => { const v = (part.fields[k] as any)?.value; return typeof v === 'string' && v ? v : null; };
    const kind = f('kind') === 'xray' ? 'xray' : 'image';
    const origName = (f('name') ?? part.filename ?? 'rasm').slice(0, 200);
    const ext = path.extname(origName).toLowerCase();
    const mime = MIME[ext] ?? (/^(image\/(jpeg|png)|application\/dicom)$/.test(part.mimetype) ? part.mimetype : null);
    if (!mime) { part.file.resume(); throw bad('Faqat JPG, PNG yoki DICOM'); }
    let taken = f('taken_at') ? new Date(f('taken_at')!) : new Date();
    if (Number.isNaN(+taken) || +taken > Date.now() + 5 * 60_000 || +taken < Date.now() - 400 * 86400_000) taken = new Date();
    const label = f('label')?.slice(0, 200) ?? null;
    const grp = f('group')?.slice(0, 200) ?? null;   // rentgen dasturidagi bemor papkasi (Handy: "30/31")

    const rel = path.join(a.org_id, `${crypto.randomUUID()}${ext || '.jpg'}`);
    const abs = path.join(config.filesDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const h = crypto.createHash('sha256');
    const tap = new Transform({ transform(chunk, _e, cb) { h.update(chunk); cb(null, chunk); } });
    await pipeline(part.file, tap, fs.createWriteStream(abs));
    if (part.file.truncated) { fs.rmSync(abs, { force: true }); throw bad(`Fayl ${config.maxUploadMb} MB dan katta`); }
    const hash = h.digest('hex');
    const size = fs.statSync(abs).size;
    const drop = () => fs.rmSync(abs, { force: true });

    try {
      return await tx(null, async (c) => {
        await c.query(`select pg_advisory_xact_lock(hashtext('capture:' || $1))`, [hash]);
        const dupF = await one<any>(c, `select f.id, p.full_name from record_files f join patients p on p.id = f.patient_id where f.org_id = $1 and f.sha256 = $2`, [a.org_id, hash]);
        if (dupF) { drop(); return { status: 'duplicate', patient_name: dupF.full_name }; }
        if (await one(c, 'select 1 from capture_inbox where org_id = $1 and sha256 = $2', [a.org_id, hash])) { drop(); return { status: 'duplicate', patient_name: null }; }

        let patientId: string | null = null;
        let by: string | null = null;
        let sessionId: string | null = null;
        const pid = f('patient_id');
        if (pid && /^[0-9a-f-]{36}$/i.test(pid)) {
          const p = await one<any>(c, 'select id from patients where id = $1 and org_id = $2 and deleted_at is null', [pid, a.org_id]);
          if (p) patientId = p.id;
        }
        if (!patientId) {
          const s = await one<any>(c, `select s.id, s.patient_id, s.started_by from capture_sessions s where s.id = capture_session_for($1, $2)`, [a.branch_id, taken]);
          if (s) { patientId = s.patient_id; by = s.started_by; sessionId = s.id; }
        }
        if (!patientId) {
          await c.query(`insert into capture_inbox (org_id, branch_id, agent_id, kind, storage_path, name, mime, size_bytes, taken_at, sha256, label, grp)
                         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`, [a.org_id, a.branch_id, a.id, kind, rel, origName, mime, size, taken, hash, label, grp]);
          return { status: 'inbox', patient_name: null };
        }
        await c.query(`insert into record_files (org_id, patient_id, kind, storage_path, name, mime, size_bytes, created_by, taken_at, sha256, agent_id)
                       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`, [a.org_id, patientId, kind, rel, origName, mime, size, by, taken, hash, a.id]);
        if (sessionId) await c.query('update capture_sessions set last_file_at = greatest(coalesce(last_file_at, $2), $2) where id = $1', [sessionId, taken]);
        const p = await one<any>(c, 'select full_name from patients where id = $1', [patientId]);
        return { status: 'patient', patient_name: p?.full_name ?? null };
      });
    } catch (e) { drop(); throw e; }
  });

  // ======================= Dastur: sessiya =======================
  const editor = (req: FastifyRequest, branchId?: string | null) => {
    const m = requireMember(req);
    if (!can(m, 'patients.edit', branchId)) throw forbidden();
    return m;
  };

  app.get<{ Querystring: { branch?: string } }>('/api/capture/active', async (req) => {
    const m = requireMember(req);
    const br = req.query.branch;
    if (!br || !m.branch_ids.includes(br)) return { agents: 0, session: null, inbox: 0 };
    const ag = await one<any>(pool, `select count(*)::int n, count(*) filter (where last_seen_at > now() - interval '2 minutes')::int online
                                       from capture_agents where branch_id = $1 and token_hash is not null`, [br]);
    if (!ag?.n) return { agents: 0, online: 0, session: null, inbox: 0 };
    const [s, inbox] = await Promise.all([activeSession(br), one<any>(pool, 'select count(*)::int n from capture_inbox where branch_id = $1', [br])]);
    return { agents: ag.n, online: ag.online, session: s, inbox: inbox?.n ?? 0 };
  });

  app.post('/api/capture/start', async (req) => {
    const b = z.object({ patient_id: z.string().uuid(), branch_id: z.string().uuid() }).parse(req.body);
    const m = editor(req, b.branch_id);
    const p = await one(pool, 'select 1 from patients where id = $1 and org_id = $2', [b.patient_id, m.org_id]);
    if (!p) throw notFound('Bemor topilmadi');
    await tx(m.user_id, async (c) => {
      await c.query(`select pg_advisory_xact_lock(hashtext('capsess:' || $1))`, [b.branch_id]);
      await c.query('update capture_sessions set ended_at = now() where branch_id = $1 and ended_at is null', [b.branch_id]);
      await c.query('insert into capture_sessions (org_id, branch_id, patient_id, started_by) values ($1, $2, $3, $4)', [m.org_id, b.branch_id, b.patient_id, m.user_id]);
    });
    return activeSession(b.branch_id);
  });

  app.post('/api/capture/stop', async (req) => {
    const b = z.object({ branch_id: z.string().uuid() }).parse(req.body);
    editor(req, b.branch_id);
    await pool.query('update capture_sessions set ended_at = now() where branch_id = $1 and ended_at is null', [b.branch_id]);
    return { ok: true };
  });

  // ======================= Dastur: Kelgan rasmlar =======================
  app.get<{ Querystring: { branch?: string } }>('/api/capture/inbox', async (req) => {
    const m = requireMember(req);
    if (!can(m, 'patients.view')) throw forbidden();
    const br = req.query.branch;
    if (!br || !m.branch_ids.includes(br)) throw forbidden();
    // Taklif: rasm olingan vaqtda shu filialda qabulda bo'lgan bemor.
    const rows = await many<any>(pool, `
      select i.id, i.kind, i.name, i.mime, i.size_bytes, i.taken_at, i.received_at, i.label, i.grp, i.agent_id, a.name agent,
             sg.patient_id suggest_id, sg.full_name suggest_name, sg.card_number suggest_card
        from capture_inbox i left join capture_agents a on a.id = i.agent_id
        left join lateral (
          select v.patient_id, p.full_name, p.card_number from visits v join patients p on p.id = v.patient_id
           where v.branch_id = i.branch_id and v.status not in ('cancelled', 'no_show')
             and i.taken_at between v.starts_at - interval '15 minutes' and v.ends_at + interval '15 minutes'
           order by abs(extract(epoch from (i.taken_at - (v.starts_at + (v.ends_at - v.starts_at) / 2)))) limit 1) sg on true
       where i.branch_id = $1 order by i.taken_at desc limit 1000`, [br]);
    // Rentgen dasturidagi ism ("Handy: Dilrabo Abduraxmonova") bo'yicha dasturdagi bemor: ismning hamma so'zlari
    // bemor F.I.O.sida bo'lsa (tartibi muhim emas). Bir nechta mos kelsa — shu filialga oxirgi kelgani.
    const norm = (x: string) => x.toLowerCase().replace(/[ʻʼ‘’`']/g, "'").replace(/[%_\\]/g, '');
    const names = [...new Set(rows.map((r) => r.label).filter((l: string | null) => l?.startsWith('Handy: ')))] as string[];
    const found = new Map<string, any>();
    for (const l of names) {
      const words = norm(l.slice(7)).split(/\s+/).filter((w) => w.length >= 2).slice(0, 4);
      if (!words.length) continue;
      const p = await one<any>(pool, `
        select p.id, p.full_name, p.card_number, count(*) over () n from patients p
         where p.org_id = $1 and p.deleted_at is null
           and translate(lower(p.full_name), 'ʻʼ‘’\`', '''''''''''') like all ($2::text[])
         order by (select max(v.starts_at) from visits v where v.patient_id = p.id and v.branch_id = $3) desc nulls last, p.created_at desc
         limit 1`, [m.org_id, words.map((w) => `%${w}%`), br]);
      if (p) found.set(l, p);
    }
    return rows.map((r) => {
      const p = r.label ? found.get(r.label) : null;
      return p ? { ...r, name_id: p.id, name_name: p.full_name, name_card: p.card_number, name_many: p.n > 1 } : r;
    });
  });

  app.get<{ Params: { id: string } }>('/api/capture/inbox/:id/file', async (req, reply) => {
    const m = requireMember(req);
    if (!can(m, 'patients.view')) throw forbidden();
    const r = await one<any>(pool, 'select storage_path, mime, name, branch_id from capture_inbox where id = $1 and org_id = $2', [req.params.id, m.org_id]);
    if (!r || !m.branch_ids.includes(r.branch_id)) throw notFound();
    const abs = path.join(config.filesDir, r.storage_path);
    if (!abs.startsWith(config.filesDir + path.sep) || !fs.existsSync(abs)) throw notFound('Fayl serverda topilmadi');
    reply.header('content-type', r.mime || 'application/octet-stream');
    reply.header('x-content-type-options', 'nosniff');
    reply.header('cache-control', 'private, max-age=3600');
    return reply.send(fs.createReadStream(abs));
  });

  app.post('/api/capture/inbox/assign', async (req) => {
    const b = z.object({ ids: z.array(z.string().uuid()).min(1).max(500), patient_id: z.string().uuid() }).parse(req.body);
    const m = editor(req);
    const n = await tx(m.user_id, async (c) => {
      const p = await one(c, 'select 1 from patients where id = $1 and org_id = $2', [b.patient_id, m.org_id]);
      if (!p) throw notFound('Bemor topilmadi');
      const rows = await many<any>(c, `delete from capture_inbox where id = any($1) and org_id = $2 and branch_id = any($3) returning *`, [b.ids, m.org_id, m.branch_ids]);
      for (const r of rows) {
        await c.query(`insert into record_files (org_id, patient_id, kind, storage_path, name, mime, size_bytes, created_by, taken_at, sha256, agent_id)
                       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [m.org_id, b.patient_id, r.kind, r.storage_path, r.name, r.mime, r.size_bytes, m.user_id, r.taken_at, r.sha256, r.agent_id]);
      }
      return rows.length;
    });
    return { ok: true, count: n };
  });

  app.post('/api/capture/inbox/delete', async (req) => {
    const b = z.object({ ids: z.array(z.string().uuid()).min(1).max(500) }).parse(req.body);
    const m = editor(req);
    const rows = await tx(m.user_id, (c) => many<any>(c, 'delete from capture_inbox where id = any($1) and org_id = $2 and branch_id = any($3) returning storage_path', [b.ids, m.org_id, m.branch_ids]));
    for (const r of rows) fs.rmSync(path.join(config.filesDir, r.storage_path), { force: true });
    return { ok: true, count: rows.length };
  });

  // ======================= Sozlamalar → Rasm agenti =======================
  const admin = (req: FastifyRequest) => { const m = requireMember(req); if (!can(m, 'settings.edit')) throw forbidden(); return m; };

  app.get('/api/capture/agents', async (req) => {
    const m = admin(req);
    return many(pool, `select a.id, a.name, a.branch_id, b.name branch, a.version, a.last_seen_at, a.created_at,
                              a.token_hash is not null as paired, case when a.pair_expires > now() then a.pair_code end pair_code, a.pair_expires,
                              (select count(*)::int from record_files f where f.agent_id = a.id) files
                         from capture_agents a join branches b on b.id = a.branch_id where a.org_id = $1 order by a.created_at`, [m.org_id]);
  });

  app.post('/api/capture/agents', async (req) => {
    const m = admin(req);
    const b = z.object({ name: z.string().trim().min(1).max(80), branch_id: z.string().uuid() }).parse(req.body);
    if (!m.branch_ids.includes(b.branch_id)) throw forbidden();
    const code = await newCode();
    return one(pool, `insert into capture_agents (org_id, branch_id, name, pair_code, pair_expires, created_by)
                      values ($1, $2, $3, $4, now() + interval '1 day', $5) returning id, pair_code`, [m.org_id, b.branch_id, b.name, code, m.user_id]);
  });

  // Qayta ulash kodi (agent qayta o'rnatilganda). Eski kalit kod ishlatilganda almashtiriladi.
  app.post<{ Params: { id: string } }>('/api/capture/agents/:id/code', async (req) => {
    const m = admin(req);
    const code = await newCode();
    const r = await one(pool, `update capture_agents set pair_code = $3, pair_expires = now() + interval '1 day' where id = $1 and org_id = $2 returning id, pair_code`, [req.params.id, m.org_id, code]);
    if (!r) throw notFound();
    return r;
  });

  app.delete<{ Params: { id: string } }>('/api/capture/agents/:id', async (req) => {
    const m = admin(req);
    const r = await one(pool, 'delete from capture_agents where id = $1 and org_id = $2 returning id', [req.params.id, m.org_id]);
    if (!r) throw notFound();
    return { ok: true };
  });
}
