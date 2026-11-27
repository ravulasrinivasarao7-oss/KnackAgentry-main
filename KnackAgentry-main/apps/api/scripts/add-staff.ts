import { getPool, closePool } from '../src/db.js';
import { STAFF_ROLES } from '@kh/shared';
import { isProductionEnvironment, staffAccountAllowed } from '../src/lib/seed-policy.js';

/**
 * Add or update a staff user and (optionally) assign all clients.
 *   node dist/add-staff.mjs <email> "<name>" <admin|reviewer|technician|sales|contracts> [--all-clients]
 * The person also needs a Cognito user with the same email (MFA is enforced at first sign-in).
 */
const [email, name, role] = process.argv.slice(2);
if (!email || !name || !STAFF_ROLES.includes(role as any)) {
  console.error('usage: add-staff <email> "<name>" <role> [--all-clients]');
  process.exit(1);
}
const production = isProductionEnvironment(process.env.NODE_ENV, process.env.APP_ENV);
if (!staffAccountAllowed(production, email, name)) {
  console.error('Sample staff accounts cannot be added in production');
  process.exit(1);
}
const pool = await getPool();
const existing = (await pool.query(`select id from staff_users where lower(email) = lower($1)`, [email])).rows[0];
if (!staffAccountAllowed(production, email, name, existing?.id)) {
  await closePool();
  console.error('Sample staff accounts cannot be added in production');
  process.exit(1);
}
const { rows } = await pool.query(
  `insert into staff_users (email, name, role) values (lower($1), $2, $3)
   on conflict (email) do update set name = excluded.name, role = excluded.role, active = true returning id`,
  [email, name, role],
);
if (process.argv.includes('--all-clients')) {
  await pool.query(`insert into staff_assignments (staff_user_id, organization_id) select $1, id from organizations on conflict do nothing`, [rows[0].id]);
}
await pool.query(`insert into audit_log (actor, action, entity, entity_id, after) values ('system:add-staff','staff.upsert','staff_user',$1,$2)`, [rows[0].id, JSON.stringify({ email, role })]);
console.log(`staff ${email} (${role}) ready`);
await closePool();
