// API tomonda: so'rov haqiqatan MCP servisidan kelganini tekshirish (noto'g'ri kalitga 404 — manzil borligi bilinmasin).
import crypto from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { HttpError } from '../errors.js';
import { imageToken } from './token.js';

const sha = (s: string) => crypto.createHash('sha256').update(s).digest();

export function requireMcp(req: FastifyRequest) {
  const pw = process.env.MCP_DB_PASSWORD ?? '';
  if (pw.length < 32 || !crypto.timingSafeEqual(sha(req.headers.authorization ?? ''), sha(`Bearer ${imageToken(pw)}`))) throw new HttpError(404, 'Topilmadi');
}
