import type { FastifyInstance } from 'fastify';
import { STAGE_LABEL, type Stage } from '@kh/shared';
import { staffRoute, IdParams } from '../lib/route.js';
import { notFound } from '../lib/errors.js';
import { isVerifiedContact, overviewContact } from '../lib/contacts.js';

/**
 * Screen 9 · Client overview. Everything about a supported client on one page.
 * Posture comes from posture_checks (written every 6 hours by the Graph worker, spec 7.5).
 * Nothing here is invented: a tile or the radar has no value until its source has data.
 */

const CSF = [
  { key: 'GV', name: 'Govern' }, { key: 'ID', name: 'Identify' }, { key: 'PR', name: 'Protect' },
  { key: 'DE', name: 'Detect' }, { key: 'RS', name: 'Respond' }, { key: 'RC', name: 'Recover' },
] as const;
const POINTS: Record<string, number | null> = { pass: 1, partial: 0.5, fail: 0, unknown: null };
const ORDER: Record<string, number> = { fail: 0, partial: 1, unknown: 2, pass: 3 };

/** Where a live check's action is done. */
function checkScreen(key: string) {
  if (/backup|restore/.test(key)) return 'backup';
  if (/forward|phish|incident/.test(key)) return 'incidents';
  if (/device|intune|patch|encrypt|license|policy/.test(key)) return 'ops';
  if (/hold|records/.test(key)) return 'records';
  return 'gaps';
}

export default async function overview(app: FastifyInstance) {
  staffRoute(app, 'GET', '/clients/:id/overview', 'client.read', { params: IdParams }, async ({ db, params }) => {
    const id = params.id;
    const org = (await db.query(`select id, name, type, staff_count, state, stage, is_sample, monthly_hours, next_recheck_on, created_at from organizations where id = $1`, [id])).rows[0];
    if (!org) throw notFound('Client');

    // Compliance coverage: latest run vs. the first run (intake)
    const runs = (await db.query(
      `select id, kind, coverage, in_scope, standards, started_at, finished_at from analysis_runs where organization_id = $1 order by started_at`, [id],
    )).rows;
    const latest = runs[runs.length - 1];
    const first = runs[0];

    // Live checks: latest row per check
    const checks = (await db.query(
      `select distinct on (check_key) check_key, label, status, source, requirement_ids, action, csf_function, checked_at
       from posture_checks where organization_id = $1 order by check_key, checked_at desc`, [id],
    )).rows.sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.label.localeCompare(b.label));

    const scored = checks.filter((c) => POINTS[c.status] != null);
    const pct = (rows: any[]) => (rows.length ? Math.round((rows.reduce((s, c) => s + (POINTS[c.status] as number), 0) / rows.length) * 100) : null);
    const radar = CSF.map((f) => {
      const rows = scored.filter((c) => (c.csf_function ?? '').toUpperCase() === f.key);
      return { key: f.key, name: f.name, score: pct(rows), checks: rows.length };
    });
    const postureScore = pct(scored);
    const failing = checks.filter((c) => c.status === 'fail').length;
    const lastChecked = checks.reduce<Date | null>((m, c) => (!m || new Date(c.checked_at) > m ? new Date(c.checked_at) : m), null);

    // Backup proven: targets with a passing restore test in the last 90 days
    const backup = (await db.query(
      `select count(*) filter (where b.status <> 'missing')::int as targets,
              count(*) filter (where b.status <> 'missing' and exists (select 1 from restore_tests t where t.target_id = b.id and t.result = 'pass' and t.tested_at > now() - interval '90 days'))::int as proven
       from backup_targets b where b.organization_id = $1`, [id],
    )).rows[0];

    const records = (await db.query(`select count(*)::int as open, min(five_day_due) as next_due from records_requests where organization_id = $1 and status = 'open'`, [id])).rows[0];

    const support = (await db.query(
      `select coalesce((select sum(minutes) from time_entries where organization_id = $1 and at >= date_trunc('month', now())),0)::int as minutes,
              (select count(*) from requests where organization_id = $1 and received_at >= date_trunc('month', now()))::int as requests`, [id],
    )).rows[0];

    const incidents = (await db.query(
      `select ref, title, severity, playbook from incidents where organization_id = $1 and status <> 'closed' order by opened_at desc`, [id],
    )).rows;

    // Environment
    const lic = (await db.query(`select name, assigned, total from licenses where organization_id = $1 order by total desc, name`, [id])).rows;
    const assets = (await db.query(
      `select count(*) filter (where kind = 'device')::int as devices,
              count(*) filter (where kind = 'device' and synced_at > now() - interval '30 days')::int as reporting,
              count(*) filter (where kind = 'device' and compliant is false)::int as noncompliant,
              count(*) filter (where kind <> 'device')::int as other
       from assets where organization_id = $1`, [id],
    )).rows[0];

    const contacts = (await db.query(
      `select name, title, role, can_approve, verified, email, phone from contacts where organization_id = $1 and archived_at is null order by can_approve desc, created_at`, [id],
    )).rows;
    const approver = contacts.find((c) => c.can_approve && isVerifiedContact(c));
    const approverOnFile = contacts.some((c) => c.can_approve);

    const base = `/clients/${id}`;
    const hours = support.minutes / 60;
    const monthly = Number(org.monthly_hours);
    const tiles = [
      {
        key: 'coverage', label: 'Compliance coverage', href: `${base}/gaps`,
        value: latest?.coverage != null ? `${Math.round(Number(latest.coverage))}%` : null,
        note: latest?.coverage == null ? 'No analysis run yet'
          : runs.length > 1 && first.coverage != null ? `up from ${Math.round(Number(first.coverage))}% at intake` : `${latest.in_scope ?? 0} requirements in scope`,
        tone: latest?.coverage == null ? undefined : Number(latest.coverage) >= 80 ? 'ok' : Number(latest.coverage) >= 50 ? 'warn' : 'bad',
      },
      {
        key: 'posture', label: 'Security posture', href: `${base}/overview#posture`,
        value: postureScore != null ? String(postureScore) : null,
        note: postureScore == null ? 'No live checks yet' : `of 100 · ${failing} check${failing === 1 ? '' : 's'} failing`,
        tone: postureScore == null ? undefined : failing ? 'warn' : 'ok',
      },
      {
        key: 'backup', label: 'Backup proven', href: `${base}/backup`,
        value: backup.targets ? `${backup.proven} / ${backup.targets}` : null,
        note: !backup.targets ? 'No backup targets recorded' : backup.targets - backup.proven ? `${backup.targets - backup.proven} restore test${backup.targets - backup.proven === 1 ? '' : 's'} overdue` : 'All restores tested in 90 days',
        tone: !backup.targets ? undefined : backup.proven < backup.targets ? 'warn' : 'ok',
      },
      {
        key: 'records', label: 'Records requests', href: `${base}/records`,
        value: `${records.open} open`,
        note: records.next_due ? `next due ${new Date(records.next_due).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}` : 'No clocks running',
        tone: records.open ? 'warn' : undefined,
      },
      {
        key: 'support', label: 'Support this month', href: '/desk',
        value: `${Math.round(hours * 10) / 10} h`,
        note: monthly ? `of ${monthly} h · ${support.requests} request${support.requests === 1 ? '' : 's'}` : `no monthly hours in plan · ${support.requests} requests`,
        tone: monthly && hours > monthly ? 'bad' : monthly && hours > monthly * 0.8 ? 'warn' : undefined,
      },
      {
        key: 'incidents', label: incidents.length === 1 ? 'Open incident' : 'Open incidents', href: `${base}/incidents`,
        value: String(incidents.length),
        note: incidents.length ? `${incidents[0].playbook.replace('_', ' ')} · ${incidents[0].severity}` : 'None open',
        tone: incidents.length ? 'bad' : 'ok',
      },
    ];

    const env: { k: string; v: string }[] = [];
    if (lic.length) env.push({ k: 'Microsoft 365', v: lic.map((l) => `${l.name.replace(/^Microsoft 365 /, '')} × ${l.assigned}`).join(', ') });
    if (assets.devices) env.push({ k: 'Devices', v: `${assets.devices} (${assets.reporting} reporting)` });
    if (assets.other) env.push({ k: 'Other assets', v: String(assets.other) });
    if (latest) env.push({ k: 'Standards', v: `${latest.standards.length} in scope` });

    return {
      org: { ...org, stage_label: STAGE_LABEL[org.stage as Stage], monthly_hours: monthly },
      supported_since: org.stage === 'supported' ? (runs.find((r) => r.kind === 'initial')?.finished_at ?? org.created_at) : null,
      tiles,
      posture: {
        score: postureScore,
        radar,
        feeds: checks.length ? [
          { label: 'Checks passing', value: `${checks.filter((c) => c.status === 'pass').length} of ${checks.length}` },
          { label: 'Devices reporting', value: assets.devices ? `${assets.reporting} of ${assets.devices}` : 'No devices synced' },
          { label: 'Failing', value: String(failing) },
          { label: 'Last check', value: lastChecked ? lastChecked.toISOString() : '' },
        ] : [],
        last_checked_at: lastChecked,
      },
      checks: checks.map((c) => ({
        key: c.check_key, label: c.label, status: c.status, source: c.source, requirement_ids: c.requirement_ids,
        action: c.action, csf_function: c.csf_function, checked_at: c.checked_at,
        href: c.status === 'pass' || !c.action ? null : `${base}/${checkScreen(c.check_key)}`,
      })),
      environment: env,
      contacts: contacts.map(overviewContact),
      approver_on_file: approverOnFile,
      approval_rule: approver
        ? `Changes to accounts, mail flow or data need written OK from ${approver.title ? `the ${approver.title.toLowerCase()}` : approver.name}.`
        : null,
      next_recheck_on: org.next_recheck_on,
      latest_run: latest ? { id: latest.id, kind: latest.kind, started_at: latest.started_at, finished_at: latest.finished_at } : null,
    };
  });
}
