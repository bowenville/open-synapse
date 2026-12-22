// One tiny interface over two databases. All SQL in the app is written with `?` placeholders
// and portable types; the Postgres driver rewrites placeholders to $1, $2, ...
//
//   database.url = "sqlite:./data/synapse.db"            (default, built into Node, no service)
//   database.url = "postgres://user:pass@host:5432/db"   (needs `npm install pg`)
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import cfg from '../config.js';
import { SCHEMA } from './schema.js';

let driver;

async function openSqlite(file) {
  const { DatabaseSync } = await import('node:sqlite');
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  return {
    kind: 'sqlite',
    async one(sql, p = []) { return db.prepare(sql).get(...p) ?? null; },
    async all(sql, p = []) { return db.prepare(sql).all(...p); },
    async run(sql, p = []) { const r = db.prepare(sql).run(...p); return { changes: Number(r.changes) }; },
    async exec(sql) { db.exec(sql); },
    async close() { db.close(); },
  };
}

async function openPostgres(url) {
  let pg;
  try { pg = (await import('pg')).default; }
  catch { throw new Error('database: a postgres:// url needs the pg package. Run `npm install pg`.'); }
  const pool = new pg.Pool({ connectionString: url });
  // A database started alongside us (docker compose) can take a while to accept connections.
  for (let i = 1; ; i++) {
    try { await pool.query('SELECT 1'); break; }
    catch (e) {
      if (i >= 30) throw new Error(`database: cannot reach Postgres after 60s: ${e.message}`);
      if (i === 1) console.log('[db] waiting for Postgres...');
      await new Promise(r => setTimeout(r, 2000));
    }
  }
  const conv = (sql) => { let i = 0; return sql.replace(/\?/g, () => `$${++i}`); };
  return {
    kind: 'postgres',
    async one(sql, p = []) { return (await pool.query(conv(sql), p)).rows[0] ?? null; },
    async all(sql, p = []) { return (await pool.query(conv(sql), p)).rows; },
    async run(sql, p = []) { return { changes: (await pool.query(conv(sql), p)).rowCount }; },
    async exec(sql) { await pool.query(sql); },
    async close() { await pool.end(); },
  };
}

export async function initDb() {
  const url = cfg.database.url;
  if (url.startsWith('sqlite:')) driver = await openSqlite(url.slice(7) || './data/synapse.db');
  else if (/^postgres(ql)?:\/\//.test(url)) driver = await openPostgres(url);
  else throw new Error(`database: unsupported url "${url}" (use sqlite:... or postgres://...)`);
  for (const stmt of SCHEMA(driver.kind)) await driver.exec(stmt);
  console.log(`[db] ${driver.kind} ready`);
  return driver;
}

export const db = {
  one: (s, p) => driver.one(s, p),
  all: (s, p) => driver.all(s, p),
  run: (s, p) => driver.run(s, p),
  get kind() { return driver?.kind; },
  close: () => driver?.close(),
};
