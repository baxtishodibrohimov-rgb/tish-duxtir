// Rasm va oylik: bemorga rasm yuklanmagan bo'lsa, shifokorning shu to'lovdagi ulushi «rasm kutilmoqda» bo'lib turadi.
//   * members.photo_since — shu kundan shifokor o'z hisobida (dastur va bot) kutayotgan summani ko'radi, kassa hisobi o'zgarmaydi
//   * members.photo_hold_since — shu kundan rasmsiz ulush kassa hisobida (qarzda) ham yozilmaydi
//   * Rasm yuklansa — ulush o'zi qaytadi (hech narsa saqlanmaydi, har safar bazadan hisoblanadi).
//   * Har kuni 19:00 — bugungi bemorlar, 09:00 — hali rasmsiz qolganlar: shifokorga Telegram xabar.
import { pool, tx, one, many, type Db } from './db.js';
import { config } from './config.js';
import { enabled, tg } from './routes/telegram.js';
import { tashkentNow } from './recall.js';

export interface Wait { uid: string; patient_id: string; day: string; amount: number; held: boolean }
const DAY = (col: string) => `(${col} at time zone 'Asia/Tashkent')::date`;

/** Rasm kutayotgan ulushlar: to'lov id → qancha. uid berilmasa — filialdagi hamma shifokorlar. */
export async function waiting(c: Db, org: string, branch: string, uid: string | null = null) {
  const out = new Map<string, Wait>();
  const s = await one<any>(c, `select min(photo_since)::text d, ${DAY('now()')}::text t from members where org_id = $1 and ($2::uuid is null or user_id = $2)`, [org, uid]);
  if (!s?.d || s.d > s.t) return out;
  const rows = await many<any>(c, `
    select mm.id, mb.user_id uid, mm.patient_id, ${DAY('mm.moved_at')}::text as day, s.o_share share,
           coalesce(${DAY('mm.moved_at')} >= mb.photo_hold_since, false) held,
           mm.kind = 'income' and not photo_ok(mm.patient_id, mb.user_id, ${DAY('mm.moved_at')}) as missing
      from payment_shares($1, $2, $3::date, $4::date) s join money_moves mm on mm.id = s.o_move
      left join acts a on a.id = mm.act_id
      join members mb on mb.org_id = $1 and mb.user_id = coalesce(mm.doctor_id, a.doctor_id) and ($5::uuid is null or mb.user_id = $5)
     where ${DAY('mm.moved_at')} >= mb.photo_since order by mm.moved_at, mm.id`, [org, branch, s.d, s.t, uid]);
  for (const r of rows) {
    const share = Number(r.share);
    if (share > 0) { if (r.missing) out.set(r.id, { uid: r.uid, patient_id: r.patient_id, day: r.day, amount: share, held: r.held }); continue; }
    // Pul qaytarilgan bo'lsa, kutayotgan summa ham shuncha kamayadi (aks holda ikki marta ayirilardi).
    let back = -share;
    for (const w of [...out.values()].reverse()) {
      if (back <= 0) break;
      if (w.uid !== r.uid || w.patient_id !== r.patient_id) continue;
      const t = Math.min(back, w.amount); w.amount -= t; back -= t;
    }
  }
  return out;
}

/** Shifokor bo'yicha jami: held — kassada ham to'xtagan, soft — faqat shifokorning o'ziga ko'rinadigan. */
export function waitSums(w: Map<string, Wait>) {
  const m = new Map<string, { held: number; soft: number }>();
  for (const x of w.values()) { const s = m.get(x.uid) ?? { held: 0, soft: 0 }; if (x.held) s.held += x.amount; else s.soft += x.amount; m.set(x.uid, s); }
  return m;
}

/** Shifokorga ko'rinadigan qarz: pul allaqachon berilgan bo'lsa, rasm kutayotgan summa uni «minus»ga tushirmaydi. */
export const ownDebt = (real: number, soft: number) => Math.max(Math.min(0, real), real - soft);

export interface PhotoDay { patient_id: string; name: string; day: string; ok: boolean; amount: number; held: boolean }

/** Shifokorning bemor-kunlari (to'lov yoki yakunlangan tashrif): rasm bormi, qancha ulush kutmoqda. Barcha filiallar. */
export async function photoDays(c: Db, org: string, uid: string, from: string, to: string): Promise<PhotoDay[]> {
  const days = await many<any>(c, `
    with d as (
      select mm.patient_id, ${DAY('mm.moved_at')} as day from money_moves mm left join acts a on a.id = mm.act_id
       where mm.org_id = $1 and mm.kind = 'income' and mm.patient_id is not null and coalesce(mm.doctor_id, a.doctor_id) = $2
         and ${DAY('mm.moved_at')} between $3::date and $4::date
      union
      select v.patient_id, ${DAY('v.starts_at')} from visits v
       where v.org_id = $1 and v.doctor_id = $2 and v.status = 'completed' and ${DAY('v.starts_at')} between $3::date and $4::date)
    select d.patient_id, p.full_name as name, d.day::text as day, photo_ok(d.patient_id, $2, d.day) ok
      from d join patients p on p.id = d.patient_id
      join members mb on mb.org_id = $1 and mb.user_id = $2 and d.day >= mb.photo_since
     order by d.day desc, p.full_name`, [org, uid, from, to]);
  const sum = new Map<string, { amount: number; held: boolean }>();
  for (const b of days.some((d) => !d.ok) ? await many<any>(c, 'select id from branches where org_id = $1', [org]) : []) {
    for (const w of (await waiting(c, org, b.id, uid)).values()) {
      const k = `${w.patient_id}|${w.day}`, s = sum.get(k) ?? { amount: 0, held: false };
      s.amount += w.amount; s.held ||= w.held; sum.set(k, s);
    }
  }
  return days.map((d) => ({ ...d, amount: 0, held: false, ...sum.get(`${d.patient_id}|${d.day}`) }));
}

/** Kunlik ulush (barcha filiallar, rasmdan qat'i nazar). */
export async function earnedOn(c: Db, org: string, uid: string, day: string) {
  return Number((await one<any>(c, `select coalesce(sum(s.o_share), 0)::bigint v from branches b, payment_shares($1, b.id, $3::date, $3::date) s
      join money_moves mm on mm.id = s.o_move left join acts a on a.id = mm.act_id
     where b.org_id = $1 and coalesce(mm.doctor_id, a.doctor_id) = $2`, [org, uid, day]))?.v ?? 0);
}

export const photoSince = async (c: Db, org: string, uid: string) =>
  one<{ since: string | null; hold: string | null; today: string }>(c, `select photo_since::text since, photo_hold_since::text hold, ${DAY('now()')}::text today
                                                                         from members where org_id = $1 and user_id = $2`, [org, uid]);

// ---------- Bot eslatmasi ----------
const som = (n: number) => `${Math.round(n).toLocaleString('ru-RU').replace(/\s/g, ' ')} so‘m`;
const dm = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
const MAX = 30;
const list = (r: PhotoDay[], ln: (x: PhotoDay) => string) => r.slice(0, MAX).map((x) => `• ${ln(x)}`).join('\n') + (r.length > MAX ? `\n… yana ${r.length - MAX} ta` : '');

export async function buildPhotoNote(c: Db, org: string, uid: string, kind: 'evening' | 'morning') {
  const s = await photoSince(c, org, uid);
  if (!s?.since || s.since > s.today) return null;
  const all = await photoDays(c, org, uid, kind === 'evening' ? s.today : s.since, s.today);
  const days = kind === 'evening' ? all : all.filter((d) => d.day < s.today);
  const miss = days.filter((d) => !d.ok), done = days.filter((d) => d.ok);
  if (!days.length || (kind === 'morning' && !miss.length)) return null;
  const wait = miss.reduce((a, d) => a + d.amount, 0);
  const held = miss.some((d) => d.held);
  const tail = `\n\nIltimos, rasm yuklang.${wait <= 0 ? '' : held ? ` Bo‘lmasa ${som(wait)} oyligingizga yozilmay turadi.` : ` Yuklasangiz, hisobingizga +${som(wait)} qo‘shiladi.`}\n${config.publicUrl}/my`;
  const row = (d: PhotoDay) => `${kind === 'morning' ? `${dm(d.day)} · ` : ''}${d.name}${d.amount > 0 ? ` — +${som(d.amount)}` : ''}`;
  if (kind === 'morning') return `📷 Hurmatli doktor, ${miss.length} ta ish hali rasmsiz:\n${list(miss, row)}${tail}`;
  const earned = await earnedOn(c, org, uid, s.today);
  let t = `📷 Hurmatli doktor, bugun (${dm(s.today)}) ${days.length} ta bemor ko‘rdingiz.\nTaxminan ishlaganingiz: ${som(earned)}`;
  if (wait > 0) t += `\nHisobingizga yozildi: ${som(earned - wait)}`;
  if (done.length) t += `\n\n✅ Rasm yuklandi: ${done.length} ta\n${list(done, (d) => d.name)}`;
  if (!miss.length) return `${t}\n\nHamma rasmlar joyida, rahmat!`;
  return `${t}\n\n❌ Rasm yuklanmadi: ${miss.length} ta\n${list(miss, row)}${tail}`;
}

const SLOTS: Record<number, 'evening' | 'morning'> = { 19: 'evening', 9: 'morning' };

/** Soat 19 va 9 da: har shifokorga bir marta. Yuborilmasa — shu soat ichida qayta uriniladi. */
export async function runPhotoNotes(now?: { d: string; h: number }) {
  const t = now ?? await tashkentNow();
  const kind = SLOTS[t.h];
  if (!kind) return 0;
  const docs = await many<any>(pool, `
    select distinct on (m.org_id, m.user_id) m.org_id, m.user_id, k.telegram_chat_id chat from members m
      join counterparties k on k.org_id = m.org_id and k.member_user_id = m.user_id and k.type = 'doctor' and not k.archived and k.telegram_chat_id is not null
     where m.is_active and m.photo_since <= $1::date`, [t.d]);
  let sent = 0;
  for (const d of docs) {
    const key = [d.org_id, d.user_id, `${t.d} ${t.h}`];
    if (!(await one(pool, 'insert into photo_notes_sent (org_id, user_id, slot) values ($1, $2, $3) on conflict do nothing returning slot', key))) continue;
    try {
      const text = await tx(null, (c) => buildPhotoNote(c, d.org_id, d.user_id, kind));
      if (text) { await tg('sendMessage', { chat_id: d.chat, text, link_preview_options: { is_disabled: true } }); sent++; }
    } catch (e) {
      await pool.query('delete from photo_notes_sent where org_id = $1 and user_id = $2 and slot = $3', key);
      console.error('rasm eslatmasi', (e as Error).message);
    }
  }
  return sent;
}

export function startPhotoScheduler(log: { info: (o: any, m?: string) => void; error: (o: any, m?: string) => void }) {
  if (!enabled()) return;
  const tick = async () => { try { const n = await runPhotoNotes(); if (n) log.info({ sent: n }, 'Rasm eslatmasi'); } catch (e) { log.error(e, 'Rasm eslatmasi xatosi'); } };
  setInterval(() => void tick(), 5 * 60 * 1000);
  setTimeout(() => void tick(), 45_000);
}
