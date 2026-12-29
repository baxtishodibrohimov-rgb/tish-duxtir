// Claude uchun MCP server (Streamable HTTP, holatsiz). Bazadan faqat o'qiydi; yozish amallari (tovar rasmi, bemor statusi, chaqirish sanasi, bemor tarixi, qabul yozish, karta tahriri, yangi karta) API orqali.
//   Manzil: https://mcp.<domen>/mcp/<MCP_KEY>   — kalit .env da, kodda yo'q.
//   Kalit noto'g'ri bo'lsa — oddiy 404 (manzil borligini ham bildirmaydi).
//   Ishga tushirish: node dist/mcp/index.js  (docker compose: mcp servisi)
import http from 'node:http';
import crypto from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { pool, rows } from './db.js';
import { registerTools } from './tools.js';

const PORT = Number(process.env.MCP_PORT ?? 3100);
const KEY = process.env.MCP_KEY ?? '';
const BODY_MAX = 1024 * 1024;
const PER_MIN = Number(process.env.MCP_RATE_PER_MIN ?? 240);

if (!/^[A-Za-z0-9_-]{48,}$/.test(KEY)) {
  console.error('MCP_KEY .env da yo‘q yoki juda qisqa (kamida 48 belgi: harf, raqam, _ yoki -). Yaratish: openssl rand -hex 32');
  process.exit(1);
}
if (!process.env.MCP_DATABASE_URL) {
  console.error('MCP_DATABASE_URL yo‘q');
  process.exit(1);
}

const keyHash = crypto.createHash('sha256').update(KEY).digest();
function keyOk(k: string) {
  return crypto.timingSafeEqual(crypto.createHash('sha256').update(k).digest(), keyHash);
}

// Qaysi klinika: MCP_ORG_ID yoki bazadagi yagona tashkilot.
let orgId = process.env.MCP_ORG_ID ?? '';
async function org(): Promise<string> {
  if (orgId) return orgId;
  const list = await rows(`select id from orgs order by created_at limit 2`);
  if (list.length !== 1) throw new Error('Bazada bir nechta tashkilot bor — .env da MCP_ORG_ID ni ko‘rsating');
  orgId = String(list[0].id);
  return orgId;
}

// Oddiy chegara: daqiqasiga PER_MIN so'rov (hammasiga birga).
let win = 0, count = 0;
function limited() {
  const now = Math.floor(Date.now() / 60_000);
  if (now !== win) { win = now; count = 0; }
  return ++count > PER_MIN;
}

function send(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

async function readBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > BODY_MAX) throw Object.assign(new Error('too_large'), { status: 413 });
    chunks.push(c as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return undefined;
  try { return JSON.parse(text); } catch { throw Object.assign(new Error('bad_json'), { status: 400 }); }
}

const srv = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  if (url.pathname === '/health') return send(res, 200, { ok: true });
  const m = /^\/mcp\/([^/]+)\/?$/.exec(url.pathname);
  if (!m || !keyOk(m[1])) return send(res, 404, { error: 'not_found' });
  if (limited()) return send(res, 429, { error: 'Juda ko‘p so‘rov, birozdan keyin' });

  // Holatsiz rejim: har so'rovga yangi server + transport (sessiya yo'q, GET oqimi kerak emas).
  if (req.method !== 'POST') {
    res.writeHead(405, { allow: 'POST' }).end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null }));
    return;
  }
  const t0 = Date.now();
  try {
    const body = await readBody(req);
    const server = new McpServer({ name: 'tish-duxtir', version: '1.0.0' }, {
      instructions: `Tish Duxtir stomatologiya klinikasining bazasi (faqat o'qish; faqat yettita yozish amali bor: mahsulot_rasmini_qoyish, qabul_yozish, yangi_bemor, bemor_kartasini_tahrirlash, bemor_statusini_ozgartirish, bemor_chaqirish_sanasi va bemor_tarixiga_yozish — ularni faqat foydalanuvchi aniq so'raganda chaqiring; har yozuv jurnalga tushadi va dasturda bekor qilinadi). Javoblarni o'zbek tilida bering, summalarni so'mda, minglik bo'shliq bilan (1 250 000 so'm). Avval tayyor toollardan foydalaning (bemor_qidirish, bemor_kartasi, qabullar, moliya_hisoboti, lab_buyurtmalar, klinika_royxatlari); ular yetmasa — baza_sxemasi, keyin sql_sorov. Bemorlarning shaxsiy ma'lumotlarini faqat so'ralganda ko'rsating.`,
    });
    registerTools(server, await org());
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { transport.close().catch(() => {}); server.close().catch(() => {}); });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
    const tool = (body as any)?.method === 'tools/call' ? (body as any)?.params?.name : (body as any)?.method;
    console.log(`${new Date().toISOString()} ${tool ?? '-'} ${Date.now() - t0}ms`);   // kalit va so'rov mazmuni logga yozilmaydi
  } catch (e: any) {
    if (!res.headersSent) send(res, e?.status ?? 500, { jsonrpc: '2.0', error: { code: -32603, message: e?.status ? e.message : 'Server xatosi' }, id: null });
    if (!e?.status) console.error('MCP xato:', e?.message ?? e);
  }
});

srv.requestTimeout = 30_000;
srv.listen(PORT, '0.0.0.0', () => console.log(`Tish Duxtir MCP: :${PORT} `));

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => { srv.close(); pool.end().finally(() => process.exit(0)); });
}
