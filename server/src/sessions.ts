// Qurilmalar: har bir sessiya tokeni — bitta qurilma. Token saqlanmaydi, faqat xeshidan olingan id.
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import type { FastifyRequest } from 'fastify';
import { pool, many } from './db.js';

export const sessionId = (token: string) => {
  const h = createHash('sha256').update(token).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
};

/** Yangi qurilmani yozish yoki oxirgi faollikni yangilash (xato bo'lsa so'rovga xalal bermaydi). */
export function touchSession(id: string, userId: string, tv: number, req: FastifyRequest) {
  return pool.query(`insert into user_sessions (id, user_id, token_version, ip, user_agent) values ($1, $2, $3, $4, $5)
                     on conflict (id) do update set last_seen_at = now(), ip = excluded.ip, user_agent = excluded.user_agent`,
    [id, userId, tv, isIP(req.ip) ? req.ip : null, String(req.headers['user-agent'] ?? '').slice(0, 400)]).catch((e) => req.log.error(e, 'qurilma'));
}

/** Brauzer va qurilma nomi: "SM-A546B · Chrome", "iPhone · Safari", "Windows · Edge". */
export function deviceName(ua: string | null, model: string | null): string {
  const s = ua ?? '';
  // Android'da rusum "Android 14; SM-A546B" ko'rinishida; yangi Chrome uni "K" deb yashiradi (o'shanda model ishlatiladi).
  const am = /Android [\d.]+; (?:[a-z]{2}[-_][A-Za-z]{2}; )?([^;)]+?)(?: Build\/[^;)]*)?[;)]/.exec(s)?.[1]?.trim();
  const dev = model || (/iPhone/.test(s) ? 'iPhone' : /iPad/.test(s) ? 'iPad'
    : /Android/.test(s) ? (am && am !== 'K' && am !== 'Mobile' ? am : 'Android') : /Windows/.test(s) ? 'Windows kompyuter'
      : /Mac OS X/.test(s) ? 'Mac' : /CrOS/.test(s) ? 'Chromebook' : /Linux/.test(s) ? 'Linux kompyuter' : 'Noma’lum qurilma');
  const br = /Telegram/i.test(s) ? 'Telegram' : /YaBrowser/.test(s) ? 'Yandex' : /Edg(e|A|iOS)?\//.test(s) ? 'Edge' : /OPR\//.test(s) ? 'Opera' : /SamsungBrowser/.test(s) ? 'Samsung brauzeri'
    : /Firefox|FxiOS/.test(s) ? 'Firefox' : /Chrome|CriOS/.test(s) ? 'Chrome' : /Safari/.test(s) ? 'Safari' : '';
  return br ? `${dev} · ${br}` : dev;
}

/** Hozir kirib turgan qurilmalar (token muddati — 30 kun). */
export async function devicesOf(userId: string, current: string | null) {
  const rows = await many<any>(pool, `select s.id, s.ip, s.user_agent, s.model, s.created_at, s.last_seen_at from user_sessions s join users u on u.id = s.user_id
      where s.user_id = $1 and s.revoked_at is null and s.token_version = u.token_version and s.created_at > now() - interval '31 days' order by s.last_seen_at desc limit 50`, [userId]);
  return rows.map((r) => ({ id: r.id, name: deviceName(r.user_agent, r.model), ip: r.ip, created_at: r.created_at, last_seen_at: r.last_seen_at, current: r.id === current }));
}

export const revokeDevice = async (userId: string, id: string) =>
  ((await pool.query('update user_sessions set revoked_at = now(), unlocked_until = null where id = $1 and user_id = $2 and revoked_at is null', [id, userId])).rowCount ?? 0) > 0;
