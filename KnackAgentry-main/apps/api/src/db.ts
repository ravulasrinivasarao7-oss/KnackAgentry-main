import pg from 'pg';
import { config } from './config.js';
import type { StaffRole } from '@kh/shared';

/** Who is acting. Staff carry userId+role; portal (secure-link) callers carry orgId only. */
export type Ctx = {
  actor: string;                 // 'staff:<uuid>' | 'portal:<linkId>' | 'system'
  userId?: string;
  role?: StaffRole;
  orgId?: string;
  requestId?: string;
  ip?: string;
  userAgent?: string;
};

export type Db = pg.PoolClient;

let pool: pg.Pool | undefined;

async function resolveDatabaseUrl(): Promise<string> {
  if (!config.dbSecretArn) return config.databaseUrl;
  // In AWS the RDS-generated secret holds host/user/password
  const { SecretsManagerClient, GetSecretValueCommand } = await import('@aws-sdk/client-secrets-manager');
  const sm = new SecretsManagerClient({});
  const out = await sm.send(new GetSecretValueCommand({ SecretId: config.dbSecretArn }));
  const s = JSON.parse(out.SecretString ?? '{}');
  return `postgres://${encodeURIComponent(s.username)}:${encodeURIComponent(s.password)}@${s.host}:${s.port}/${s.dbname ?? 'knackagentry'}?sslmode=no-verify`;
}

export async function getPool(): Promise<pg.Pool> {
  if (!pool) {
    pool = new pg.Pool({ connectionString: await resolveDatabaseUrl(), max: 20 });
  }
  return pool;
}

export async function closePool() {
  await pool?.end();
  pool = undefined;
}

/**
 * Run fn in a transaction as the restricted role with row-level security context set.
 * Every API query on client data goes through here (spec 8.1).
 */
export async function withTx<T>(ctx: Ctx, fn: (db: Db) => Promise<T>): Promise<T> {
  const p = await getPool();
  const c = await p.connect();
  try {
    await c.query('begin');
    await c.query(
      `select set_config('app.user_id', $1, true), set_config('app.role', $2, true), set_config('app.org_id', $3, true)`,
      [ctx.userId ?? '', ctx.role ?? '', ctx.orgId ?? ''],
    );
    await c.query('set local role knack_app');
    const out = await fn(c);
    await c.query('commit');
    return out;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/**
 * Privileged query outside RLS. Only for: secure-link token lookup (before the org is known),
 * staff lookup at sign-in, migrations and the outbox relay.
 */
export async function systemQuery<R extends pg.QueryResultRow = any>(sql: string, params: unknown[] = []) {
  const p = await getPool();
  return p.query<R>(sql, params);
}
