import { isAllowedTransition, type Stage } from '@kh/shared';
import type { Ctx, Db } from '../db.js';
import { audit, emit } from './audit.js';
import { gateFailed, notFound } from './errors.js';

/**
 * The only code that changes organizations.stage (spec 8.2).
 * Each guard is checked here; every transition writes an audit row and an outbox event.
 */
export async function transition(db: Db, ctx: Ctx, orgId: string, to: Stage, opts: { reason?: string } = {}) {
  const { rows } = await db.query(`select stage from organizations where id = $1 for update`, [orgId]);
  if (!rows[0]) throw notFound('Organization');
  const from = rows[0].stage as Stage;
  if (from === to) return { from, to };
  if (!isAllowedTransition(from, to)) throw gateFailed(`Cannot move from ${from} to ${to}`);

  const fail = await checkGuard(db, orgId, from, to, opts);
  if (fail) throw gateFailed(fail);

  await db.query(`update organizations set stage = $2, last_activity_at = now() where id = $1`, [orgId, to]);
  await audit(db, ctx, orgId, 'stage.transition', 'organization', orgId, { stage: from }, { stage: to, reason: opts.reason ?? null });
  await emit(db, orgId, 'org.stage_changed', { orgId, from, to });
  return { from, to };
}

/** Returns a plain-words reason when the gate is not met, otherwise null. */
export async function checkGuard(db: Db, orgId: string, from: Stage, to: Stage, opts: { reason?: string }): Promise<string | null> {
  const one = async (sql: string, p: unknown[] = [orgId]) => (await db.query(sql, p)).rows[0];

  if (from === 'invited' && to === 'intake') {
    const r = await one(
      `select (select count(*) from question_bank qb where qb.version = s.question_bank_version) as total,
              (select count(*) from intake_answers a where a.organization_id = $1 and a.value is not null) as answered,
              (select count(*) from scan_consents c where c.organization_id = $1 and c.revoked_at is null) as consents
       from intake_state s where s.organization_id = $1`,
    );
    if (!r) return 'The intake form has not been started';
    if (Number(r.answered) < Number(r.total)) return `All questions must be answered (Not sure counts): ${r.answered} of ${r.total}`;
    if (Number(r.consents) === 0) return 'Scan consent has not been recorded';
    return null;
  }
  if (from === 'intake' && to === 'analysis') {
    const r = await one(`select s.confirmed_at, o.triggers from intake_state s join organizations o on o.id = s.organization_id where s.organization_id = $1`);
    if (!r?.confirmed_at) return 'Staff must confirm the intake answers first';
    const proposed = await one(`select count(*)::int as n from intake_answers where organization_id = $1 and proposed and confirmed_by is null`);
    if (proposed.n > 0) return `${proposed.n} document-proposed answers still need a person to confirm`;
    return null;
  }
  if (from === 'analysis' && to === 'proposal') {
    const r = await one(
      `select count(*)::int as n from gap_items gi join gaps g on g.id = gi.gap_id
       where gi.organization_id = $1 and gi.decision = 'pending' and not gi.blocked
         and g.run_id = (select id from analysis_runs where organization_id = $1 order by started_at desc limit 1)`,
    );
    if (r.n > 0) return `${r.n} AI items still need a decision`;
    return null;
  }
  if (from === 'proposal' && to === 'analysis') {
    return opts.reason?.trim() ? null : 'A reason is required to send the proposal back';
  }
  if (from === 'proposal' && to === 'approved') {
    const p = await one(`select id, signed_at from proposals where organization_id = $1 and status in ('sent','signed','approved') order by version desc limit 1`);
    if (!p?.signed_at) return 'The reviewer has not signed the proposal';
    const c = await one(`select count(*) filter (where not passed)::int as failing from proposal_checks where proposal_id = $1`, [p.id]);
    if (c.failing > 0) return `${c.failing} proposal checks are failing`;
    return null;
  }
  if (from === 'approved' && to === 'proposal') {
    const r = await one(`select count(*)::int as n from plan_steps where organization_id = $1 and state <> 'todo'`);
    return r.n > 0 ? 'Plan work has already started' : null;
  }
  if (from === 'approved' && to === 'plan') {
    const r = await one(`select count(*)::int as n from plans where organization_id = $1`);
    return r.n > 0 ? null : 'Plan has not been generated';
  }
  if (from === 'plan' && to === 'supported') {
    const r = await one(`select count(*) filter (where passed)::int as ok from handoff_checks where organization_id = $1`);
    return r.ok >= 6 ? null : `Hand-off checks: ${r.ok} of 6 pass`;
  }
  return null; // declined / closed_no_response: record kept, no guard
}
