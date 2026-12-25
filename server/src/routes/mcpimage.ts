// Claude (MCP) uchun yagona yozish amali: rasmsiz tovarga rasm qo'yish.
//   * Xodim qo'ygan rasmga tegmaydi: faqat rasm bo'lmasa yoki hozirgi rasmni Claude o'zi qo'ygan bo'lsa.
//   * Faqat products.image_path / image_mime; har biri product_image_log ga yoziladi, dasturda olib tashlanadi.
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

const sha = (s: string) => crypto.createHash('sha256').update(s).digest();

export async function mcpImageRoutes(app: FastifyInstance) {
  app.post('/api/mcp/product-image', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req) => {
    const pw = process.env.MCP_DB_PASSWORD ?? '';
    if (pw.length < 32 || !crypto.timingSafeEqual(sha(req.headers.authorization ?? ''), sha(`Bearer ${imageToken(pw)}`))) throw new HttpError(404, 'Topilmadi');
    const b = z.object({ org_id: z.string().uuid(), product_id: z.string().uuid(), url: z.string().max(2000), who: z.string().trim().min(1).max(100) }).parse(req.body);
    const p = await one<any>(pool, `select p.id, p.name, p.image_path, exists (select 1 from product_image_log l where l.product_id = p.id and l.image_path = p.image_path) mine
                                      from products p where p.id = $1 and p.org_id = $2 and not p.archived`, [b.product_id, b.org_id]);
    if (!p) throw notFound('Tovar topilmadi');
    if (p.image_path && !p.mine) throw bad(`«${p.name}»ning rasmi bor (xodim qo‘ygan) — almashtirib bo‘lmaydi`);
    const src = await fetchImage(b.url);
    let jpg: Buffer;
    try {
      const im = sharp(src, { limitInputPixels: 50_000_000 });
      const m = await im.metadata();
      if (!['jpeg', 'png', 'webp'].includes(m.format ?? '')) throw new Error('format');
      if (Math.min(m.width ?? 0, m.height ?? 0) < 100) throw bad('Rasm juda kichik (kamida 100 piksel)');
      jpg = await im.rotate().resize(1000, 1000, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#fff' }).jpeg({ quality: 88 }).toBuffer();
    } catch (e) { throw e instanceof HttpError ? e : bad('Havolada rasm yo‘q (faqat JPG, PNG, WEBP)'); }
    const rel = path.join(b.org_id, 'products', `${crypto.randomUUID()}.jpg`), abs = path.join(config.filesDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, jpg);
    try {
      await tx(null, async (c) => {
        // Shu orada xodim rasm qo'ygan bo'lsa — uniki qoladi.
        const u = await one(c, `update products set image_path = $2, image_mime = 'image/jpeg' where id = $1 and image_path is not distinct from $3 returning id`, [p.id, rel, p.image_path]);
        if (!u) throw bad('Shu orada rasm o‘zgardi, qayta tekshiring');
        await c.query('insert into product_image_log (org_id, product_id, image_path, source_url, who) values ($1, $2, $3, $4, $5)', [b.org_id, p.id, rel, b.url, b.who]);
      });
    } catch (e) { fs.rmSync(abs, { force: true }); throw e; }
    if (p.image_path) fs.rmSync(path.join(config.filesDir, p.image_path), { force: true });
    return { ok: true, tovar: p.name, hajm_kb: Math.round(jpg.length / 1024) };
  });

  // Dasturda: Claude qo'ygan va hali turgan rasmlar (olib tashlash — DELETE /api/products/:id/image).
  app.get('/api/product-image-log', async (req) => {
    const m = requireMember(req);
    if (!can(m, 'warehouse.admin')) throw forbidden();
    return many(pool, `select p.id, p.name, p.image_path, l.source_url, l.who, l.created_at from product_image_log l join products p on p.id = l.product_id and p.image_path = l.image_path
                        where l.org_id = $1 order by l.created_at desc`, [m.org_id]);
  });
}
