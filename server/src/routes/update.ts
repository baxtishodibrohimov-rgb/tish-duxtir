// Sozlamalar → Dasturni yangilash. Sayt faqat "so'rov" faylini qoldiradi; git pull va docker compose ni
// serverdagi deploy/autoupdate.sh (cron, har daqiqada) bajaradi. Papka: deploy/update ↔ /data/update.
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { requireMember } from '../auth.js';
import { forbidden, bad } from '../errors.js';

const DIR = process.env.UPDATE_DIR ?? '/data/update';
const RUNNING = ['pulling', 'building', 'checking'];

function read(name: string) {
  try { return fs.readFileSync(path.join(DIR, name), 'utf8'); } catch { return null; }
}
function mtime(name: string) {
  try { return fs.statSync(path.join(DIR, name)).mtimeMs; } catch { return 0; }
}
function commits(text: string | null) {
  return (text ?? '').split('\n').filter(Boolean).map((l) => {
    const [sha, date, ...rest] = l.split('\t');
    return { sha, date, subject: rest.join('\t') };
  });
}
function status() {
  const st: Record<string, string> = {};
  for (const l of (read('status.txt') ?? '').split('\n')) {
    const i = l.indexOf('=');
    if (i > 0) st[l.slice(0, i)] = l.slice(i + 1);
  }
  // Skript yarim yo'lda to'xtab qolgan bo'lsa (server o'chgan va h.k.), 20 daqiqadan keyin xato deb hisoblaymiz.
  if (RUNNING.includes(st.state ?? '') && st.at && Date.now() - +new Date(st.at) > 20 * 60_000) {
    st.state = 'failed';
    st.error = 'Yangilash 20 daqiqada tugamadi — qayta urinib ko‘ring';
  }
  return st;
}

export async function updateRoutes(app: FastifyInstance) {
  const owner = (req: Parameters<typeof requireMember>[0]) => {
    const m = requireMember(req);
    if (m.role !== 'owner') throw forbidden('Dasturni faqat klinika egasi yangilay oladi');
    return m;
  };

  app.get('/api/update', async (req) => {
    owner(req);
    const cur = commits(read('current.txt'))[0] ?? null;
    // Skript har daqiqada current.txt ni yangilaydi — 3 daqiqadan eski bo'lsa, skript o'rnatilmagan/ishlamayapti.
    const seen = mtime('current.txt');
    const st = status();
    const log = (read('log.txt') ?? '').split('\n').slice(-80).join('\n');
    return {
      configured: seen > 0 && Date.now() - seen < 3 * 60_000,
      last_seen: seen ? new Date(seen).toISOString() : null,
      current: cur,
      pending: commits(read('pending.txt')),
      requested: fs.existsSync(path.join(DIR, 'request')),
      checking: fs.existsSync(path.join(DIR, 'check')),
      status: { state: st.state ?? 'idle', at: st.at || null, from: st.from || null, to: st.to || null, error: st.error || null },
      log,
    };
  });

  app.post('/api/update/run', async (req) => {
    const m = owner(req);
    if (RUNNING.includes(status().state ?? '')) throw bad('Yangilash allaqachon ketyapti');
    try { fs.writeFileSync(path.join(DIR, 'request'), JSON.stringify({ by: m.full_name, at: new Date().toISOString() })); }
    catch { throw bad('Yangilash papkasi topilmadi — serverda bir martalik sozlashni bajaring'); }
    req.log.info({ by: m.user_id }, 'dasturni yangilash so‘raldi');
    return { ok: true };
  });

  app.post('/api/update/check', async (req) => {
    owner(req);
    try { fs.writeFileSync(path.join(DIR, 'check'), new Date().toISOString()); }
    catch { throw bad('Yangilash papkasi topilmadi — serverda bir martalik sozlashni bajaring'); }
    return { ok: true };
  });
}
