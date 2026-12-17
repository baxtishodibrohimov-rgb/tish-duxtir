// Migratsiyalarni tartib bilan qo'llaydi. Har biri bir marta, tranzaksiya ichida.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from './db.js';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations');

export async function migrate() {
  await pool.query(`create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())`);
  const done = new Set((await pool.query('select name from schema_migrations')).rows.map((r) => r.name));
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    if (done.has(f)) continue;
    const c = await pool.connect();
    try {
      await c.query('begin');
      await c.query(fs.readFileSync(path.join(dir, f), 'utf8'));
      await c.query('insert into schema_migrations (name) values ($1)', [f]);
      await c.query('commit');
      console.log(`✓ ${f}`);
    } catch (e) {
      await c.query('rollback');
      console.error(`✗ ${f}`);
      throw e;
    } finally {
      c.release();
    }
  }
  await syncMcpRole();
}

// Claude MCP serverining faqat o'qiydigan foydalanuvchisi: parol .env dagi MCP_DB_PASSWORD dan.
// Parol bo'lmasa — rol kira olmaydi (nologin). Parol hech qayerga yozilmaydi va logga chiqmaydi.
async function syncMcpRole() {
  const pw = process.env.MCP_DB_PASSWORD ?? '';
  const exists = (await pool.query(`select 1 from pg_roles where rolname = 'tishduxtir_mcp'`)).rowCount;
  if (!exists) return;
  if (!pw) { await pool.query('alter role tishduxtir_mcp nologin'); return; }
  if (!/^[A-Za-z0-9_-]{32,}$/.test(pw)) {
    console.error('MCP_DB_PASSWORD kamida 32 belgi (harf, raqam, _ yoki -) bo‘lishi kerak — MCP o‘chirilgan qoldi');
    await pool.query('alter role tishduxtir_mcp nologin');
    return;
  }
  const c = await pool.connect();
  try { await c.query(`alter role tishduxtir_mcp login password ${c.escapeLiteral(pw)}`); }
  finally { c.release(); }
  console.log('✓ MCP: faqat o‘qiydigan foydalanuvchi tayyor');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  migrate().then(() => pool.end()).catch((e) => { console.error(e); process.exit(1); });
}
