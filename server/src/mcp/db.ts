// MCP uchun bazaga ulanish: faqat o'qiydigan foydalanuvchi (tishduxtir_mcp), har so'rov
// "read only" tranzaksiyada, 5 soniya va 500 qator chegarasi bilan.
import pg from 'pg';

export const MAX_ROWS = 500;
export const TIMEOUT_MS = 5000;

pg.types.setTypeParser(20, (v) => Number(v));     // int8
pg.types.setTypeParser(1700, (v) => Number(v));   // numeric
pg.types.setTypeParser(1082, (v) => v);           // date -> 'YYYY-MM-DD'
pg.types.setTypeParser(1114, (v) => v);           // timestamp -> matn
pg.types.setTypeParser(1184, (v) => v);           // timestamptz -> '2026-12-17 15:00:00+05' (Toshkent vaqti)

const url = process.env.MCP_DATABASE_URL ?? '';
export const pool = new pg.Pool({
  connectionString: url,
  max: 5,
  statement_timeout: TIMEOUT_MS,
  query_timeout: TIMEOUT_MS + 1000,
  connectionTimeoutMillis: 5000,
  idleTimeoutMillis: 30_000,
  application_name: 'tishduxtir-mcp',
});
pool.on('error', () => {});   // uzilgan bo'sh ulanish jarayonni to'xtatmasin

export interface Result { rows: Record<string, unknown>[]; truncated: boolean }

/** Bitta so'rov: read only tranzaksiya, 5 s, ko'pi bilan MAX_ROWS qator. */
export async function read(sql: string, params: unknown[] = [], limit = MAX_ROWS): Promise<Result> {
  const c = await pool.connect();
  try {
    await c.query('begin transaction read only');
    await c.query(`set local statement_timeout = ${TIMEOUT_MS}`);
    await c.query(`set local timezone = 'Asia/Tashkent'`);
    // extended protokol: bitta so'rovda bir nechta buyruq (";" bilan) bajarilmaydi.
    const r = await c.query({ text: sql, values: params, queryMode: 'extended' } as pg.QueryConfig);
    await c.query('rollback');
    const rows = r.rows as Record<string, unknown>[];
    return { rows: rows.slice(0, limit), truncated: rows.length > limit };
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

export async function rows(sql: string, params: unknown[] = [], limit = MAX_ROWS) {
  return (await read(sql, params, limit)).rows;
}

export async function first(sql: string, params: unknown[] = []) {
  return (await read(sql, params, 1)).rows[0] ?? null;
}

/**
 * Claude yozgan erkin SQL: faqat bitta SELECT (yoki WITH ... SELECT).
 * Himoya qatlamlari: (1) matn tekshiruvi, (2) subso'rovga o'rash + extended protokol (bitta buyruq),
 * (3) read only tranzaksiya, (4) bazada rolning faqat SELECT huquqi, (5) 5 s chegarasi.
 */
const WRITE = /\b(insert|update|delete|merge|truncate|drop|alter|create|grant|revoke|copy|vacuum|reindex|cluster|refresh|lock|into|call|nextval|setval|set_config|pg_sleep|pg_terminate_backend|pg_cancel_backend|lo_import|lo_export|dblink)\b/i;

export function checkSelect(sqlIn: string): string {
  let sql = sqlIn.trim();
  while (sql.endsWith(';')) sql = sql.slice(0, -1).trimEnd();
  if (!sql) throw new Error('So‘rov bo‘sh');
  if (sql.length > 20_000) throw new Error('So‘rov juda uzun (20 000 belgidan oshmasin)');
  const head = sql.replace(/^(\s+|--[^\n]*\n?|\/\*[\s\S]*?\*\/)+/, '');
  if (!/^(select|with)\b/i.test(head)) throw new Error('Faqat SELECT (yoki WITH ... SELECT) so‘rovi ruxsat etilgan');
  // Matn ichidagi ";" (satr va izohlardan tashqari) — ikkinchi buyruq urinishi.
  const bare = sql.replace(/'(?:[^']|'')*'/g, "''").replace(/"(?:[^"]|"")*"/g, '""').replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  if (bare.includes(';')) throw new Error('Faqat bitta so‘rov yuboring (";" bilan ajratilgan bir nechta buyruq mumkin emas)');
  if (WRITE.test(bare)) throw new Error('So‘rovda o‘zgartiruvchi buyruq bor — faqat o‘qish mumkin');
  return sql;
}

export async function safeSelect(sqlIn: string): Promise<Result & { columns: string[] }> {
  const sql = checkSelect(sqlIn);
  const c = await pool.connect();
  try {
    await c.query('begin transaction read only');
    await c.query(`set local statement_timeout = ${TIMEOUT_MS}`);
    await c.query(`set local timezone = 'Asia/Tashkent'`);
    const r = await c.query({ text: `select * from (\n${sql}\n) as _sorov limit ${MAX_ROWS + 1}`, values: [], queryMode: 'extended' } as pg.QueryConfig);
    await c.query('rollback');
    const all = r.rows as Record<string, unknown>[];
    return { columns: r.fields.map((f) => f.name), rows: all.slice(0, MAX_ROWS), truncated: all.length > MAX_ROWS };
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
