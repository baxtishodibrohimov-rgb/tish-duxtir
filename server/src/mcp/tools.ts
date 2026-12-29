// Claude uchun toollar. Hammasi faqat o'qiydi (bittasidan tashqari: mahsulot_rasmini_qoyish — API orqali); summalar so'mda (butun son), vaqt Toshkent bo'yicha.
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { rows, first, read, safeSelect, MAX_ROWS } from './db.js';
import { imageToken } from './token.js';

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Sana YYYY-MM-DD ko‘rinishida bo‘lsin');
const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

const MEMBER = (col: string) => `(select full_name from members where user_id = ${col} and org_id = $1 limit 1)`;
const BILLED = `(coalesce((select sum(ai.qty * ai.price) from acts a join act_items ai on ai.act_id = a.id where a.patient_id = p.id and a.status = 'closed'), 0)
  - coalesce((select sum(a.discount) from acts a where a.patient_id = p.id and a.status = 'closed'), 0))`;
const PAID = `coalesce((select sum(case when m.kind = 'income' then m.amount when m.kind = 'refund' then -m.amount else 0 end) from money_moves m where m.patient_id = p.id), 0)`;
// Filtr: id (uuid) yoki nomining bir qismi.
const byName = (idCol: string, nameCol: string, n: number) => `($${n}::text is null or ${idCol}::text = $${n} or ${nameCol} ilike '%' || $${n} || '%')`;
const DOCTOR = (col: string, n: number) =>
  `($${n}::text is null or ${col} in (select user_id from members where org_id = $1 and (user_id::text = $${n} or full_name ilike '%' || $${n} || '%')))`;

function today() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tashkent' }).format(new Date());
}

function out(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data) }] };
}

function fail(e: unknown) {
  const msg = e instanceof Error ? e.message : String(e);
  const hint = /statement timeout|canceling statement/i.test(msg) ? ' (5 soniyalik chegara — so‘rovni toraytiring yoki sana oralig‘ini qisqartiring)' : '';
  return { isError: true, content: [{ type: 'text' as const, text: `Xato: ${msg}${hint}` }] };
}

function wrap<A>(fn: (a: A) => Promise<unknown>) {
  return async (a: A) => {
    try { return out(await fn(a)); } catch (e) { return fail(e); }
  };
}

/** Bemorni topish: uuid, karta raqami yoki aniq bitta ism. */
async function findPatient(org: string, key: string) {
  const k = key.trim();
  if (/^[0-9a-f-]{36}$/i.test(k)) return first(`select id from patients where org_id = $1 and id = $2::uuid`, [org, k]);
  if (/^\d{1,8}$/.test(k)) {
    const r = await first(`select id from patients where org_id = $1 and (card_number = $2 or card_number = lpad($2, 4, '0')) and deleted_at is null`, [org, k]);
    if (r) return r;
  }
  const found = await rows(`select id, card_number, full_name from patients where org_id = $1 and deleted_at is null and full_name ilike '%' || $2 || '%' order by full_name limit 10`, [org, k]);
  if (found.length === 1) return found[0];
  if (found.length > 1) throw new Error(`Bir nechta bemor topildi, aniqroq yozing yoki karta raqamini bering: ${found.map((f) => `${f.card_number} ${f.full_name}`).join('; ')}`);
  return null;
}

export function registerTools(server: McpServer, org: string) {
  // SDK ning umumiy turlari tsc ni juda chuqur ichkariga olib ketadi — oddiy turdagi o'ram.
  const reg = server.registerTool.bind(server) as unknown as (name: string, cfg: Record<string, unknown>, cb: (a: any) => Promise<unknown>) => void;
  // ------------------------------------------------------------------ yozish amallari (API orqali)
  const post = async (path: string, body: Record<string, unknown>) => {
    const pw = decodeURIComponent(new URL(process.env.MCP_DATABASE_URL ?? '').password);
    const r = await fetch(`${process.env.MCP_API_URL || 'http://api:3000'}/api/mcp/${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${imageToken(pw)}` }, signal: AbortSignal.timeout(28_000),
      body: JSON.stringify({ org_id: org, ...body }),
    }).catch(() => { throw new Error('Dastur serveri javob bermadi'); });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error ?? `Dastur xatosi (${r.status})`);
    return j;
  };
  // Baza ulanishi bu yerda ham faqat o'qiydi: rasmni API servisi yuklab oladi, tekshiradi va saqlaydi.
  reg('mahsulot_rasmini_qoyish', {
    title: 'Ombordagi tovarga rasm qo‘yish',
    description: `Ombordagi bitta tovarga rasm qo'yadi: internetdagi havoladan (rasm_url) yoki tayyor fayldan (rasm_base64, masalan chizilgan PNG) — ikkalasidan bittasi. Qoldiq, narx va pulga tegmaydi.
Xodim qo'ygan rasm turgan tovarda faqat almashtirish: true bilan ishlaydi — buni foydalanuvchi shu tovar rasmini almashtirishni so'ragandagina bering. Eski rasm saqlanadi, dasturda qaytariladi.
Faqat foydalanuvchi aniq so'raganda chaqiring. Avval rasmni o'zingiz ko'rib, aynan shu tovar (brend, turi, o'lchami) ekanini tekshiring; ishonchingiz komil bo'lmasa — qo'ymang va foydalanuvchiga ayting.
Rasmsizlar ro'yxati: sql_sorov — select p.id, p.name, b.name brend, p.sku from products p left join brands b on b.id = p.brand_id where not p.archived and p.image_path is null.
rasm_url — rasm faylining o'ziga to'g'ridan-to'g'ri https havola (JPG, PNG, WEBP, 5 MB gacha), sahifa havolasi emas. rasm_base64 — JPG/PNG/WEBP fayl, 700 KB gacha (SVG emas); eng uzun tomoni 1000 piksel yetarli. Har biri jurnalga yoziladi, dasturda qaytarish yoki olib tashlash mumkin.`,
    inputSchema: { mahsulot_id: z.string().uuid().describe('products.id'), rasm_url: z.string().url().max(2000).optional().describe('Rasm fayliga https havola'),
      rasm_base64: z.string().max(1_000_000).optional().describe('Rasm faylining base64 ko‘rinishi (data:image/png;base64, bilan ham mumkin)'),
      almashtirish: z.boolean().optional().describe('true — xodim qo‘ygan rasm ham almashadi (eskisi saqlanadi)'), kim: z.string().max(100).optional().describe('Jurnal uchun: kim qo‘ydi, masalan "Claude"') },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  }, wrap(async (a: { mahsulot_id: string; rasm_url?: string; rasm_base64?: string; almashtirish?: boolean; kim?: string }) => {
    return post('product-image', { product_id: a.mahsulot_id, url: a.rasm_url, data: a.rasm_base64, replace: a.almashtirish ?? false, who: a.kim?.trim() || 'Claude' });
  }));

  const WR = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  const KIM = z.string().max(100).optional().describe('Jurnal uchun: kim yozdi, masalan "Claude"');
  reg('bemor_statusini_ozgartirish', {
    title: 'Bemor statusini o‘zgartirish',
    description: `Bitta bemorga status qo'shadi yoki undan olib tashlaydi (Ortodontiya, "3 oydan keyin eslatish" va h.k.). Boshqa hech narsaga tegmaydi.
Eslatish statusi bittagina bo'ladi: yangisi eskisining o'rniga tushadi va muddat bugundan sanaladi.
Faqat foydalanuvchi aniq so'raganda chaqiring. Bemorni bemor_qidirish bilan toping; bir nechta o'xshash bemor chiqsa — qaysi biri ekanini so'rang. Statuslar id'si — klinika_royxatlari.
Har o'zgarish jurnalga yoziladi, dasturda bekor qilinadi: Bemorlar → «Claude yozuvlari».`,
    inputSchema: { bemor_id: z.string().uuid().describe('patients.id'), status_id: z.string().uuid().describe('klinika_royxatlari → statuslar.id'),
      amal: z.enum(['qoshish', 'olib_tashlash']), kim: KIM },
    annotations: WR,
  }, wrap(async (a: { bemor_id: string; status_id: string; amal: string; kim?: string }) =>
    post('patient-status', { patient_id: a.bemor_id, status_id: a.status_id, on: a.amal === 'qoshish', who: a.kim?.trim() || 'Claude' })));

  reg('bemor_chaqirish_sanasi', {
    title: 'Bemorning keyingi chaqirish sanasini o‘zgartirish',
    description: `Bitta bemorning keyingi chaqirish (kelish) sanasini qo'yadi, o'zgartiradi yoki olib tashlaydi. Bu qabul (vizit) yaratmaydi (buning uchun qabul_yozish) — bemor shu sanada chaqiriladiganlar ro'yxatiga tushadi.
Sana qo'yilsa, bemor eslatish statusi bo'yicha emas, shu sana bo'yicha chaqiriladi.
Faqat foydalanuvchi aniq so'raganda chaqiring. Bemorni bemor_qidirish bilan toping; bir nechta o'xshash bemor chiqsa — qaysi biri ekanini so'rang. Hozirgi sana — bemor_kartasi → chaqirish_sanasi.
Har o'zgarish jurnalga yoziladi, dasturda bekor qilinadi: Bemorlar → «Claude yozuvlari».`,
    inputSchema: { bemor_id: z.string().uuid().describe('patients.id'), sana: z.string().date().nullable().describe('YYYY-MM-DD, bugundan boshlab; null — sanani olib tashlash'), kim: KIM },
    annotations: WR,
  }, wrap(async (a: { bemor_id: string; sana: string | null; kim?: string }) =>
    post('patient-recall', { patient_id: a.bemor_id, date: a.sana, who: a.kim?.trim() || 'Claude' })));

  reg('qabul_yozish', {
    title: 'Bemorni qabulga yozish',
    description: `Jadvalga bitta yangi qabul (vizit) yozadi: bemor, shifokor, sana-vaqt. Mavjud qabullarni ko'chirmaydi va o'zgartirmaydi.
Rad etadi: shifokor, kreslo yoki bemorning o'zi shu vaqtda band bo'lsa, vaqt yopilgan, filial ish vaqtidan tashqari yoki o'tib ketgan bo'lsa. Bo'sh vaqtni oldin qabullar tooli bilan ko'ring.
Faqat foydalanuvchi aniq so'raganda chaqiring; bemor, shifokor, kun va soat aniq bo'lmasa — so'rang, o'zingizdan tanlamang. Rad etilsa — boshqa vaqtga o'zingizcha yozmang, foydalanuvchiga ayting.
Bemor — bemor_qidirish (o'xshash bemorlar chiqsa so'rang), shifokor, kreslo va filial id'si — klinika_royxatlari. Bemorga xabar yuborilmaydi.
Jurnalga yoziladi, dasturda bekor qilinadi: Bemorlar → «Claude yozuvlari».`,
    inputSchema: { bemor_id: z.string().uuid().describe('patients.id'), shifokor_id: z.string().uuid().describe('klinika_royxatlari → xodimlar.id'),
      vaqt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/).describe('Boshlanishi, Toshkent vaqti: YYYY-MM-DDTHH:MM'),
      davomiyligi: z.number().int().min(10).max(480).optional().describe('Daqiqa, standart 60'),
      kreslo_id: z.string().uuid().optional().describe('Aytilmasa — shifokorning odatdagi yoki birinchi bo‘sh kreslosi'),
      filial_id: z.string().uuid().optional().describe('Shifokor bir nechta filialda ishlasa kerak bo‘ladi'),
      izoh: z.string().max(1000).optional().describe('Qabul izohi, masalan shikoyati'), kim: KIM },
    annotations: WR,
  }, wrap(async (a: { bemor_id: string; shifokor_id: string; vaqt: string; davomiyligi?: number; kreslo_id?: string; filial_id?: string; izoh?: string; kim?: string }) =>
    post('patient-visit', { patient_id: a.bemor_id, doctor_id: a.shifokor_id, at: a.vaqt, minutes: a.davomiyligi, room_id: a.kreslo_id, branch_id: a.filial_id, comment: a.izoh, who: a.kim?.trim() || 'Claude' })));

  // Bemor kartasi maydonlari: pulga bog'liqlari (chegirma, to'lovchi) ataylab yo'q.
  const CARD = {
    familiya: z.string().max(80).optional(), ism: z.string().max(80).optional(), otasining_ismi: z.string().max(80).optional(),
    telefon: z.string().max(40).optional().describe('+998 90 123 45 67 yoki 9 ta raqam'), telefon2: z.string().max(40).optional(),
    tugilgan_sana: z.string().optional().describe('YYYY-MM-DD'), jinsi: z.enum(['erkak', 'ayol']).optional(),
    manzil: z.string().max(300).optional(), email: z.string().max(200).optional(), muhim_malumot: z.string().max(1000).optional().describe('Allergiya, kasalliklar — jadvalda ogohlantirish bo‘lib chiqadi'),
    izoh: z.string().max(3000).optional(), filial_id: z.string().uuid().optional().describe('Asosiy filial: klinika_royxatlari → filiallar.id'),
  };
  const cardFields = (a: any) => {
    const nul = (v: any) => (v === '' ? null : v);
    return { last_name: a.familiya, first_name: a.ism, middle_name: a.otasining_ismi, phone: a.telefon, phone2: a.telefon2, birth_date: nul(a.tugilgan_sana), gender: a.jinsi && (a.jinsi === 'erkak' ? 'male' : 'female'),
      address: a.manzil, email: a.email, important_info: a.muhim_malumot, notes: a.izoh, home_branch_id: a.filial_id };
  };
  reg('bemor_kartasini_tahrirlash', {
    title: 'Bemor kartasini tahrirlash',
    description: `Bitta bemorning kartasidagi ma'lumotlarni to'g'rilaydi: ism-familiya, telefon, tug'ilgan sana, jinsi, manzil, email, muhim ma'lumot, izoh va asosiy filial. Faqat berilgan maydonlar o'zgaradi; bo'sh matn ("") maydonni tozalaydi (ism, familiya va filialdan tashqari).
izoh va muhim_malumot butunlay almashadi — qo'shish kerak bo'lsa, avval bemor_kartasi bilan eskisini o'qib, birga yozing.
Pul, chegirma va to'lovchiga tegmaydi. Filial o'zgarsa, eski qabul, to'lov va davolash tarixi o'z filialida qoladi. Status — bemor_statusini_ozgartirish, chaqirish sanasi — bemor_chaqirish_sanasi.
Faqat foydalanuvchi aniq so'raganda chaqiring. Bemorni bemor_qidirish bilan toping; bir nechta o'xshash bemor chiqsa — qaysi biri ekanini so'rang.
Jurnalga yoziladi, dasturda bekor qilinadi: Bemorlar → «Claude yozuvlari».`,
    inputSchema: { bemor_id: z.string().uuid().describe('patients.id'), ...CARD, kim: KIM },
    annotations: WR,
  }, wrap(async (a: any) => post('patient-edit', { patient_id: a.bemor_id, fields: cardFields(a), who: a.kim?.trim() || 'Claude' })));

  reg('yangi_bemor', {
    title: 'Yangi bemor kartasi ochish',
    description: `Yangi bemor kartasini ochadi. Familiya, ism va filial shart; karta raqami avtomatik qo'yiladi. Pul, chegirma va to'lovchiga tegmaydi.
Faqat foydalanuvchi aniq so'raganda chaqiring. Avval bemor_qidirish bilan shu bemor yo'qligini tekshiring. Familiya, ism yoki filial aytilmagan bo'lsa — so'rang; ism eshitilishida shubha bo'lsa, yozilishini tasdiqlating.
Shu telefon yoki shu ism-familiya bilan bemor bo'lsa rad etadi. Foydalanuvchi bu boshqa odam ekanini tasdiqlasagina baribir: true bering.
Jurnalga yoziladi, dasturda bekor qilinadi: Bemorlar → «Claude yozuvlari».`,
    inputSchema: { ...CARD, familiya: z.string().min(1).max(80), ism: z.string().min(1).max(80), filial_id: z.string().uuid().describe('Asosiy filial: klinika_royxatlari → filiallar.id'),
      baribir: z.boolean().optional().describe('true — o‘xshash bemor bo‘lsa ham ochilsin'), kim: KIM },
    annotations: { ...WR, idempotentHint: false },
  }, wrap(async (a: any) => post('patient-create', { fields: cardFields(a), force: a.baribir ?? false, who: a.kim?.trim() || 'Claude' })));

  reg('bemor_tarixiga_yozish', {
    title: 'Bemor tarixiga yozuv qo‘shish',
    description: `Bitta bemorning kartasidagi «Davolash tarixi»ga yangi yozuv qo'shadi. Mavjud yozuvlarni o'zgartirmaydi va o'chirmaydi; akt, narx va pulga tegmaydi.
Faqat foydalanuvchi aniq so'raganda chaqiring va faqat u aytgan ma'lumotni yozing — tashxis yoki davolashni o'zingizdan qo'shmang. Bemorni bemor_qidirish bilan toping; bir nechta o'xshash bemor chiqsa — qaysi biri ekanini so'rang.
Yozuv «Claude» nomidan ko'rinadi, jurnalga tushadi va dasturda bekor qilinadi: Bemorlar → «Claude yozuvlari».`,
    inputSchema: { bemor_id: z.string().uuid().describe('patients.id'), matn: z.string().min(1).max(5000).describe('Yozuv matni'),
      sarlavha: z.string().max(200).optional().describe('Qisqa sarlavha, bo‘lmasa "Izoh"'), tish: z.string().max(100).optional().describe('Tish raqam(lar)i, masalan "36" yoki "11, 12"'), kim: KIM },
    annotations: WR,
  }, wrap(async (a: { bemor_id: string; matn: string; sarlavha?: string; tish?: string; kim?: string }) =>
    post('patient-history', { patient_id: a.bemor_id, text: a.matn, title: a.sarlavha?.trim() || undefined, tooth: a.tish?.trim() || undefined, who: a.kim?.trim() || 'Claude' })));

  // ------------------------------------------------------------------ ro'yxatlar
  reg('klinika_royxatlari', {
    title: 'Filiallar, shifokorlar, kreslolar, kassalar',
    description: `Klinikaning ma'lumotnomasi: filiallar, xodimlar (shifokorlar, assistentlar, adminlar — lavozimi bilan), kreslolar/kabinetlar (rooms), kassalar va bemor statuslari.
Qachon: savolda shifokor, kreslo yoki filial nomi bo'lsa va uni aniqlashtirish kerak bo'lsa, yoki "qanday shifokorlar bor", "nechta kreslo" kabi savollarda. Boshqa toollardagi shifokor/kreslo/filial filtriga shu yerdagi nom yoki id ni berish mumkin.`,
    inputSchema: {},
    annotations: RO,
  }, wrap(async () => ({
    filiallar: await rows(`select id, name, address, phone, work_start, work_end, archived from branches where org_id = $1 order by position, name`, [org]),
    xodimlar: await rows(`select m.user_id as id, m.full_name, m.role, m.is_active,
        (select array_agg(b.name order by b.position) from member_branches mb join branches b on b.id = mb.branch_id where mb.member_id = m.id) filiallar
      from members m where m.org_id = $1 order by m.is_active desc, m.role, m.full_name`, [org]),
    kreslolar: await rows(`select r.id, r.name, b.name filial, r.is_active from rooms r join branches b on b.id = r.branch_id where r.org_id = $1 order by b.position, r.position`, [org]),
    kassalar: await rows(`select c.id, c.name, c.method, b.name filial, c.archived from cashboxes c join branches b on b.id = c.branch_id where c.org_id = $1 order by b.position, c.position`, [org]),
    statuslar: await rows(`select id, name, kind, reminder_months from patient_statuses where org_id = $1 order by position`, [org]),
    izoh: 'role: owner=egasi, doctor=shifokor, assistant=assistent, admin=administrator, curator=kurator, storekeeper=omborchi. Kassa method: cash=naqd, terminal, click, bank, other.',
  })));

  // ------------------------------------------------------------------ bemor qidirish
  reg('bemor_qidirish', {
    title: 'Bemor qidirish',
    description: `Bemorni ism-familiya (yoki uning bir qismi), telefon raqami (kamida 4 raqam, istalgan formatda) yoki karta raqami bo'yicha qidiradi.
Qaytaradi: id, karta raqami, F.I.Sh., telefon, tug'ilgan sana, oxirgi va keyingi qabul, qarz (debt > 0 — bemor qarzdor, < 0 — avansi bor). Ko'pi bilan 50 ta.
Qachon: savolda bemor nomi yoki telefoni bo'lsa — avval shu bilan topib, keyin batafsil uchun "bemor_kartasi" ni id bilan chaqiring.`,
    inputSchema: { qidiruv: z.string().min(2).describe('Ism, familiya, telefon (kamida 4 raqam) yoki karta raqami') },
    annotations: RO,
  }, wrap(async ({ qidiruv }: { qidiruv: string }) => {
    const q = qidiruv.trim();
    const digits = q.replace(/\D/g, '');
    const words = q.split(/\s+/).filter((w) => w.length > 0 && !/^\+?\d[\d\s()-]*$/.test(w));
    const byPhone = digits.length >= 4 && words.length === 0;
    const list = await rows(`
      select p.id, p.card_number, p.full_name, p.phone, p.phone2, p.birth_date,
             (select max(v.starts_at) from visits v where v.patient_id = p.id and v.starts_at < now() and v.status not in ('cancelled', 'no_show', 'moved')) oxirgi_qabul,
             (select min(v.starts_at) from visits v where v.patient_id = p.id and v.starts_at >= now() and v.status not in ('cancelled', 'no_show', 'moved')) keyingi_qabul,
             ${BILLED} - ${PAID} as debt
        from patients p
       where p.org_id = $1 and p.deleted_at is null
         and (case when $2 then regexp_replace(coalesce(p.phone, '') || ' ' || coalesce(p.phone2, ''), '\\D', '', 'g') like '%' || $3 || '%'
                                or p.card_number = $3 or p.card_number = lpad($3, 4, '0')
                   else (select bool_and(p.full_name ilike '%' || w || '%') from unnest($4::text[]) w) end)
       order by p.full_name limit 50`, [org, byPhone, digits, words.length ? words : [q]]);
    return { topildi: list.length, bemorlar: list };
  }));

  // ------------------------------------------------------------------ bemor kartasi
  reg('bemor_kartasi', {
    title: 'Bemor kartasi',
    description: `Bitta bemorning to'liq kartasi: shaxsiy ma'lumotlar va statuslar; balans (qilingan ish, to'langan, qarz yoki avans); bajarilgan ishlar (aktlar va ichidagi xizmatlar, tish, shifokor, akt bo'yicha to'langan qism); to'lovlar va qaytarishlar (kassa, turi); qabullar (o'tgan va kelgusi); davolash rejalari; laboratoriya buyurtmalari.
Qachon: aniq bir bemor haqida savol — "qancha qarzi bor", "nima davolangan", "qachon keladi", "qancha to'lagan".
bemor — id (bemor_qidirish natijasidan), karta raqami yoki F.I.Sh. (bitta bemorga mos kelsa).`,
    inputSchema: { bemor: z.string().min(1).describe('Bemor id si, karta raqami yoki F.I.Sh.') },
    annotations: RO,
  }, wrap(async ({ bemor }: { bemor: string }) => {
    const f = await findPatient(org, bemor);
    if (!f) return { xato: 'Bemor topilmadi. Avval bemor_qidirish bilan qidiring.' };
    const id = f.id as string;
    const profil = await first(`
      select p.id, p.card_number, p.full_name, p.phone, p.phone2, p.email, p.birth_date, p.gender, p.address, p.source manba, p.referrer,
             p.important_info muhim, p.notes izoh, p.discount_percent, p.registered_on, p.created_at, p.recall_on chaqirish_sanasi,
             (select name from branches where id = p.home_branch_id) asosiy_filial, ${MEMBER('p.curator_id')} kurator,
             (select array_agg(s.name) from patient_statuses s where s.id = any(p.status_ids)) statuslar,
             ${BILLED} qilingan_ish, ${PAID} tolangan
        from patients p where p.org_id = $1 and p.id = $2`, [org, id]);
    if (!profil) return { xato: 'Bemor topilmadi' };
    const billed = Number(profil.qilingan_ish), paid = Number(profil.tolangan);
    const aktlar = await rows(`
      select a.id, a.act_date sana, a.status, b.name filial, ${MEMBER('a.doctor_id')} shifokor, a.discount chegirma,
             coalesce((select sum(qty * price) from act_items where act_id = a.id), 0) - a.discount summa,
             (select ap.paid from act_paid ap where ap.act_id = a.id) tolangan_qismi,
             (select json_agg(json_build_object('xizmat', ai.name, 'tish', ai.tooth, 'soni', ai.qty, 'narx', ai.price) order by ai.id) from act_items ai where ai.act_id = a.id) xizmatlar
        from acts a join branches b on b.id = a.branch_id
       where a.org_id = $1 and a.patient_id = $2 order by a.act_date desc, a.created_at desc limit 200`, [org, id]);
    const tolovlar = await rows(`
      select m.moved_at vaqt, case m.kind when 'refund' then 'qaytarish' else 'tolov' end turi, m.amount summa,
             c.name kassa, c.method usul, b.name filial, ${MEMBER('m.doctor_id')} shifokor, m.note izoh
        from money_moves m join cashboxes c on c.id = m.cashbox_id join branches b on b.id = m.branch_id
       where m.org_id = $1 and m.patient_id = $2 and m.kind in ('income', 'refund') order by m.moved_at desc limit 200`, [org, id]);
    const qabullar = await rows(`
      select v.starts_at boshlanish, v.ends_at tugash, v.status, b.name filial, r.name kreslo, ${MEMBER('v.doctor_id')} shifokor, v.is_first_visit birinchi, v.comment izoh
        from visits v join branches b on b.id = v.branch_id left join rooms r on r.id = v.room_id
       where v.org_id = $1 and v.patient_id = $2 order by v.starts_at desc limit 100`, [org, id]);
    const rejalar = await rows(`
      select t.plan_date sana, t.title nomi, t.kind, t.approved tasdiqlangan, ${MEMBER('t.doctor_id')} shifokor, t.note izoh,
             (select count(*) from jsonb_array_elements(t.stages) s, jsonb_array_elements(s->'rows') r)::int xizmatlar,
             (select count(*) from jsonb_array_elements(t.stages) s, jsonb_array_elements(s->'rows') r where r->>'status' = 'done')::int bajarilgan
        from treatment_plans t where t.org_id = $1 and t.patient_id = $2 order by t.plan_date desc limit 50`, [org, id]);
    const lab = await rows(`
      select o.number raqam, o.created_at, o.work_name ish, o.tooth tish, o.qty soni, k.name texnik, o.status, o.due_date muddat, o.delivered_at topshirilgan
        from lab_orders o left join counterparties k on k.id = o.technician_id
       where o.org_id = $1 and o.patient_id = $2 order by o.created_at desc limit 100`, [org, id]);
    delete (profil as any).qilingan_ish; delete (profil as any).tolangan;
    return {
      bemor: profil,
      balans: { qilingan_ish: billed, tolangan: paid, qarz: Math.max(0, billed - paid), avans: Math.max(0, paid - billed) },
      aktlar, tolovlar, qabullar, davolash_rejalari: rejalar, lab_buyurtmalar: lab,
      izoh: 'Akt status: closed=yopilgan (hisobga kiradi), draft=qoralama, cancelled=bekor. Qarz = yopilgan aktlar summasi (chegirma ayirilgan) − to‘lovlar (qaytarishlar ayirilgan). Qabul status: planned, confirmed, arrived, completed, no_show (kelmadi), moved, cancelled, booked.',
    };
  }));

  // ------------------------------------------------------------------ qabullar
  reg('qabullar', {
    title: 'Qabullar ro‘yxati',
    description: `Sana oralig'idagi qabullar (jadval yozuvlari): vaqt, bemor, telefon, shifokor, kreslo, filial, holat, izoh. Shifokor, kreslo, filial va holat bo'yicha filtr. Natijada umumiy son va holat/shifokor kesimidagi jamlanma ham bor (ro'yxat 500 tadan oshsa ham jamlanma to'liq).
Qachon: "ertaga kim keladi", "bugun Dr. X nechta bemor qabul qildi", "dekabrda nechta bemor kelmadi", "1-kreslo bandligi".
Filtrlar ixtiyoriy; shifokor/kreslo/filial — id yoki nomning bir qismi. Holat: planned, confirmed, arrived, completed, no_show, moved, cancelled, booked.`,
    inputSchema: {
      dan: DATE.optional().describe('Boshlanish sanasi (YYYY-MM-DD), standart — bugun'),
      gacha: DATE.optional().describe('Tugash sanasi (shu kun ham kiradi), standart — "dan" bilan bir xil'),
      shifokor: z.string().optional().describe('Shifokor id si yoki ismining bir qismi'),
      kreslo: z.string().optional().describe('Kreslo/kabinet id si yoki nomi'),
      filial: z.string().optional().describe('Filial id si yoki nomi'),
      holat: z.string().optional().describe('Qabul holati, masalan completed yoki no_show'),
      bekorlarni_qoshish: z.boolean().optional().describe('true — bekor qilingan (cancelled) va ko‘chirilgan (moved) qabullar ham chiqsin. Standart false'),
    },
    annotations: RO,
  }, wrap(async (a: { dan?: string; gacha?: string; shifokor?: string; kreslo?: string; filial?: string; holat?: string; bekorlarni_qoshish?: boolean }) => {
    const dan = a.dan ?? today(), gacha = a.gacha ?? dan;
    const where = `v.org_id = $1 and v.starts_at >= $2::date and v.starts_at < $3::date + 1
      and ${DOCTOR('v.doctor_id', 4)} and ${byName('v.room_id', 'r.name', 5)} and ${byName('v.branch_id', 'b.name', 6)}
      and ($7::text is null or v.status = $7) and ($8 or $7 is not null or v.status not in ('cancelled', 'moved'))`;
    const p = [org, dan, gacha, a.shifokor ?? null, a.kreslo ?? null, a.filial ?? null, a.holat ?? null, !!a.bekorlarni_qoshish];
    const from = `from visits v join patients p on p.id = v.patient_id join branches b on b.id = v.branch_id left join rooms r on r.id = v.room_id`;
    const list = await read(`
      select v.starts_at boshlanish, v.ends_at tugash, p.card_number karta, p.full_name bemor, p.phone telefon,
             ${MEMBER('v.doctor_id')} shifokor, r.name kreslo, b.name filial, v.status holat, v.is_first_visit birinchi, v.comment izoh
        ${from} where ${where} order by v.starts_at limit ${MAX_ROWS + 1}`, p);
    const holatlar = await rows(`select v.status, count(*)::int soni ${from} where ${where} group by v.status order by 2 desc`, p);
    const shifokorlar = await rows(`select ${MEMBER('v.doctor_id')} shifokor, count(*)::int qabullar, count(distinct v.patient_id)::int bemorlar,
        round(sum(extract(epoch from v.ends_at - v.starts_at)) / 3600.0, 1)::float soat ${from} where ${where} group by v.doctor_id order by 2 desc`, p);
    return {
      davr: { dan, gacha },
      jami: holatlar.reduce((s, h) => s + Number(h.soni), 0),
      holatlar, shifokorlar,
      qabullar: list.rows, qisqartirilgan: list.truncated ? `Faqat birinchi ${MAX_ROWS} ta ko‘rsatildi — davrni qisqartiring yoki filtr qo‘ying` : false,
    };
  }));

  // ------------------------------------------------------------------ moliya
  reg('moliya_hisoboti', {
    title: 'Tushum, to‘lovlar va qarzlar hisoboti',
    description: `Davr bo'yicha moliyaviy hisobot (so'mda):
- tushum: bemorlardan kirim, qaytarishlar, sof tushum, to'lovlar soni; kassa turi (naqd, terminal, click...) va filial bo'yicha;
- bajarilgan ish: davrda yopilgan aktlar summasi, chegirmalar, sof summa, shundan hozirgacha to'langani va to'lanmagani;
- xarajatlar (kassadan chiqim) va oddiy foyda (sof tushum − xarajat);
- qarzlar: HOZIRGI holatda bemorlarning umumiy qarzi, avanslari va eng katta 20 qarzdor (davrga bog'liq emas);
- shifokor_kesimi=true bo'lsa: har shifokor bo'yicha bajargan ishi, aktlari, bemorlari, unga yozilgan to'lovlar va ishining to'lanmagan qismi.
Qachon: "noyabrda qancha tushum bo'ldi", "kim qancha ishladi", "qarzlar qancha", "Qirg'uli filiali daromadi".
Tushum — pul kelgan sana bo'yicha; bajarilgan ish — akt sanasi bo'yicha (ular har xil bo'lishi tabiiy).`,
    inputSchema: {
      dan: DATE.describe('Boshlanish sanasi (YYYY-MM-DD)'),
      gacha: DATE.describe('Tugash sanasi (shu kun ham kiradi)'),
      filial: z.string().optional().describe('Filial id si yoki nomi; bo‘lmasa — hamma filiallar'),
      shifokor: z.string().optional().describe('Faqat shu shifokor (id yoki ism qismi) — bajarilgan ish va shifokor kesimiga ta’sir qiladi'),
      shifokor_kesimi: z.boolean().optional().describe('true — shifokorlar bo‘yicha jadval ham qo‘shilsin'),
    },
    annotations: RO,
  }, wrap(async (a: { dan: string; gacha: string; filial?: string; shifokor?: string; shifokor_kesimi?: boolean }) => {
    const p = [org, a.dan, a.gacha, a.filial ?? null, a.shifokor ?? null];
    const BR = (col: string) => `($4::text is null or ${col} in (select id from branches where org_id = $1 and (id::text = $4 or name ilike '%' || $4 || '%')))`;
    const MONEY = `m.org_id = $1 and m.moved_at >= $2::date and m.moved_at < $3::date + 1 and ${BR('m.branch_id')}`;
    const ACTS = `a.org_id = $1 and a.status = 'closed' and a.act_date between $2::date and $3::date and ${BR('a.branch_id')} and ${DOCTOR('a.doctor_id', 5)}`;
    const tushum = await first(`
      select coalesce(sum(m.amount) filter (where m.kind = 'income' and m.patient_id is not null), 0) bemorlardan_kirim,
             coalesce(sum(m.amount) filter (where m.kind = 'income' and m.patient_id is null), 0) boshqa_kirim,
             coalesce(sum(m.amount) filter (where m.kind = 'refund'), 0) qaytarilgan,
             coalesce(sum(m.amount) filter (where m.kind = 'income'), 0) - coalesce(sum(m.amount) filter (where m.kind = 'refund'), 0) sof_tushum,
             count(*) filter (where m.kind = 'income' and m.patient_id is not null)::int tolovlar_soni,
             count(distinct m.patient_id) filter (where m.kind = 'income')::int tolagan_bemorlar,
             coalesce(sum(m.amount) filter (where m.kind = 'expense'), 0) xarajat
        from money_moves m where ${MONEY} and ($5::text is null or true)`, p);
    const usullar = await rows(`
      select c.method usul, sum(case when m.kind = 'income' then m.amount else -m.amount end) summa, count(*)::int soni
        from money_moves m join cashboxes c on c.id = m.cashbox_id where ${MONEY} and m.kind in ('income', 'refund') and ($5::text is null or true)
       group by c.method order by 2 desc`, p);
    const filiallar = await rows(`
      select b.name filial,
             coalesce(sum(case when m.kind = 'income' then m.amount when m.kind = 'refund' then -m.amount end), 0) sof_tushum,
             coalesce(sum(m.amount) filter (where m.kind = 'expense'), 0) xarajat
        from money_moves m join branches b on b.id = m.branch_id where ${MONEY} and ($5::text is null or true) group by b.name order by 2 desc`, p);
    const ish = await first(`
      select count(distinct a.id)::int aktlar, count(distinct a.patient_id)::int bemorlar,
             coalesce(sum(t.gross), 0) jami, coalesce(sum(a.discount), 0) chegirma, coalesce(sum(ap.total), 0) sof_summa,
             coalesce(sum(ap.paid), 0) tolangan, coalesce(sum(ap.total - ap.paid), 0) tolanmagan
        from acts a join act_paid ap on ap.act_id = a.id
        cross join lateral (select coalesce(sum(qty * price), 0) gross from act_items where act_id = a.id) t
       where ${ACTS}`, p);
    const qarz = await first(`
      select coalesce(sum(greatest(d, 0)), 0) umumiy_qarz, count(*) filter (where d > 0)::int qarzdorlar,
             coalesce(sum(greatest(-d, 0)), 0) umumiy_avans, count(*) filter (where d < 0)::int avansli
        from (select ${BILLED} - ${PAID} d from patients p where p.org_id = $1 and p.deleted_at is null) x`, [org]);
    const qarzdorlar = await rows(`
      select * from (select p.card_number karta, p.full_name bemor, p.phone telefon, ${BILLED} - ${PAID} qarz,
              (select max(m.moved_at) from money_moves m where m.patient_id = p.id and m.kind = 'income') oxirgi_tolov
         from patients p where p.org_id = $1 and p.deleted_at is null) x where qarz > 0 order by qarz desc limit 20`, [org]);
    let shifokorlar: unknown[] | undefined;
    if (a.shifokor_kesimi || a.shifokor) {
      shifokorlar = await rows(`
        with ish as (
          select a.doctor_id, count(distinct a.id)::int aktlar, count(distinct a.patient_id)::int bemorlar,
                 sum(ap.total) sof_ish, sum(ap.paid) ishdan_tolangan, sum(ap.total - ap.paid) ishdan_tolanmagan
            from acts a join act_paid ap on ap.act_id = a.id where ${ACTS} group by a.doctor_id),
        pul as (
          select m.doctor_id, sum(case when m.kind = 'income' then m.amount else -m.amount end) tolovlar
            from money_moves m where ${MONEY} and m.kind in ('income', 'refund') and m.patient_id is not null and ${DOCTOR('m.doctor_id', 5)} group by m.doctor_id),
        q as (
          select v.doctor_id, count(*) filter (where v.status = 'completed')::int bajarilgan_qabullar, count(*) filter (where v.status = 'no_show')::int kelmagan
            from visits v where v.org_id = $1 and v.starts_at >= $2::date and v.starts_at < $3::date + 1 and ${BR('v.branch_id')} and ${DOCTOR('v.doctor_id', 5)} group by v.doctor_id)
        select coalesce(${MEMBER('d.doctor_id')}, 'Shifokor ko‘rsatilmagan') shifokor,
               coalesce(ish.aktlar, 0) aktlar, coalesce(ish.bemorlar, 0) bemorlar, coalesce(ish.sof_ish, 0) bajargan_ish,
               coalesce(ish.ishdan_tolangan, 0) ishdan_tolangan, coalesce(ish.ishdan_tolanmagan, 0) ishdan_tolanmagan,
               coalesce(pul.tolovlar, 0) unga_yozilgan_tolovlar, coalesce(q.bajarilgan_qabullar, 0) bajarilgan_qabullar, coalesce(q.kelmagan, 0) kelmagan
          from (select doctor_id from ish union select doctor_id from pul union select doctor_id from q) d
          left join ish on ish.doctor_id is not distinct from d.doctor_id
          left join pul on pul.doctor_id is not distinct from d.doctor_id
          left join q on q.doctor_id is not distinct from d.doctor_id
         order by bajargan_ish desc`, p);
    }
    return {
      davr: { dan: a.dan, gacha: a.gacha, filial: a.filial ?? 'hammasi', shifokor: a.shifokor ?? 'hammasi' },
      tushum: { ...tushum, foyda_oddiy: Number(tushum?.sof_tushum ?? 0) - Number(tushum?.xarajat ?? 0) },
      tolov_usullari: usullar, filiallar,
      bajarilgan_ish: ish,
      qarzlar_hozir: { ...qarz, eng_katta_qarzdorlar: qarzdorlar },
      ...(shifokorlar ? { shifokor_kesimi: shifokorlar } : {}),
      izoh: 'Barcha summalar so‘mda. "tushum" va "filiallar" filtri shifokorga bog‘liq emas (pul kassaga tushgan sana va filial bo‘yicha). "bajarilgan_ish.tolanmagan" — davrda yopilgan aktlarning hozirgacha to‘lanmagan qismi. foyda_oddiy = sof_tushum − xarajat (boshqa kirimlar hisobga olinmagan).',
    };
  }));

  // ------------------------------------------------------------------ laboratoriya
  reg('lab_buyurtmalar', {
    title: 'Laboratoriya buyurtmalari',
    description: `Tish texniklariga (laboratoriyaga) berilgan buyurtmalar va ularning holati: raqam, bemor, ish, tish, texnik, shifokor, mas'ul, holat, muddat, muddati o'tganmi, yuborilgan/tayyor/topshirilgan vaqtlari, texnik narxi. Natijada holatlar bo'yicha jamlanma ham bor.
Holatlar: to_send=yuborilishi kerak, at_lab=laboratoriyada, remake=qayta ishlashda, ready=tayyor, delivered=bemorga topshirilgan, cancelled=bekor.
Qachon: "laboratoriyada nechta ish bor", "muddati o'tgan buyurtmalar", "texnik X ga qancha ish berilgan", "bemor Y ning koronkasi tayyormi".
Standart: hamma faol (topshirilmagan va bekor qilinmagan) buyurtmalar. Sana filtri — buyurtma yaratilgan sana bo'yicha.`,
    inputSchema: {
      holat: z.enum(['to_send', 'at_lab', 'remake', 'ready', 'delivered', 'cancelled', 'faol', 'hammasi']).optional().describe('Holat; "faol" (standart) — to_send, at_lab, remake, ready; "hammasi" — barchasi'),
      muddati_otgan: z.boolean().optional().describe('true — faqat muddati o‘tgan, hali tayyor bo‘lmaganlar'),
      dan: DATE.optional().describe('Yaratilgan sana — dan'),
      gacha: DATE.optional().describe('Yaratilgan sana — gacha'),
      texnik: z.string().optional().describe('Texnik (kontragent) nomi yoki id si'),
      shifokor: z.string().optional().describe('Shifokor id si yoki ismi'),
      bemor: z.string().optional().describe('Bemor ismi yoki karta raqami'),
      filial: z.string().optional().describe('Filial id si yoki nomi'),
    },
    annotations: RO,
  }, wrap(async (a: { holat?: string; muddati_otgan?: boolean; dan?: string; gacha?: string; texnik?: string; shifokor?: string; bemor?: string; filial?: string }) => {
    const holat = a.holat ?? 'faol';
    const where = `o.org_id = $1
      and (case $2 when 'hammasi' then true when 'faol' then o.status in ('to_send', 'at_lab', 'remake', 'ready') else o.status = $2 end)
      and (not $3 or (o.due_date < $9::date and o.status in ('to_send', 'at_lab', 'remake')))
      and ($4::date is null or o.created_at >= $4::date) and ($5::date is null or o.created_at < $5::date + 1)
      and ${byName('o.technician_id', 'k.name', 6)} and ${DOCTOR('o.doctor_id', 7)}
      and ($8::text is null or p.full_name ilike '%' || $8 || '%' or p.card_number = $8 or p.card_number = lpad($8, 4, '0'))
      and ${byName('o.branch_id', 'b.name', 10)}`;
    const p = [org, holat, !!a.muddati_otgan, a.dan ?? null, a.gacha ?? null, a.texnik ?? null, a.shifokor ?? null, a.bemor ?? null, today(), a.filial ?? null];
    const from = `from lab_orders o join patients p on p.id = o.patient_id join branches b on b.id = o.branch_id left join counterparties k on k.id = o.technician_id`;
    const list = await read(`
      select o.number raqam, o.created_at yaratilgan, p.card_number karta, p.full_name bemor, o.work_name ish, o.tooth tish, o.qty soni, o.shade rang,
             case o.impression when 'scan' then 'skaner' else 'qolip' end olcham, k.name texnik, ${MEMBER('o.doctor_id')} shifokor, ${MEMBER('o.responsible_id')} masul,
             o.status holat, o.due_date muddat, (o.due_date < $9::date and o.status in ('to_send', 'at_lab', 'remake')) muddati_otgan,
             o.sent_at yuborilgan, o.ready_at tayyor_bolgan, o.delivered_at topshirilgan, o.tech_amount texnik_narxi, b.name filial, o.note izoh
        ${from} where ${where} order by o.due_date, o.number limit ${MAX_ROWS + 1}`, p);
    const jamlanma = await rows(`select o.status holat, count(*)::int soni, coalesce(sum(o.tech_amount), 0) texnik_summasi,
        count(*) filter (where o.due_date < $9::date and o.status in ('to_send', 'at_lab', 'remake'))::int muddati_otgan
        ${from} where ${where} group by o.status order by 2 desc`, p);
    return { bugun: today(), jamlanma, buyurtmalar: list.rows, qisqartirilgan: list.truncated ? `Faqat birinchi ${MAX_ROWS} ta` : false };
  }));

  // ------------------------------------------------------------------ sxema
  reg('baza_sxemasi', {
    title: 'Baza sxemasi',
    description: `Bazadagi jadvallar va ustunlar (faqat o'qish mumkin bo'lganlari). Argumentsiz — barcha jadvallar ro'yxati va ustun nomlari hamda asosiy bog'lanishlar bo'yicha qo'llanma. jadval berilsa — shu jadval ustunlari turlari bilan.
Qachon: tayyor toollar javob bera olmaydigan savol uchun "sql_sorov" yozishdan OLDIN — qaysi jadval va ustunlar borligini bilish uchun.`,
    inputSchema: { jadval: z.string().optional().describe('Jadval nomi, masalan visits yoki money_moves') },
    annotations: RO,
  }, wrap(async ({ jadval }: { jadval?: string }) => {
    if (jadval) {
      const cols = await rows(`
        select c.column_name ustun, c.data_type tur, c.is_nullable = 'YES' bosh_bolishi_mumkin, c.column_default standart
          from information_schema.columns c where c.table_schema = 'public' and c.table_name = $1 order by c.ordinal_position`, [jadval]);
      if (!cols.length) return { xato: `"${jadval}" jadvali topilmadi yoki ko‘rish huquqi yo‘q` };
      const fk = await rows(`
        select kcu.column_name ustun, ccu.table_name jadvalga, ccu.column_name ustuniga
          from information_schema.table_constraints tc
          join information_schema.key_column_usage kcu on kcu.constraint_name = tc.constraint_name and kcu.table_schema = tc.table_schema
          join information_schema.constraint_column_usage ccu on ccu.constraint_name = tc.constraint_name and ccu.table_schema = tc.table_schema
         where tc.constraint_type = 'FOREIGN KEY' and tc.table_schema = 'public' and tc.table_name = $1`, [jadval]);
      return { jadval, ustunlar: cols, boglanishlar: fk };
    }
    const all = await rows(`
      select c.table_name jadval, t.table_type turi, string_agg(c.column_name, ', ' order by c.ordinal_position) ustunlar
        from information_schema.columns c join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
       where c.table_schema = 'public' group by c.table_name, t.table_type order by c.table_name`, [], 1000);
    return { org_id: org, qollanma: GUIDE, jadvallar: all };
  }));

  // ------------------------------------------------------------------ erkin SELECT
  reg('sql_sorov', {
    title: 'Xavfsiz SELECT so‘rovi',
    description: `PostgreSQL bazasida bitta SELECT (yoki WITH ... SELECT) so'rovini bajaradi va natijani qaytaradi. Faqat o'qish: yozish, o'zgartirish, o'chirish imkonsiz (bazadagi foydalanuvchida faqat SELECT huquqi bor, tranzaksiya read only). Chegaralar: 5 soniya, ko'pi bilan ${MAX_ROWS} qator, bitta buyruq (";" bilan bir nechta emas).
Qachon: tayyor toollar (bemor_kartasi, qabullar, moliya_hisoboti, lab_buyurtmalar) yetmaydigan murakkab hisob-kitob yoki tahlil uchun. Avval "baza_sxemasi" bilan jadvallarni ko'ring.
Muhim: har doim "where org_id = '<org_id>'" qo'shing (org_id baza_sxemasi natijasida). Summalar so'mda. Vaqt ustunlari timestamptz, sessiya vaqt zonasi Asia/Tashkent; kun bo'yicha filtr: moved_at >= '2026-12-01' and moved_at < '2027-01-01'. Agregat (sum, count, group by) ishlating — qatorlarni ko'p qaytarmang.`,
    inputSchema: { sql: z.string().min(6).describe('Bitta SELECT so‘rovi') },
    annotations: RO,
  }, wrap(async ({ sql }: { sql: string }) => {
    const r = await safeSelect(sql);
    return { ustunlar: r.columns, qatorlar_soni: r.rows.length, qatorlar: r.rows, qisqartirilgan: r.truncated ? `Natija ${MAX_ROWS} qatordan ko‘p — faqat birinchi ${MAX_ROWS} tasi. Agregat yoki filtr ishlating.` : false };
  }));
}

const GUIDE = `Asosiy jadvallar va bog'lanishlar (hamma jadvalda org_id bor — doim filtrlang):
- patients — bemorlar (full_name, phone, card_number, status_ids uuid[] → patient_statuses, home_branch_id → branches). deleted_at is not null — o'chirilgan.
- visits — qabullar: patient_id, doctor_id (→ users.id; ism: members.full_name where members.user_id = doctor_id), room_id → rooms (kreslo/kabinet), branch_id, starts_at, ends_at, status.
- acts — bajarilgan ishlar aktlari: patient_id, doctor_id, branch_id, act_date, status ('closed' — hisobga kiradi), discount. act_items — akt qatorlari (name, tooth, qty, price): summa = sum(qty*price) − acts.discount.
- money_moves — pul harakatlari: kind = income (kirim/bemor to'lovi, patient_id bilan), refund (bemorga qaytarish), expense (xarajat, category_id → expense_categories), transfer (kassadan kassaga). amount > 0, moved_at, cashbox_id → cashboxes (method: cash/terminal/click/bank), doctor_id, act_id.
- Ko'rinishlar: patient_balances (billed, paid — qarz = billed − paid), act_paid (har yopilgan aktning total va paid), cashbox_balances, lab_order_earned, supplier_debts, low_stock.
- lab_orders — laboratoriya buyurtmalari (technician_id → counterparties, status, due_date, tech_amount); lab_order_events — holat tarixi.
- shopping_items — «Olish kerak» (kind='buy') va xodimlar bir-biriga yozgan ishlar (kind='task', assigned_to — kimga): branch_id, name, qty matn, created_by, bought_at null — hali olinmagan/qilinmagan.
- treatment_plans (stages jsonb), treatment_records + record_comments — davolash tarixi.
- products, stock_balances, warehouses, stock_docs — ombor. counterparties — texniklar, yetkazib beruvchilar.
- members — xodimlar (user_id, full_name, role), branches, rooms, cashboxes.`;
