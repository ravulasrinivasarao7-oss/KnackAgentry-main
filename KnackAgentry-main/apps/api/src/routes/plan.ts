import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db.js';
import { staffRoute, portalRoute, IdParams } from '../lib/route.js';
import { audit, emit } from '../lib/audit.js';
import { transition } from '../lib/lifecycle.js';
import { createLink, logLinkEvent } from '../lib/links.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { generatePlan, planCoverageNow, refreshHandoff } from '../lib/plan.js';

const LANES = [
  { lane: 1, name: 'Days 1 to 30', sub: 'Stop the biggest risks' },
  { lane: 2, name: 'Days 31 to 60', sub: 'Put records in order' },
  { lane: 3, name: 'Days 61 to 90', sub: 'Make it stick' },
];
const TokenParams = z.object({ token: z.string() });

async function stepWithOrg(db: Db, id: string) {
  const s = (await db.query(`select * from plan_steps where id = $1`, [id])).rows[0];
  if (!s) throw notFound('Plan step');
  return s;
}

/** A gap closes when every plan step for it is done. */
async function closeGapsIfDone(db: Db, step: any) {
  for (const gapId of step.gap_ids as string[]) {
    const r = (await db.query(`select count(*) filter (where state <> 'done')::int as open from plan_steps where plan_id = $1 and $2 = any(gap_ids)`, [step.plan_id, gapId])).rows[0];
    if (r.open === 0) await db.query(`update gaps set status = 'closed' where id = $1 and status <> 'closed'`, [gapId]);
  }
}

/** Screen 8 · Plan and hand-off, plus the client step-OK link. */
export default async function plan(app: FastifyInstance) {
  staffRoute(app, 'GET', '/clients/:id/plan', 'client.read', { params: IdParams }, async ({ db, params }) => {
    const org = (await db.query(`select id, name, stage, next_recheck_on from organizations where id = $1`, [params.id])).rows[0];
    if (!org) throw notFound('Client');
    const p = (await db.query(`select * from plans where organization_id = $1 order by created_at desc limit 1`, [org.id])).rows[0];
    if (!p) {
      const apr = (await db.query(`select id, ref, option_key, at from approvals where organization_id = $1 and kind = 'proposal' order by at desc limit 1`, [org.id])).rows[0] ?? null;
      return { org, plan: null, approval: apr };
    }
    const apr = p.approval_id ? (await db.query(`select id, ref, option_key, name, title, at, proposal_version from approvals where id = $1`, [p.approval_id])).rows[0] : null;
    const steps = (await db.query(
      `select ps.*, t.proof as proof_expected, t.effort_hours,
         (select array_agg(g.code order by g.priority) from gaps g where g.id = any(ps.gap_ids)) as gap_codes,
         (select max(case g.severity when 'critical' then 4 when 'high' then 3 when 'medium' then 2 else 1 end) from gaps g where g.id = any(ps.gap_ids)) as sev_rank,
         (select l.created_at from client_links l where l.purpose = 'step_ok' and l.ref_id = ps.id order by l.created_at desc limit 1) as ok_requested_at
       from plan_steps ps left join remediation_tasks t on t.id = ps.task_id where ps.plan_id = $1 order by ps.lane, ps.seq`,
      [p.id],
    )).rows;
    const sev = ['low', 'low', 'medium', 'high', 'critical'];
    const shaped = steps.map((s) => ({
      id: s.id, lane: s.lane, seq: s.seq, title: s.title, task_id: s.task_id, gap_codes: s.gap_codes ?? [], severity: sev[s.sev_rank ?? 1],
      rule_ids: s.rule_ids, owner: s.owner, state: s.state, needs_ok: s.needs_ok, ok_state: s.ok_state, approval_ref: s.approval_ref,
      ok_requested_at: s.ok_requested_at, proof_expected: s.proof_expected, proof: s.proof, done_at: s.done_at,
      can_start: !s.needs_ok || s.ok_state === 'approved',
    }));
    const handoff = await refreshHandoff(db, org.id);
    const now = await planCoverageNow(db, org.id, p.id);
    const day = Math.max(1, Math.min(90, Math.floor((Date.now() - new Date(p.started_on).getTime()) / 86400000) + 1));
    return {
      org,
      plan: { id: p.id, started_on: p.started_on, created_at: p.created_at, day },
      approval: apr,
      coverage: { at_approval: p.coverage_at_approval == null ? null : Number(p.coverage_at_approval), now, target: p.coverage_target == null ? null : Number(p.coverage_target) },
      totals: { steps: shaped.length, done: shaped.filter((s) => s.state === 'done').length, waiting_ok: shaped.filter((s) => s.ok_state === 'requested').length },
      lanes: LANES.map((l) => {
        const ls = shaped.filter((s) => s.lane === l.lane);
        return { ...l, total: ls.length, done: ls.filter((s) => s.state === 'done').length, steps: ls };
      }),
      handoff,
      handoff_passed: handoff.filter((h) => h.passed).length,
      request_link: (await db.query(`select id, status, created_at from client_links where organization_id = $1 and purpose = 'request' and status = 'active' limit 1`, [org.id])).rows[0] ?? null,
    };
  });

  staffRoute(app, 'POST', '/approvals/:id/plan', 'plan.write', { params: IdParams }, async ({ db, ctx, params, reply }) => {
    const apr = (await db.query(`select id, organization_id, kind from approvals where id = $1`, [params.id])).rows[0];
    if (!apr || apr.kind !== 'proposal') throw notFound('Approval');
    const { plan, created } = await generatePlan(db, ctx, apr.organization_id, apr.id);
    const org = (await db.query(`select stage from organizations where id = $1`, [apr.organization_id])).rows[0];
    if (org.stage === 'approved') await transition(db, ctx, apr.organization_id, 'plan', { reason: 'Plan generated from task library' });
    reply.code(created ? 201 : 200);
    return { plan, created };
  });

  staffRoute(app, 'PATCH', '/plan-steps/:id', 'plan.write', {
    params: IdParams,
    body: z.object({ state: z.enum(['todo', 'in_progress', 'blocked']).optional(), owner: z.string().trim().min(2).max(120).optional() }),
  }, async ({ db, ctx, params, body }) => {
    const s = await stepWithOrg(db, params.id);
    if (body.state === 'in_progress' && s.needs_ok && s.ok_state !== 'approved') {
      throw conflict('client_ok_required', 'This step changes client systems and needs the client’s written OK (APR) before it starts');
    }
    if (s.state === 'done' && body.state) throw conflict('step_done', 'This step is done; its proof is on record');
    const after = (await db.query(`update plan_steps set state = coalesce($2, state), owner = coalesce($3, owner) where id = $1 returning *`, [s.id, body.state ?? null, body.owner ?? null])).rows[0];
    await audit(db, ctx, s.organization_id, 'plan_step.update', 'plan_step', s.id, { state: s.state, owner: s.owner }, { state: after.state, owner: after.owner });
    return after;
  });

  staffRoute(app, 'POST', '/plan-steps/:id/approval-request', 'plan.write', { params: IdParams }, async ({ db, ctx, params, reply }) => {
    const s = await stepWithOrg(db, params.id);
    if (!s.needs_ok) throw badRequest('ok_not_needed', 'This step does not need a client OK');
    if (s.ok_state === 'approved') throw conflict('ok_already_approved', `Already approved (${s.approval_ref})`);
    const contact = (await db.query(
      `select id from contacts where organization_id = $1 and archived_at is null order by can_approve desc, verified desc, created_at limit 1`,
      [s.organization_id],
    )).rows[0];
    if (!contact) throw conflict('no_contact', 'Add a client contact first');
    await db.query(`update client_links set status = 'revoked', revoked_at = now() where purpose = 'step_ok' and ref_id = $1 and status not in ('revoked','submitted','expired')`, [s.id]);
    const out = await createLink(db, ctx, { orgId: s.organization_id, contactId: contact.id, purpose: 'step_ok', expiryDays: 14, refId: s.id, settings: { reminders: true } });
    await db.query(`update plan_steps set ok_state = 'requested' where id = $1`, [s.id]);
    await audit(db, ctx, s.organization_id, 'plan_step.ok_requested', 'plan_step', s.id, { ok_state: s.ok_state }, { ok_state: 'requested', link: out.link.id });
    reply.code(201);
    return { step_id: s.id, ok_state: 'requested', url: out.url, link: out.link };
  });

  staffRoute(app, 'POST', '/plan-steps/:id/evidence', 'plan.write', {
    params: IdParams,
    body: z.object({ note: z.string().trim().min(3).max(2000), file_key: z.string().max(500).optional(), url: z.string().url().optional() }),
  }, async ({ db, ctx, params, body }) => {
    const s = await stepWithOrg(db, params.id);
    if (s.needs_ok && s.ok_state !== 'approved') throw conflict('client_ok_required', 'This step needs the client’s written OK (APR) before it can be done');
    if (s.state === 'done') return { step: s, handoff: await refreshHandoff(db, s.organization_id), already: true };
    const proof = { note: body.note, file_key: body.file_key ?? null, url: body.url ?? null, by: ctx.userId, at: new Date().toISOString() };
    const after = (await db.query(`update plan_steps set state = 'done', proof = $2, done_at = now() where id = $1 returning *`, [s.id, JSON.stringify(proof)])).rows[0];
    await closeGapsIfDone(db, after);
    await audit(db, ctx, s.organization_id, 'plan_step.done', 'plan_step', s.id, { state: s.state }, { state: 'done', proof });
    await emit(db, s.organization_id, 'plan.step_done', { stepId: s.id });
    const handoff = await refreshHandoff(db, s.organization_id);
    const coverage = await planCoverageNow(db, s.organization_id, s.plan_id);
    return { step: after, handoff, coverage_now: coverage };
  });

  staffRoute(app, 'POST', '/clients/:id/handoff', 'handoff.pass', { params: IdParams }, async ({ db, ctx, params }) => {
    const org = (await db.query(`select id, stage from organizations where id = $1`, [params.id])).rows[0];
    if (!org) throw notFound('Client');
    if (org.stage === 'supported') return { stage: 'supported', already: true };
    await refreshHandoff(db, org.id);
    await transition(db, ctx, org.id, 'supported', { reason: 'Six hand-off checks pass' }); // guard: 6 of 6
    let requestLink: { url?: string; created: boolean } = { created: false };
    const active = (await db.query(`select id from client_links where organization_id = $1 and purpose = 'request' and status = 'active' limit 1`, [org.id])).rows[0];
    if (!active) {
      const contact = (await db.query(`select id from contacts where organization_id = $1 and archived_at is null order by verified desc, created_at limit 1`, [org.id])).rows[0];
      const out = await createLink(db, ctx, { orgId: org.id, contactId: contact?.id ?? null, purpose: 'request', settings: {} });
      requestLink = { url: out.url, created: true };
    }
    const r = (await db.query(`update organizations set next_recheck_on = current_date + 90 where id = $1 returning to_char(next_recheck_on, 'YYYY-MM-DD') as next_recheck_on`, [org.id])).rows[0];
    await audit(db, ctx, org.id, 'handoff.complete', 'organization', org.id, { stage: org.stage }, { stage: 'supported', next_recheck_on: r.next_recheck_on });
    return { stage: 'supported', next_recheck_on: r.next_recheck_on, request_link: requestLink };
  });

  // ───────────── Client step OK (secure link; no email code for step_ok) ─────────────
  // GET /v1/portal/ok/:token is the shared status endpoint used by PortalGate; the step is served at .../step.

  async function linkedStep(db: Db, refId: string | null) {
    if (!refId) throw notFound('Plan step');
    return stepWithOrg(db, refId);
  }

  portalRoute(app, 'GET', '/portal/ok/:token/step', 'step_ok', { params: TokenParams }, async ({ db, link }) => {
    const s = await linkedStep(db, link.ref_id);
    const t = s.task_id ? (await db.query(`select title, proof, effort_hours, area from remediation_tasks where id = $1`, [s.task_id])).rows[0] : null;
    const gaps = (await db.query(`select code, title from gaps where id = any($1::uuid[]) order by priority`, [s.gap_ids])).rows;
    const org = (await db.query(`select name from organizations where id = $1`, [link.organization_id])).rows[0];
    const contact = link.contact_id ? (await db.query(`select name, title from contacts where id = $1`, [link.contact_id])).rows[0] : null;
    const lane = LANES.find((l) => l.lane === s.lane);
    return {
      org_name: org?.name,
      contact,
      step: {
        title: s.title, when: lane?.name ?? '', area: t?.area ?? null, gaps, proof: t?.proof ?? null, effort_hours: t ? Number(t.effort_hours) : null,
        owner: s.owner, ok_state: s.ok_state, approval_ref: s.approval_ref,
      },
    };
  });

  portalRoute(app, 'POST', '/portal/ok/:token/approve', 'step_ok', {
    params: TokenParams,
    body: z.object({ name: z.string().trim().min(2).max(200), title: z.string().trim().max(200).optional() }),
  }, async ({ db, ctx, link, body, reply }) => {
    const s = await linkedStep(db, link.ref_id);
    if (s.ok_state === 'approved' && s.approval_ref) return { ref: s.approval_ref, already: true };
    const apr = (await db.query(
      `insert into approvals (organization_id, kind, ref, plan_step_id, name, title, ip, user_agent) values ($1,'step',next_ref($1,'APR'),$2,$3,$4,$5,$6) returning *`,
      [s.organization_id, s.id, body.name, body.title ?? null, ctx.ip ?? null, ctx.userAgent ?? null],
    )).rows[0];
    await db.query(`update plan_steps set ok_state = 'approved', approval_ref = $2 where id = $1`, [s.id, apr.ref]);
    await db.query(`update client_links set status = 'submitted', submitted_at = now(), last_activity_at = now() where id = $1`, [link.id]);
    await logLinkEvent(db, link, 'approved', ctx, { ref: apr.ref });
    await audit(db, ctx, s.organization_id, 'plan_step.ok_approved', 'plan_step', s.id, { ok_state: s.ok_state }, { ok_state: 'approved', ref: apr.ref, name: body.name });
    await emit(db, s.organization_id, 'plan.step_ok', { stepId: s.id, ref: apr.ref });
    reply.code(201);
    return { ref: apr.ref, at: apr.at };
  });
}
