// Rasmlarning kichik nusxasi (480px WEBP). Bir marta yasaladi va diskda saqlanadi:
// ro'yxat/tarixda faqat shu nusxa yuklanadi, asl fayl faqat kattalashtirilganda.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { config } from './config.js';

const SIZE = 480;
sharp.cache(false);
sharp.concurrency(1);

/** Asl fayl yo'lidan kichik nusxa yo'li: <papka>/thumbs/<nom>.webp (fayl almashsa ham yo'l o'zgarmaydi). */
export function thumbRel(storagePath: string) {
  return path.join(path.dirname(storagePath), 'thumbs', `${path.basename(storagePath)}.webp`);
}

export function absIn(rel: string | null | undefined) {
  if (!rel) return null;
  const a = path.join(config.filesDir, rel);
  return a.startsWith(config.filesDir + path.sep) ? a : null;
}

export const thumbable = (mime: string | null | undefined) => !!mime && /^image\/(jpeg|png|webp|gif|tiff|bmp)$/.test(mime);

const running = new Map<string, Promise<string | null>>();

/**
 * Kichik nusxani yasash (bor bo'lsa — darhol qaytaradi). `src` — asl fayl yo'li yoki baytlari.
 * Muvaffaqiyatsiz bo'lsa null (chaqiruvchi asl faylni beradi).
 */
export function ensureThumb(storagePath: string, src: string | (() => Promise<Buffer>)): Promise<string | null> {
  const rel = thumbRel(storagePath);
  const abs = absIn(rel);
  if (!abs) return Promise.resolve(null);
  if (fs.existsSync(abs)) return Promise.resolve(rel);
  const prev = running.get(abs);
  if (prev) return prev;
  const job = (async () => {
    try {
      const input = typeof src === 'string' ? src : await src();
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      const tmp = `${abs}.${process.pid}.tmp`;
      await sharp(input, { failOn: 'none' }).rotate().resize(SIZE, SIZE, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 72 }).toFile(tmp);
      fs.renameSync(tmp, abs);
      return rel;
    } catch {
      return null;
    } finally {
      running.delete(abs);
    }
  })();
  running.set(abs, job);
  return job;
}

export const THUMB_CACHE = 'private, max-age=31536000, immutable';
