import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { staffRoute } from '../lib/route.js';
import { notFound } from '../lib/errors.js';
import { priceVendor } from '../lib/packages.js';

/**
 * Products that support a requirement, derived simply from its area.
 * The library has no SKU-to-requirement table yet; this keeps the crosswalk useful without inventing data.
 */
const AREA_SKUS: Record<string, { sku: string; why: string }[]> = {
  Identity: [{ sku: 'SKU-M365BP', why: 'Entra ID P1 (conditional access, MFA) in Business Premium' }],
  Devices: [{ sku: 'SKU-M365BP', why: 'Intune device management and Defender in Business Premium' }],
  Data: [{ sku: 'SKU-M365BP', why: 'Purview sharing and sensitivity controls in Business Premium' }],
  Monitoring: [{ sku: 'SKU-M365BP', why: 'Defender for Business alerts in Business Premium' }],
  Backup: [{ sku: 'SKU-M365BKP', why: 'Microsoft 365 Backup restore points' }],
  Records: [{ sku: 'SKU-M365BS', why: 'SharePoint retention labels (Business Standard and up)' }],
};

/** Screen 16 · Library (admin). Read-only in the app; changes go by pull request to seeds/library/*.json. */
export default async function library(app: FastifyInstance) {
  staffRoute(app, 'GET', '/library/version', 'library.read', {}, async ({ db }) => {
    const v = (await db.query(`select version, published_at, note from library_versions order by published_at desc, version desc limit 1`)).rows[0];
    return v ?? { version: null, published_at: null, note: null };
  });

  staffRoute(app, 'GET', '/library/standards', 'library.read', {}, async ({ db }) => {
    const rows = (await db.query(
      `select s.id, s.name, s.version, s.always_on, s.note,
              (select count(*)::int from requirements r where r.standard_id = s.id) as requirement_count,
              (select array_agg(t.label order by t.sort) from sector_triggers t where s.id = any(t.standard_ids)) as triggers,
              (select array_agg(r.id order by r.id) from requirements r where r.standard_id = s.id) as requirement_ids
       from standards s order by s.always_on desc, s.name`,
    )).rows;
    const items = rows.map((s) => ({
      ...s,
      requirement_ids: s.requirement_ids ?? [],
      applies_when: s.always_on ? `Always${s.note ? ` (${s.note.toLowerCase()})` : ''}` : (s.triggers ?? []).join('; ') || 'When switched on by staff',
    }));
    const t = (await db.query(
      `select (select count(*)::int from price_table) as prices, (select min(checked_on)::text from price_table) as oldest_price,
              (select count(*)::int from remediation_tasks) as tasks, (select count(*)::int from requirements) as requirements,
              (select version from library_versions order by published_at desc, version desc limit 1) as version`,
    )).rows[0];
    return { items, totals: { standards: items.length, always_on: items.filter((s) => s.always_on).length, ...t } };
  });

  staffRoute(app, 'GET', '/library/requirements/:id', 'library.read', {
    params: z.object({ id: z.string().min(1).max(60) }),
  }, async ({ db, params }) => {
    const r = (await db.query(
      `select r.*, s.name as standard_name, s.version as standard_version from requirements r join standards s on s.id = r.standard_id where r.id = $1`,
      [params.id],
    )).rows[0];
    if (!r) throw notFound('Requirement');
    const questions = (await db.query(`select id, text, section_title from question_bank where id = any($1) order by section, sort`, [r.question_ids])).rows;
    const task = r.remediation_task_id ? (await db.query(`select * from remediation_tasks where id = $1`, [r.remediation_task_id])).rows[0] ?? null : null;
    const skuDefs = AREA_SKUS[r.area] ?? [];
    const prices = skuDefs.length ? (await db.query(`select sku, name, price, unit, checked_on::text as checked_on from price_table where sku = any($1)`, [skuDefs.map((s) => s.sku)])).rows : [];
    const products = skuDefs.map((d) => ({ ...d, ...(prices.find((p) => p.sku === d.sku) ?? { name: d.sku, price: null }) }));
    const same = r.remediation_task_id ? (await db.query(
      `select q.id, q.title, q.standard_id, s.name as standard_name from requirements q join standards s on s.id = q.standard_id
       where q.remediation_task_id = $1 and q.id <> $2 order by s.always_on desc, q.id`,
      [r.remediation_task_id, r.id],
    )).rows : [];
    return {
      requirement: { id: r.id, title: r.title, area: r.area, severity: r.severity, standard_id: r.standard_id, standard_name: r.standard_name, standard_version: r.standard_version },
      answered_by: questions,
      tested_by: (r.check_ids as string[]).map((id) => ({ id })),
      fixed_by: task,
      supported_by: products,
      same_in_other_standards: same,
    };
  });

  staffRoute(app, 'GET', '/library/prices', 'library.read', {}, async ({ db }) => {
    const items = (await db.query(`select sku, name, price, unit, vendor, checked_on::text as checked_on, source from price_table order by vendor desc, sku`)).rows;
    return { items: items.map((p) => ({ ...p, vendor: priceVendor(p.sku, p.vendor), price: p.price == null ? null : Number(p.price), price_display: p.price == null ? '[SOURCE NEEDED]' : null })) };
  });

  staffRoute(app, 'GET', '/library/tasks', 'library.read', {}, async ({ db }) => {
    const items = (await db.query(
      `select t.*, (select array_agg(r.id order by r.id) from requirements r where r.remediation_task_id = t.id) as requirement_ids
       from remediation_tasks t order by t.lane, t.area, t.id`,
    )).rows;
    return { items: items.map((t) => ({ ...t, effort_hours: Number(t.effort_hours), requirement_ids: t.requirement_ids ?? [] })) };
  });

  /**
   * AI quality per prompt version: human decisions on gap items (accepted / edited / rejected)
   * and citation validity from ai_runs (share of runs not blocked by the validator).
   * Counts cover the clients the caller can see.
   */
  staffRoute(app, 'GET', '/library/ai-quality', 'library.read', {
    querystring: z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }),
  }, async ({ db, query }) => {
    const decisions = (await db.query(
      `select coalesce(prompt_version, 'unknown') as prompt_version,
              count(*) filter (where decision <> 'pending')::int as decided,
              count(*) filter (where decision = 'accepted')::int as accepted,
              count(*) filter (where decision = 'edited')::int as edited,
              count(*) filter (where decision = 'rejected')::int as rejected
       from gap_items where created_at > now() - make_interval(days => $1) group by 1`,
      [query.days],
    )).rows;
    const runs = (await db.query(
      `select prompt_version, max(model) as model, max(task) as task, count(*)::int as runs, count(*) filter (where blocked)::int as blocked
       from ai_runs where at > now() - make_interval(days => $1) group by prompt_version`,
      [query.days],
    )).rows;
    const pv = (await db.query(`select id, task, model from prompt_versions`)).rows;
    const keys = [...new Set([...decisions.map((d) => d.prompt_version), ...runs.map((r) => r.prompt_version)])].sort();
    const pct = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 10 : null);
    const items = keys.map((k) => {
      const d = decisions.find((x) => x.prompt_version === k);
      const r = runs.find((x) => x.prompt_version === k);
      const p = pv.find((x) => x.id === k);
      return {
        prompt_version: k,
        task: p?.task ?? r?.task ?? null,
        model: p?.model ?? r?.model ?? null,
        decided: d?.decided ?? 0,
        accepted_pct: pct(d?.accepted ?? 0, d?.decided ?? 0),
        edited_pct: pct(d?.edited ?? 0, d?.decided ?? 0),
        rejected_pct: pct(d?.rejected ?? 0, d?.decided ?? 0),
        runs: r?.runs ?? 0,
        blocked: r?.blocked ?? 0,
        citation_validity_pct: r?.runs ? pct(r.runs - r.blocked, r.runs) : null,
      };
    });
    const totDecided = items.reduce((s, i) => s + i.decided, 0);
    const totAccepted = decisions.reduce((s, d) => s + d.accepted, 0);
    const totRuns = items.reduce((s, i) => s + i.runs, 0);
    const totBlocked = items.reduce((s, i) => s + i.blocked, 0);
    return {
      days: query.days,
      items,
      summary: { decided: totDecided, accepted_pct: pct(totAccepted, totDecided), runs: totRuns, citation_validity_pct: totRuns ? pct(totRuns - totBlocked, totRuns) : null },
    };
  });
}
