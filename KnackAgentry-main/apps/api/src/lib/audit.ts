import type { Ctx, Db } from '../db.js';

/** Every write is audited (spec 8.7, 12). */
export async function audit(
  db: Db,
  ctx: Ctx,
  orgId: string | null,
  action: string,
  entity: string,
  entityId: string | null,
  before: unknown = null,
  after: unknown = null,
) {
  await db.query(
    `insert into audit_log (organization_id, actor, action, entity, entity_id, before, after, request_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [orgId, ctx.actor, action, entity, entityId, before === null ? null : JSON.stringify(before), after === null ? null : JSON.stringify(after), ctx.requestId ?? null],
  );
}

/** Transactional outbox (spec 8.3): commits with the business write; a relay publishes to SQS. */
export async function emit(db: Db, orgId: string | null, type: string, payload: Record<string, unknown>) {
  await db.query(`insert into outbox_events (organization_id, type, payload) values ($1,$2,$3)`, [orgId, type, JSON.stringify(payload)]);
}

/** Queue an email via the mail job. */
export async function queueMail(db: Db, orgId: string | null, mail: { to: string; template: string; data: Record<string, unknown> }) {
  await emit(db, orgId, 'mail.send', mail);
}
