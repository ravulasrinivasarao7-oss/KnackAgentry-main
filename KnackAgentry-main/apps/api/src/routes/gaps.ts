import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { staffRoute, IdParams } from '../lib/route.js';
import { runAnalysis } from '../lib/rules.js';
import { transition } from '../lib/lifecycle.js';
import { audit } from '../lib/audit.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';

const SEV_ORDER = ['critical', 'high', 'medium', 'low'] as const;
const SEV_LABEL: Record<string, string> = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low' };

/**
 * Screen 5 · Gap analysis. Rules decide (lib/rules.ts), Claude explains (gap_items), people decide.
 * Blocked AI items never appear; "Rules only" hides only AI content.
 */
export default async function gaps(app: FastifyInstance) {
  staffRoute(app, 'POST', '/clients/:id/analysis', 'analysis.run', { params: IdParams }, async ({ db, ctx, params, reply }) => {
    const org = (await db.query(`select id, stage from organizations where id = $1`, [params.id])).rows[0];
    if (!org) throw notFound('Client');
    let kind: 'initial' | 'recheck' = 'initial';
    if (org.stage === 'intake') {
      // Guard (intake confirmed, proposed answers confirmed) is checked before any work
      await transition(db, ctx, org.id, 'analysis', { reason: 'Technician ran analysis' });
    } else if (org.stage === 'supported') {
      kind = 'recheck'; // quarterly re-check keeps Supported (spec 8.2)
    } else if (org.stage !== 'analysis') {
      throw conflict('wrong_stage', org.stage === 'invited' ? 'The client has not submitted the intake form yet' : 'Analysis can be re-run only at Intake, Gap analysis or Supported. Send the proposal back first.');
    }
    const run = await runAnalysis(db, ctx, org.id, { kind });
    reply.code(201);
    return { run, stage: kind === 'recheck' ? 'supported' : 'analysis' };
  });

  staffRoute(app, 'GET', '/clients/:id/gaps', 'client.read', {
    params: IdParams,
    querystring: z.object({
      group: z.enum(['priority', 'standard', 'area']).default('priority'),
      standard: z.string().max(40).optional(),
      mode: z.enum(['rules_ai', 'rules']).default('rules_ai'),
    }),
  }, async ({ db, params, query }) => {
    const org = (await db.query(`select id, name, stage, staff_count from organizations where id = $1`, [params.id])).rows[0];
    if (!org) throw notFound('Client');
    const run = (await db.query(
      `select r.*, (select count(*)::int from analysis_runs x where x.organization_id = r.organization_id and x.started_at <= r.started_at) as number
       from analysis_runs r where r.organization_id = $1 order by started_at desc limit 1`,
      [org.id],
    )).rows[0];
    if (!run) return { org, run: null, gaps: [], groups: [], standards: [], kpis: null, in_place: [], scans: [], gate: { pending: 0, ready: false } };

    const ai = query.mode === 'rules_ai';
    const stds = (await db.query(`select id, name, version from standards order by always_on desc, id`)).rows;
    const stdName = new Map(stds.map((s) => [s.id, s.name]));
    const results = (await db.query(
      `select rr.requirement_id, rr.result, rr.evidence_codes, r.standard_id, r.title, r.area, r.remediation_task_id
       from requirement_results rr join requirements r on r.id = rr.requirement_id where rr.run_id = $1 order by r.standard_id, r.id`,
      [run.id],
    )).rows;
    const reqById = new Map(results.map((r) => [r.requirement_id, r]));
    const evidence = new Map((await db.query(`select code, kind, label from evidence where organization_id = $1`, [org.id])).rows.map((e) => [e.code, e]));
    const staffNames = new Map((await db.query(`select id, name from staff_users`)).rows.map((s) => [s.id, s.name]));

    const gapRows = (await db.query(
      `select g.*, t.title as task_title, t.effort_hours, t.owner_role, t.proof, t.needs_client_ok
       from gaps g left join remediation_tasks t on t.id = g.remediation_task_id where g.run_id = $1 order by g.priority`,
      [run.id],
    )).rows;
    // Blocked items never appear as AI content
    const items = (await db.query(
      `select gi.* from gap_items gi join gaps g on g.id = gi.gap_id where g.run_id = $1 order by gi.created_at desc`,
      [run.id],
    )).rows;
    const itemByGap = new Map<string, any>();
    const blockedGap = new Set<string>();
    for (const it of items) {
      if (it.blocked) { blockedGap.add(it.gap_id); continue; }
      if (!itemByGap.has(it.gap_id)) itemByGap.set(it.gap_id, it);
    }

    const allGaps = gapRows.map((g) => {
      const reqs = (g.requirement_ids as string[]).map((id) => ({ id, standard_id: reqById.get(id)?.standard_id ?? null, title: reqById.get(id)?.title ?? id, result: reqById.get(id)?.result ?? null }));
      const standards = [...new Set(reqs.map((r) => r.standard_id).filter(Boolean))] as string[];
      const it = itemByGap.get(g.id);
      const missed = reqs.filter((r) => r.result === 'missed').length;
      return {
        id: g.id,
        code: g.code,
        title: g.title,
        area: g.area,
        severity: g.severity,
        severity_label: SEV_LABEL[g.severity],
        status: g.status,
        priority: g.priority,
        requirements: reqs,
        standards,
        rule: {
          missed,
          partial: reqs.length - missed,
          standards: standards.length,
          severity_rule: missed > 0
            ? 'Highest severity of the requirements it misses'
            : 'Partial only: one level below the highest requirement severity',
        },
        evidence: (g.evidence_codes as string[]).map((c) => ({ code: c, kind: evidence.get(c)?.kind ?? 'said', label: evidence.get(c)?.label ?? c })),
        task: g.remediation_task_id ? { id: g.remediation_task_id, title: g.task_title, effort_hours: Number(g.effort_hours), owner_role: g.owner_role, proof: g.proof, needs_client_ok: g.needs_client_ok } : null,
        ai: ai && it ? {
          id: it.id,
          explanation: it.explanation,
          fix: it.fix,
          effort: it.effort,
          owner: it.owner,
          cited_ids: it.cited_ids,
          confidence: Number(it.confidence),
          confidence_label: Number(it.confidence) >= 0.8 ? 'High' : Number(it.confidence) >= 0.6 ? 'Medium' : 'Low',
          verified: (it.cited_ids as string[]).filter((c) => ['scan', 'document'].includes(evidence.get(c)?.kind)).length,
          evidence_cited: (it.cited_ids as string[]).filter((c) => evidence.has(c)).length,
          decision: it.decision,
          edited_text: it.edited_text,
          decided_by: it.decided_by ? staffNames.get(it.decided_by) ?? null : null,
          decided_at: it.decided_at,
          prompt_version: it.prompt_version,
        } : null,
        ai_blocked: ai && !it && blockedGap.has(g.id),
      };
    });

    const filtered = query.standard ? allGaps.filter((g) => g.standards.includes(query.standard!)) : allGaps;
    let groups: { key: string; title: string; gaps: typeof allGaps }[] = [];
    if (query.group === 'priority') {
      groups = SEV_ORDER.map((s) => ({ key: s, title: SEV_LABEL[s], gaps: filtered.filter((g) => g.severity === s) }));
    } else if (query.group === 'area') {
      const areas = [...new Set(filtered.map((g) => g.area))];
      groups = areas.map((a) => ({ key: a, title: a, gaps: filtered.filter((g) => g.area === a) }));
    } else {
      // A gap is listed under every standard it affects
      const ids = (run.standards as string[]).filter((s) => !query.standard || s === query.standard);
      groups = ids.map((s) => ({ key: s, title: stdName.get(s) ?? s, gaps: filtered.filter((g) => g.standards.includes(s)) }));
    }
    groups = groups.filter((g) => g.gaps.length);

    // Left filter: standards in scope with result counts
    const standards = (run.standards as string[]).map((id) => {
      const rs = results.filter((r) => r.standard_id === id && r.result !== 'not_applicable');
      const covered = rs.filter((r) => r.result === 'covered').length;
      const partial = rs.filter((r) => r.result === 'partial').length;
      const missed = rs.filter((r) => r.result === 'missed').length;
      const s = stds.find((x) => x.id === id);
      return {
        id, name: s?.name ?? id, version: s?.version ?? '', covered, partial, missed, total: rs.length,
        coverage: rs.length ? Math.round(((covered + partial / 2) / rs.length) * 100) : 0,
        gaps: allGaps.filter((g) => g.standards.includes(id)).length,
      };
    });
    const outOfScope = stds.filter((s) => !(run.standards as string[]).includes(s.id)).map((s) => s.name);

    const inScope = results.filter((r) => r.result !== 'not_applicable');
    const covered = inScope.filter((r) => r.result === 'covered');
    const partialN = inScope.filter((r) => r.result === 'partial').length;
    const sevCount = Object.fromEntries(SEV_ORDER.map((s) => [s, allGaps.filter((g) => g.severity === s).length]));
    const visibleItems = [...itemByGap.values()];
    const decided = visibleItems.filter((i) => i.decision !== 'pending');
    const usedEv = new Set(allGaps.flatMap((g) => g.evidence.map((e) => e.code)));
    const verifiedEv = [...usedEv].filter((c) => ['scan', 'document'].includes(evidence.get(c)?.kind));
    const pending = visibleItems.filter((i) => i.decision === 'pending').length;

    return {
      org,
      run: { id: run.id, number: run.number, kind: run.kind, started_at: run.started_at, finished_at: run.finished_at, library_version: run.library_version, coverage: Number(run.coverage), in_scope: run.in_scope },
      mode: query.mode,
      group: query.group,
      standard: query.standard ?? null,
      kpis: {
        coverage: Number(run.coverage),
        covered: covered.length,
        partial: partialN,
        in_scope: inScope.length,
        gaps: allGaps.length,
        by_severity: sevCount,
        standards_in_scope: standards.length,
        standards_out: outOfScope.length,
        ai: ai ? {
          total: visibleItems.length,
          decided: decided.length,
          accepted: decided.filter((i) => i.decision === 'accepted').length,
          edited: decided.filter((i) => i.decision === 'edited').length,
          rejected: decided.filter((i) => i.decision === 'rejected').length,
          blocked: blockedGap.size,
        } : null,
        evidence_verified: usedEv.size ? Math.round((verifiedEv.length / usedEv.size) * 100) : 0,
      },
      standards,
      out_of_scope: outOfScope,
      groups,
      gaps: filtered,
      in_place: covered.map((r) => ({ id: r.requirement_id, title: r.title, standard_id: r.standard_id })),
      scans: [...evidence.values()].filter((e) => e.kind === 'scan').map((e) => ({ code: e.code, label: e.label })),
      gate: { pending, ready: pending === 0 && org.stage === 'analysis', stage: org.stage },
    };
  });

  staffRoute(app, 'PATCH', '/gap-items/:id', 'gap.decide', {
    params: IdParams,
    body: z.object({ decision: z.enum(['accepted', 'edited', 'rejected', 'pending']), edited_text: z.string().trim().min(5).max(4000).optional() }),
  }, async ({ db, ctx, params, body }) => {
    const before = (await db.query(`select * from gap_items where id = $1`, [params.id])).rows[0];
    if (!before || before.blocked) throw notFound('AI item');
    if (body.decision === 'edited' && !body.edited_text) throw badRequest('edited_text_required', 'Write the edited explanation before saving');
    const after = (await db.query(
      `update gap_items set decision = $2, edited_text = case when $2 = 'edited' then $3 else edited_text end,
         decided_by = case when $2 = 'pending' then null else $4::uuid end, decided_at = case when $2 = 'pending' then null else now() end
       where id = $1 returning *`,
      [params.id, body.decision, body.edited_text ?? null, ctx.userId],
    )).rows[0];
    await audit(db, ctx, before.organization_id, `gap_item.${body.decision}`, 'gap_item', before.id,
      { decision: before.decision, edited_text: before.edited_text }, { decision: after.decision, edited_text: after.edited_text });
    return after;
  });
}
