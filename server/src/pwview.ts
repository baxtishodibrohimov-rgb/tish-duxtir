// Egaga ko'rinadigan parol: shifrlangan nusxa bazada, kalit faqat serverda (.env dagi JWT_SECRET dan hosil qilinadi).
// JWT_SECRET almashsa eski nusxalar ochilmaydi — xodim qayta kirganda yangi nusxa o'zi yoziladi.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { config } from './config.js';
import { pool, type Db } from './db.js';

const key = Buffer.from(hkdfSync('sha256', config.jwtSecret, 'tishduxtir', 'password-view-v1', 32));

function seal(userId: string, pw: string) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(userId));
  const body = Buffer.concat([c.update(pw, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}

export function unseal(userId: string, enc: string | null): string | null {
  if (!enc) return null;
  try {
    const b = Buffer.from(enc, 'base64');
    const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12)).setAAD(Buffer.from(userId)).setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  } catch { return null; }
}

/** Parol nusxasini yozish. Klinika egasining paroli hech qachon saqlanmaydi. */
export const rememberPassword = (c: Db | typeof pool, userId: string, pw: string) =>
  c.query(`update users u set password_enc = case when exists (select 1 from members m where m.user_id = u.id and m.role = 'owner') then null else $2 end where id = $1`,
    [userId, seal(userId, pw)]);
