import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db.js';
import { staffRoute, portalRoute, IdParams } from '../lib/route.js';
import { audit, emit, queueMail } from '../lib/audit.js';
import { logLinkEvent } from '../lib/links.js';
import { transition } from '../lib/lifecycle.js';
import { answerResult } from '../lib/rules.js';
import { ApiError, conflict, notFound } from '../lib/errors.js';
import { config } from '../config.js';
import {
  CONSENT_YES, SECTION_INTRO, loadQuestions, optionLabels, proposeFromDocument, statusOf, toArray, validateAnswer, type Question,
} from '../lib/intake.js';

/**
 * Screens 3 and 4 · Client intake form (secure link) and staff intake review.
 * Client:  GET  /v1/portal/intake/:token/form, PATCH /v1/portal/intake/:token/answers, POST /v1/portal/intake/:token/submit
 *          (GET /v1/portal/intake/:token is the shared link status used by PortalGate, in portal.ts)
 * Staff:   GET/PATCH /v1/clients/:id/intake, POST /v1/clients/:id/evidence
 */
const TokenParams = z.object({ token: z.string() });
const Answers = z.record(z.string().regex(/^Q\d{1,2}\.\d{1,2}$/), z.array(z.string().max(200)).max(20));
const EDITABLE_STAGES = ['invited', 'intake', 'analysis'];

async function intakeState(db: Db, orgId: string) {
  return (await db.query(`select * from intake_state where organization_id = $1`, [orgId])).rows[0] as
    | { version: number; current_section: number; question_bank_version: string; confirmed_at: string | null; confirmed_by: string | null }
    | undefined;
}

/** Create the intake_state row if missing, then lock it for this transaction. */
async function lockState(db: Db, orgId: string, qbVersion: string) {
  await db.query(
    `insert into intake_state (organization_id, question_bank_version) values ($1,$2) on conflict (organization_id) do nothing`,
    [orgId, qbVersion],
  );
  return (await db.query(`select * from intake_state where organization_id = $1 for update`, [orgId])).rows[0];
}

async function countAnswered(db: Db, orgId: string, qs: Question[]) {
  const r = (await db.query(
    `select count(*)::int as n from intake_answers where organization_id = $1 and value is not null and question_id = any($2::text[])`,
    [orgId, qs.map((q) => q.id)],
  )).rows[0];
  return r.n as number;
}

async function upsertAnswer(db: Db, orgId: string, q: Question, value: string[], extra: { source?: string; evidence?: string | null; proposed?: boolean; confirmedBy?: string | null; by: string }) {
  const v = value.length ? JSON.stringify(value) : null;
  return (await db.query(
    `insert into intake_answers (organization_id, question_id, value, source, evidence_code, status, proposed, confirmed_by, updated_by)
     values ($1,$2,$3,coalesce($4,'said'),$5,$6,coalesce($7,false),$8,$9)
     on conflict (organization_id, question_id) do update set
       value = excluded.value, status = excluded.status, updated_by = excluded.updated_by, updated_at = now(),
       source = coalesce($4, intake_answers.source),
       evidence_code = case when $4 is null then intake_answers.evidence_code else excluded.evidence_code end,
       proposed = coalesce($7, intake_answers.proposed),
       confirmed_by = case when $10 then excluded.confirmed_by else intake_answers.confirmed_by end
     returning *`,
    [orgId, q.id, v, extra.source ?? null, extra.evidence ?? null, value.length ? statusOf(q, value) : null, extra.proposed ?? null, extra.confirmedBy ?? null, extra.by, extra.confirmedBy !== undefined],
  )).rows[0];
}

/** Everything the staff review screen needs, with counts computed by the rules (answerResult). */
async function loadIntake(db: Db, orgId: string) {
  const org = (await db.query(`select id, name, stage, domain, triggers, type, staff_count from organizations where id = $1`, [orgId])).rows[0];
  if (!org) throw notFound('Client');
  const state = await intakeState(db, orgId);
  const qs = await loadQuestions(db, state?.question_bank_version);
  const answers = new Map((await db.query(`select * from intake_answers where organization_id = $1`, [orgId])).rows.map((a) => [a.question_id, a]));
  const evidence = (await db.query(`select code, kind, label, page, file_key, created_at from evidence where organization_id = $1 order by created_at`, [orgId])).rows;
  const evLabel = new Map(evidence.map((e) => [e.code, e.label]));

  const totals = { answered: 0, total: qs.length, gaps: 0, partial: 0, ok: 0, noted: 0, by_source: { scan: 0, document: 0, said: 0 } as Record<string, number>, proposed_pending: 0 };
  const sections: any[] = [];
  for (const q of qs) {
    let s = sections.find((x) => x.n === q.section);
    if (!s) {
      s = { n: q.section, title: q.section_title, intro: SECTION_INTRO[q.section] ?? '', gaps: 0, partial: 0, ok: 0, answered: 0, total: 0, questions: [] };
      sections.push(s);
    }
    const a = answers.get(q.id);
    const value = toArray(a?.value);
    const result = answerResult(q.options, value);
    const pending = !!a?.proposed && !a?.confirmed_by && value.length > 0;
    s.total++;
    if (value.length) { s.answered++; totals.answered++; totals.by_source[a.source] = (totals.by_source[a.source] ?? 0) + 1; }
    if (result === 'gap') { s.gaps++; totals.gaps++; }
    if (result === 'partial') { s.partial++; totals.partial++; }
    if (result === 'ok') { s.ok++; totals.ok++; }
    if (result === 'info') totals.noted++;
    if (pending) totals.proposed_pending++;
    s.questions.push({
      id: q.id, text: q.text, kind: q.kind, why: q.why, rule_ids: q.rule_ids, is_consent: q.is_consent,
      options: optionLabels(q),
      value, result, status: value.length ? statusOf(q, value) : null,
      source: a?.value != null ? a.source : null,
      evidence_code: a?.evidence_code ?? null, evidence_label: a?.evidence_code ? evLabel.get(a.evidence_code) ?? null : null,
      proposed: !!a?.proposed, pending, confirmed_by: a?.confirmed_by ?? null,
      updated_by: a?.updated_by ?? null, updated_at: a?.updated_at ?? null,
    });
  }

  const trig = (await db.query(`select key, label, standard_ids, note, sort from sector_triggers order by sort`)).rows;
  const stdNames = new Map((await db.query(`select id, name from standards`)).rows.map((s) => [s.id, s.name]));
  const triggers = trig.map((t) => ({ ...t, standards: (t.standard_ids as string[]).map((id) => ({ id, name: stdNames.get(id) ?? id })), on: !!org.triggers?.[t.key] }));

  const counts = (await db.query(
    `select evidence_code as code, count(*) filter (where proposed)::int as proposed, count(*) filter (where proposed and confirmed_by is not null)::int as confirmed
     from intake_answers where organization_id = $1 and evidence_code is not null group by evidence_code`,
    [orgId],
  )).rows;
  const cmap = new Map(counts.map((c) => [c.code, c]));
  const documents = evidence.filter((e) => e.kind === 'document').map((e) => ({ ...e, proposed: cmap.get(e.code)?.proposed ?? 0, confirmed: cmap.get(e.code)?.confirmed ?? 0 }));

  const submission = (await db.query(`select id, reference, submitted_at from intake_submissions where organization_id = $1 order by submitted_at desc limit 1`, [orgId])).rows[0] ?? null;
  const consent = (await db.query(`select domain, consented_by, consented_at from scan_consents where organization_id = $1 and revoked_at is null order by consented_at desc limit 1`, [orgId])).rows[0] ?? null;
  const confirmer = state?.confirmed_by ? (await db.query(`select name from staff_users where id = $1`, [state.confirmed_by])).rows[0]?.name : null;
  const scans = (await db.query(`select count(*)::int as n from scan_results where organization_id = $1`, [orgId])).rows[0].n;

  const blockers: string[] = [];
  if (!submission) blockers.push('The client has not submitted the intake form');
  if (!state?.confirmed_at) blockers.push('Staff have not confirmed the intake answers');
  if (totals.proposed_pending) blockers.push(`${totals.proposed_pending} document-proposed answers still need a person to confirm`);
  if (!consent) blockers.push('Scan consent has not been given (question 4.3)');
  if (!['intake', 'analysis'].includes(org.stage)) blockers.push(org.stage === 'invited' ? 'The client is still filling in the form' : 'Gap analysis is already done for this client');

  return {
    org,
    version: state?.version ?? 0,
    question_bank_version: state?.question_bank_version ?? qs[0]?.version ?? null,
    editable: EDITABLE_STAGES.includes(org.stage),
    sections,
    totals,
    triggers,
    documents,
    scans,
    submission,
    consent,
    confirmed_at: state?.confirmed_at ?? null,
    confirmed_by_name: confirmer ?? null,
    can_run_analysis: blockers.length === 0,
    run_blockers: blockers,
  };
}

async function bumpVersion(db: Db, orgId: string, qbVersion: string) {
  const st = await lockState(db, orgId, qbVersion);
  await db.query(`update intake_state set version = version + 1 where organization_id = $1`, [orgId]);
  return st.version + 1;
}

/** Client view of the form: questions grouped by section and the client's own answers (not unconfirmed AI proposals). */
async function loadForm(db: Db, link: { id: string; organization_id: string; contact_id: string | null; status: string }) {
  const orgId = link.organization_id;
  const org = (await db.query(`select name, domain from organizations where id = $1`, [orgId])).rows[0];
  const state = await intakeState(db, orgId);
  const qs = await loadQuestions(db, state?.question_bank_version);
  const rows = (await db.query(`select question_id, value, proposed, confirmed_by from intake_answers where organization_id = $1`, [orgId])).rows;
  const answers: Record<string, string[]> = {};
  for (const r of rows) if (r.value != null && !(r.proposed && !r.confirmed_by)) answers[r.question_id] = toArray(r.value);
  const sections: any[] = [];
  for (const q of qs) {
    let s = sections.find((x) => x.n === q.section);
    if (!s) { s = { n: q.section, title: q.section_title, intro: SECTION_INTRO[q.section] ?? '', questions: [] }; sections.push(s); }
    s.questions.push({ id: q.id, text: q.text, kind: q.kind, options: optionLabels(q), why: q.why, is_consent: q.is_consent });
  }
  const contact = link.contact_id ? (await db.query(`select name from contacts where id = $1`, [link.contact_id])).rows[0] : null;
  const submission = link.status === 'submitted'
    ? (await db.query(`select reference, submitted_at from intake_submissions where organization_id = $1 order by submitted_at desc limit 1`, [orgId])).rows[0] ?? null
    : null;
  return {
    org_name: org?.name, domain: org?.domain ?? null, contact_name: contact?.name ?? null,
    version: state?.version ?? 0, current_section: state?.current_section ?? 1,
    total: qs.length, sections, answers,
    submitted: link.status === 'submitted', submission,
  };
}

export default async function intake(app: FastifyInstance) {
  // ───────── Screen 3 · client form on the secure link ─────────
  portalRoute(app, 'GET', '/portal/intake/:token/form', 'intake', { params: TokenParams }, async ({ db, link }) => loadForm(db, link));

  portalRoute(app, 'PATCH', '/portal/intake/:token/answers', 'intake', {
    params: TokenParams,
    body: z.object({ version: z.number().int().min(0), answers: Answers, current_section: z.number().int().min(1).max(15).optional() }),
  }, async ({ db, ctx, link, body }) => {
    if (link.status === 'submitted') throw conflict('intake_submitted', 'This intake has been submitted. The link now opens a read-only copy.');
    const orgId = link.organization_id;
    const qs = await loadQuestions(db, (await intakeState(db, orgId))?.question_bank_version);
    const byId = new Map(qs.map((q) => [q.id, q]));
    const st = await lockState(db, orgId, qs[0].version);
    if (st.version !== body.version) {
      throw new ApiError(409, 'stale_version', 'Your answers were changed in another window. We loaded the latest answers.');
    }
    const changed: string[] = [];
    for (const [qid, raw] of Object.entries(body.answers)) {
      const value = validateAnswer(byId.get(qid), qid, raw);
      await upsertAnswer(db, orgId, byId.get(qid)!, value, { source: 'said', evidence: null, proposed: false, confirmedBy: null, by: 'client' });
      changed.push(qid);
    }
    const version = st.version + 1;
    await db.query(`update intake_state set version = $2, current_section = coalesce($3, current_section) where organization_id = $1`, [orgId, version, body.current_section ?? null]);
    const answered = await countAnswered(db, orgId, qs);
    const progress = Math.round((answered / qs.length) * 100);
    await db.query(
      `update client_links set status = case when status in ('sent','opened') then 'in_progress' else status end,
              progress = $2, last_activity_at = now(), opened_at = coalesce(opened_at, now())
       where id = $1`,
      [link.id, progress],
    );
    await db.query(`update organizations set last_activity_at = now() where id = $1`, [orgId]);
    if (changed.length) await logLinkEvent(db, link, 'saved', ctx, { questions: changed, version });
    return { version, answered, total: qs.length, progress, saved_at: new Date().toISOString() };
  });

  portalRoute(app, 'POST', '/portal/intake/:token/submit', 'intake', {
    params: TokenParams,
    body: z.object({ confirm: z.literal(true) }),
  }, async ({ db, ctx, link, reply }) => {
    const orgId = link.organization_id;
    if (link.status === 'submitted') {
      // Safe to run twice: return the existing reference
      const prior = (await db.query(`select reference, submitted_at from intake_submissions where organization_id = $1 order by submitted_at desc limit 1`, [orgId])).rows[0];
      return { reference: prior?.reference, submitted_at: prior?.submitted_at, already: true };
    }
    const state = await intakeState(db, orgId);
    const qs = await loadQuestions(db, state?.question_bank_version);
    await lockState(db, orgId, qs[0].version);
    const rows = (await db.query(`select question_id, value, source, proposed, confirmed_by from intake_answers where organization_id = $1`, [orgId])).rows;
    const amap = new Map(rows.map((r) => [r.question_id, r]));
    const missing = qs.filter((q) => !toArray(amap.get(q.id)?.value).length);
    if (missing.length) {
      throw new ApiError(409, 'intake_incomplete', `${missing.length} question${missing.length === 1 ? '' : 's'} still need an answer (Not sure is fine)`,
        missing.map((q) => ({ path: q.id, message: 'Not answered' })));
    }
    const consentQ = qs.find((q) => q.is_consent);
    if (consentQ && !toArray(amap.get(consentQ.id)?.value).includes(CONSENT_YES)) {
      throw new ApiError(409, 'consent_required', 'Section 4 asks for permission to run passive public checks. Please agree there, or call us with any questions.');
    }

    const org = (await db.query(`select name, domain, stage from organizations where id = $1`, [orgId])).rows[0];
    const contact = link.contact_id ? (await db.query(`select name, email from contacts where id = $1`, [link.contact_id])).rows[0] : null;
    const domain = org.domain || contact?.email?.split('@')[1] || null;
    if (consentQ && domain) {
      await db.query(
        `insert into scan_consents (organization_id, domain, consented_by) values ($1,$2,$3)
         on conflict (organization_id, domain) do update set consented_by = excluded.consented_by, consented_at = now(), revoked_at = null`,
        [orgId, domain, contact?.name ? `${contact.name} (question ${consentQ.id.slice(1)})` : `client via secure link (question ${consentQ.id.slice(1)})`],
      );
    }
    const snapshot = Object.fromEntries(qs.map((q) => [q.id, { value: toArray(amap.get(q.id)?.value), source: amap.get(q.id)?.source }]));
    const sub = (await db.query(
      `insert into intake_submissions (organization_id, question_bank_version, reference, answers) values ($1,$2,next_ref($1,'INT'),$3) returning id, reference, submitted_at`,
      [orgId, qs[0].version, JSON.stringify(snapshot)],
    )).rows[0];
    await db.query(`update client_links set status = 'submitted', submitted_at = now(), progress = 100, last_activity_at = now() where id = $1`, [link.id]);
    await logLinkEvent(db, link, 'submitted', ctx, { reference: sub.reference });
    if (org.stage === 'invited') await transition(db, ctx, orgId, 'intake', { reason: `Client submitted intake ${sub.reference}` });
    await audit(db, ctx, orgId, 'intake.submit', 'intake_submission', sub.id, null, { reference: sub.reference, link_id: link.id });
    await emit(db, orgId, 'intake.submitted', { orgId, reference: sub.reference });
    if (contact?.email) {
      await queueMail(db, orgId, { to: contact.email, template: 'intake_submitted', data: { name: contact.name, org: org.name, reference: sub.reference, answers: snapshot } });
    }
    reply.code(201);
    return { reference: sub.reference, submitted_at: sub.submitted_at };
  });

  // ───────── Screen 4 · staff intake review ─────────
  staffRoute(app, 'GET', '/clients/:id/intake', 'client.read', { params: IdParams }, async ({ db, params }) => loadIntake(db, params.id));

  staffRoute(app, 'PATCH', '/clients/:id/intake', 'intake.write', {
    params: IdParams,
    body: z.discriminatedUnion('action', [
      z.object({ action: z.literal('answer'), question_id: z.string(), value: z.array(z.string().max(200)).max(20) }),
      z.object({ action: z.literal('confirm_answer'), question_id: z.string() }),
      z.object({ action: z.literal('confirm_intake') }),
    ]),
  }, async ({ db, ctx, params, body }) => {
    const orgId = params.id;
    const org = (await db.query(`select stage from organizations where id = $1`, [orgId])).rows[0];
    if (!org) throw notFound('Client');
    if (!EDITABLE_STAGES.includes(org.stage)) throw conflict('intake_locked', 'The intake is locked once the proposal is written');
    const state = await intakeState(db, orgId);
    const qs = await loadQuestions(db, state?.question_bank_version);
    const byId = new Map(qs.map((q) => [q.id, q]));

    if (body.action === 'answer') {
      const q = byId.get(body.question_id);
      const value = validateAnswer(q, body.question_id, body.value);
      const before = (await db.query(`select value, source, proposed, confirmed_by from intake_answers where organization_id = $1 and question_id = $2`, [orgId, q!.id])).rows[0] ?? null;
      // A person correcting an answer also confirms it
      const after = await upsertAnswer(db, orgId, q!, value, { confirmedBy: ctx.userId ?? null, by: ctx.actor });
      await bumpVersion(db, orgId, qs[0].version);
      await audit(db, ctx, orgId, 'intake.answer.correct', 'intake_answer', after.id, before, { value: after.value, source: after.source, status: after.status });
    } else if (body.action === 'confirm_answer') {
      const a = (await db.query(
        `update intake_answers set confirmed_by = $3, updated_at = now() where organization_id = $1 and question_id = $2 and proposed and confirmed_by is null returning *`,
        [orgId, body.question_id, ctx.userId],
      )).rows[0];
      if (!a) throw notFound('Proposed answer');
      await bumpVersion(db, orgId, qs[0].version);
      await audit(db, ctx, orgId, 'intake.answer.confirm', 'intake_answer', a.id, { proposed: true, confirmed_by: null }, { confirmed_by: ctx.userId, value: a.value, evidence_code: a.evidence_code });
    } else {
      const sub = (await db.query(`select id from intake_submissions where organization_id = $1 limit 1`, [orgId])).rows[0];
      if (!sub) throw conflict('intake_not_submitted', 'The client has not submitted the intake form yet');
      const pending = (await db.query(`select count(*)::int as n from intake_answers where organization_id = $1 and proposed and confirmed_by is null`, [orgId])).rows[0].n;
      if (pending) throw conflict('proposed_pending', `Confirm or correct the ${pending} document-proposed answers first`);
      await lockState(db, orgId, qs[0].version);
      await db.query(`update intake_state set confirmed_at = now(), confirmed_by = $2, version = version + 1 where organization_id = $1`, [orgId, ctx.userId]);
      await audit(db, ctx, orgId, 'intake.confirm', 'intake_state', orgId, null, { confirmed_by: ctx.userId });
    }
    await db.query(`update organizations set last_activity_at = now() where id = $1`, [orgId]);
    return loadIntake(db, orgId);
  });

  staffRoute(app, 'POST', '/clients/:id/evidence', 'intake.write', {
    params: IdParams,
    body: z.object({
      kind: z.literal('document'),
      label: z.string().trim().min(2).max(200),
      page: z.number().int().positive().optional(),
      file_key: z.string().max(500).optional(),
    }),
  }, async ({ db, ctx, params, body, reply }) => {
    const orgId = params.id;
    const org = (await db.query(`select stage from organizations where id = $1`, [orgId])).rows[0];
    if (!org) throw notFound('Client');
    if (!EDITABLE_STAGES.includes(org.stage)) throw conflict('intake_locked', 'The intake is locked once the proposal is written');
    const n = (await db.query(`select count(*)::int as n from evidence where organization_id = $1 and kind = 'document'`, [orgId])).rows[0].n + 1;
    const code = `ev_doc_${n}`;
    const ev = (await db.query(
      `insert into evidence (organization_id, code, kind, label, page, file_key, detail) values ($1,$2,'document',$3,$4,$5,$6) returning *`,
      [orgId, code, body.label, body.page ?? null, body.file_key ?? null, JSON.stringify({ uploaded_by: ctx.userId })],
    )).rows[0];

    // AI proposes, a person confirms: proposals stay proposed until confirmed in PATCH /clients/:id/intake
    const state = await intakeState(db, orgId);
    const qs = await loadQuestions(db, state?.question_bank_version);
    const answers = new Map((await db.query(`select question_id, value from intake_answers where organization_id = $1`, [orgId])).rows.map((a) => [a.question_id, a]));
    const proposals = proposeFromDocument(qs, answers);
    for (const p of proposals) {
      await upsertAnswer(db, orgId, p.question, p.value, { source: 'document', evidence: code, proposed: true, confirmedBy: null, by: 'ai:document' });
    }
    await db.query(
      `insert into ai_runs (organization_id, task, model, prompt_version, input_tokens, output_tokens, cost_usd, blocked) values ($1,'document_read',$2,'doc-read@1',0,0,0,false)`,
      [orgId, config.aiMode === 'stub' ? 'stub' : 'rules-proposer'],
    );
    await bumpVersion(db, orgId, qs[0].version);
    await audit(db, ctx, orgId, 'evidence.create', 'evidence', ev.id, null, { code, label: body.label, proposed: proposals.map((p) => p.question.id) });
    reply.code(201);
    return { evidence: ev, proposed: proposals.map((p) => ({ question_id: p.question.id, value: p.value })), intake: await loadIntake(db, orgId) };
  });
}

