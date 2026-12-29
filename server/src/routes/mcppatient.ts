// Claude (MCP) uchun bemor kartasiga yozish: status qo'shish/olib tashlash, davolash tarixiga yozuv qo'shish, keyingi chaqirish sanasi, jadvalga qabul yozish,
// kartadagi ma'lumotlarni tahrirlash va yangi karta ochish.
//   * Bir chaqiruv — bitta bemor. Mavjud qabullar, akt va pulga (chegirma va to'lovchi ham) tegmaydi.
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

// Claude tahrirlashi mumkin bo'lgan maydonlar. Chegirma, to'lovchi, kurator va karta raqami ataylab yo'q.
const LABEL = { last_name: 'Familiya', first_name: 'Ism', middle_name: 'Otasining ismi', phone: 'Telefon', phone2: 'Telefon 2', birth_date: 'Tug‘ilgan sana', gender: 'Jinsi',
  address: 'Manzil', email: 'Email', important_info: 'Muhim ma’lumot', notes: 'Izoh', home_branch_id: 'Asosiy filial' } as const;
type Field = keyof typeof LABEL;
const FIELDS = Object.keys(LABEL) as Field[];
const PCOLS = FIELDS.map((f) => (f === 'birth_date' ? 'birth_date::text birth_date' : f)).join(', ');
// Bazada telefon 998XXXXXXXXX ko'rinishida.
const Phone = z.string().max(40).transform((s, ctx) => {
  const d = s.replace(/\D/g, '');
  if (!d) return null;
  if (d.length === 9) return '998' + d;
  if (d.length === 12 && d.startsWith('998')) return d;
  ctx.addIssue({ code: 'custom', message: 'Telefon raqami noto‘g‘ri (+998 va 9 ta raqam)' });
  return z.NEVER;
});
const text = (n: number) => z.string().trim().max(n).transform((s) => s || null);
const Name = z.string().trim().min(1, 'Ism va familiya bo‘sh bo‘lmasin').max(80);
const Card = z.object({
  last_name: Name, first_name: Name, middle_name: z.string().trim().max(80), phone: Phone.nullable(), phone2: Phone.nullable(),
  birth_date: z.string().date('Tug‘ilgan sana YYYY-MM-DD ko‘rinishida bo‘lsin').refine((s) => s >= '1900-01-01' && s <= new Date().toISOString().slice(0, 10), 'Tug‘ilgan sana noto‘g‘ri').nullable(),
  gender: z.enum(['male', 'female']).nullable(), address: text(300).nullable(), email: text(200).nullable(), important_info: text(1000).nullable(), notes: text(3000).nullable(),
  home_branch_id: z.string().uuid(),
}).partial().strict();
const branchName = async (c: any, id: string | null, org: string) => (id ? (await one<any>(c, 'select name from branches where id = $1 and org_id = $2', [id, org]))?.name ?? null : null);
const phoneOwner = (c: any, org: string, phone: string | null | undefined, not: string | null) => (phone
  ? one<any>(c, `select id, full_name, card_number from patients where org_id = $1 and deleted_at is null and (phone = $2 or phone2 = $2) and ($3::uuid is null or id <> $3) limit 1`, [org, phone, not]) : null);
const nameKey = (s: string) => s.toLowerCase().replace(/[ʻʼ‘’`'´]/g, "'").split(/\s+/).filter(Boolean).sort().join(' ');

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

  app.post('/api/mcp/patient-edit', limit, async (req) => {
    requireMcp(req);
    const b = z.object({ ...Base, fields: Card }).parse(req.body);
    return tx(null, async (c) => {
      const p = await patient(c, b.patient_id, b.org_id);
      const cur = await one<any>(c, `select ${PCOLS} from patients where id = $1`, [p.id]);
      const ch = FIELDS.filter((f) => b.fields[f] !== undefined && (b.fields[f] || null) !== (cur[f] || null));
      if (!ch.length) return { ok: true, bemor: p.full_name, ozgardi: false };
      if (ch.includes('home_branch_id') && !(await one(c, 'select 1 from branches where id = $1 and org_id = $2 and not archived', [b.fields.home_branch_id, b.org_id]))) throw notFound('Filial topilmadi');
      const twin = ch.includes('phone') ? await phoneOwner(c, b.org_id, b.fields.phone, p.id) : null;
      const oldV: Record<string, unknown> = {}, newV: Record<string, unknown> = {}, words: string[] = [];
      for (const f of ch) {
        oldV[f] = cur[f]; newV[f] = b.fields[f];
        const show = async (v: any) => (f === 'home_branch_id' ? await branchName(c, v, b.org_id) : f === 'gender' ? { male: 'erkak', female: 'ayol' }[v as string] : v) || '—';
        words.push(`${LABEL[f]}: ${await show(cur[f])} → ${await show(b.fields[f])}`);
      }
      await c.query(`update patients set ${ch.map((f, i) => `${f} = $${i + 2}`).join(', ')} where id = $1`, [p.id, ...ch.map((f) => newV[f])]);
      const now = await one<any>(c, 'select full_name from patients where id = $1', [p.id]);
      await c.query(`insert into mcp_patient_log (org_id, patient_id, kind, summary, old_vals, new_vals, who) values ($1, $2, 'edit', $3, $4, $5, $6)`,
        [b.org_id, p.id, words.join('\n'), JSON.stringify(oldV), JSON.stringify(newV), b.who]);
      return { ok: true, bemor: now.full_name, ozgardi: true, ozgarishlar: words, ...(twin ? { ogohlantirish: `Bu telefon ${twin.full_name} (№${twin.card_number}) kartasida ham bor` } : {}) };
    });
  });

  // Yangi karta. O'xshash bemor bo'lsa — rad etiladi (force bilan ochiladi: oila a'zolari telefoni bir xil bo'lishi mumkin).
  app.post('/api/mcp/patient-create', limit, async (req) => {
    requireMcp(req);
    const b = z.object({ org_id: Base.org_id, who: Base.who, force: z.boolean().default(false), fields: Card.required({ last_name: true, first_name: true, home_branch_id: true }) }).parse(req.body);
    return tx(null, async (c) => {
      await c.query(`select pg_advisory_xact_lock(hashtext('mcp-patient' || $1))`, [b.org_id]);
      const br = await one<any>(c, 'select name from branches where id = $1 and org_id = $2 and not archived', [b.fields.home_branch_id, b.org_id]);
      if (!br) throw notFound('Filial topilmadi');
      const f = FIELDS.filter((k) => b.fields[k] !== undefined && b.fields[k] !== null);
      const vals = Object.fromEntries(f.map((k) => [k, b.fields[k]]));
      // So'rov takrorlansa (tarmoq uzilishi) — o'sha karta qaytadi.
      const again = await one<any>(c, `select p.id, p.full_name, p.card_number from mcp_patient_log l join patients p on p.id = l.patient_id
                                        where l.org_id = $1 and l.kind = 'create' and l.reverted_at is null and p.deleted_at is null and l.new_vals = $2::jsonb and l.created_at > now() - interval '10 minutes'`, [b.org_id, JSON.stringify(vals)]);
      if (again) return { ok: true, bemor_id: again.id, bemor: again.full_name, karta: again.card_number, takror: true };
      if (!b.force) {
        const key = nameKey(`${b.fields.last_name} ${b.fields.first_name}`);
        const twin = await phoneOwner(c, b.org_id, b.fields.phone, null)
          ?? (await many<any>(c, 'select full_name, last_name, first_name, card_number from patients where org_id = $1 and deleted_at is null', [b.org_id])).find((x) => nameKey(`${x.last_name} ${x.first_name}`) === key);
        if (twin) throw bad(`O‘xshash bemor bor: ${twin.full_name} (№${twin.card_number}). Foydalanuvchi bu boshqa odam desa — baribir: true bilan chaqiring`);
      }
      const p = await one<any>(c, `insert into patients (org_id, ${f.join(', ')}) values ($1, ${f.map((_, i) => `$${i + 2}`).join(', ')}) returning id, full_name, card_number`, [b.org_id, ...f.map((k) => vals[k])]);
      await c.query(`insert into mcp_patient_log (org_id, patient_id, kind, summary, new_vals, who) values ($1, $2, 'create', $3, $4, $5)`,
        [b.org_id, p.id, `Karta №${p.card_number}, ${br.name}${b.fields.phone ? `, +${b.fields.phone}` : ''}`, JSON.stringify(vals), b.who]);
      return { ok: true, bemor_id: p.id, bemor: p.full_name, karta: p.card_number, filial: br.name };
    });
  });

  // Jadvalga yangi qabul. Band vaqt, ish vaqtidan tashqari va o'tgan vaqt — rad etiladi.
  app.post('/api/mcp/patient-visit', limit, async (req) => {
    requireMcp(req);
    const b = z.object({ ...Base, doctor_id: z.string().uuid(), room_id: z.string().uuid().optional(), branch_id: z.string().uuid().optional(),
      at: z.string().regex(/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}$/, 'Vaqt YYYY-MM-DDTHH:MM ko‘rinishida bo‘lsin').refine((s) => !Number.isNaN(+new Date(`${s.replace(' ', 'T')}:00Z`)) && new Date(`${s.replace(' ', 'T')}:00Z`).toISOString().startsWith(s.replace(' ', 'T')), 'Bunday sana-vaqt yo‘q'),
      minutes: z.number().int().min(10).max(480).default(60), comment: z.string().trim().max(1000).optional() }).parse(req.body);
    return tx(null, async (c) => {
      // Ikki so'rov bir vaqtda kelib bitta joyni band qilmasin.
      await c.query(`select pg_advisory_xact_lock(hashtext('mcp-visit' || $1))`, [b.org_id]);
      const p = await patient(c, b.patient_id, b.org_id);
      const doc = await one<any>(c, `select m.user_id, m.full_name, m.role = 'owner' or m.all_branches as everywhere,
                                            coalesce((select array_agg(mb.branch_id) from member_branches mb where mb.member_id = m.id), '{}') branches
                                       from members m where m.org_id = $1 and m.user_id = $2 and m.is_active and m.role in ('doctor', 'owner')`, [b.org_id, b.doctor_id]);
      if (!doc) throw notFound('Shifokor topilmadi');
      const room = b.room_id ? await one<any>(c, 'select id, name, branch_id from rooms where id = $1 and org_id = $2 and is_active', [b.room_id, b.org_id]) : null;
      if (b.room_id && !room) throw notFound('Kreslo topilmadi');
      if (room && b.branch_id && room.branch_id !== b.branch_id) throw bad('Bu kreslo boshqa filialda');
      const works = (id: string | null) => !!id && (doc.everywhere || doc.branches.includes(id));
      const branchId = room?.branch_id ?? b.branch_id ?? (!doc.everywhere && doc.branches.length === 1 ? doc.branches[0] : works(p.home_branch_id) ? p.home_branch_id : null);
      if (!branchId) throw bad('Qaysi filialga yozish aniq emas — filial_id yoki kreslo_id ni bering');
      if (!works(branchId)) throw bad(`${doc.full_name} bu filialda ishlamaydi`);
      const t = await one<any>(c, `select b.name, s.a, s.z, to_char(s.a, 'DD.MM.YYYY HH24:MI') label, to_char(s.z, 'HH24:MI') till, s.a < now() past, s.a > now() + interval '1 year' far,
                                          s.a::date = s.z::date and s.a::time >= b.work_start and s.z::time <= b.work_end inside,
                                          to_char(b.work_start, 'HH24:MI') ws, to_char(b.work_end, 'HH24:MI') we
                                     from branches b, lateral (select $3::timestamp::timestamptz a, $3::timestamp::timestamptz + make_interval(mins => $4) z) s
                                    where b.id = $1 and b.org_id = $2 and not b.archived`, [branchId, b.org_id, b.at, b.minutes]);
      if (!t) throw notFound('Filial topilmadi');
      const answer = (v: any, roomName: string | null, extra = {}) => ({ ok: true, bemor: p.full_name, shifokor: doc.full_name, filial: t.name, kreslo: roomName, vaqt: `${t.label} – ${t.till}`, qabul_id: v.id, ...extra });
      // So'rov takrorlansa (tarmoq uzilishi) — o'sha qabulning o'zi qaytadi.
      const dup = await one<any>(c, `select v.id, r.name room from mcp_patient_log l join visits v on v.id = l.visit_id left join rooms r on r.id = v.room_id
                                      where l.patient_id = $1 and l.kind = 'visit' and v.doctor_id = $2 and v.starts_at = $3 and v.ends_at = $4 and v.branch_id = $5
                                        and ($6::uuid is null or v.room_id = $6) and l.created_at > now() - interval '10 minutes'`, [p.id, doc.user_id, t.a, t.z, branchId, room?.id ?? null]);
      if (dup) return answer(dup, dup.room, { takror: true });
      if (t.past) throw bad('Bu vaqt o‘tib ketgan');
      if (t.far) throw bad('Vaqt juda uzoq (1 yilgacha)');
      if (!t.inside) throw bad(`${t.name} filialining ish vaqti ${t.ws} – ${t.we}`);

      const busy = await many<any>(c, `select v.patient_id, v.doctor_id, v.room_id, v.branch_id, to_char(v.starts_at, 'HH24:MI') || ' – ' || to_char(v.ends_at, 'HH24:MI') span
                                         from visits v where v.org_id = $1 and v.starts_at < $3 and v.ends_at > $2 and v.status not in ('cancelled', 'no_show', 'moved')`, [b.org_id, t.a, t.z]);
      const mine = busy.find((v) => v.patient_id === p.id);
      if (mine) throw bad(`Bemorning shu vaqtda boshqa qabuli bor (${mine.span})`);
      const his = busy.find((v) => v.doctor_id === doc.user_id);
      if (his) throw bad(`${doc.full_name} shu vaqtda band (${his.span})`);
      const closed = await many<any>(c, `select room_id, reason, to_char(starts_at, 'HH24:MI') || ' – ' || to_char(ends_at, 'HH24:MI') span from time_reservations
                                          where org_id = $1 and branch_id = $2 and starts_at < $4 and ends_at > $3`, [b.org_id, branchId, t.a, t.z]);
      const why = (id: string) => {
        const v = busy.find((x) => x.room_id === id), r = closed.find((x) => !x.room_id || x.room_id === id);
        return v ? `band (${v.span})` : r ? `yopilgan: ${r.reason} (${r.span})` : null;
      };
      // Kreslo aytilmasa: shifokorning odatdagi kreslosi, bo'lmasa — birinchi bo'shi.
      const rooms = room ? [room] : await many<any>(c, `select r.id, r.name from rooms r where r.branch_id = $1 and r.org_id = $2 and r.is_active
          order by exists (select 1 from member_branches mb join members m on m.id = mb.member_id where m.user_id = $3 and m.org_id = $2 and mb.default_room_id = r.id) desc, r.position, r.name`, [branchId, b.org_id, doc.user_id]);
      const free = rooms.find((r) => !why(r.id));
      if (!free) throw bad(room ? `${room.name} shu vaqtda ${why(room.id)}` : 'Shu vaqtda bo‘sh kreslo yo‘q');

      const v = await one<any>(c, `insert into visits (org_id, branch_id, patient_id, doctor_id, room_id, starts_at, ends_at, status, comment)
                                   values ($1, $2, $3, $4, $5, $6, $7, 'planned', $8) returning id`, [b.org_id, branchId, p.id, doc.user_id, free.id, t.a, t.z, b.comment || null]);
      await c.query(`insert into mcp_patient_log (org_id, patient_id, kind, summary, visit_id, visit_snap, who)
                     select $1, $2, 'visit', $3, v.id, to_jsonb(v), $4 from visits v where v.id = $5`,
        [b.org_id, p.id, `${t.label} – ${t.till}, ${doc.full_name}, ${t.name}, ${free.name}${b.comment ? `\n${b.comment}` : ''}`, b.who, v.id]);
      return answer(v, free.name);
    });
  });

  // Dasturda: jurnal va bekor qilish.
  app.get('/api/mcp-patient-log', async (req) => {
    const m = requireMember(req);
    if (!can(m, 'patients.edit')) throw forbidden();
    return many(pool, `select l.id, l.patient_id, p.full_name, l.kind, l.summary, l.who, l.created_at, l.reverted_at,
                              l.reverted_at is null and (l.kind = 'history' and l.record_id is null or l.kind = 'visit' and l.visit_id is null or p.deleted_at is not null) as gone
                         from mcp_patient_log l join patients p on p.id = l.patient_id
                        where l.org_id = $1 and (p.deleted_at is null or l.kind = 'create') order by l.created_at desc limit 200`, [m.org_id]);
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
      } else if (l.kind === 'visit') {
        const v = await one<any>(c, `select v.branch_id, to_jsonb(v) @> $2::jsonb as same, exists (select 1 from visit_items i where i.visit_id = v.id)
                                            or exists (select 1 from acts a where a.visit_id = v.id) or exists (select 1 from treatment_records r where r.visit_id = v.id) used
                                       from visits v where v.id = $1 for update`, [l.visit_id, JSON.stringify(l.visit_snap)]);
        if (!v) throw bad('Qabul jadvaldan allaqachon o‘chirilgan');
        if (!can(m, 'schedule.edit', v.branch_id)) throw forbidden();
        if (v.used || !v.same) throw bad('Bu qabulni xodim o‘zgartirgan — kerak bo‘lsa, jadvalda qo‘lda bekor qiling');
        await c.query('delete from visits where id = $1', [l.visit_id]);
      } else if (l.kind === 'edit') {
        await patient(c, l.patient_id, m.org_id);
        const cur = await one<any>(c, `select ${PCOLS} from patients where id = $1`, [l.patient_id]);
        const ch = FIELDS.filter((f) => f in l.new_vals);
        const moved = ch.filter((f) => (cur[f] || null) !== (l.new_vals[f] || null));
        if (moved.length) throw bad(`${moved.map((f) => LABEL[f]).join(', ')} shundan keyin yana o‘zgargan — bemor kartasida qo‘lda to‘g‘rilang`);
        await c.query(`update patients set ${ch.map((f, i) => `${f} = $${i + 2}`).join(', ')} where id = $1`, [l.patient_id, ...ch.map((f) => l.old_vals[f])]);
      } else if (l.kind === 'create') {
        const p = await patient(c, l.patient_id, m.org_id);
        // Kartaga biror narsa yozilgan bo'lsa — o'chirilmaydi. Karta bazada qoladi (deleted_at), faqat ro'yxatlardan ketadi.
        const used = await one<any>(c, `select exists (select 1 from visits where patient_id = $1) or exists (select 1 from acts where patient_id = $1) or exists (select 1 from money_moves where patient_id = $1)
            or exists (select 1 from treatment_plans where patient_id = $1) or exists (select 1 from treatment_records where patient_id = $1) or exists (select 1 from record_files where patient_id = $1)
            or exists (select 1 from patient_notes where patient_id = $1) or exists (select 1 from reminders where patient_id = $1) or exists (select 1 from lab_orders where patient_id = $1) used`, [p.id]);
        if (used.used) throw bad('Bu kartaga qabul, to‘lov yoki boshqa yozuv qo‘shilgan — avval ularni bekor qiling');
        await c.query('update patients set deleted_at = now() where id = $1', [p.id]);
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
