// Claude (MCP) uchun bemor kartasiga yozish: status qo'shish/olib tashlash, davolash tarixiga yozuv qo'shish, keyingi chaqirish sanasi.
//   * Bir chaqiruv — bitta bemor. Boshqa maydonlar, qabul, akt va pulga tegmaydi.
//   * Har biri mcp_patient_log ga yoziladi va dasturda bekor qilinadi (Bemorlar → «Claude yozuvlari»).
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { pool, tx, one, many } from '../db.js';
import { requireMember } from '../auth.js';
import { can } from '../perms.js';
import { bad, forbidden, notFound } from '../errors.js';
import { requireMcp } from '../mcp/auth.js';

const Base = { org_id: z.string().uuid(), patient_id: z.string().uuid(), who: z.string().trim().min(1).max(100) };
const limit = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
const patient = async (c: any, id: string, org: string) => {
  const p = await one<any>(c, 'select id, full_name, status_ids, reminder_since, home_branch_id, recall_on::text recall_on, recall_set_at from patients where id = $1 and org_id = $2 and deleted_at is null for update', [id, org]);
  if (!p) throw notFound('Bemor topilmadi');
  return p;
};

export async function mcpPatientRoutes(app: FastifyInstance) {
  app.post('/api/mcp/patient-status', limit, async (req) => {
    requireMcp(req);
    const b = z.object({ ...Base, status_id: z.string().uuid(), on: z.boolean() }).parse(req.body);
    return tx(null, async (c) => {
      const p = await patient(c, b.patient_id, b.org_id);
      const all = await many<any>(c, 'select id, name, kind from patient_statuses where org_id = $1', [b.org_id]);
      const s = all.find((x) => x.id === b.status_id);
      if (!s) throw notFound('Status topilmadi');
      const old: string[] = p.status_ids;
      const names = (ids: string[]) => all.filter((x) => ids.includes(x.id)).map((x) => x.name);
      if (old.includes(s.id) === b.on) return { ok: true, bemor: p.full_name, ozgardi: false, statuslar: names(old) };
      // Dasturdagidek: eslatish statusi bittagina bo'ladi, yangisi eskisining o'rniga tushadi.
      const drop = b.on ? (s.kind === 'reminder' ? all.filter((x) => x.kind === 'reminder' && old.includes(x.id)) : []) : [s];
      const next = [...old.filter((x) => !drop.some((d) => d.id === x)), ...(b.on ? [s.id] : [])];
      await c.query('update patients set status_ids = $2 where id = $1', [p.id, next]);
      const summary = [b.on && `+ ${s.name}`, ...drop.map((d) => `− ${d.name}`)].filter(Boolean).join(', ');
      await c.query(`insert into mcp_patient_log (org_id, patient_id, kind, summary, old_status_ids, new_status_ids, old_reminder_since, who)
                     values ($1, $2, 'status', $3, $4, $5, $6, $7)`, [b.org_id, p.id, summary, old, next, p.reminder_since, b.who]);
      return { ok: true, bemor: p.full_name, ozgardi: true, ozgarish: summary, statuslar: names(next) };
    });
  });

  app.post('/api/mcp/patient-history', limit, async (req) => {
    requireMcp(req);
    const b = z.object({ ...Base, text: z.string().trim().min(1).max(5000), title: z.string().trim().min(1).max(200).default('Izoh'),
      tooth: z.string().trim().max(100).optional() }).parse(req.body);
    return tx(null, async (c) => {
      const p = await patient(c, b.patient_id, b.org_id);
      // So'rov takrorlansa (tarmoq uzilishi) ikkinchi karta ochilmasin.
      const dup = await one<any>(c, `select record_id from mcp_patient_log where patient_id = $1 and kind = 'history' and record_title = $2 and record_text = $3
                                        and record_id is not null and created_at > now() - interval '10 minutes'`, [p.id, b.title, b.text]);
      if (dup) return { ok: true, bemor: p.full_name, yozuv_id: dup.record_id, takror: true };
      const r = await one<any>(c, `insert into treatment_records (org_id, branch_id, patient_id, title, tooth, description) values ($1, $2, $3, $4, $5, $6) returning id`,
        [b.org_id, p.home_branch_id, p.id, b.title, b.tooth || null, b.text]);
      await c.query(`insert into mcp_patient_log (org_id, patient_id, kind, summary, record_id, record_title, record_text, who)
                     values ($1, $2, 'history', $3, $4, $5, $6, $7)`, [b.org_id, p.id, `${b.title}: ${b.text}`, r.id, b.title, b.text, b.who]);
      return { ok: true, bemor: p.full_name, yozuv_id: r.id };
    });
  });

  app.post('/api/mcp/patient-recall', limit, async (req) => {
    requireMcp(req);
    const b = z.object({ ...Base, date: z.string().date('Sana YYYY-MM-DD ko‘rinishida bo‘lsin').nullable() }).parse(req.body);
    return tx(null, async (c) => {
      const p = await patient(c, b.patient_id, b.org_id);
      if (p.recall_on === b.date) return { ok: true, bemor: p.full_name, ozgardi: false, chaqirish_sanasi: p.recall_on };
      if (b.date) {
        const t = await one<any>(c, `select $1::date < current_date past, $1::date > current_date + interval '5 years' far`, [b.date]);
        if (t.past) throw bad('Chaqirish sanasi o‘tib ketgan kun bo‘lmasin');
        if (t.far) throw bad('Chaqirish sanasi juda uzoq (5 yilgacha)');
      }
      await c.query('update patients set recall_on = $2 where id = $1', [p.id, b.date]);
      const d = (x: string | null) => (x ? x.split('-').reverse().join('.') : 'sana yo‘q');
      const summary = `${d(p.recall_on)} → ${d(b.date)}`;
      await c.query(`insert into mcp_patient_log (org_id, patient_id, kind, summary, old_recall_on, new_recall_on, old_recall_set_at, who)
                     values ($1, $2, 'recall', $3, $4, $5, $6, $7)`, [b.org_id, p.id, summary, p.recall_on, b.date, p.recall_set_at, b.who]);
      return { ok: true, bemor: p.full_name, ozgardi: true, avvalgi: p.recall_on, chaqirish_sanasi: b.date };
    });
  });

  // Dasturda: jurnal va bekor qilish.
  app.get('/api/mcp-patient-log', async (req) => {
    const m = requireMember(req);
    if (!can(m, 'patients.edit')) throw forbidden();
    return many(pool, `select l.id, l.patient_id, p.full_name, l.kind, l.summary, l.who, l.created_at, l.reverted_at,
                              l.kind = 'history' and l.record_id is null and l.reverted_at is null as gone
                         from mcp_patient_log l join patients p on p.id = l.patient_id
                        where l.org_id = $1 and p.deleted_at is null order by l.created_at desc limit 200`, [m.org_id]);
  });

  app.post<{ Params: { id: string } }>('/api/mcp-patient-log/:id/revert', async (req) => {
    const m = requireMember(req);
    if (!can(m, 'patients.edit')) throw forbidden();
    const id = z.string().uuid().parse(req.params.id);
    return tx(m.user_id, async (c) => {
      const l = await one<any>(c, 'select *, old_recall_on::text old_recall_on, new_recall_on::text new_recall_on from mcp_patient_log where id = $1 and org_id = $2 for update', [id, m.org_id]);
      if (!l) throw notFound();
      if (l.reverted_at) throw bad('Bu yozuv allaqachon bekor qilingan');
      if (l.kind === 'status') {
        const p = await patient(c, l.patient_id, m.org_id);
        if (!same(p.status_ids, l.new_status_ids)) throw bad('Statuslar shundan keyin yana o‘zgargan — bemor kartasida qo‘lda to‘g‘rilang');
        await c.query('update patients set status_ids = $2 where id = $1', [p.id, l.old_status_ids]);
        // Trigger eslatish vaqtini bugunga qo'yadi — asl vaqtini qaytaramiz.
        await c.query('update patients set reminder_since = $2 where id = $1', [p.id, l.old_reminder_since]);
      } else if (l.kind === 'recall') {
        const p = await patient(c, l.patient_id, m.org_id);
        if (p.recall_on !== l.new_recall_on) throw bad('Chaqirish sanasi shundan keyin yana o‘zgargan — bemor kartasida qo‘lda to‘g‘rilang');
        await c.query('update patients set recall_on = $2 where id = $1', [p.id, l.old_recall_on]);
        // Trigger belgilangan vaqtni bugunga qo'yadi — asl vaqtini qaytaramiz.
        await c.query('update patients set recall_set_at = $2 where id = $1', [p.id, l.old_recall_set_at]);
      } else {
        const r = await one<any>(c, `select r.title, r.description, exists (select 1 from record_comments k where k.record_id = r.id)
                                            or exists (select 1 from record_files f where f.record_id = r.id) used
                                       from treatment_records r where r.id = $1 for update`, [l.record_id]);
        if (!r) throw bad('Yozuv tarixdan allaqachon o‘chirilgan');
        if (r.used || r.title !== l.record_title || r.description !== l.record_text) throw bad('Bu yozuvni xodim to‘ldirgan yoki o‘zgartirgan — kerak bo‘lsa, bemor tarixida qo‘lda o‘chiring');
        await c.query('delete from treatment_records where id = $1', [l.record_id]);
      }
      await c.query('update mcp_patient_log set reverted_at = now(), reverted_by = $2 where id = $1', [l.id, m.user_id]);
      return { ok: true };
    });
  });
}
