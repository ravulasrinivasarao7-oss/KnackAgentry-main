import type { Ctx, Db } from '../db.js';
import { audit, emit } from './audit.js';
import { computeConfidence, explainGaps, GAP_PROMPT_VERSION } from './ai.js';

/**
 * Standards engine (spec 7.2). Deterministic code: one result per requirement in scope
 * (covered, partial, missed, not_applicable) with evidence IDs, grouped into gaps by shared remediation task.
 * Coverage = (covered + half of partial) / requirements in scope.
 */
type Result = 'covered' | 'partial' | 'missed' | 'not_applicable';
const SEV_RANK = { critical: 4, high: 3, medium: 2, low: 1 } as const;
type Sev = keyof typeof SEV_RANK;

export function answerResult(options: { label: string; result: string }[], value: unknown): 'ok' | 'partial' | 'gap' | 'info' | 'none' {
  const sel: string[] = Array.isArray(value) ? value : value == null ? [] : [String(value)];
  if (!sel.length) return 'none';
  if (sel.includes('Not sure') || value === 'not_sure') return 'partial';
  const rank = { gap: 3, partial: 2, ok: 1, info: 0 } as Record<string, number>;
  let worst = 'info';
  for (const o of options) if (sel.includes(o.label) && rank[o.result] > rank[worst]) worst = o.result;
  return worst as any;
}

export function toRequirementResult(answerResults: string[]): Result {
  if (answerResults.length === 0) return 'partial';
  if (answerResults.includes('gap')) return 'missed';
  if (answerResults.includes('partial') || answerResults.includes('none')) return 'partial';
  return 'covered';
}

export function coverage(results: Result[]): number {
  const scope = results.filter((r) => r !== 'not_applicable');
  if (!scope.length) return 0;
  const covered = scope.filter((r) => r === 'covered').length;
  const partial = scope.filter((r) => r === 'partial').length;
  return Math.round(((covered + partial / 2) / scope.length) * 10000) / 100;
}

export async function standardsInScope(db: Db, orgId: string): Promise<string[]> {
  const org = (await db.query(`select triggers from organizations where id = $1`, [orgId])).rows[0];
  const triggers: Record<string, boolean> = org?.triggers ?? {};
  const on = Object.entries(triggers).filter(([, v]) => v).map(([k]) => k);
  const { rows } = await db.query(
    `select id from standards where always_on
     union select unnest(standard_ids) from sector_triggers where key = any($1::text[])`,
    [on],
  );
  return rows.map((r) => r.id);
}

export async function runAnalysis(db: Db, ctx: Ctx, orgId: string, opts: { kind?: 'initial' | 'recheck' } = {}) {
  const libVersion = (await db.query(`select version from library_versions order by published_at desc limit 1`)).rows[0]?.version;
  const stds = await standardsInScope(db, orgId);
  const reqs = (await db.query(`select * from requirements where standard_id = any($1::text[]) order by id`, [stds])).rows;
  const qs = new Map((await db.query(`select id, text, options from question_bank`)).rows.map((q) => [q.id, q]));
  const answers = new Map(
    (await db.query(`select question_id, value, source, evidence_code from intake_answers where organization_id = $1`, [orgId])).rows.map((a) => [a.question_id, a]),
  );

  // Evidence: every answer used gets an ID (ev_q5_1); scan evidence already exists as ev_scan_*
  const evidenceKinds = new Map<string, 'scan' | 'document' | 'said'>();
  for (const e of (await db.query(`select code, kind from evidence where organization_id = $1`, [orgId])).rows) evidenceKinds.set(e.code, e.kind);
  async function evidenceFor(qid: string): Promise<string | null> {
    const a = answers.get(qid);
    if (!a || a.value == null) return null;
    if (a.evidence_code) return a.evidence_code;
    const code = `ev_${qid.toLowerCase().replace('.', '_')}`;
    if (!evidenceKinds.has(code)) {
      const label = `${a.source === 'document' ? 'Document' : a.source === 'scan' ? 'Scan' : 'Client said'}: ${qs.get(qid)?.text ?? qid} ${Array.isArray(a.value) ? a.value.join(', ') : a.value}`;
      await db.query(
        `insert into evidence (organization_id, code, kind, label) values ($1,$2,$3,$4) on conflict (organization_id, code) do nothing`,
        [orgId, code, a.source, label.slice(0, 300)],
      );
      evidenceKinds.set(code, a.source);
    }
    return code;
  }

  const run = (
    await db.query(
      `insert into analysis_runs (organization_id, library_version, kind, started_by, standards) values ($1,$2,$3,$4,$5) returning *`,
      [orgId, libVersion, opts.kind ?? 'initial', ctx.userId ?? null, stds],
    )
  ).rows[0];

  const results: { req: any; result: Result; ev: string[] }[] = [];
  for (const r of reqs) {
    const ars: string[] = [];
    const ev: string[] = [];
    for (const qid of r.question_ids as string[]) {
      const q = qs.get(qid);
      const a = answers.get(qid);
      ars.push(q ? answerResult(q.options, a?.value) : 'none');
      const code = await evidenceFor(qid);
      if (code) ev.push(code);
    }
    const result = toRequirementResult(ars);
    results.push({ req: r, result, ev });
    await db.query(
      `insert into requirement_results (organization_id, run_id, requirement_id, result, evidence_codes) values ($1,$2,$3,$4,$5)`,
      [orgId, run.id, r.id, result, ev],
    );
  }

  // Group by remediation task: a gap is listed once and shows every requirement it affects
  const tasks = new Map((await db.query(`select * from remediation_tasks`)).rows.map((t) => [t.id, t]));
  const groups = new Map<string, typeof results>();
  for (const x of results) {
    if (x.result === 'covered' || x.result === 'not_applicable' || !x.req.remediation_task_id) continue;
    const g = groups.get(x.req.remediation_task_id) ?? [];
    g.push(x);
    groups.set(x.req.remediation_task_id, g);
  }
  const gapRows: any[] = [];
  for (const [taskId, items] of groups) {
    const anyMissed = items.some((i) => i.result === 'missed');
    let sev = items.reduce<Sev>((m, i) => (SEV_RANK[i.req.severity as Sev] > SEV_RANK[m] ? i.req.severity : m), 'low');
    if (!anyMissed) sev = (['low', 'low', 'medium', 'high'] as Sev[])[SEV_RANK[sev] - 1]; // partial only: one level lower
    gapRows.push({
      taskId,
      sev,
      status: anyMissed ? 'open' : 'partial',
      reqIds: items.map((i) => i.req.id),
      ev: [...new Set(items.flatMap((i) => i.ev))],
      area: items[0].req.area,
      score: SEV_RANK[sev] * 100 + items.length,
    });
  }
  gapRows.sort((a, b) => b.score - a.score);

  const inserted: any[] = [];
  for (const [i, g] of gapRows.entries()) {
    const t = tasks.get(g.taskId);
    const row = (
      await db.query(
        `insert into gaps (organization_id, run_id, code, title, area, severity, priority, remediation_task_id, requirement_ids, evidence_codes, status)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning *`,
        [orgId, run.id, `G-${String(i + 1).padStart(2, '0')}`, t?.gap_title ?? g.taskId, g.area, g.sev, i + 1, g.taskId, g.reqIds, g.ev, g.status],
      )
    ).rows[0];
    inserted.push({ row, task: t, ev: g.ev });
  }

  // Claude explains (after rules); unknown IDs are rejected and the item is blocked
  const explained = await explainGaps(db, {
    orgId,
    gaps: inserted.map(({ row, task, ev }) => ({
      code: row.code,
      title: row.title,
      requirement_ids: row.requirement_ids,
      evidence: ev.map((c: string) => ({ code: c, kind: evidenceKinds.get(c) ?? 'said', label: c })),
      task: task ? { title: task.title, owner_role: task.owner_role, effort_hours: Number(task.effort_hours) } : undefined,
    })),
  });
  for (const { row, ev } of inserted) {
    const ex = explained.find((e) => e.gap_code === row.code);
    if (!ex) continue;
    const conf = computeConfidence(ev.map((c: string) => evidenceKinds.get(c) ?? 'said'));
    await db.query(
      `insert into gap_items (organization_id, gap_id, explanation, fix, effort, owner, cited_ids, confidence, prompt_version, blocked)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [orgId, row.id, ex.explanation, ex.fix, ex.effort, ex.owner, ex.cited_ids, conf, GAP_PROMPT_VERSION, !!ex.blocked],
    );
  }

  const cov = coverage(results.map((r) => r.result));
  await db.query(`update analysis_runs set finished_at = now(), coverage = $2, in_scope = $3 where id = $1`, [run.id, cov, results.length]);
  await audit(db, ctx, orgId, 'analysis.run', 'analysis_run', run.id, null, { coverage: cov, gaps: inserted.length });
  await emit(db, orgId, 'analysis.completed', { runId: run.id });
  return { ...run, coverage: cov, in_scope: results.length, gaps: inserted.length };
}
