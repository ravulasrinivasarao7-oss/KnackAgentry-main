import type { FastifyInstance } from 'fastify';
import { STAGE_BAR, landingScreen } from '@kh/shared';
import { staffRoute } from '../lib/route.js';
import { addBusinessDays, todayPacific } from '../lib/business-days.js';
import { formatRecordsDeadlineDate, recordsDeadlineSummary } from '../lib/records-deadlines.js';
import { config } from '../config.js';
import { homeTodoHref } from '../lib/home.js';

/**
 * Screen 1 · Home. GET /v1/home returns kpis, todo[], pipeline[stage][].
 * Todo = union of open items from every source, sorted by due time (spec 6 · 1).
 */
export default async function home(app: FastifyInstance) {
  staffRoute(app, 'GET', '/home', 'home.read', {}, async ({ db, ctx }) => {
    const orgs = (await db.query(`select id, name, type, staff_count, stage, is_sample, next_recheck_on from organizations where archived_at is null order by name`)).rows;
    const short = (n: string) => n.replace(' (sample)', '').replace(/ (Water|Library|Fire|Cemetery|Port) District$/, '').replace(/ District$/, '');

    // Each source returns rows: { kind, title, org_id, due (timestamptz|null), href, tone }
    const todo = (await db.query(`
      select * from (
        select 'Incident' as kind, 'Incident open: ' || i.title as title, i.organization_id as org_id, i.opened_at as due, 'incidents' as screen, i.id as item_id, null::uuid as draft_id, 'bad' as tone
          from incidents i where i.status = 'open'
        union all
        select 'Service desk', 'Approve AI draft: ' || left(r.description, 48), r.organization_id, r.received_at + interval '4 hours', 'desk', r.id,
               (select d.id from drafts d where d.request_id = r.id order by d.created_at desc limit 1), 'warn'
          from requests r where r.status = 'needs_review'
        union all
        select 'Service desk', 'Escalated request ' || r.ref, r.organization_id, r.received_at, 'desk', r.id, null::uuid, 'bad'
          from requests r where r.status = 'escalated' and r.incident_id is null
        union all
        select 'Records', 'Records request ' || rr.ref || ': send 5-day response', rr.organization_id, rr.five_day_due::timestamptz, 'records', rr.id, null::uuid, 'warn'
          from records_requests rr where rr.status = 'open' and rr.step <= 2
        union all
        select 'Proposal', case when (select count(*) from proposal_checks c where c.proposal_id = p.id and not c.passed) > 0
            then 'Fix ' || (select count(*) from proposal_checks c where c.proposal_id = p.id and not c.passed) || ' checks, then sign proposal'
            else 'Sign proposal' end, p.organization_id, p.created_at + interval '2 days', 'proposal', p.id, null::uuid, 'info'
          from proposals p where p.status = 'draft'
        union all
        select 'Gap analysis', 'Review ' || count(*) || ' AI explanations', gi.organization_id, min(gi.created_at) + interval '2 days', 'gaps', null::uuid, null::uuid, 'info'
          from gap_items gi where gi.decision = 'pending' and not gi.blocked group by gi.organization_id
        union all
        select 'Plan', 'Client OK received: ' || ps.title, ps.organization_id, now(), 'plan', ps.id, null::uuid, 'ok'
          from plan_steps ps where ps.ok_state = 'approved' and ps.state = 'todo'
        union all
        select 'Operations', 'Overdue check: ' || j.name, j.organization_id, j.next_due_on::timestamptz, 'ops', j.id, null::uuid, 'bad'
          from recurring_jobs j where j.next_due_on < current_date
        union all
        select 'Backup', 'Run overdue restore test: ' || b.system, b.organization_id, now() - interval '1 day', 'backup', b.id, null::uuid, 'bad'
          from backup_targets b where b.status <> 'missing' and not exists (
            select 1 from restore_tests t where t.target_id = b.id and t.result = 'pass' and t.tested_at > now() - interval '90 days')
            and exists (select 1 from organizations o where o.id = b.organization_id and o.stage = 'supported')
        union all
        select 'Intake', 'Review submitted intake', s.organization_id, s.submitted_at + interval '2 days', 'intake', s.id, null::uuid, 'info'
          from intake_submissions s join organizations o on o.id = s.organization_id where o.stage = 'intake'
      ) t order by due nulls last limit 50`)).rows;

    const byId = new Map(orgs.map((o) => [o.id, o]));
    const todoOut = todo.map((t) => ({
      ...t,
      org: short(byId.get(t.org_id)?.name ?? ''),
      href: homeTodoHref(t.org_id, t.screen, t.item_id, t.draft_id),
    }));

    // Pipeline: a client appears in exactly one column
    const progress = (await db.query(`
      select o.id,
        (select count(*) from gaps g where g.organization_id = o.id and g.severity in ('critical','high') and g.status = 'open'
           and g.run_id = (select id from analysis_runs a where a.organization_id = o.id order by started_at desc limit 1)) as red,
        (select count(*) from gaps g where g.organization_id = o.id and g.severity in ('medium','low')
           and g.run_id = (select id from analysis_runs a where a.organization_id = o.id order by started_at desc limit 1)) as amber,
        (select coverage from analysis_runs a where a.organization_id = o.id order by started_at desc limit 1) as coverage,
        (select count(*) from plan_steps ps where ps.organization_id = o.id) as steps,
        (select count(*) from plan_steps ps where ps.organization_id = o.id and ps.state = 'done') as steps_done,
        (select count(*) filter (where value is not null) from intake_answers ia where ia.organization_id = o.id) as answered
      from organizations o`)).rows;
    const pr = new Map(progress.map((p) => [p.id, p]));
    const pipeline = STAGE_BAR.map((s) => {
      const cards = orgs
        .filter((o) => (o.stage === 'invited' ? 'intake' : o.stage) === s.key)
        .map((o) => {
          const p = pr.get(o.id) ?? {};
          const next =
            o.stage === 'invited' ? (Number(p.answered) > 0 ? `In progress: ${p.answered} of 47 answered` : 'Invite sent')
            : o.stage === 'plan' ? `Plan: ${p.steps_done} of ${p.steps} steps done`
            : o.stage === 'supported' ? (o.next_recheck_on ? `Re-check ${new Date(o.next_recheck_on).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` : 'Supported')
            : o.stage === 'analysis' ? 'Review AI items'
            : o.stage === 'proposal' ? 'Checks, then sign'
            : s.gate;
          return { id: o.id, org: o.name, meta: `${o.type} · ${o.staff_count ?? '?'} staff${o.is_sample ? '' : ' · live client'}`, coverage: p.coverage ? Number(p.coverage) : null, red: Number(p.red ?? 0), amber: Number(p.amber ?? 0), next, href: `/clients/${o.id}/${landingScreen(o.stage)}` };
        });
      return { key: s.key, name: s.label, gate: s.gate, cards };
    });

    const k = (await db.query(`
      select
        (select count(*) from requests where status not in ('closed')) as open_requests,
        (select count(*) from requests where status = 'escalated') as escalated,
        (select count(*) from records_requests where status = 'open') as records_open,
        (select count(*) from backup_targets b where b.status <> 'missing' and not exists (select 1 from restore_tests t where t.target_id = b.id and t.result = 'pass' and t.tested_at > now() - interval '90 days')
           and exists (select 1 from organizations o where o.id = b.organization_id and o.stage = 'supported')) as restores_overdue`)).rows[0];
    const recordsRows = (await db.query(
      `select status, step, received_on::text as received_on
       from records_requests`,
    )).rows.map((record) => ({
      status: record.status,
      step: Number(record.step),
      due: addBusinessDays(record.received_on, 5, config.recordsHolidayCalendar),
    }));
    const today = todayPacific();
    const records = recordsDeadlineSummary(recordsRows, today);
    const recordsNextNote = records.nextDue
      ? records.overdue
        ? `Overdue · ${formatRecordsDeadlineDate(records.nextDue)}`
        : `Next due ${formatRecordsDeadlineDate(records.nextDue)}`
      : 'No outstanding deadlines';
    const supported = orgs.filter((o) => o.stage === 'supported').length;
    const me = (await db.query(`select name, role from staff_users where id = $1`, [ctx.userId])).rows[0];

    return {
      me,
      kpis: [
        { key: 'clients', label: 'Clients', value: orgs.length, note: `${supported} supported · ${orgs.length - supported} in progress`, href: '/home#pipeline' },
        { key: 'todo', label: 'Need you today', value: todoOut.length, note: `${todoOut.filter((t) => t.due && new Date(t.due) < new Date(Date.now() + 86400000)).length} due in 24 hours`, href: '/home#todo', tone: 'accent' },
        { key: 'requests', label: 'Open requests', value: Number(k.open_requests), note: `${k.escalated} escalated`, href: '/desk', tone: Number(k.escalated) ? 'bad' : undefined },
        { key: 'records', label: 'Records clocks running', value: Number(k.records_open), note: recordsNextNote, href: '/desk?filter=records', tone: records.overdue ? 'bad' : 'warn' },
        { key: 'restores', label: 'Restore tests overdue', value: Number(k.restores_overdue), note: Number(k.restores_overdue) ? 'Run from Backup' : 'All tested', href: '/home#todo', tone: Number(k.restores_overdue) ? 'warn' : undefined },
      ],
      todo: todoOut,
      pipeline,
    };
  });
}
