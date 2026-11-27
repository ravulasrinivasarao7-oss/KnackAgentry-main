import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPool, closePool } from '../src/db.js';
import { databaseResetMode } from '../src/lib/seed-policy.js';

const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, '..', 'migrations');
const resetMode = databaseResetMode(process.argv.slice(2), process.env.NODE_ENV, process.env.APP_ENV);
if (resetMode === 'dry-run') {
  console.log('DRY RUN: would drop and recreate schema public; no database connection was opened.');
  process.exit(0);
}
const reset = resetMode === 'reset';

const pool = await getPool();
// Several API tasks may start at once: one migrates, the others wait
const lock = await pool.connect();
await lock.query('select pg_advisory_lock(727001)');
if (reset) {
  console.log('Resetting schema public');
  await pool.query('drop schema public cascade; create schema public; grant all on schema public to public;');
}
await pool.query(`create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())`);
const done = new Set((await pool.query(`select name from schema_migrations`)).rows.map((r) => r.name));
for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
  if (done.has(f)) continue;
  const sql = readFileSync(join(dir, f), 'utf8');
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(sql);
    await c.query(`insert into schema_migrations (name) values ($1)`, [f]);
    await c.query('commit');
    console.log(`applied ${f}`);
  } catch (e) {
    await c.query('rollback');
    console.error(`failed ${f}`);
    throw e;
  } finally {
    c.release();
  }
}
// Keep next months' partitions ready (also scheduled monthly in AWS)
await pool.query(`select ensure_month_partitions(3)`);
await lock.query('select pg_advisory_unlock(727001)');
lock.release();
await closePool();
