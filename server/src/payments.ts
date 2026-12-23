// «To'lov qabul qilish» (cashbox.pay): xodim bemordan pul oladi, lekin umumiy kassani ko'rmaydi va boshqarmaydi.
import { one, type Db } from './db.js';
import { can, type MemberCtx } from './perms.js';
import { bad, forbidden } from './errors.js';

export const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Kassa amallari huquqi yo'q, faqat to'lov qabul qila oladi. */
export const payOnly = (m: MemberCtx, branch: string | null) => !can(m, 'cashbox.edit', branch) && can(m, 'cashbox.pay', branch);

/** Faqat bugungi bemor to'lovi: qaytarish, xarajat, ko'chirish va orqa sana mumkin emas. */
export async function checkPayOnly(c: Db, row: Record<string, unknown>) {
  if (row.kind !== 'income' || !row.patient_id) throw forbidden('Sizga faqat bemordan to‘lov qabul qilishga ruxsat berilgan');
  if (row.to_cashbox_id || row.counterparty_id || row.category_id || row.stock_doc_id) throw forbidden();
  if (row.moved_at) {
    const ok = await one<{ ok: boolean }>(c, `select ($1::timestamptz at time zone 'Asia/Tashkent')::date = (now() at time zone 'Asia/Tashkent')::date ok`, [row.moved_at]);
    if (!ok?.ok) throw bad('To‘lovni faqat bugungi sana bilan yoza olasiz');
  }
}
