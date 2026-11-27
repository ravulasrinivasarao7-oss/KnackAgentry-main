import type { Ctx, Db } from '../db.js';
import { audit, emit } from './audit.js';
import { notFound } from './errors.js';
import { coverageAfter, loadEngineInput, optionGaps, type OptionKey } from './packages.js';
import { summarizeContactVerification } from './contacts.js';

/**
 * Plan engine (spec 6 · 8). The approved option becomes a 90-day plan from the task library:
 * one step per gap the option closes, in the task's lane (1 = days 1-30, 2 = 31-60, 3 = 61-90).
 */
export const HANDOFF_CODES = ['mfa_all', 'accounts_owned', 'backup_restore', 'records_steps', 'it_rules_signed', 'contacts_verified'] as const;
export const HANDOFF_LABEL: Record<string, string> = {
  mfa_all: 'MFA for every account',
  accounts_owned: 'Accounts owned by the client',
  backup_restore: 'Backup in place and one restore tested',
  records_steps: 'Records steps adopted and officer named',
  it_rules_signed: 'Staff IT rules signed by all staff',
  contacts_verified: 'Client profile and contacts verified',
};
/** Which library tasks prove each hand-off check (heuristic by task id). */
const HANDOFF_TASKS: Record<string, (taskId: string) => boolean> = {
  mfa_all: (t) => t === 'T-MFA-01',
  accounts_owned: (t) => t === 'T-ACC-02',
  backup_restore: (t) => t === 'T-BKP-01',
  records_steps: (t) => t.startsWith('T-REC-'),
  it_rules_signed: (t) => t === 'T-POL-01',
};

export async function seedHandoffChecks(db: Db, orgId: string) {
  for (const code of HANDOFF_CODES) {
    await db.query(`insert into handoff_checks (organization_id, code, passed) values ($1,$2,false) on conflict (organization_id, code) do nothing`, [orgId, code]);
  }
}

/** Idempotent: returns the existing plan for this approval if there is one. */
export async function generatePlan(db: Db, ctx: Ctx, orgId: string, approvalId: string) {
  const existing = (await db.query(`select * from plans where organization_id = $1 and approval_id = $2`, [orgId, approvalId])).rows[0];
  if (existing) return { plan: existing, created: false };
  const apr = (await db.query(
    `select a.*, p.run_id from approvals a join proposals p on p.id = a.proposal_id where a.id = $1 and a.organization_id = $2 and a.kind = 'proposal'`,
    [approvalId, orgId],
  )).rows[0];
  if (!apr) throw notFound('Approval');
  const runId = apr.run_id ?? (await db.query(`select id from analysis_runs where organization_id = $1 order by started_at desc limit 1`, [orgId])).rows[0]?.id;
  const input = await loadEngineInput(db, orgId, runId);
  const gs = optionGaps(apr.option_key as OptionKey, input.gaps);
  const run = (await db.query(`select coverage from analysis_runs where id = $1`, [runId])).rows[0];
  const target = coverageAfter(input.results, new Set(gs.map((g) => g.remediation_task_id).filter(Boolean) as string[]));

  const plan = (await db.query(
    `insert into plans (organization_id, approval_id, coverage_at_approval, coverage_target) values ($1,$2,$3,$4) returning *`,
    [orgId, approvalId, run?.coverage ?? null, target],
  )).rows[0];
  const tasks = new Map((await db.query(`select * from remediation_tasks`)).rows.map((t) => [t.id, t]));
  const seq = [0, 0, 0, 0];
  for (const g of gs) {
    const t = g.remediation_task_id ? tasks.get(g.remediation_task_id) : null;
    const lane = t?.lane ?? 3;
    seq[lane] += 1;
    const reqIds = (await db.query(`select requirement_ids from gaps where id = $1`, [g.id])).rows[0]?.requirement_ids ?? [];
    await db.query(
      `insert into plan_steps (organization_id, plan_id, lane, seq, title, task_id, gap_ids, rule_ids, owner, needs_ok) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [orgId, plan.id, lane, seq[lane], t?.title ?? g.title, t?.id ?? null, [g.id], reqIds, t?.owner_role ?? 'technician', !!t?.needs_client_ok],
    );
  }
  await seedHandoffChecks(db, orgId);
  await audit(db, ctx, orgId, 'plan.generate', 'plan', plan.id, null, { approval: apr.ref, option: apr.option_key, steps: gs.length });
  await emit(db, orgId, 'plan.generated', { planId: plan.id, approvalId });
  return { plan, created: true };
}

/** Coverage now: the plan's run results, with requirements of closed gaps counted as covered. */
export async function planCoverageNow(db: Db, orgId: string, planId: string) {
  const runId = (await db.query(
    `select p.run_id from plans pl join approvals a on a.id = pl.approval_id join proposals p on p.id = a.proposal_id where pl.id = $1`,
    [planId],
  )).rows[0]?.run_id ?? (await db.query(`select id from analysis_runs where organization_id = $1 order by started_at desc limit 1`, [orgId])).rows[0]?.id;
  if (!runId) return null;
  const input = await loadEngineInput(db, orgId, runId);
  const closed = new Set(input.gaps.filter((g) => g.status === 'closed').map((g) => g.remediation_task_id).filter(Boolean) as string[]);
  // A task whose every step in this plan is done counts as closed too
  const steps = (await db.query(`select task_id, bool_and(state = 'done') as done from plan_steps where plan_id = $1 and task_id is not null group by task_id`, [planId])).rows;
  for (const s of steps) if (s.done) closed.add(s.task_id);
  return coverageAfter(input.results, closed);
}

/** Recompute hand-off checks from step states, restore tests and contacts. */
export async function refreshHandoff(db: Db, orgId: string) {
  await seedHandoffChecks(db, orgId);
  const plan = (await db.query(`select id from plans where organization_id = $1 order by created_at desc limit 1`, [orgId])).rows[0];
  const steps = plan ? (await db.query(`select task_id, state from plan_steps where plan_id = $1`, [plan.id])).rows : [];
  for (const [code, match] of Object.entries(HANDOFF_TASKS)) {
    const mine = steps.filter((s) => s.task_id && match(s.task_id));
    let passed = mine.length > 0 && mine.every((s) => s.state === 'done');
    let detail = mine.length ? `${mine.filter((s) => s.state === 'done').length} of ${mine.length} plan steps done` : 'No plan step covers this; confirm by hand';
    if (code === 'backup_restore' && !passed) {
      const t = (await db.query(`select count(*)::int as n from restore_tests where organization_id = $1 and result = 'pass' and tested_at > now() - interval '90 days'`, [orgId])).rows[0];
      if (t.n > 0) { passed = true; detail = 'Restore test passed in the last 90 days'; }
    }
    await db.query(
      `update handoff_checks set passed = $3, detail = $4, updated_at = now() where organization_id = $1 and code = $2 and (passed is distinct from $3 or detail is distinct from $4)`,
      [orgId, code, passed, detail],
    );
  }
  const contacts = (await db.query(
    `select email, verified, can_approve from contacts where organization_id = $1 and archived_at is null`,
    [orgId],
  )).rows;
  const contactSummary = summarizeContactVerification(contacts);
  await db.query(
    `update handoff_checks set passed = $2, detail = $3, updated_at = now() where organization_id = $1 and code = 'contacts_verified' and (passed is distinct from $2 or detail is distinct from $3)`,
    [orgId, contactSummary.passed, `${contactSummary.verified} of ${contactSummary.total} contacts verified`],
  );
  return (await db.query(`select code, passed, detail, updated_at from handoff_checks where organization_id = $1`, [orgId])).rows
    .sort((a, b) => HANDOFF_CODES.indexOf(a.code) - HANDOFF_CODES.indexOf(b.code))
    .map((r) => ({ ...r, label: HANDOFF_LABEL[r.code] }));
}
