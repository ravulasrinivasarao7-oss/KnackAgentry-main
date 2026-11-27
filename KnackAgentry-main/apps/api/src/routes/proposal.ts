import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { BANNED_CLIENT_WORDS } from '@kh/shared';
import type { Ctx, Db } from '../db.js';
import { config } from '../config.js';
import { staffRoute, portalRoute, IdParams } from '../lib/route.js';
import { audit, emit, queueMail } from '../lib/audit.js';
import { transition } from '../lib/lifecycle.js';
import { createLink, logLinkEvent } from '../lib/links.js';
import { ApiError, badRequest, conflict, gateFailed, notFound } from '../lib/errors.js';
import { PRICE_MAX_AGE_DAYS, TIERS, runEngine, totals, type EngineOut, type OptionKey, type PriceRow } from '../lib/packages.js';
import { proposalNarrative, type Narrative } from '../lib/ai-proposal.js';
import { generatePlan } from '../lib/plan.js';
import { isVerifiedContact } from '../lib/contacts.js';

const OptionEnum = z.enum(['A', 'B', 'C']);
const TokenParams = z.object({ token: z.string() });
const CHECK_LABEL: Record<string, string> = {
  prices_dated: `Prices from the price table, dated within ${PRICE_MAX_AGE_DAYS} days`,
  no_banned_words: 'No banned wording',
  options_cite_gaps: 'Every option cites the gaps it closes',
  approver_contact: 'Client approver on file and authorized',
  coverage_match: 'Coverage and gap counts match the engine',
};

async function latestRun(db: Db, orgId: string) {
  return (await db.query(`select * from analysis_runs where organization_id = $1 order by started_at desc limit 1`, [orgId])).rows[0];
}

async function approverContact(db: Db, orgId: string) {
  const contacts = (await db.query(
    `select id, name, title, email, verified, can_approve from contacts where organization_id = $1 and archived_at is null and can_approve order by created_at`,
    [orgId],
  )).rows;
  return contacts.find(isVerifiedContact) ?? contacts[0] ?? null;
}

async function linesFor(db: Db, proposalId: string) {
  return (await db.query(
    `select ol.*, o.key as option_key from option_lines ol join options o on o.id = ol.option_id where o.proposal_id = $1 and ol.qty > 0 order by o.key, ol.sort`,
    [proposalId],
  )).rows;
}

function storedTotals(lines: { sku: string; qty: number }[], prices: Map<string, PriceRow>) {
  const t = totals(lines, prices);
  return { ms_monthly: t.ms_monthly ?? 0, setup: t.setup ?? 0, monthly: t.monthly ?? 0 };
}

/** Write options + lines from the engine (insert, or update in place on recalculation; nothing is deleted). */
async function writeOptions(db: Db, orgId: string, proposalId: string, eng: EngineOut, prices: Map<string, PriceRow>) {
  for (const o of eng.options) {
    const t = storedTotals(o.lines, prices);
    const opt = (await db.query(
      `insert into options (organization_id, proposal_id, key, title, summary, gaps_closed, coverage_after, ms_monthly, setup, monthly, timeline)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       on conflict (proposal_id, key) do update set title = excluded.title, summary = excluded.summary, gaps_closed = excluded.gaps_closed,
         coverage_after = excluded.coverage_after, ms_monthly = excluded.ms_monthly, setup = excluded.setup, monthly = excluded.monthly, timeline = excluded.timeline
       returning id`,
      [orgId, proposalId, o.key, o.title, o.what, o.gaps_closed, o.coverage_after, t.ms_monthly, t.setup, t.monthly, o.timeline],
    )).rows[0];
    const existing = new Map((await db.query(`select id, sku from option_lines where option_id = $1`, [opt.id])).rows.map((r) => [r.sku, r.id]));
    for (const l of o.lines) {
      const id = existing.get(l.sku);
      if (id) {
        await db.query(`update option_lines set qty = $2, gaps_closed = $3, note = $4, sort = $5 where id = $1`, [id, l.qty, l.gaps_closed, l.note, l.sort]);
        existing.delete(l.sku);
      } else {
        await db.query(`insert into option_lines (organization_id, option_id, sku, qty, gaps_closed, note, sort) values ($1,$2,$3,$4,$5,$6,$7)`,
          [orgId, opt.id, l.sku, l.qty, l.gaps_closed, l.note, l.sort]);
      }
    }
    for (const id of existing.values()) await db.query(`update option_lines set qty = 0, note = 'Removed on recalculation' where id = $1`, [id]);
  }
}

/** The five proposal checks (spec 6 · 6). Recomputed on every read; rows updated in place. */
async function evaluateChecks(db: Db, p: any) {
  const { out: eng, input } = await runEngine(db, p.organization_id, p.run_id);
  const prices = input.prices;
  const opts = (await db.query(`select * from options where proposal_id = $1 order by key`, [p.id])).rows;
  const lines = await linesFor(db, p.id);
  const narrative: Narrative = p.narrative ?? {};
  const gapCodes = new Set(input.gaps.map((g) => g.code));
  const today = Date.now();
  const out: { code: string; passed: boolean; detail: string }[] = [];

  // 1. Prices present and dated
  const missing = lines.filter((l) => prices.get(l.sku)?.price == null);
  const stale = lines.filter((l) => {
    const c = prices.get(l.sku)?.checked_on;
    return !c || (today - new Date(c).getTime()) / 86400000 > PRICE_MAX_AGE_DAYS;
  });
  const dates = [...new Set(lines.map((l) => prices.get(l.sku)?.checked_on).filter(Boolean))].sort();
  out.push({
    code: 'prices_dated',
    passed: missing.length === 0 && stale.length === 0 && lines.length > 0,
    detail: missing.length
      ? `[SOURCE NEEDED] for ${[...new Set(missing.map((l) => prices.get(l.sku)?.name ?? l.sku))].join(', ')}`
      : stale.length ? `${new Set(stale.map((l) => l.sku)).size} price(s) checked more than ${PRICE_MAX_AGE_DAYS} days ago`
      : `Price table checked ${dates.join(', ')}`,
  });

  // 2. Banned wording in anything the client reads
  const texts = [narrative.intro ?? '', ...Object.values(narrative.options ?? {}), ...opts.map((o) => `${o.title} ${o.summary ?? ''}`)].join(' \n ').toLowerCase();
  const hits = BANNED_CLIENT_WORDS.filter((w) => texts.includes(w));
  out.push({ code: 'no_banned_words', passed: hits.length === 0, detail: hits.length ? `${hits.length} found: ${hits.map((h) => `"${h}"`).join(', ')}` : 'None found' });

  // 3. Every option cites gaps; cited and line codes are real
  const bad: string[] = [];
  for (const o of opts) {
    const cited = narrative.cited?.[o.key] ?? [];
    const lineCodes = lines.filter((l) => l.option_key === o.key).flatMap((l) => l.gaps_closed as string[]);
    if (o.gaps_closed < 1 || cited.length === 0) bad.push(`Option ${o.key} cites no gaps`);
    const unknown = [...cited, ...lineCodes].filter((c) => /^G-/.test(c) && !gapCodes.has(c));
    if (unknown.length) bad.push(`Option ${o.key} cites unknown ${unknown.join(', ')}`);
  }
  out.push({ code: 'options_cite_gaps', passed: bad.length === 0 && opts.length === 3, detail: bad.length ? bad.join('; ') : `${opts.length} of 3 options cite their gaps` });

  // 4. Approver contact exists and can approve
  const c = await approverContact(db, p.organization_id);
  out.push({
    code: 'approver_contact',
    passed: !!c && isVerifiedContact(c),
    detail: c ? `${c.name}${c.title ? `, ${c.title}` : ''}${isVerifiedContact(c) ? ' · verified' : ' · not yet verified with a valid email'}` : 'No contact marked as able to approve',
  });

  // 5. Stored numbers match the engine
  const diffs: string[] = [];
  for (const e of eng.options) {
    const o = opts.find((x) => x.key === e.key);
    if (!o) { diffs.push(`Option ${e.key} missing`); continue; }
    if (o.gaps_closed !== e.gaps_closed) diffs.push(`Option ${e.key} gaps ${o.gaps_closed} vs engine ${e.gaps_closed}`);
    if (Math.abs(Number(o.coverage_after) - e.coverage_after) > 0.01) diffs.push(`Option ${e.key} coverage ${Number(o.coverage_after)}% vs engine ${e.coverage_after}%`);
  }
  out.push({ code: 'coverage_match', passed: diffs.length === 0, detail: diffs.length ? `${diffs.join('; ')}. Recalculate to fix.` : 'All options match the engine' });

  for (const ch of out) {
    const u = await db.query(`update proposal_checks set passed = $3, detail = $4, label = $5, checked_at = now() where proposal_id = $1 and code = $2`, [p.id, ch.code, ch.passed, ch.detail, CHECK_LABEL[ch.code]]);
    if (!u.rowCount) {
      await db.query(`insert into proposal_checks (organization_id, proposal_id, code, label, passed, detail) values ($1,$2,$3,$4,$5,$6)`,
        [p.organization_id, p.id, ch.code, CHECK_LABEL[ch.code], ch.passed, ch.detail]);
    }
  }
  return { checks: out.map((ch) => ({ ...ch, label: CHECK_LABEL[ch.code] })), eng, input };
}

async function narrativeFor(db: Db, orgId: string, eng: EngineOut, input: Awaited<ReturnType<typeof runEngine>>['input']) {
  const org = (await db.query(`select type from organizations where id = $1`, [orgId])).rows[0];
  const open = input.gaps.filter((g) => g.status !== 'closed');
  return proposalNarrative(db, {
    orgId,
    orgType: org?.type ?? 'agency',
    staff: eng.staff,
    gaps: open.map((g) => ({ code: g.code, title: g.title, area: g.area, severity: g.severity })),
    options: eng.options.map((o) => ({ key: o.key, title: o.title, gap_codes: o.gap_codes, skus: o.lines.map((l) => l.sku), timeline: o.timeline })),
  });
}

async function createProposal(db: Db, ctx: Ctx, orgId: string) {
  const run = await latestRun(db, orgId);
  if (!run) throw conflict('no_analysis', 'Run the gap analysis first');
  const { out: eng, input } = await runEngine(db, orgId, run.id);
  if (eng.open_gaps === 0) throw conflict('no_gaps', 'The latest analysis found no open gaps; there is nothing to propose');
  const narrative = await narrativeFor(db, orgId, eng, input);
  const prevVersion = (await db.query(`select coalesce(max(version), 0)::int as v from proposals where organization_id = $1`, [orgId])).rows[0].v;
  // Earlier open versions are superseded; their approval links stop working
  const old = (await db.query(`update proposals set status = 'superseded' where organization_id = $1 and status in ('draft','signed','sent','board','changes_requested') returning id`, [orgId])).rows;
  for (const o of old) {
    await db.query(`update client_links set status = 'revoked', revoked_at = now() where purpose = 'approve' and ref_id = $1 and status not in ('revoked','submitted','expired')`, [o.id]);
  }
  const lib = (await db.query(`select version from library_versions order by published_at desc limit 1`)).rows[0]?.version ?? run.library_version;
  const p = (await db.query(
    `insert into proposals (organization_id, run_id, version, library_version, size_tier, status, selected_option, narrative)
     values ($1,$2,$3,$4,$5,'draft','B',$6) returning *`,
    [orgId, run.id, prevVersion + 1, lib, eng.tier, JSON.stringify(narrative)],
  )).rows[0];
  await writeOptions(db, orgId, p.id, eng, input.prices);
  await audit(db, ctx, orgId, 'proposal.create', 'proposal', p.id, null, { version: p.version, tier: eng.tier, narrative: narrative.source, blocked: narrative.blocked ?? null });
  await audit(db, ctx, orgId, 'proposal.prices_filled', 'proposal', p.id, null, { from: 'price_table', checked_on: [...new Set([...input.prices.values()].map((x) => x.checked_on))] });
  await evaluateChecks(db, p);
  await emit(db, orgId, 'proposal.created', { proposalId: p.id, version: p.version });
  return p;
}

function actorName(actor: string, staff: Map<string, string>) {
  if (actor.startsWith('staff:')) return staff.get(actor.slice(6)) ?? 'Staff';
  if (actor.startsWith('portal:')) return 'Client';
  return 'System';
}

async function proposalView(db: Db, p: any) {
  const { checks, eng, input } = await evaluateChecks(db, p);
  const prices = input.prices;
  const org = (await db.query(`select id, name, type, staff_count, stage, triggers from organizations where id = $1`, [p.organization_id])).rows[0];
  const opts = (await db.query(`select * from options where proposal_id = $1 order by key`, [p.id])).rows;
  const lines = await linesFor(db, p.id);
  const staff = new Map((await db.query(`select id, name from staff_users`)).rows.map((s) => [s.id, s.name]));
  const narrative: Narrative = p.narrative ?? {};
  const care = prices.get('KH-CARE-HR') ?? null;

  const options = opts.map((o) => {
    const e = eng.options.find((x) => x.key === o.key);
    const ls = lines.filter((l) => l.option_key === o.key).map((l) => {
      const pr = prices.get(l.sku);
      return {
        sku: l.sku, name: pr?.name ?? l.sku, qty: Number(l.qty), unit: pr?.unit ?? '', price: pr?.price ?? null, checked_on: pr?.checked_on ?? null, source: pr?.source ?? null,
        total: pr?.price == null ? null : Math.round(pr.price * Number(l.qty) * 100) / 100,
        gaps_closed: l.gaps_closed, note: l.note, knackhook: l.sku.startsWith('KH-'),
      };
    });
    const t = totals(ls, prices);
    return {
      key: o.key, title: o.title, what: o.summary, summary: narrative.options?.[o.key] ?? o.summary, cited: narrative.cited?.[o.key] ?? [],
      recommended: !!e?.recommended, gaps_closed: o.gaps_closed, gap_codes: e?.gap_codes ?? [], total_gaps: eng.open_gaps,
      coverage_after: Number(o.coverage_after), timeline: o.timeline,
      ms_monthly: t.ms_monthly, setup: t.setup, monthly: t.monthly, lines: ls, stack: e?.stack ?? [],
    };
  });

  const approver = await approverContact(db, p.organization_id);
  const link = (await db.query(
    `select id, status, created_at, expires_at, opened_at, submitted_at from client_links where purpose = 'approve' and ref_id = $1 order by created_at desc limit 1`,
    [p.id],
  )).rows[0] ?? null;
  const approvals = (await db.query(`select id, kind, ref, option_key, name, title, at from approvals where proposal_id = $1 order by at desc`, [p.id])).rows;
  const log = (await db.query(
    `select actor, action, before, after, at from audit_log where organization_id = $1 and entity = 'proposal' and entity_id = $2 order by at desc limit 30`,
    [p.organization_id, p.id],
  )).rows.map((a) => ({ who: actorName(a.actor, staff), action: a.action, before: a.before, after: a.after, at: a.at }));
  const usedDates = [...new Set(lines.map((l) => prices.get(l.sku)?.checked_on).filter(Boolean))].sort();

  return {
    org: { id: org.id, name: org.name, type: org.type, staff_count: org.staff_count, stage: org.stage },
    proposal: {
      id: p.id, version: p.version, status: p.status, selected_option: p.selected_option, size_tier: p.size_tier, run_id: p.run_id,
      library_version: p.library_version, created_at: p.created_at, updated_at: p.updated_at,
      signed_at: p.signed_at, signed_by: p.signed_by ? staff.get(p.signed_by) ?? null : null, sent_at: p.sent_at,
      narrative: { intro: narrative.intro ?? '', source: narrative.source ?? 'stub', blocked: narrative.blocked ?? null, prompt_version: narrative.prompt_version ?? null },
    },
    tier: { key: eng.tier, note: eng.tier_note, base: eng.base, staff: eng.staff, tiers: TIERS.map((t) => ({ ...t, active: t.key === eng.tier })), stored: p.size_tier },
    prices_checked_on: usedDates,
    care_rate: care ? { sku: care.sku, name: care.name, price: care.price, unit: care.unit, checked_on: care.checked_on } : null,
    options,
    checks,
    all_passed: checks.every((c) => c.passed),
    approver: approver ? { ...approver, verified: isVerifiedContact(approver) } : null,
    link,
    approvals,
    edit_log: log,
  };
}

async function loadProposal(db: Db, id: string) {
  const p = (await db.query(`select * from proposals where id = $1`, [id])).rows[0];
  if (!p) throw notFound('Proposal');
  return p;
}

/** Screen 6 · Proposal and packages, and screen 7 · client approval (secure link). */
export default async function proposal(app: FastifyInstance) {
  staffRoute(app, 'POST', '/clients/:id/proposal', 'proposal.write', {
    params: IdParams,
    body: z.object({ new_version: z.boolean().default(false) }).default({ new_version: false }),
  }, async ({ db, ctx, params, body, reply }) => {
    const org = (await db.query(`select id, stage from organizations where id = $1`, [params.id])).rows[0];
    if (!org) throw notFound('Client');
    if (org.stage === 'analysis') {
      await transition(db, ctx, org.id, 'proposal', { reason: 'Technician built the proposal' }); // guard: every AI item decided
    } else if (org.stage === 'proposal') {
      const run = await latestRun(db, org.id);
      const cur = (await db.query(`select * from proposals where organization_id = $1 and status <> 'superseded' order by version desc limit 1`, [org.id])).rows[0];
      if (cur && cur.run_id === run?.id && !body.new_version) return proposalView(db, cur); // safe to run twice
    } else {
      throw conflict('wrong_stage', 'A proposal can be built only from Gap analysis (or as a new version at Proposal)');
    }
    const p = await createProposal(db, ctx, org.id);
    reply.code(201);
    return proposalView(db, p);
  });

  staffRoute(app, 'GET', '/clients/:id/proposal', 'client.read', { params: IdParams }, async ({ db, params }) => {
    const org = (await db.query(`select id, name, stage from organizations where id = $1`, [params.id])).rows[0];
    if (!org) throw notFound('Client');
    const p = (await db.query(`select * from proposals where organization_id = $1 order by (status = 'superseded'), version desc limit 1`, [org.id])).rows[0];
    if (!p) {
      const pending = (await db.query(
        `select count(*)::int as n from gap_items gi join gaps g on g.id = gi.gap_id where gi.organization_id = $1 and gi.decision = 'pending' and not gi.blocked
           and g.run_id = (select id from analysis_runs where organization_id = $1 order by started_at desc limit 1)`,
        [org.id],
      )).rows[0].n;
      return { org, proposal: null, pending_ai_items: pending };
    }
    return proposalView(db, p);
  });

  staffRoute(app, 'PATCH', '/proposals/:id', 'proposal.write', {
    params: IdParams,
    body: z.object({
      selected_option: OptionEnum.optional(),
      narrative: z.object({ intro: z.string().max(4000).optional(), options: z.object({ A: z.string().min(10).max(4000), B: z.string().min(10).max(4000), C: z.string().min(10).max(4000) }).partial().optional() }).optional(),
      recalculate: z.boolean().optional(),
    }),
  }, async ({ db, ctx, params, body }) => {
    const p = await loadProposal(db, params.id);
    const contentEdit = !!body.narrative || !!body.recalculate;
    if (contentEdit && !['draft', 'signed'].includes(p.status)) throw conflict('proposal_locked', `This proposal is ${p.status}. Build a new version to change it.`);
    if (body.selected_option && !['draft', 'signed', 'sent', 'board'].includes(p.status)) throw conflict('proposal_locked', `This proposal is ${p.status}`);
    const before = { selected_option: p.selected_option, narrative: p.narrative, status: p.status };
    const narrative: Narrative = { ...(p.narrative ?? {}) };
    if (body.narrative?.intro !== undefined) narrative.intro = body.narrative.intro;
    if (body.narrative?.options) narrative.options = { ...(narrative.options ?? {}), ...body.narrative.options };
    if (body.narrative) narrative.source = 'edited';
    if (body.recalculate) {
      const { out: eng, input } = await runEngine(db, p.organization_id, p.run_id);
      await writeOptions(db, p.organization_id, p.id, eng, input.prices);
      await db.query(`update proposals set size_tier = $2 where id = $1`, [p.id, eng.tier]);
      for (const o of eng.options) narrative.cited = { ...(narrative.cited ?? {}), [o.key]: narrative.cited?.[o.key]?.length ? narrative.cited[o.key] : o.gap_codes };
    }
    // Any change to content after signing clears the signature
    const unsign = contentEdit && p.status === 'signed';
    const after = (await db.query(
      `update proposals set selected_option = coalesce($2, selected_option), narrative = $3,
         status = case when $4 then 'draft' else status end, signed_by = case when $4 then null else signed_by end, signed_at = case when $4 then null else signed_at end
       where id = $1 returning *`,
      [p.id, body.selected_option ?? null, JSON.stringify(narrative), unsign],
    )).rows[0];
    const changed: Record<string, unknown> = {};
    if (body.selected_option && body.selected_option !== before.selected_option) changed.selected_option = body.selected_option;
    if (body.narrative?.intro !== undefined) changed.intro = 'edited';
    if (body.narrative?.options) changed.options = Object.keys(body.narrative.options);
    if (body.recalculate) changed.recalculated = true;
    if (unsign) changed.signature = 'cleared';
    await audit(db, ctx, p.organization_id, 'proposal.edit', 'proposal', p.id, { selected_option: before.selected_option, status: before.status }, changed);
    return proposalView(db, after);
  });

  staffRoute(app, 'GET', '/proposals/:id/checks', 'client.read', { params: IdParams }, async ({ db, params }) => {
    const p = await loadProposal(db, params.id);
    const { checks } = await evaluateChecks(db, p);
    return { proposal_id: p.id, checks, all_passed: checks.every((c) => c.passed), signed: !!p.signed_at };
  });

  staffRoute(app, 'POST', '/proposals/:id/sign', 'proposal.sign', { params: IdParams }, async ({ db, ctx, params }) => {
    const p = await loadProposal(db, params.id);
    if (p.signed_at && ['signed', 'sent'].includes(p.status)) return { proposal_id: p.id, signed_at: p.signed_at, status: p.status };
    if (p.status !== 'draft') throw conflict('proposal_locked', `This proposal is ${p.status}`);
    const { checks } = await evaluateChecks(db, p);
    const failing = checks.filter((c) => !c.passed);
    if (failing.length) throw gateFailed(`${failing.length} check${failing.length === 1 ? ' is' : 's are'} failing: ${failing.map((c) => c.label).join('; ')}`);
    const after = (await db.query(`update proposals set status = 'signed', signed_by = $2, signed_at = now() where id = $1 returning *`, [p.id, ctx.userId])).rows[0];
    await audit(db, ctx, p.organization_id, 'proposal.sign', 'proposal', p.id, { status: p.status }, { status: 'signed' });
    return { proposal_id: p.id, signed_at: after.signed_at, status: after.status };
  });

  staffRoute(app, 'POST', '/proposals/:id/send', 'proposal.send', { params: IdParams }, async ({ db, ctx, params, reply }) => {
    const p = await loadProposal(db, params.id);
    if (!p.signed_at || !['signed', 'sent'].includes(p.status)) throw gateFailed('The reviewer must sign the proposal before it is sent');
    const { checks } = await evaluateChecks(db, p);
    const failing = checks.filter((c) => !c.passed);
    if (failing.length) throw gateFailed(`${failing.length} check${failing.length === 1 ? ' is' : 's are'} failing`);
    const contact = await approverContact(db, p.organization_id);
    if (!contact || !isVerifiedContact(contact)) throw gateFailed('No verified client contact with a valid email is marked as able to approve');
    // Resend replaces the old link
    await db.query(`update client_links set status = 'revoked', revoked_at = now() where purpose = 'approve' and ref_id = $1 and status not in ('revoked','submitted','expired')`, [p.id]);
    const out = await createLink(db, ctx, { orgId: p.organization_id, contactId: contact.id, purpose: 'approve', expiryDays: 30, refId: p.id, settings: { reminders: true, email_code: true } });
    await db.query(`update proposals set status = 'sent', sent_at = now() where id = $1`, [p.id]);
    await audit(db, ctx, p.organization_id, 'proposal.send', 'proposal', p.id, { status: p.status }, { status: 'sent', link: out.link.id, to: contact.name });
    reply.code(201);
    return { proposal_id: p.id, status: 'sent', url: out.url, link: out.link, sent_to: contact.name };
  });

  // ───────────── Screen 7 · client approval (secure link, email code required) ─────────────
  // GET /v1/portal/approve/:token is the shared status endpoint (routes/portal.ts) used by PortalGate,
  // so the proposal itself is served at .../proposal.

  async function portalProposal(db: Db, link: { ref_id: string | null; organization_id: string }) {
    if (!link.ref_id) throw notFound('Proposal');
    const p = (await db.query(`select * from proposals where id = $1`, [link.ref_id])).rows[0];
    if (!p) throw notFound('Proposal');
    if (p.status === 'superseded') throw new ApiError(410, 'link_revoked', 'This proposal has been replaced. Ask your KnackHook contact for the new link.');
    return p;
  }

  portalRoute(app, 'GET', '/portal/approve/:token/proposal', 'approve', { params: TokenParams }, async ({ db, link }) => {
    const p = await portalProposal(db, link);
    const prices = new Map((await db.query(`select sku, name, price, unit, vendor, to_char(checked_on,'YYYY-MM-DD') as checked_on, source from price_table`)).rows.map((r) => [r.sku, { ...r, price: r.price == null ? null : Number(r.price) }]));
    const org = (await db.query(`select name from organizations where id = $1`, [link.organization_id])).rows[0];
    const contact = link.contact_id ? (await db.query(`select name, title from contacts where id = $1`, [link.contact_id])).rows[0] : null;
    const opts = (await db.query(`select * from options where proposal_id = $1 order by key`, [p.id])).rows;
    const lines = await linesFor(db, p.id);
    const gapsOpen = (await db.query(`select count(*)::int as n, count(distinct area)::int as areas from gaps where run_id = $1 and status <> 'closed'`, [p.run_id])).rows[0];
    const run = (await db.query(`select coverage from analysis_runs where id = $1`, [p.run_id])).rows[0];
    const narrative: Narrative = p.narrative ?? {};
    const approvals = (await db.query(`select kind, ref, option_key, name, title, at from approvals where proposal_id = $1 order by at desc`, [p.id])).rows;
    const care = prices.get('KH-CARE-HR');
    return {
      org_name: org?.name,
      contact,
      proposal: { version: p.version, status: p.status, selected_option: p.selected_option, sent_at: p.sent_at, intro: narrative.intro ?? '' },
      gaps: gapsOpen.n,
      areas: gapsOpen.areas,
      coverage_now: run ? Number(run.coverage) : null,
      options: opts.map((o) => {
        const t = totals(lines.filter((l) => l.option_key === o.key), prices);
        return {
          key: o.key, title: o.title, what: o.summary, summary: narrative.options?.[o.key] ?? o.summary, recommended: o.key === 'B',
          gaps_closed: o.gaps_closed, coverage_after: Number(o.coverage_after), timeline: o.timeline,
          ms_monthly: t.ms_monthly, setup: t.setup, monthly: t.monthly,
        };
      }),
      care_rate: care ? { price: care.price, unit: care.unit } : null,
      approval: approvals.find((a) => a.kind === 'proposal') ?? null,
      board: approvals.find((a) => a.kind === 'board_quote') ?? null,
      contact_email: config.supportEmail,
    };
  });

  portalRoute(app, 'POST', '/portal/approve/:token/approve', 'approve', {
    params: TokenParams,
    body: z.object({ option: OptionEnum, name: z.string().trim().min(2).max(200), title: z.string().trim().min(2).max(200), authority: z.boolean() }),
  }, async ({ db, ctx, link, body, reply }) => {
    if (body.authority !== true) throw badRequest('authority_required', 'Tick the authority box first, or send it for board approval.');
    const p = await portalProposal(db, link);
    const prior = (await db.query(`select * from approvals where proposal_id = $1 and kind = 'proposal' limit 1`, [p.id])).rows[0];
    if (prior) return { ref: prior.ref, option: prior.option_key, at: prior.at, already: true };
    if (!['sent', 'board'].includes(p.status)) throw conflict('not_open', 'This proposal is not open for approval');
    const contact = link.contact_id ? (await db.query(`select can_approve from contacts where id = $1`, [link.contact_id])).rows[0] : null;
    if (!contact?.can_approve) throw new ApiError(403, 'not_authorized', 'This link is not for an authorized approver. Send it for board approval instead.');

    const apr = (await db.query(
      `insert into approvals (organization_id, kind, ref, proposal_id, proposal_version, option_key, name, title, ip, user_agent)
       values ($1,'proposal',next_ref($1,'APR'),$2,$3,$4,$5,$6,$7,$8) returning *`,
      [p.organization_id, p.id, p.version, body.option, body.name, body.title, ctx.ip ?? null, ctx.userAgent ?? null],
    )).rows[0];
    await db.query(`update proposals set status = 'approved', selected_option = $2 where id = $1`, [p.id, body.option]);
    await audit(db, ctx, p.organization_id, 'proposal.approve', 'proposal', p.id, { status: p.status }, { status: 'approved', ref: apr.ref, option: body.option, name: body.name, title: body.title });
    await transition(db, ctx, p.organization_id, 'approved', { reason: `Client approved Option ${body.option} (${apr.ref})` });
    const { plan } = await generatePlan(db, ctx, p.organization_id, apr.id);
    await transition(db, ctx, p.organization_id, 'plan', { reason: 'Plan generated from task library' });
    await db.query(`update client_links set status = 'submitted', submitted_at = now(), last_activity_at = now() where id = $1`, [link.id]);
    await logLinkEvent(db, link, 'approved', ctx, { ref: apr.ref, option: body.option });
    const c = link.contact_id ? (await db.query(`select email, name from contacts where id = $1`, [link.contact_id])).rows[0] : null;
    if (c?.email) await queueMail(db, p.organization_id, { to: c.email, template: 'approval_copy', data: { name: c.name, ref: apr.ref, option: body.option } });
    reply.code(201);
    return { ref: apr.ref, option: body.option, at: apr.at, plan_id: plan.id };
  });

  portalRoute(app, 'POST', '/portal/approve/:token/board', 'approve', {
    params: TokenParams,
    body: z.object({ option: OptionEnum, name: z.string().trim().min(2).max(200), title: z.string().trim().max(200).optional() }),
  }, async ({ db, ctx, link, body, reply }) => {
    const p = await portalProposal(db, link);
    const prior = (await db.query(`select * from approvals where proposal_id = $1 and kind = 'board_quote' and option_key = $2 limit 1`, [p.id, body.option])).rows[0];
    if (prior) return { ref: prior.ref, option: prior.option_key, at: prior.at, already: true };
    if (!['sent', 'board'].includes(p.status)) throw conflict('not_open', 'This proposal is not open for approval');
    const q = (await db.query(
      `insert into approvals (organization_id, kind, ref, proposal_id, proposal_version, option_key, name, title, ip, user_agent)
       values ($1,'board_quote','Q-' || substr(next_ref($1,'QTE'), 5),$2,$3,$4,$5,$6,$7,$8) returning *`,
      [p.organization_id, p.id, p.version, body.option, body.name, body.title ?? null, ctx.ip ?? null, ctx.userAgent ?? null],
    )).rows[0];
    await db.query(`update proposals set status = 'board', selected_option = $2 where id = $1`, [p.id, body.option]);
    await db.query(`update client_links set status = 'awaiting_decision', last_activity_at = now() where id = $1`, [link.id]);
    await logLinkEvent(db, link, 'submitted', ctx, { board_quote: q.ref, option: body.option });
    await audit(db, ctx, p.organization_id, 'proposal.board_quote', 'proposal', p.id, { status: p.status }, { status: 'board', ref: q.ref, option: body.option });
    await emit(db, p.organization_id, 'report.render', { kind: 'board_quote', proposalId: p.id, ref: q.ref, option: body.option });
    const c = link.contact_id ? (await db.query(`select email, name from contacts where id = $1`, [link.contact_id])).rows[0] : null;
    if (c?.email) await queueMail(db, p.organization_id, { to: c.email, template: 'board_quote', data: { name: c.name, ref: q.ref, option: body.option } });
    reply.code(201);
    return { ref: q.ref, option: body.option, at: q.at };
  });
}
