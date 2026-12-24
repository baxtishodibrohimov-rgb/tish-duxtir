// Telegram bot: kontragentni (shifokor, hamshira, texnik...) ulash va pul berilganda Excel hisobot yuborish.
//   * Kartada "Telegramni ulash" → t.me/<bot>?start=<kod> havolasi → xodim botni ochadi → chat ID yoziladi.
//   * Kassadan kontragentga pul berilsa (money_moves: expense) — bot xabar va .xlsx hisobot yuboradi.
//   * Botda /hisobot — joriy qarz va hisobot.
// Token va webhook siri faqat serverdagi .env da (TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET).
import type { FastifyInstance } from 'fastify';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { config } from '../config.js';
import { pool, tx, one, many, type Db } from '../db.js';
import { requireMember } from '../auth.js';
import { can } from '../perms.js';
import { bad, forbidden, notFound, HttpError } from '../errors.js';
import { staffSummary, staffLines, techSummary, today } from '../ledger.js';
import { buildXlsx, fileSafe, type XCell, type XSheet } from '../xlsx.js';
import { cbctMessage } from '../scans.js';
import { buildPlan, sendTo, tashkentNow } from '../recall.js';

let botUsername: string | null = null;
export const API = () => `${config.telegramApi}/bot${config.telegramToken}`;
export const enabled = () => !!config.telegramToken;
// Botning avvalgi dasturidan qolgan pastdagi tugmalarni olib tashlash.
const NO_KB = { remove_keyboard: true };

export async function tg<T = any>(method: string, body: Record<string, unknown>): Promise<T> {
  const r = await fetch(`${API()}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j: any = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(`Telegram ${method}: ${j.description ?? r.status}`);
  return j.result as T;
}

export async function sendDocument(chatId: number | string, filename: string, bytes: Uint8Array | Blob, caption?: string): Promise<string | null> {
  const fd = new FormData();
  fd.set('chat_id', String(chatId));
  if (caption) fd.set('caption', caption.slice(0, 1000));
  fd.set('document', bytes instanceof Blob ? bytes : new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), filename);
  const r = await fetch(`${API()}/sendDocument`, { method: 'POST', body: fd });
  const j: any = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(`Telegram sendDocument: ${j.description ?? r.status}`);
  return j.result?.document?.file_id ?? null;
}

const som = (n: number) => `${Math.round(n).toLocaleString('ru-RU').replace(/ /g, ' ')} so‘m`;
const dmy = (s: string | Date) => { const d = new Date(s); return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()}`; };
const dmyIso = (s: string) => s.split('-').reverse().join('.');

/** Kontragent hisoboti: xabar matni va Excel (filial bo'yicha). */
async function buildReport(c: Db, org: string, branchId: string, cpId: string, payout?: { id: string; amount: number; moved_at: string; box: string }) {
  const cp = await one<any>(c, 'select id, name, type, member_user_id from counterparties where id = $1', [cpId]);
  const br = await one<any>(c, 'select name from branches where id = $1', [branchId]);
  const orgName = (await one<any>(c, 'select name from orgs where id = $1', [org]))?.name ?? '';
  const head = payout ? `💰 Sizga ${som(payout.amount)} berildi\n${dmy(payout.moved_at)} · ${payout.box} · ${br?.name}` : `📊 Hisobot · ${br?.name}`;
  const sheets: XSheet[] = [];
  let text = `${orgName}\n${head}\n\n`;
  if (cp.type === 'doctor' || cp.type === 'assistant') {
    const s = await staffSummary(c, org, branchId, cp);
    // Davr: oldingi pul berilgan kundan (bo'lmasa — hisob boshlanishidan) bugungacha.
    const prev = await one<any>(c, `select (moved_at at time zone 'Asia/Tashkent')::date::text d from money_moves
                                     where counterparty_id = $1 and kind = 'expense' and branch_id = $2 and ($3::uuid is null or id <> $3)
                                       and moved_at <= coalesce($4::timestamptz, now()) and moved_at >= $5::date
                                     order by moved_at desc limit 1`, [cp.id, branchId, payout?.id ?? null, payout?.moved_at ?? null, s.start]);
    const to = await today(c);
    // Pul berilganda — oldingi to'lovdan beri; /hisobot da — joriy oy boshidan.
    const monthStart = `${to.slice(0, 7)}-01`;
    const from = payout ? prev?.d ?? s.start : monthStart > s.start ? monthStart : s.start;
    const lines = await staffLines(c, org, branchId, cp, from, to);
    const isDoc = cp.type === 'doctor';
    const per = lines.reduce((a, l) => a + (isDoc ? Number(l.share) : Number(l.daily_rate) + Number(l.lunch)), 0);
    text += `Davr: ${dmyIso(from)} – ${dmyIso(to)}\nShu davrda hisoblangan: ${som(per)}\n\n`
      + (s.old ? `Eski qoldiq: ${som(s.old)}\n` : '')
      + `Hisoblangan (${dmyIso(s.start)} dan): ${som(s.accrued)}\nBerilgan: ${som(s.paid)}\nQoldiq qarz: ${som(s.debt)}`
      + (s.wait ? `\n\n📷 Rasm kutilmoqda: rasmlarni yuklasangiz +${som(s.wait)} qo‘shiladi` : '');
    const body: XCell[][] = isDoc
      ? lines.map((l) => [dmy(l.at), l.who ?? '', l.box, l.kind === 'refund' ? -Number(l.amount) : Number(l.amount), (l.base === 'default' ? 'umumiy foiz' : l.works ?? '') + (l.wait ? ` · rasm yo‘q, kutilmoqda: ${som(l.wait)}` : ''), Number(l.share)])
      : lines.map((l) => [dmyIso(String(l.work_date)), Number(l.daily_rate), Number(l.lunch), Number(l.daily_rate) + Number(l.lunch)]);
    const hdr: XCell[] = isDoc ? ['Sana', 'Bemor', 'To‘lov usuli', 'To‘langan', 'Ish (ulush)', 'Sizga'] : ['Sana', 'Kunlik', 'Obed', 'Jami'];
    sheets.push({ name: 'Hisoblangan', rows: [[`${cp.name} · ${br?.name} · ${dmyIso(from)} – ${dmyIso(to)}`], [], hdr, ...body, hdr.map((_, i) => (i === 0 ? 'Jami' : i === hdr.length - 1 ? per : ''))], bold: [0, 2, body.length + 3] });
    sheets.push({ name: 'Balans', rows: [['Ko‘rsatkich', 'Summa'], ['Eski qoldiq', s.old], [`Hisoblangan (${dmyIso(s.start)} dan)`, s.accrued], ['Berilgan', s.paid], ['Qoldiq qarz', s.debt]], bold: [0, 4] });
  } else if (cp.type === 'technician') {
    const s = await techSummary(c, branchId, cp.id);
    const orders = await many<any>(c, `select o.number, o.created_at, p.full_name who, o.work_name, o.tooth, o.tech_amount, coalesce(e.earned, 0) earned
                                         from lab_orders o join patients p on p.id = o.patient_id left join lab_order_earned e on e.order_id = o.id
                                        where o.technician_id = $1 and o.branch_id = $2 and o.status <> 'cancelled' order by o.number desc limit 500`, [cp.id, branchId]);
    text += `Umumiy ish: ${som(s.planned)}\n` + (s.invoices ? `Qo‘lda ochilgan hisob: ${som(s.invoices)}\n` : '')
      + `Berilgan: ${som(s.paid)}\nQoldiq qarz: ${som(s.debt)}\n\nBemorlar to‘lagan qismi: ${som(s.earned)}\nSizga ajratib qo‘yilgan: ${som(s.held)}`;
    sheets.push({ name: 'Buyurtmalar', rows: [['№', 'Sana', 'Bemor', 'Ish', 'Tish', 'Texnik narxi', 'Hisoblangan'],
      ...orders.map((o) => [o.number, dmy(o.created_at), o.who, o.work_name, o.tooth ?? '', Number(o.tech_amount), Number(o.earned)])] });
    sheets.push({ name: 'Balans', rows: [['Ko‘rsatkich', 'Summa'], ['Umumiy ish', s.planned], ['Qo‘lda ochilgan hisob', s.invoices], ['Berilgan', s.paid], ['Qoldiq qarz', s.debt],
      [], ['Bemorlar to‘lagan qismi', s.earned], ['Ajratib qo‘yilgan', s.held]], bold: [0, 4] });
  } else {
    return { text: `${orgName}\n${head}`, xlsx: null as Uint8Array | null, filename: '' };
  }
  return { text, xlsx: buildXlsx(sheets), filename: `${fileSafe(cp.name)}_${await today(c)}.xlsx` };
}

/** Kontragentga pul berilganda chaqiriladi (fonda; xato kassa amalini to'xtatmaydi). */
export async function notifyPayout(moveId: string) {
  if (!enabled()) return;
  try {
    const row = await tx(null, async (c) => {
      const m = await one<any>(c, `select mm.*, cb.name box, k.telegram_chat_id chat from money_moves mm join cashboxes cb on cb.id = mm.cashbox_id
                                     join counterparties k on k.id = mm.counterparty_id
                                    where mm.id = $1 and mm.kind = 'expense' and k.telegram_chat_id is not null`, [moveId]);
      if (!m) return null;
      const ins = await one(c, `insert into tg_outbox (org_id, move_id, chat_id) values ($1, $2, $3) on conflict (move_id) do nothing returning id`, [m.org_id, m.id, m.chat]);
      if (!ins) return null;
      return { m, rep: await buildReport(c, m.org_id, m.branch_id, m.counterparty_id, { id: m.id, amount: Number(m.amount), moved_at: m.moved_at, box: m.box }) };
    });
    if (!row) return;
    try {
      if (row.rep.xlsx) await sendDocument(row.m.chat, row.rep.filename, row.rep.xlsx, row.rep.text);
      else await tg('sendMessage', { chat_id: row.m.chat, text: row.rep.text });
      await pool.query(`update tg_outbox set status = 'sent', sent_at = now() where move_id = $1`, [moveId]);
    } catch (e) {
      await pool.query(`update tg_outbox set status = 'error', error = $2 where move_id = $1`, [moveId, String((e as Error).message).slice(0, 500)]);
      throw e;
    }
  } catch (e) {
    console.error('telegram notify', e);
  }
}

/** Foydalanuvchi qaysi klinikalarning 3D rentgen guruhida a'zo (10 daqiqa kesh). */
const memberCache = new Map<string, { at: number; orgs: string[] }>();
const rejectedAt = new Map<number, number>();
async function cbctOrgsOf(userId: number) {
  const k = String(userId);
  const c = memberCache.get(k);
  if (c && Date.now() - c.at < 10 * 60_000) return c.orgs;
  const out: string[] = [];
  for (const o of await many<any>(pool, 'select id, cbct_chat_id chat from orgs where cbct_chat_id is not null')) {
    const st = await tg<any>('getChatMember', { chat_id: o.chat, user_id: userId }).then((r) => r?.status).catch(() => null);
    if (st && ['creator', 'administrator', 'member', 'restricted'].includes(st)) out.push(o.id);
  }
  // Faqat a'zolik tasdiqlansa eslab qolinadi: guruh endi ulangan bo'lsa ham keyingi xabar qayta tekshiriladi.
  if (out.length) memberCache.set(k, { at: Date.now(), orgs: out });
  return out;
}

export async function telegramRoutes(app: FastifyInstance) {
  // Ishga tushganda: bot nomini olish va webhookni o'rnatish.
  if (enabled()) {
    void (async () => {
      try {
        botUsername = (await tg<{ username: string }>('getMe', {})).username;
        await tg('setWebhook', { url: `${config.publicUrl}/api/telegram/webhook`, secret_token: config.telegramWebhookSecret || undefined, allowed_updates: ['message', 'channel_post', 'business_connection', 'business_message'], drop_pending_updates: true });
        // Avvalgi dasturdan qolgan menyu ("Dasturni ochish" va boshqalar) — bizning buyruqlar bilan almashtiriladi.
        await tg('setChatMenuButton', { menu_button: { type: 'commands' } }).catch(() => {});
        for (const scope of [undefined, { type: 'all_private_chats' }, { type: 'all_group_chats' }]) await tg('deleteMyCommands', scope ? { scope } : {}).catch(() => {});
        await tg('setMyCommands', { commands: [{ command: 'hisobot', description: 'Joriy hisobot: hisoblangan, berilgan, qarz' }, { command: 'start', description: 'Boshlash' }] }).catch(() => {});
        app.log.info(`Telegram bot @${botUsername} ulandi`);
      } catch (e) { app.log.error(e, 'Telegram botni ulab bo‘lmadi'); }
    })();
  }

  // Holat (kartadagi tugma uchun).
  app.get('/api/telegram/status', async (req) => {
    requireMember(req);
    return { enabled: enabled(), bot: botUsername };
  });

  // "Telegramni ulash": bir martalik havola.
  app.post<{ Params: { id: string } }>('/api/counterparties/:id/telegram', async (req) => {
    const m = requireMember(req);
    if (!can(m, 'cashbox.edit')) throw forbidden();
    if (!enabled() || !botUsername) throw bad('Telegram bot sozlanmagan (serverda TELEGRAM_BOT_TOKEN yo‘q)');
    return tx(m.user_id, async (c) => {
      const k = await one(c, 'select id from counterparties where id = $1 and org_id = $2', [req.params.id, m.org_id]);
      if (!k) throw notFound();
      const code = randomBytes(12).toString('base64url');
      await c.query('delete from tg_link_codes where counterparty_id = $1', [req.params.id]);
      await c.query('insert into tg_link_codes (code, org_id, counterparty_id, created_by) values ($1, $2, $3, $4)', [code, m.org_id, req.params.id, m.user_id]);
      return { url: `https://t.me/${botUsername}?start=${code}` };
    });
  });

  app.delete<{ Params: { id: string } }>('/api/counterparties/:id/telegram', async (req) => {
    const m = requireMember(req);
    if (!can(m, 'cashbox.edit')) throw forbidden();
    return tx(m.user_id, async (c) => {
      await c.query('update counterparties set telegram_chat_id = null, telegram_name = null where id = $1 and org_id = $2', [req.params.id, m.org_id]);
      return { ok: true };
    });
  });

  // O'z Telegramini ulash (profil). Kontragenti bor xodimda (shifokor, hamshira) hisobotlar ham shu chatga boradi.
  app.get('/api/me/telegram', async (req) => {
    const m = requireMember(req);
    const r = await one<any>(pool, `
      select coalesce(k.linked, u.telegram_id is not null) linked, coalesce(k.name, u.telegram_name) as name, k.linked is not null reports
        from users u left join lateral (select bool_or(telegram_chat_id is not null) linked, max(telegram_name) as name from counterparties
              where org_id = $2 and member_user_id = u.id and not archived) k on true where u.id = $1`, [m.user_id, m.org_id]);
    return { enabled: enabled() && !!botUsername, ...r };
  });

  app.post('/api/me/telegram', async (req) => {
    const m = requireMember(req);
    if (!enabled() || !botUsername) throw bad('Telegram bot sozlanmagan (serverda TELEGRAM_BOT_TOKEN yo‘q)');
    return tx(m.user_id, async (c) => {
      const code = randomBytes(12).toString('base64url');
      await c.query('delete from tg_link_codes where user_id = $1', [m.user_id]);
      await c.query('insert into tg_link_codes (code, org_id, user_id, created_by) values ($1, $2, $3, $3)', [code, m.org_id, m.user_id]);
      return { url: `https://t.me/${botUsername}?start=${code}` };
    });
  });

  app.delete('/api/me/telegram', async (req) => {
    const m = requireMember(req);
    return tx(m.user_id, async (c) => {
      await c.query('delete from tg_link_codes where user_id = $1', [m.user_id]);
      await c.query('update users set telegram_id = null, telegram_name = null where id = $1', [m.user_id]);
      await c.query('update counterparties set telegram_chat_id = null, telegram_name = null where org_id = $1 and member_user_id = $2', [m.org_id, m.user_id]);
      return { ok: true };
    });
  });

  // Telegram webhook (CSRF tekshiruvidan ozod; Telegram yuboradigan maxfiy sarlavha bilan himoyalangan).
  app.post('/api/telegram/webhook', async (req) => {
    if (!enabled()) throw new HttpError(404, 'Topilmadi');
    if (config.telegramWebhookSecret && req.headers['x-telegram-bot-api-secret-token'] !== config.telegramWebhookSecret) throw forbidden();
    const msg = z.object({
      message: z.object({
        chat: z.object({ id: z.number(), type: z.string() }),
        from: z.object({ username: z.string().optional(), first_name: z.string().optional() }).optional(),
        text: z.string().optional(),
      }).optional(),
    }).passthrough().safeParse(req.body);
    const body: any = req.body ?? {};
    // ---- Biznes akkaunt (egasi "Автоматизация чатов"da botni ulagan) ----
    if (body.business_connection) {
      const bc = body.business_connection;
      await pool.query(`insert into tg_business_connections (id, owner_user_id, enabled, can_reply, updated_at) values ($1, $2, $3, $4, now())
                        on conflict (id) do update set owner_user_id = excluded.owner_user_id, enabled = excluded.enabled, can_reply = excluded.can_reply, updated_at = now()`,
        [bc.id, bc.user?.id, bc.is_enabled !== false, bc.can_reply ?? bc.rights?.can_reply ?? true]).catch((e) => req.log.error(e));
      return { ok: true };
    }
    if (body.business_message) {
      // Egasiga xodim yozgan xabar: faqat kim va qachon yoziladi (matn saqlanmaydi) — 24 soatlik oyna va ro'yxat uchun.
      const bm = body.business_message;
      let conn = await one<any>(pool, 'select owner_user_id from tg_business_connections where id = $1', [bm.business_connection_id]);
      // Bot biznes akkauntga server yangilanishidan oldin ulangan bo'lsa — ulanishni Telegramdan so'rab olamiz.
      if (!conn && bm.business_connection_id) {
        try {
          const bc = await tg<any>('getBusinessConnection', { business_connection_id: bm.business_connection_id });
          await pool.query(`insert into tg_business_connections (id, owner_user_id, enabled, can_reply, updated_at) values ($1, $2, $3, $4, now())
                            on conflict (id) do update set owner_user_id = excluded.owner_user_id, enabled = excluded.enabled, updated_at = now()`,
            [bc.id, bc.user?.id, bc.is_enabled !== false, bc.can_reply ?? bc.rights?.can_reply ?? true]);
          conn = { owner_user_id: bc.user?.id };
        } catch (e) { req.log.error(e, 'getBusinessConnection'); }
      }
      if (conn && bm.chat?.type === 'private' && bm.from?.id && bm.from.id !== Number(conn.owner_user_id)) {
        const name = [bm.chat.first_name, bm.chat.last_name].filter(Boolean).join(' ') || null;
        await pool.query(`insert into tg_chats (org_id, chat_id, name, username, last_in_at)
                          select id, $2, $3, $4, now() from orgs where tg_owner_user_id = $1
                          on conflict (org_id, chat_id) do update set name = coalesce(excluded.name, tg_chats.name), username = excluded.username, last_in_at = now()`,
          [conn.owner_user_id, bm.chat.id, name, bm.chat.username ?? null]).catch((e) => req.log.error(e));
        // Xodim «chaqiruv» deb yozsa — bir oylik chaqiruv rejasi (faqat eslatma oladigan xodimlarga).
        if (/^\/?chaqiruv\b/i.test(String(bm.text ?? '').trim())) {
          try {
            const o = await one<any>(pool, `select o.id from orgs o join tg_chats c on c.org_id = o.id and c.chat_id = $2 and c.recall
                                              where o.tg_owner_user_id = $1 limit 1`, [conn.owner_user_id, bm.chat.id]);
            if (o) { const t = await tashkentNow(); await sendTo(o.id, Number(bm.chat.id), await buildPlan(o.id, t.d), bm.business_connection_id); }
          } catch (e) { req.log.error(e, 'chaqiruv rejasi'); }
        }
      }
      return { ok: true };
    }
    // ---- 3D rentgen guruhi: botni guruhga administrator qilib, guruhga "/rentgen <kod>" yoziladi (Sozlamalar → Rasm agenti) ----
    const gm = body.message;
    if (gm?.chat && (gm.chat.type === 'group' || gm.chat.type === 'supergroup')) {
      const gid = String(gm.chat.id);
      try {
        if (gm.migrate_to_chat_id) { await pool.query('update orgs set cbct_chat_id = $2 where cbct_chat_id = $1', [gid, String(gm.migrate_to_chat_id)]); return { ok: true }; }
        const gt = String(gm.text ?? '').trim();
        if (/^\/rentgen(@\w+)?(\s|$)/.test(gt)) {
          const code = gt.split(/\s+/)[1] ?? '';
          const org = code ? await one<any>(pool, 'update orgs set cbct_chat_id = $2, cbct_link_code = null where cbct_link_code = $1 returning name', [code, gid]) : null;
          await tg('sendMessage', { chat_id: gm.chat.id, text: org ? `✅ Bu guruh «${org.name}» 3D rentgenlari uchun ulandi. Guruhga tashlangan fayllar Tish Duxtir bulutchasiga va skaner kanaliga tushadi.` : 'Kod noto‘g‘ri. Dasturda Sozlamalar → Rasm agenti bo‘limidan yangi kod oling.' }).catch(() => {});
          if (org) await tg('deleteMessage', { chat_id: gm.chat.id, message_id: gm.message_id }).catch(() => {});
          return { ok: true };
        }
        for (const o of await many<any>(pool, 'select id from orgs where cbct_chat_id = $1', [gid])) await cbctMessage(o.id, gm, req.log);
      } catch (e) { req.log.error(e, '3D rentgen guruhi'); }
      return { ok: true };
    }
    // Guruhdan botga forward qilingan (yoki to'g'ridan yuborilgan) 3D rentgenlar — faqat guruh a'zolaridan.
    if (gm?.chat?.type === 'private' && gm.from?.id && (gm.forward_origin || gm.forward_date || gm.document || gm.video)) {
      try {
        const orgs = await cbctOrgsOf(gm.from.id);
        if (orgs.length) {
          let added = 0;
          for (const id of orgs) if (await cbctMessage(id, gm, req.log)) added++;
          if (added && (gm.document || gm.video)) await tg('setMessageReaction', { chat_id: gm.chat.id, message_id: gm.message_id, reaction: [{ type: 'emoji', emoji: '👌' }] }).catch(() => {});
          return { ok: true };
        }
        if ((gm.document || gm.video) && Date.now() - (rejectedAt.get(gm.from.id) ?? 0) > 2 * 60_000) {
          rejectedAt.set(gm.from.id, Date.now());
          await tg('sendMessage', { chat_id: gm.chat.id, reply_markup: NO_KB, text: 'Fayllar qabul qilinmadi: 3D rentgen guruhi dasturga ulanmagan yoki siz guruh a’zosi emassiz. Guruh ulangach fayllarni qayta forward qiling.' }).catch(() => {});
          return { ok: true };
        }
      } catch (e) { req.log.error(e, '3D rentgen forward'); return { ok: true }; }
    }
    // Botga shaxsiy yozgan har kim — biznes orqali bormasa, bot orqali yuborish mumkin bo'ladi.
    if (body.message?.chat?.type === 'private') {
      const ch = body.message.chat;
      await pool.query(`insert into tg_bot_users (chat_id, name, last_at) values ($1, $2, now()) on conflict (chat_id) do update set name = excluded.name, last_at = now()`,
        [ch.id, [ch.first_name, ch.last_name].filter(Boolean).join(' ') || null]).catch(() => {});
      // Egasini bog'lash: "/biznes <kod>" (kod — Sozlamalar → Bemor chaqirish)
      const tx_ = String(body.message.text ?? '').trim();
      if (tx_.startsWith('/biznes')) {
        const code = tx_.split(/\s+/)[1] ?? '';
        const org = code ? await one<any>(pool, 'update orgs set tg_owner_user_id = $2, tg_biz_code = null where tg_biz_code = $1 returning name', [code, body.message.from?.id ?? ch.id]) : null;
        await tg('sendMessage', { chat_id: ch.id, reply_markup: NO_KB, text: org
          ? `✅ Siz «${org.name}» biznes akkaunt egasi sifatida bog‘landingiz.\nEndi Telegram → Sozlamalar → Telegram для бизнеса → Автоматизация чатов bo‘limida shu botni ulang.`
          : 'Kod noto‘g‘ri yoki eskirgan. Dasturda Sozlamalar → Bemor chaqirish bo‘limidan yangi kod oling.' }).catch(() => {});
        return { ok: true };
      }
    }
    // Yopiq kanalni arxiv sifatida ulash: kanalga "/arxiv <kod>" yoziladi (bot kanalda administrator bo'lishi kerak).
    const cpost = (req.body as any)?.channel_post;
    if (cpost?.chat?.id && typeof cpost.text === 'string' && cpost.text.trim().startsWith('/arxiv')) {
      const code = cpost.text.trim().split(/\s+/)[1] ?? '';
      try {
        const org = code ? await one<any>(pool, `update orgs set telegram_archive_chat_id = $2, archive_link_code = null where archive_link_code = $1 returning name`, [code, cpost.chat.id]) : null;
        await tg('sendMessage', { chat_id: cpost.chat.id, text: org ? `✅ Bu kanal «${org.name}» rasmlar arxivi sifatida ulandi. Har kecha kunlik rasmlar shu yerga yuboriladi.` : 'Kod noto‘g‘ri. Dasturda Sozlamalar → Klinika → Rasmlar arxivi bo‘limidan yangi kod oling.' });
        if (org) await tg('deleteMessage', { chat_id: cpost.chat.id, message_id: cpost.message_id }).catch(() => {});
      } catch (e) { req.log.error(e, 'arxiv kanali'); }
      return { ok: true };
    }
    // Katta fayllar arxivi kanali: kanalga "/fayllar <kod>" (Sozlamalar → Rasm agenti → Katta fayllar arxivi).
    if (cpost?.chat?.id && typeof cpost.text === 'string' && /^\/fayllar(@\w+)?(\s|$)/.test(cpost.text.trim())) {
      const code = cpost.text.trim().split(/\s+/)[1] ?? '';
      try {
        const org = code ? await one<any>(pool, `update orgs set vault_chat_id = $2, vault_link_code = null where vault_link_code = $1 returning name`, [code, String(cpost.chat.id)]) : null;
        await tg('sendMessage', { chat_id: cpost.chat.id, text: org ? `✅ Bu kanal «${org.name}» katta fayllar arxivi sifatida ulandi. Agent yuborgan videolar va bemor papkalari shu yerga tartib bilan joylanadi.` : 'Kod noto‘g‘ri. Dasturda Sozlamalar → Rasm agenti → Katta fayllar arxivi bo‘limidan yangi kod oling.' });
        if (org) await tg('deleteMessage', { chat_id: cpost.chat.id, message_id: cpost.message_id }).catch(() => {});
      } catch (e) { req.log.error(e, 'katta arxiv kanali'); }
      return { ok: true };
    }
    // Skaner fayllari kanali: kanalga "/skaner <kod>" (Sozlamalar → Rasm agenti).
    if (cpost?.chat?.id && typeof cpost.text === 'string' && cpost.text.trim().startsWith('/skaner')) {
      const code = cpost.text.trim().split(/\s+/)[1] ?? '';
      try {
        const org = code ? await one<any>(pool, `update orgs set scan_chat_id = $2, scan_link_code = null where scan_link_code = $1 returning name`, [code, cpost.chat.id]) : null;
        await tg('sendMessage', { chat_id: cpost.chat.id, text: org ? `✅ Bu kanal «${org.name}» skaner fayllari uchun ulandi.` : 'Kod noto‘g‘ri. Dasturda Sozlamalar → Rasm agenti bo‘limidan yangi kod oling.' });
        if (org) await tg('deleteMessage', { chat_id: cpost.chat.id, message_id: cpost.message_id }).catch(() => {});
      } catch (e) { req.log.error(e, 'skaner kanali'); }
      return { ok: true };
    }
    const mm = msg.success ? msg.data.message : undefined;
    if (!mm?.text || mm.chat.type !== 'private') return { ok: true };
    const chat = mm.chat.id;
    const text = mm.text.trim();
    try {
      if (text.startsWith('/start')) {
        const code = text.split(/\s+/)[1];
        if (!code) { await tg('sendMessage', { chat_id: chat, reply_markup: NO_KB, text: 'Assalomu alaykum! Ulanish uchun klinikadan berilgan havolani bosing.\n/hisobot — joriy hisobot' }); return { ok: true }; }
        const r = await tx(null, async (c) => {
          const l = await one<any>(c, 'delete from tg_link_codes where code = $1 and expires_at > now() returning org_id, counterparty_id, user_id', [code]);
          if (!l) return null;
          const name = mm.from?.username ? `@${mm.from.username}` : mm.from?.first_name ?? null;
          if (l.user_id) {
            await c.query('update users set telegram_id = null, telegram_name = null where telegram_id = $1 and id <> $2', [chat, l.user_id]);
            const u = await one<any>(c, 'update users set telegram_id = $2, telegram_name = $3 where id = $1 returning full_name as name', [l.user_id, chat, name]);
            const k = await c.query('update counterparties set telegram_chat_id = $3, telegram_name = $4 where org_id = $1 and member_user_id = $2 and not archived', [l.org_id, l.user_id, chat, name]);
            return { ...u, noReports: !k.rowCount };
          }
          return one<any>(c, 'update counterparties set telegram_chat_id = $2, telegram_name = $3 where id = $1 returning name', [l.counterparty_id, chat, name]);
        });
        await tg('sendMessage', { chat_id: chat, reply_markup: NO_KB, text: r?.noReports ? `✅ Ulandingiz: ${r.name}\nTelegramingiz Tish Duxtir akkauntingizga bog‘landi.` : r ? `✅ Ulandingiz: ${r.name}\nEndi sizga pul berilganda shu yerga hisobot keladi.\n/hisobot — joriy hisobot` : 'Havola eskirgan yoki ishlatilgan. Klinikadan yangisini so‘rang.' });
      } else if (/^\/?chaqiruv\b/i.test(text)) {
        const orgs = await many<any>(pool, 'select org_id from tg_chats where chat_id = $1 and recall', [chat]);
        if (!orgs.length) await tg('sendMessage', { chat_id: chat, reply_markup: NO_KB, text: 'Siz chaqiruv eslatmalarini oluvchi xodim sifatida belgilanmagansiz.' });
        const t = await tashkentNow();
        for (const o of orgs) await sendTo(o.org_id, chat, await buildPlan(o.org_id, t.d), null);
      } else if (text.startsWith('/hisobot')) {
        // Har bir ulangan kontragent va filial bo'yicha hisobot (bo'sh filiallar o'tkazib yuboriladi).
        const reps = await tx(null, async (c) => {
          const cps = await many<any>(c, 'select id, org_id from counterparties where telegram_chat_id = $1', [chat]);
          const out: Awaited<ReturnType<typeof buildReport>>[] = [];
          for (const k of cps) {
            for (const b of await many<any>(c, 'select id from branches where org_id = $1 and not archived order by position', [k.org_id])) {
              const has = await one(c, `select 1 where exists (select 1 from money_moves where counterparty_id = $1 and branch_id = $2)
                                          or exists (select 1 from lab_orders where technician_id = $1 and branch_id = $2)
                                          or exists (select 1 from counterparty_invoices where counterparty_id = $1 and branch_id = $2)
                                          or exists (select 1 from counterparties cc join staff_attendance a on a.user_id = cc.member_user_id where cc.id = $1 and a.branch_id = $2)
                                          or exists (select 1 from counterparties cc join money_moves p on p.doctor_id = cc.member_user_id where cc.id = $1 and p.branch_id = $2)`, [k.id, b.id]);
              if (has) out.push(await buildReport(c, k.org_id, b.id, k.id));
            }
          }
          return out;
        });
        if (!reps.length) await tg('sendMessage', { chat_id: chat, reply_markup: NO_KB, text: 'Siz hali hech qaysi kontragentga ulanmagansiz yoki hisob yo‘q.' });
        for (const r of reps) {
          if (r.xlsx) await sendDocument(chat, r.filename, r.xlsx, r.text);
          else await tg('sendMessage', { chat_id: chat, reply_markup: NO_KB, text: r.text });
        }
      } else {
        await tg('sendMessage', { chat_id: chat, reply_markup: NO_KB, text: 'Bu botda faqat bitta buyruq bor:\n/hisobot — joriy hisobot (qancha hisoblangan, berilgan va qarz)' });
      }
    } catch (e) { req.log.error(e, 'telegram webhook'); }
    return { ok: true };
  });
}
