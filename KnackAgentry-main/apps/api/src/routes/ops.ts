import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { staffRoute, IdParams, Uuid } from '../lib/route.js';
import { audit, emit } from '../lib/audit.js';
import { notFound, conflict, badRequest } from '../lib/errors.js';
import type { Db } from '../db.js';

/**
 * Screen 12 · Operations. Joiners and leavers, devices, recurring checks, licenses, policy sign-offs.
 * A leaver cannot complete while a records hold covers that person (spec 6 · 12).
 */

export const DEFAULT_ITEMS: Record<'joiner' | 'leaver', string[]> = {
  joiner: [
    'Create account and license',
    'MFA at first sign-in',
    'Issue device and enroll in Intune',
    'Add to the right groups and sites only',
    'Send IT rules for signature',
  ],
  leaver: [
    'Check records holds',
    'Convert mailbox to shared; keep per retention schedule',
    'Block sign-in and reset MFA',
    'Collect device; wipe only after hold check',
    'Remove license at month end',
  ],
};

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Next due date from a cadence label (daily, weekly, monthly, quarterly, yearly). */
export function nextDue(cadence: string, from: Date) {
  const d = new Date(from);
  const c = cadence.toLowerCase();
  if (c.startsWith('daily')) d.setDate(d.getDate() + 1);
  else if (c.startsWith('weekly')) d.setDate(d.getDate() + 7);
  else if (c.startsWith('monthly')) d.setMonth(d.getMonth() + 1);
  else if (c.startsWith('quarterly')) d.setMonth(d.getMonth() + 3);
  else if (c.startsWith('yearly') || c.startsWith('annual')) d.setFullYear(d.getFullYear() + 1);
  else d.setMonth(d.getMonth() + 1);
  return d;
}

/** Active holds whose people list names this person (case-insensitive). */
async function holdsFor(db: Db, orgId: string, person: string) {
  return (await db.query(
    `select h.id, h.scope, rr.ref as records_ref from holds h left join records_requests rr on rr.id = h.records_request_id
     where h.organization_id = $1 and h.active and exists (select 1 from unnest(h.people) p where lower(trim(p)) = lower(trim($2)))`,
    [orgId, person],
  )).rows;
}

export default async function ops(app: FastifyInstance) {
  staffRoute(app, 'GET', '/clients/:id/ops', 'client.read', { params: IdParams }, async ({ db, params }) => {
    const id = params.id;
    const org = (await db.query(`select id, name, staff_count from organizations where id = $1`, [id])).rows[0];
    if (!org) throw notFound('Client');

    const lifecycle = (await db.query(
      `select * from lifecycle_events where organization_id = $1 order by (state = 'open') desc, started_at desc limit 20`, [id],
    )).rows;
    const people = [];
    for (const e of lifecycle) {
      const holds = e.kind === 'leaver' && e.state === 'open' ? await holdsFor(db, id, e.person) : [];
      people.push({ id: e.id, kind: e.kind, person: e.person, state: e.state, items: e.items, started_at: e.started_at, completed_at: e.completed_at, holds });
    }

    const devices = (await db.query(
      `select id, name, owner, os, compliant, exception, detail, synced_at from assets
       where organization_id = $1 and kind = 'device'
       order by (exception is not null or compliant is false or synced_at is null or synced_at < now() - interval '30 days') desc, name`, [id],
    )).rows.map((d) => ({
      ...d,
      stale: !d.synced_at || new Date(d.synced_at).getTime() < Date.now() - 30 * 86400_000,
      encrypted: d.detail?.encrypted ?? null,
      patch_age_days: d.detail?.patch_age_days ?? null,
    }));

    const recurring = (await db.query(
      `select id, name, cadence, last_run_on::text, next_due_on::text,
              case when next_due_on < current_date then 'overdue' when next_due_on <= current_date + 7 then 'due' else 'ok' end as status
       from recurring_jobs where organization_id = $1 order by next_due_on`, [id],
    )).rows;

    // Savings are priced only from price_table (with its checked_on date), never typed in
    const licenses = (await db.query(
      `select l.id, l.sku, l.name, l.assigned, l.total, l.saving_note, p.price, p.unit, p.checked_on
       from licenses l left join price_table p on p.sku = l.sku where l.organization_id = $1 order by l.total desc, l.name`, [id],
    )).rows.map((l) => {
      const unused = Math.max(0, l.total - l.assigned);
      const perUser = l.unit === 'user / month' && l.price != null;
      return {
        id: l.id, sku: l.sku, name: l.name, assigned: l.assigned, total: l.total, unused,
        monthly_saving: perUser && unused ? Number(l.price) * unused : null,
        price_checked_on: l.checked_on, saving_note: l.saving_note,
      };
    });

    const policies = (await db.query(
      `select policy, count(*)::int as total, count(signed_at)::int as signed from policy_acks where organization_id = $1 group by policy order by policy`, [id],
    )).rows;

    const devTotal = devices.length;
    const devCurrent = devices.filter((d) => !d.stale && d.compliant !== false).length;
    const licTotal = licenses.filter((l) => !/backup/i.test(l.name)).reduce((s, l) => s + l.total, 0);
    const licUsed = licenses.filter((l) => !/backup/i.test(l.name)).reduce((s, l) => s + l.assigned, 0);
    const acks = policies.reduce((s, p) => ({ t: s.t + p.total, n: s.n + p.signed }), { t: 0, n: 0 });
    const overdue = recurring.filter((r) => r.status === 'overdue').length;
    const openLc = people.filter((p) => p.state === 'open');

    const tiles = [
      { key: 'staff', label: 'Staff', value: org.staff_count != null ? String(org.staff_count) : null, note: 'from intake' },
      { key: 'devices', label: 'Devices current', value: devTotal ? `${Math.round((devCurrent / devTotal) * 100)}%` : null, note: devTotal ? `${devCurrent} of ${devTotal} compliant and checked in` : 'No devices synced yet', tone: devTotal ? (devCurrent === devTotal ? 'ok' : 'warn') : undefined },
      { key: 'licenses', label: 'Licenses in use', value: licTotal ? `${licUsed}/${licTotal}` : null, note: licTotal ? `${licTotal - licUsed} unused` : 'No licenses synced yet', tone: licTotal && licTotal > licUsed ? 'warn' : licTotal ? 'ok' : undefined },
      { key: 'policies', label: 'Policy sign-offs', value: acks.t ? `${Math.round((acks.n / acks.t) * 100)}%` : null, note: acks.t ? `${acks.n} of ${acks.t} signed` : 'No policies sent yet', tone: acks.t ? (acks.n === acks.t ? 'ok' : 'warn') : undefined },
      { key: 'recurring', label: 'Recurring checks', value: recurring.length ? (overdue ? `${overdue} overdue` : 'On time') : null, note: recurring.length ? `${recurring.length} scheduled` : 'None scheduled yet', tone: recurring.length ? (overdue ? 'bad' : 'ok') : undefined },
      { key: 'lifecycle', label: 'Joiners and leavers', value: String(openLc.length), note: openLc.length ? `${openLc.filter((p) => p.kind === 'leaver').length} leaver${openLc.filter((p) => p.kind === 'leaver').length === 1 ? '' : 's'} open` : 'None open' },
    ];

    return { org: { id: org.id, name: org.name }, tiles, people, devices, recurring, licenses, policies };
  });

  staffRoute(app, 'POST', '/clients/:id/lifecycle', 'ops.write', {
    params: IdParams,
    body: z.object({ kind: z.enum(['joiner', 'leaver']), person: z.string().trim().min(2, 'Enter the person’s name or role').max(160) }),
  }, async ({ db, ctx, params, body, reply }) => {
    const org = (await db.query(`select id from organizations where id = $1`, [params.id])).rows[0];
    if (!org) throw notFound('Client');
    const items = DEFAULT_ITEMS[body.kind].map((label) => ({ label, done: false }));
    const e = (await db.query(
      `insert into lifecycle_events (organization_id, kind, person, items) values ($1,$2,$3,$4) returning *`,
      [params.id, body.kind, body.person, JSON.stringify(items)],
    )).rows[0];
    await audit(db, ctx, params.id, `lifecycle.start`, 'lifecycle_event', e.id, null, { kind: body.kind, person: body.person });
    await emit(db, params.id, 'lifecycle.started', { id: e.id, kind: body.kind });
    reply.code(201);
    return { ...e, holds: body.kind === 'leaver' ? await holdsFor(db, params.id, body.person) : [] };
  });

  staffRoute(app, 'PATCH', '/lifecycle/:id/items/:n', 'ops.write', {
    params: z.object({ id: Uuid, n: z.coerce.number().int().min(0).max(50) }),
    body: z.object({ done: z.boolean() }),
  }, async ({ db, ctx, params, body }) => {
    const e = (await db.query(`select * from lifecycle_events where id = $1 for update`, [params.id])).rows[0];
    if (!e) throw notFound('Checklist');
    const items = e.items as { label: string; done: boolean }[];
    if (params.n >= items.length) throw badRequest('no_such_item', 'That checklist item does not exist');
    const next = items.map((it, i) => (i === params.n ? { ...it, done: body.done } : it));
    const complete = next.every((it) => it.done);
    if (complete && e.kind === 'leaver') {
      const holds = await holdsFor(db, e.organization_id, e.person);
      if (holds.length) {
        throw conflict('hold_active', `A records hold covers ${e.person}${holds[0].records_ref ? ` (${holds[0].records_ref})` : ''}. Release the hold on the Records screen before completing this leaver.`);
      }
    }
    const updated = (await db.query(
      `update lifecycle_events set items = $2, state = $3, completed_at = case when $3 = 'done' then coalesce(completed_at, now()) else null end where id = $1 returning *`,
      [e.id, JSON.stringify(next), complete ? 'done' : 'open'],
    )).rows[0];
    await audit(db, ctx, e.organization_id, 'lifecycle.item', 'lifecycle_event', e.id, { n: params.n, done: items[params.n].done }, { n: params.n, done: body.done, state: updated.state });
    return updated;
  });

  staffRoute(app, 'PATCH', '/recurring-jobs/:id', 'ops.write', {
    params: IdParams,
    body: z.object({ ran_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-11-26').optional() }),
  }, async ({ db, ctx, params, body }) => {
    const j = (await db.query(`select * from recurring_jobs where id = $1 for update`, [params.id])).rows[0];
    if (!j) throw notFound('Recurring check');
    const ran = body.ran_on ? new Date(`${body.ran_on}T12:00:00`) : new Date();
    if (ran.getTime() > Date.now() + 86400_000) throw badRequest('future_date', 'The run date cannot be in the future');
    const due = iso(nextDue(j.cadence, ran));
    const updated = (await db.query(
      `update recurring_jobs set last_run_on = $2, next_due_on = $3, status = case when $3::date < current_date then 'overdue' else 'ok' end where id = $1
       returning id, name, cadence, last_run_on::text, next_due_on::text, status`,
      [j.id, iso(ran), due],
    )).rows[0];
    await audit(db, ctx, j.organization_id, 'recurring.run', 'recurring_job', j.id, { last_run_on: j.last_run_on, next_due_on: j.next_due_on }, { last_run_on: updated.last_run_on, next_due_on: updated.next_due_on });
    return updated;
  });
}
