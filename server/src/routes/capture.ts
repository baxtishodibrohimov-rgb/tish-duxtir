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
import { pool, tx, one, many, type Db } from '../db.js';
import { absIn, ensureThumb, thumbRel, thumbable, THUMB_CACHE } from '../thumb.js';
import { requireMember } from '../auth.js';
import { can } from '../perms.js';
import { config } from '../config.js';
import { HttpError, bad, forbidden, notFound } from '../errors.js';
import { enabled as tgEnabled } from './telegram.js';
import { TG_UPLOAD_MAX } from '../archive.js';
import { VAULT_CHUNK } from '../vault.js';
import { assignScan, broadcastText, patientLines, processScans, scanName, scanTargets, suggestPatients } from '../scans.js';

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const MIME: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.dcm': 'application/dicom' };

const AUTO_TITLES = ['Rentgen', 'Foto', 'Rentgen va foto'];

/** Agent rasmlari uchun davolash tarixi yozuvi («Rentgen» / «Foto» / «Rentgen va foto»). */
async function newCaptureRecord(c: Db, o: { org: string; branch: string | null; patient: string; doctor: string | null; at: Date | string }) {
  const r = await one<any>(c, `insert into treatment_records (org_id, branch_id, patient_id, doctor_id, created_by, title, created_at, from_capture)
                               values ($1, $2, $3, $4, $4, 'Foto', $5, true) returning id`, [o.org, o.branch, o.patient, o.doctor, o.at]);
  return r.id as string;
}

/** Yozuv nomi va sanasini undagi rasmlarga moslash (nomi qo'lda o'zgartirilgan bo'lsa — tegilmaydi). */
async function syncCaptureRecord(c: Db, recordId: string) {
  await c.query(`update treatment_records r
                    set title = case when r.title = any($2) then case when s.x and s.p then 'Rentgen va foto' when s.x then 'Rentgen' else 'Foto' end else r.title end,
                        created_at = least(r.created_at, s.at)
                   from (select bool_or(kind = 'xray') x, bool_or(kind <> 'xray') p, min(coalesce(taken_at, created_at)) at from record_files where record_id = $1) s
                  where r.id = $1 and s.at is not null`, [recordId, AUTO_TITLES]);
}

interface AgentCtx { id: string; org_id: string; branch_id: string; name: string }

export async function requireAgent(req: FastifyRequest): Promise<AgentCtx> {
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
    const info = await one<any>(pool, `select o.name org, br.name branch,
                                              o.scan_chat_id is not null or exists (select 1 from counterparties c where c.id = any(o.scan_staff) and c.telegram_chat_id is not null) scan_ready,
                                              o.vault_chat_id is not null vault_ready
                                         from orgs o join branches br on br.id = $2 where o.id = $1`, [a.org_id, a.branch_id]);
    const s = await activeSession(a.branch_id);
    return { agent: a.name, org: info?.org, branch: info?.branch, server_time: new Date().toISOString(),
      // Skaner ZIP: yuborish sozlanganmi va eng katta hajm (MB)
      scan_ready: tgEnabled() && !!info?.scan_ready, scan_max_mb: Math.round(TG_UPLOAD_MAX / 1024 / 1024),
      // Katta fayllar arxivi: kanal ulanganmi, tavsiya etilgan bo'lak (MB) va bitta faylning eng katta hajmi (bayt)
      archive_ready: tgEnabled() && !!info?.vault_ready, archive_chunk_mb: VAULT_CHUNK / 1024 / 1024, archive_max_bytes: TG_UPLOAD_MAX,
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
      const res = await tx(null, async (c) => {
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
        let recordId: string | null = null;
        if (!patientId) {
          const s = await one<any>(c, `select s.id, s.patient_id, s.started_by, s.record_id from capture_sessions s where s.id = capture_session_for($1, $2)`, [a.branch_id, taken]);
          if (s) { patientId = s.patient_id; by = s.started_by; sessionId = s.id; recordId = s.record_id; }
        }
        if (!patientId) {
          await c.query(`insert into capture_inbox (org_id, branch_id, agent_id, kind, storage_path, name, mime, size_bytes, taken_at, sha256, label, grp)
                         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`, [a.org_id, a.branch_id, a.id, kind, rel, origName, mime, size, taken, hash, label, grp]);
          return { status: 'inbox', patient_name: null };
        }
        // Davolash tarixi yozuvi: sessiya — bitta yozuv; agentda tanlangan bemor — shu kun uchun bitta yozuv.
        if (!recordId && !sessionId) {
          recordId = (await one<any>(c, `select r.id from treatment_records r
                                          where r.org_id = $1 and r.patient_id = $2 and r.from_capture
                                            and (r.created_at at time zone 'Asia/Tashkent')::date = ($3::timestamptz at time zone 'Asia/Tashkent')::date
                                            and not exists (select 1 from capture_sessions s where s.record_id = r.id)
                                            and exists (select 1 from record_files f where f.record_id = r.id and f.agent_id = $4)
                                          order by r.created_at desc limit 1`, [a.org_id, patientId, taken, a.id]))?.id ?? null;
        }
        if (!recordId) {
          recordId = await newCaptureRecord(c, { org: a.org_id, branch: a.branch_id, patient: patientId, doctor: by, at: taken });
          if (sessionId) await c.query('update capture_sessions set record_id = $2 where id = $1', [sessionId, recordId]);
        }
        await c.query(`insert into record_files (org_id, record_id, patient_id, kind, storage_path, name, mime, size_bytes, created_by, taken_at, sha256, agent_id)
                       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`, [a.org_id, recordId, patientId, kind, rel, origName, mime, size, by, taken, hash, a.id]);
        await syncCaptureRecord(c, recordId);
        if (sessionId) await c.query('update capture_sessions set last_file_at = greatest(coalesce(last_file_at, $2), $2) where id = $1', [sessionId, taken]);
        const p = await one<any>(c, 'select full_name from patients where id = $1', [patientId]);
        return { status: 'patient', patient_name: p?.full_name ?? null };
      });
      // Kichik nusxa darhol (fonda) yasaladi — ro'yxat ochilganda tayyor bo'ladi.
      if (res.status !== 'duplicate' && thumbable(mime)) void ensureThumb(rel, abs);
      return res;
    } catch (e) { drop(); throw e; }
  });

  // Skaner fayli (ZIP): serverga saqlanadi va navbatga qo'yiladi; bot fonda kanalga va tanlangan xodimlarga yuboradi.
  // Chegara: Telegram'ning umumiy serverida 50 MB, o'zimizning Bot API serverda 2 GB.
  // Maydonlar (fayldan OLDIN): name, label?, taken_at? (ISO 8601 — fayl vaqti); keyin file.
  // Xatolarda `code`: no_file | not_zip | too_large | not_configured — agent shunga qarab qaror qiladi.
  // Bir xil fayl (sha256) qayta kelsa: 200 {ok:true, duplicate:true} — qayta yuborilmaydi.
  app.post('/api/agent/scan', async (req) => {
    const a = await requireAgent(req);
    const max = TG_UPLOAD_MAX;
    if (!tgEnabled()) { await req.file().then((p) => p?.file.resume()).catch(() => {}); throw bad('Telegram bot sozlanmagan', 'not_configured'); }
    const part = await req.file({ limits: { fileSize: max } });
    if (!part) throw bad('Fayl yo‘q', 'no_file');
    const f = (k: string) => { const v = (part.fields[k] as any)?.value; return typeof v === 'string' && v ? v : null; };
    const name = path.basename(f('name') ?? part.filename ?? 'skaner.zip').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 150) || 'skaner.zip';
    if (!/\.zip$/i.test(name)) { part.file.resume(); throw bad('Faqat ZIP fayl', 'not_zip'); }
    const o = await one<any>(pool, `select scan_chat_id is not null or exists (select 1 from counterparties c where c.id = any(scan_staff) and c.telegram_chat_id is not null) ok
                                      from orgs where id = $1`, [a.org_id]);
    if (!o?.ok) { part.file.resume(); throw bad('Skaner fayllari kimga borishi sozlanmagan (Sozlamalar → Rasm agenti)', 'not_configured'); }

    const rel = path.join(a.org_id, 'scans', `${crypto.randomUUID()}.zip`);
    const abs = path.join(config.filesDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    try {
      const h = crypto.createHash('sha256');
      const tap = new Transform({ transform(chunk, _e, cb) { h.update(chunk); cb(null, chunk); } });
      await pipeline(part.file, tap, fs.createWriteStream(abs));
      if (part.file.truncated) throw bad(`Fayl ${Math.round(max / 1024 / 1024)} MB dan katta`, 'too_large');
      const hash = h.digest('hex');
      const size = fs.statSync(abs).size;
      const dup = await one<any>(pool, `select id from capture_scans where org_id = $1 and sha256 = $2 and (sent_at is not null or storage_path is not null) limit 1`, [a.org_id, hash]);
      if (dup) { fs.rmSync(abs, { force: true }); return { ok: true, duplicate: true, id: dup.id }; }
      const br = await one<any>(pool, 'select name from branches where id = $1', [a.branch_id]);
      const label = f('label')?.slice(0, 200);
      const tz = { timeZone: 'Asia/Tashkent' } as const;
      const taken = f('taken_at') ? new Date(f('taken_at')!) : null;
      const when = taken && !Number.isNaN(+taken) ? `Skanerlangan: ${taken.toLocaleString('ru-RU', tz)}` : new Date().toLocaleString('ru-RU', tz);
      const who = await patientLines(a.org_id, label);
      const old0 = /^(1|true)$/i.test(f('old') ?? '') || /^eski skan/i.test(label ?? '');
      const whoText = who.text || (old0 ? '' : '👤 Bemor biriktirilmagan\n#biriktirilmagan');
      const caption = `🗂 Skaner fayli: ${name}${whoText ? `\n${whoText}` : ''}\n${br?.name ?? ''} · ${a.name}\n${when}`;
      // Eski skan (agent kuzatuvidan oldingi): faqat kanalga boradi. Belgisi: old=1 yoki label «Eski skan» bilan boshlanadi.
      const old = /^(1|true)$/i.test(f('old') ?? '') || /^eski skan/i.test(label ?? '');
      const r = await one<any>(pool, `insert into capture_scans (org_id, agent_id, name, size_bytes, storage_path, caption, sha256, old, label, taken_at, suggest_id)
                                      values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning id`,
        [a.org_id, a.id, name, size, rel, caption, hash, old, label ?? null, taken && !Number.isNaN(+taken) ? taken : null, who.patientId]);
      void processScans(req.log);
      return { ok: true, queued: true, id: r.id };
    } catch (e) { fs.rmSync(abs, { force: true }); throw e; }
  });

  // Eksport qilinmagan skan haqida eslatma (fayl yo'q, faqat matn): kanal va tanlangan xodimlarga.
  // Bir ish (order) uchun bir marta; qayta kelsa — {ok:true, duplicate:true}.
  app.post('/api/agent/scan-note', async (req, reply) => {
    const a = await requireAgent(req);
    const b = z.object({
      label: z.string().trim().max(200).optional().nullable(),
      order: z.string().trim().min(1).max(100),
      scanned_at: z.string().max(40).optional().nullable(),
      text: z.string().trim().max(500).optional().nullable(),
    }).parse(req.body);
    if (!tgEnabled()) throw bad('Telegram bot sozlanmagan', 'not_configured');
    const t = await scanTargets(a.org_id);
    if (!t.channel && !t.staff.length) throw bad('Skaner fayllari kimga borishi sozlanmagan (Sozlamalar → Rasm agenti)', 'not_configured');
    const at = b.scanned_at ? new Date(b.scanned_at) : null;
    const row = await one<any>(pool, `insert into capture_scan_notes (org_id, agent_id, order_no, label, scanned_at) values ($1, $2, $3, $4, $5)
                                      on conflict (org_id, order_no) do nothing returning id`, [a.org_id, a.id, b.order, b.label ?? null, at && !Number.isNaN(+at) ? at : null]);
    if (!row) {
      const prev = await one<any>(pool, 'select id, sent_to from capture_scan_notes where org_id = $1 and order_no = $2', [a.org_id, b.order]);
      if (prev?.sent_to > 0) return { ok: true, duplicate: true };
    }
    const id = row?.id ?? (await one<any>(pool, 'select id from capture_scan_notes where org_id = $1 and order_no = $2', [a.org_id, b.order])).id;
    const br = await one<any>(pool, 'select name from branches where id = $1', [a.branch_id]);
    const tz = { timeZone: 'Asia/Tashkent' } as const;
    const who = await patientLines(a.org_id, b.label);
    const text = `⚠️ ${b.text || 'Skan tayyor, eksport qilinmagan'}\n${who.text || '👤 ismsiz'}\n🗂 ${b.order}${at && !Number.isNaN(+at) ? `\n🕒 ${at.toLocaleString('ru-RU', tz)}` : ''}\n${br?.name ?? ''} · ${a.name}`;
    try {
      const { sent, msg } = await broadcastText(a.org_id, text);
      await pool.query('update capture_scan_notes set sent_to = $2, msg_chat = $3, msg_id = $4 where id = $1', [id, sent, msg?.chat ?? null, msg?.id ?? null]);
      return { ok: true, sent_to: sent };
    } catch (e: any) {
      req.log.error(e, 'skaner eslatmasi');
      return reply.code(502).send({ error: 'Telegramga yuborib bo‘lmadi, keyinroq qayta urinadi' });
    }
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
    // Bulutchadagi biriktirilmagan yangi skaner va 3D rentgenlar (butun klinika bo'yicha).
    const sc = can(m, 'patients.view') ? await one<any>(pool, `select count(*) filter (where kind = 'scan')::int scan, count(*) filter (where kind = 'cbct')::int cbct
                                                                  from capture_scans where org_id = $1 and patient_id is null and not old`, [m.org_id]) : null;
    const scans = { scan: sc?.scan ?? 0, cbct: sc?.cbct ?? 0 };
    if (!br || !m.branch_ids.includes(br)) return { agents: 0, session: null, inbox: 0, scans };
    const ag = await one<any>(pool, `select count(*)::int n, count(*) filter (where last_seen_at > now() - interval '2 minutes')::int online
                                       from capture_agents where branch_id = $1 and token_hash is not null`, [br]);
    if (!ag?.n) return { agents: 0, online: 0, session: null, inbox: 0, scans };
    const [s, inbox] = await Promise.all([activeSession(br), one<any>(pool, 'select count(*)::int n from capture_inbox where branch_id = $1', [br])]);
    return { agents: ag.n, online: ag.online, session: s, inbox: inbox?.n ?? 0, scans };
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

  // ?thumb=1 — 480px kichik nusxa (ro'yxat uchun); asl fayl faqat kattalashtirilganda.
  app.get<{ Params: { id: string }; Querystring: { thumb?: string } }>('/api/capture/inbox/:id/file', async (req, reply) => {
    const m = requireMember(req);
    if (!can(m, 'patients.view')) throw forbidden();
    const r = await one<any>(pool, 'select storage_path, mime, name, branch_id from capture_inbox where id = $1 and org_id = $2', [req.params.id, m.org_id]);
    if (!r || !m.branch_ids.includes(r.branch_id)) throw notFound();
    const abs = absIn(r.storage_path);
    if (!abs || !fs.existsSync(abs)) throw notFound('Fayl serverda topilmadi');
    reply.header('x-content-type-options', 'nosniff');
    reply.header('cache-control', THUMB_CACHE);
    if (req.query.thumb && thumbable(r.mime)) {
      const t = absIn(await ensureThumb(r.storage_path, abs));
      if (t) { reply.header('content-type', 'image/webp'); return reply.send(fs.createReadStream(t)); }
    }
    reply.header('content-type', r.mime || 'application/octet-stream');
    return reply.send(fs.createReadStream(abs));
  });

  // Tanlangan rasmlarni bemorga biriktirish: bitta davolash tarixi yozuvi («Rentgen» / «Foto» / «Rentgen va foto»),
  // sanasi — eng birinchi rasm olingan vaqt, shifokor — biriktirgan xodim.
  app.post('/api/capture/inbox/assign', async (req) => {
    const b = z.object({ ids: z.array(z.string().uuid()).min(1).max(500), patient_id: z.string().uuid() }).parse(req.body);
    const m = editor(req);
    return tx(m.user_id, async (c) => {
      const p = await one<any>(c, 'select id, full_name from patients where id = $1 and org_id = $2', [b.patient_id, m.org_id]);
      if (!p) throw notFound('Bemor topilmadi');
      const rows = await many<any>(c, `delete from capture_inbox where id = any($1) and org_id = $2 and branch_id = any($3) returning *`, [b.ids, m.org_id, m.branch_ids]);
      if (!rows.length) return { ok: true, count: 0, record_id: null };
      const first = rows.reduce((x, r) => (+new Date(r.taken_at) < +new Date(x.taken_at) ? r : x));
      const recordId = await newCaptureRecord(c, { org: m.org_id, branch: first.branch_id, patient: p.id, doctor: m.user_id, at: first.taken_at });
      for (const r of rows) {
        const th = absIn(thumbRel(r.storage_path));
        await c.query(`insert into record_files (org_id, record_id, patient_id, kind, storage_path, name, mime, size_bytes, created_by, taken_at, sha256, agent_id, thumb_path)
                       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [m.org_id, recordId, p.id, r.kind, r.storage_path, r.name, r.mime, r.size_bytes, m.user_id, r.taken_at, r.sha256, r.agent_id, th && fs.existsSync(th) ? thumbRel(r.storage_path) : null]);
      }
      await syncCaptureRecord(c, recordId);
      return { ok: true, count: rows.length, record_id: recordId };
    });
  });

  app.post('/api/capture/inbox/delete', async (req) => {
    const b = z.object({ ids: z.array(z.string().uuid()).min(1).max(500) }).parse(req.body);
    const m = editor(req);
    const rows = await tx(m.user_id, (c) => many<any>(c, 'delete from capture_inbox where id = any($1) and org_id = $2 and branch_id = any($3) returning storage_path', [b.ids, m.org_id, m.branch_ids]));
    for (const r of rows) for (const p of [r.storage_path, thumbRel(r.storage_path)]) fs.rmSync(path.join(config.filesDir, p), { force: true });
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

  // Skaner fayllari kimga boradi: Telegram kanal (/skaner <kod>) va tanlangan xodimlar.
  // Skaner (kind=scan) va 3D rentgen (kind=cbct) ro'yxati. new=1 — bulutcha: hali biriktirilmagan yangilari (takliflar bilan).
  // Fayl serverda saqlanmaydi — «Telegram» tugmasi kanaldagi xabarni ochadi (t.me/c/<kanal>/<xabar>, kanal a'zolari uchun).
  const scanRow = ({ msg_chat, msg_id, ...r }: any) => {
    const c = /^-100(\d+)$/.exec(String(msg_chat ?? ''));
    return { ...r, link: c && msg_id ? `https://t.me/c/${c[1]}/${msg_id}` : null };
  };
  const SCAN_SELECT = `select s.id, s.kind, s.name, s.size_bytes, s.created_at, coalesce(s.taken_at, s.created_at) at, s.old, s.label, s.hint, s.sender,
                              s.patient_id, p.full_name patient_name, p.card_number, s.suggest_id, s.msg_chat, s.msg_id, b.name branch,
                              case when s.sent_at is not null then 'sent' when s.storage_path is not null or (s.kind = 'cbct' and s.attempts < 6) then 'queued' else 'failed' end status
                         from capture_scans s
                         left join patients p on p.id = s.patient_id and p.deleted_at is null
                         left join capture_agents a on a.id = s.agent_id
                         left join branches b on b.id = a.branch_id`;

  app.get<{ Querystring: Record<string, string> }>('/api/scans', async (req) => {
    const m = requireMember(req);
    if (!can(m, 'patients.view')) throw forbidden();
    const q = z.object({ kind: z.enum(['scan', 'cbct']), new: z.string().optional() }).parse(req.query);
    const fresh = q.new === '1';
    const rows = await many<any>(pool, `${SCAN_SELECT} where s.org_id = $1 and s.kind = $2 ${fresh ? 'and s.patient_id is null and not s.old' : ''}
                                         order by coalesce(s.taken_at, s.created_at) desc limit ${fresh ? 300 : 2000}`, [m.org_id, q.kind]);
    if (fresh) {
      const ids = [...new Set(rows.map((r) => r.suggest_id).filter(Boolean))];
      const sp = ids.length ? await many<any>(pool, 'select id, full_name, card_number from patients where id = any($1) and deleted_at is null', [ids]) : [];
      for (const r of rows) {
        const one_ = sp.find((x) => x.id === r.suggest_id);
        r.suggest = one_ ? [one_] : await suggestPatients(m.org_id, `${r.hint ?? ''} ${scanName(r.label)} ${String(r.name).replace(/\.[^.]+$/, '')}`).catch(() => []);
      }
    }
    return rows.map(scanRow);
  });

  // «Eksport qilinmagan» eslatmalari (oxirgi 14 kun): shu bemor nomi bilan keyinroq ZIP kelgan bo'lsa — ko'rsatilmaydi.
  app.get('/api/scan-notes', async (req) => {
    const m = requireMember(req);
    if (!can(m, 'patients.view')) throw forbidden();
    const notes = await many<any>(pool, `select n.id, n.order_no, n.label, coalesce(n.scanned_at, n.created_at) at, n.msg_chat, n.msg_id, b.name branch
                                           from capture_scan_notes n left join capture_agents a on a.id = n.agent_id left join branches b on b.id = a.branch_id
                                          where n.org_id = $1 and not n.old and n.created_at > now() - interval '14 days' order by n.created_at desc limit 200`, [m.org_id]);
    if (!notes.length) return [];
    const scans = await many<any>(pool, `select label, created_at from capture_scans where org_id = $1 and kind = 'scan' and created_at > now() - interval '15 days'`, [m.org_id]);
    const key = (x: string | null) => scanName(x).toLowerCase().replace(/[ʻʼ‘’`'\s]/g, '');
    return notes.filter((n) => !key(n.label) || !scans.some((s) => key(s.label) === key(n.label) && s.created_at >= n.at)).map(scanRow);
  });

  app.get<{ Params: { id: string } }>('/api/patients/:id/scans', async (req) => {
    const m = requireMember(req);
    if (!can(m, 'patients.view')) throw forbidden();
    const rows = await many<any>(pool, `${SCAN_SELECT} where s.org_id = $1 and s.patient_id = $2 order by coalesce(s.taken_at, s.created_at) desc`, [m.org_id, req.params.id]);
    return rows.map(scanRow);
  });

  app.post<{ Params: { id: string } }>('/api/scans/:id/assign', async (req) => {
    const m = requireMember(req);
    if (!can(m, 'patients.edit')) throw forbidden();
    const b = z.object({ patient_id: z.string().uuid().nullable() }).parse(req.body);
    const r = await assignScan(m.org_id, req.params.id, b.patient_id, m.user_id);
    if (!r) throw notFound('Topilmadi');
    return r;
  });

  app.get('/api/capture/scan-settings', async (req) => {
    const m = admin(req);
    const o = await one<any>(pool, 'select scan_chat_id chat, scan_link_code code, scan_staff staff, cbct_chat_id cbct, cbct_link_code cbct_code from orgs where id = $1', [m.org_id]);
    const people = await many(pool, `select id, name, type, telegram_name from counterparties
                                      where org_id = $1 and telegram_chat_id is not null and not coalesce(archived, false) order by name`, [m.org_id]);
    const recent = await many(pool, `select s.name, s.size_bytes, s.sent_to, s.error, s.created_at, s.old, s.kind, s.sent_at is null and s.storage_path is not null pending, a.name agent from capture_scans s left join capture_agents a on a.id = s.agent_id
                                      where s.org_id = $1 order by s.created_at desc limit 5`, [m.org_id]);
    return { bot: tgEnabled(), max_mb: Math.round(TG_UPLOAD_MAX / 1024 / 1024), linked: !!o?.chat, code: o?.code ?? null, staff: o?.staff ?? [], people, recent,
             cbct_linked: !!o?.cbct, cbct_code: o?.cbct_code ?? null };
  });

  app.post('/api/capture/scan-link', async (req) => {
    const m = admin(req);
    if (!tgEnabled()) throw bad('Telegram bot sozlanmagan');
    const code = crypto.randomBytes(6).toString('hex');
    await pool.query('update orgs set scan_link_code = $2 where id = $1', [m.org_id, code]);
    return { code };
  });

  app.delete('/api/capture/scan-link', async (req) => {
    const m = admin(req);
    await pool.query('update orgs set scan_chat_id = null, scan_link_code = null where id = $1', [m.org_id]);
    return { ok: true };
  });

  // 3D rentgen guruhi: botni guruhga administrator qilib, guruhga "/rentgen <kod>" yoziladi.
  app.post('/api/capture/cbct-link', async (req) => {
    const m = admin(req);
    if (!tgEnabled()) throw bad('Telegram bot sozlanmagan');
    const code = crypto.randomBytes(6).toString('hex');
    await pool.query('update orgs set cbct_link_code = $2 where id = $1', [m.org_id, code]);
    return { code };
  });

  app.delete('/api/capture/cbct-link', async (req) => {
    const m = admin(req);
    await pool.query('update orgs set cbct_chat_id = null, cbct_link_code = null where id = $1', [m.org_id]);
    return { ok: true };
  });

  app.patch('/api/capture/scan-settings', async (req) => {
    const m = admin(req);
    const b = z.object({ staff: z.array(z.string().uuid()).max(5) }).parse(req.body);
    const ok = await many<any>(pool, 'select id from counterparties where id = any($1) and org_id = $2', [b.staff, m.org_id]);
    await pool.query('update orgs set scan_staff = $2 where id = $1', [m.org_id, ok.map((r) => r.id)]);
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/capture/agents/:id', async (req) => {
    const m = admin(req);
    const r = await one(pool, 'delete from capture_agents where id = $1 and org_id = $2 returning id', [req.params.id, m.org_id]);
    if (!r) throw notFound();
    return { ok: true };
  });
}
