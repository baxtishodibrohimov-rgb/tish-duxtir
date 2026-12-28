// Claude (MCP) uchun yagona yozish amali: tovarga rasm qo'yish (havoladan yoki tayyor fayl — base64).
//   * Xodim qo'ygan rasm faqat replace=true bilan almashadi; eski fayl o'chirilmaydi.
//   * Faqat products.image_path / image_mime; har biri product_image_log ga yoziladi, dasturda qaytariladi yoki olib tashlanadi.
import type { FastifyInstance } from 'fastify';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { z } from 'zod';
import { pool, tx, one, many } from '../db.js';
import { requireMember } from '../auth.js';
import { can } from '../perms.js';
import { config } from '../config.js';
import { bad, forbidden, notFound, HttpError } from '../errors.js';
import { fetchImage } from '../fetchimage.js';
import { imageToken } from '../mcp/token.js';

const B64_MAX = 1_000_000;   // ~730 KB fayl (nginx-mcp.conf: so‘rov 1 MB gacha)
const DRAWN = 'chizma';      // jurnalda havola o'rnida: rasm fayl ko'rinishida berilgan

function fromBase64(s: string) {
  const t = s.replace(/^data:image\/[a-z+.-]+;base64,/i, '').replace(/\s+/g, '');
  if (!t || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(t)) throw bad('rasm_base64 noto‘g‘ri');
  return Buffer.from(t, 'base64');
}

const sha = (s: string) => crypto.createHash('sha256').update(s).digest();

export async function mcpImageRoutes(app: FastifyInstance) {
  app.post('/api/mcp/product-image', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req) => {
    const pw = process.env.MCP_DB_PASSWORD ?? '';
    if (pw.length < 32 || !crypto.timingSafeEqual(sha(req.headers.authorization ?? ''), sha(`Bearer ${imageToken(pw)}`))) throw new HttpError(404, 'Topilmadi');
    const b = z.object({ org_id: z.string().uuid(), product_id: z.string().uuid(), url: z.string().max(2000).optional(), data: z.string().max(B64_MAX, 'Rasm fayli katta (700 KB gacha)').optional(),
      replace: z.boolean().default(false), who: z.string().trim().min(1).max(100) }).parse(req.body);
    if (!b.url === !b.data) throw bad('rasm_url yoki rasm_base64 dan bittasini bering');
    const p = await one<any>(pool, `select p.id, p.name, p.image_path, p.image_mime, exists (select 1 from product_image_log l where l.product_id = p.id and l.image_path = p.image_path) mine
                                      from products p where p.id = $1 and p.org_id = $2 and not p.archived`, [b.product_id, b.org_id]);
    if (!p) throw notFound('Tovar topilmadi');
    if (p.image_path && !p.mine && !b.replace) throw bad(`«${p.name}»ning rasmi bor (xodim qo‘ygan). Foydalanuvchi almashtirishni so‘ragan bo‘lsa — almashtirish: true bilan chaqiring`);
    const src = b.url ? await fetchImage(b.url) : fromBase64(b.data!);
    let jpg: Buffer;
    try {
      const im = sharp(src, { limitInputPixels: 50_000_000 });
      const m = await im.metadata();
      if (!['jpeg', 'png', 'webp'].includes(m.format ?? '')) throw new Error('format');
      if (Math.min(m.width ?? 0, m.height ?? 0) < 100) throw bad('Rasm juda kichik (kamida 100 piksel)');
      jpg = await im.rotate().resize(1000, 1000, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#fff' }).jpeg({ quality: 88 }).toBuffer();
    } catch (e) { throw e instanceof HttpError ? e : bad(`${b.url ? 'Havolada' : 'Berilgan ma’lumotda'} rasm yo‘q (faqat JPG, PNG, WEBP)`); }
    const rel = path.join(b.org_id, 'products', `${crypto.randomUUID()}.jpg`), abs = path.join(config.filesDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, jpg);
    try {
      await tx(null, async (c) => {
        // Shu orada xodim rasm qo'ygan bo'lsa — uniki qoladi.
        const u = await one(c, `update products set image_path = $2, image_mime = 'image/jpeg' where id = $1 and image_path is not distinct from $3 returning id`, [p.id, rel, p.image_path]);
        if (!u) throw bad('Shu orada rasm o‘zgardi, qayta tekshiring');
        await c.query('insert into product_image_log (org_id, product_id, image_path, source_url, who, old_path, old_mime) values ($1, $2, $3, $4, $5, $6, $7)', [b.org_id, p.id, rel, b.url ?? DRAWN, b.who, p.image_path, p.image_mime]);
      });
    } catch (e) { fs.rmSync(abs, { force: true }); throw e; }
    return { ok: true, tovar: p.name, almashtirildi: !!p.image_path, hajm_kb: Math.round(jpg.length / 1024) };
  });

  // Claude almashtirgan rasmni bekor qilish: eski rasm qaytadi (yangi fayl o'chadi).
  app.post<{ Params: { id: string } }>('/api/product-image-log/:id/revert', async (req) => {
    const m = requireMember(req);
    if (!can(m, 'warehouse.admin')) throw forbidden();
    const l = await one<any>(pool, 'select id, product_id, image_path, old_path, old_mime from product_image_log where id = $1 and org_id = $2', [z.string().uuid().parse(req.params.id), m.org_id]);
    if (!l) throw notFound();
    if (!l.old_path || !fs.existsSync(path.join(config.filesDir, l.old_path))) throw bad('Eski rasm fayli topilmadi');
    await tx(m.user_id, async (c) => {
      if (!(await one(c, 'update products set image_path = $2, image_mime = $3 where id = $1 and image_path = $4 returning id', [l.product_id, l.old_path, l.old_mime, l.image_path]))) throw bad('Bu rasm allaqachon o‘zgargan');
      await c.query('update product_image_log set reverted_at = now(), reverted_by = $2 where id = $1', [l.id, m.user_id]);
    });
    fs.rmSync(path.join(config.filesDir, l.image_path), { force: true });
    return { ok: true };
  });

  // Dasturda: Claude qo'ygan va hali turgan rasmlar (olib tashlash — DELETE /api/products/:id/image).
  app.get('/api/product-image-log', async (req) => {
    const m = requireMember(req);
    if (!can(m, 'warehouse.admin')) throw forbidden();
    return many(pool, `select p.id, p.name, p.image_path, l.id log_id, l.source_url, l.who, l.created_at, l.old_path is not null as has_old from product_image_log l join products p on p.id = l.product_id and p.image_path = l.image_path
                        where l.org_id = $1 order by l.created_at desc`, [m.org_id]);
  });
}
