import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { staffRoute, IdParams, Uuid } from '../lib/route.js';
import { audit } from '../lib/audit.js';
import { notFound, conflict, badRequest } from '../lib/errors.js';
import { addDays, isIsoDate } from '../lib/business-days.js';
import type { Ctx, Db } from '../db.js';

type Step = { key: string; title: string; detail: string };

/** Playbooks: ordered steps. A step is done when an incident_event with that step key exists. */
export const PLAYBOOKS: Record<string, { name: string; steps: Step[] }> = {
  stolen_password: {
    name: 'Stolen password',
    steps: [
      { key: 'reported', title: 'Reported and logged', detail: 'Who reported it, when and how. Service desk skips the AI draft for security words.' },
      { key: 'reset', title: 'Reset password; end sessions', detail: 'Re-register the MFA method with the person present.' },
      { key: 'signins', title: 'Review the sign-in log', detail: 'Look for sign-ins from unexpected places in the last 30 days.' },
      { key: 'mailbox', title: 'Check mailbox rules and sent mail', detail: 'Remove forwarding rules to outside addresses and record what was sent.' },
      { key: 'block', title: 'Block the sender for everyone', detail: 'Add sender and link to block lists; search other mailboxes.' },
      { key: 'breach_decision', title: 'Decide on breach notice', detail: 'Use the breach notice check with counsel.' },
      { key: 'tell_staff', title: 'Tell staff', detail: 'Short note with a picture of the fake page.' },
      { key: 'close', title: 'Close and learn', detail: 'Cause, fix, training follow-up. Feeds the posture score and quarterly report.' },
    ],
  },
  lost_device: {
    name: 'Lost or stolen device',
    steps: [
      { key: 'reported', title: 'Reported and logged', detail: 'Device, owner, where and when it was last seen.' },
      { key: 'wipe', title: 'Lock or wipe the device', detail: 'Remote lock first; wipe once the owner agrees it is gone.' },
      { key: 'reset', title: 'Reset passwords; end sessions', detail: 'For the owner and any shared accounts used on the device.' },
      { key: 'encryption', title: 'Confirm encryption status', detail: 'Encrypted devices usually change the breach analysis; record the proof.' },
      { key: 'breach_decision', title: 'Decide on breach notice', detail: 'Use the breach notice check with counsel.' },
      { key: 'close', title: 'Close and learn', detail: 'Replace the device, update the asset list, note the cause.' },
    ],
  },
  ransomware: {
    name: 'Ransomware',
    steps: [
      { key: 'reported', title: 'Reported and logged', detail: 'What was seen, on which device, when.' },
      { key: 'isolate', title: 'Isolate affected devices', detail: 'Unplug from the network; do not turn off.' },
      { key: 'insurer', title: 'Call the cyber insurer', detail: 'Before paying anyone or wiping anything.' },
      { key: 'scope', title: 'Find what was affected', detail: 'Accounts, files, backups.' },
      { key: 'restore', title: 'Restore from backup', detail: 'Restore to a clean location; check records holds first.' },
      { key: 'breach_decision', title: 'Decide on breach notice', detail: 'Use the breach notice check with counsel.' },
      { key: 'close', title: 'Close and learn', detail: 'Cause, fix, follow-up.' },
    ],
  },
  general: {
    name: 'General security incident',
    steps: [
      { key: 'reported', title: 'Reported and logged', detail: 'Who, what, when.' },
      { key: 'contain', title: 'Contain', detail: 'Stop it spreading: accounts, devices, sharing links.' },
      { key: 'investigate', title: 'Investigate', detail: 'Logs, scope, what data was involved.' },
      { key: 'breach_decision', title: 'Decide on breach notice', detail: 'Use the breach notice check with counsel.' },
      { key: 'close', title: 'Close and learn', detail: 'Cause, fix, follow-up.' },
    ],
  },
};

export function resolvePlaybook(key: string) {
  if (PLAYBOOKS[key]) return { key, ...PLAYBOOKS[key] };
  const k = key.toLowerCase();
  const pick = /pass|phish|account|credential|mail/.test(k) ? 'stolen_password' : /device|laptop|phone|lost|stolen/.test(k) ? 'lost_device' : /ransom|malware|encrypt/.test(k) ? 'ransomware' : 'general';
  return { key: pick, ...PLAYBOOKS[pick] };
}

export function incidentDiscoveryDate(at = new Date()): string {
  return at.toISOString().slice(0, 10);
}

/** Default "who to tell" list. Outside parties need the client lead's approval before anyone tells them. */
const DEFAULT_CONTACTS: { party: string; outside: boolean }[] = [
  { party: 'Client lead', outside: false },
  { party: 'KnackHook on-call', outside: false },
  { party: 'Cyber insurer', outside: true },
  { party: 'Legal counsel', outside: true },
  { party: 'State Auditor loss report', outside: true },
  { party: 'CISA report (voluntary)', outside: true },
];
const CONTACT_WHEN: Record<string, string> = {
  'Client lead': 'Within 1 hour', 'General manager': 'Within 1 hour', 'KnackHook on-call': 'Immediately', 'Cyber insurer': 'Per policy terms',
  'Legal counsel': 'If personal data may be involved', 'State Auditor loss report': 'If public funds or assets are lost', 'CISA report (voluntary)': 'Voluntary',
  'Attorney General': 'If notice goes to more than 500 WA residents', 'Affected residents': 'If counsel decides notice is needed',
};

async function staffName(db: Db, ctx: Ctx) {
  return (await db.query(`select name from staff_users where id = $1`, [ctx.userId])).rows[0]?.name ?? ctx.actor;
}

/**
 * Breach notice check (RCW 42.56.590). Shows the inputs and the computed deadlines only.
 * Counsel decides whether notice is required; this never states a legal conclusion.
 */
export function breachCheck(b: { residents_affected?: number | null; data_types?: string[]; discovered_on?: string | null }) {
  const residents = typeof b.residents_affected === 'number' ? b.residents_affected : null;
  const types = b.data_types ?? [];
  const deadline = b.discovered_on ? addDays(b.discovered_on, 30) : null;
  return {
    rule: 'RCW 42.56.590',
    decided_by: 'counsel',
    inputs: [
      { key: 'discovered_on', label: 'Discovered on', value: b.discovered_on ?? null, display: b.discovered_on ?? 'Not recorded' },
      { key: 'data_types', label: 'Personal information types involved', value: types, display: types.length ? types.join(', ') : 'Not yet known' },
      { key: 'residents_affected', label: 'Washington residents affected', value: residents, display: residents == null ? 'Not yet known' : String(residents) },
    ],
    deadlines: [
      { key: 'residents', label: 'Notice to affected residents, if notice is needed', due: deadline, note: deadline ? '30 calendar days after discovery' : 'Record the discovery date to compute' },
      {
        key: 'attorney_general', label: 'Notice to the Attorney General, if notice goes to more than 500 Washington residents',
        due: residents != null && residents > 500 ? deadline : null,
        note: residents == null ? 'Depends on the resident count' : residents > 500 ? 'Resident count entered is more than 500' : 'Resident count entered is 500 or fewer',
      },
    ],
    note: 'Counsel decides whether notice is required. These are the inputs and the deadlines that would apply.',
  };
}

const INC_COLS = `i.id, i.organization_id, i.ref, i.title, i.severity, i.playbook, i.status, i.client_lead, i.breach, i.opened_at, i.closed_at`;

async function detail(db: Db, id: string) {
  const i = (await db.query(`select ${INC_COLS}, (select string_agg(r.ref, ', ') from requests r where r.incident_id = i.id) as from_requests from incidents i where i.id = $1`, [id])).rows[0];
  if (!i) return null;
  const events = (await db.query(`select id, step, note, actor, at from incident_events where incident_id = $1 order by at, id`, [id])).rows;
  const contacts = (await db.query(`select id, party, outside, status, approved_by, updated_at from incident_contacts where incident_id = $1 order by outside, party`, [id])).rows;
  const pb = resolvePlaybook(i.playbook);
  let currentSet = false;
  const steps = pb.steps.map((s, n) => {
    const ev = events.find((e) => e.step === s.key);
    let state: 'done' | 'current' | 'todo' = ev ? 'done' : 'todo';
    if (!ev && !currentSet && i.status !== 'closed') { state = 'current'; currentSet = true; }
    return { n: n + 1, ...s, state, at: ev?.at ?? null, actor: ev?.actor ?? null, note: ev?.note ?? null };
  });
  const stepTitle = new Map(pb.steps.map((s) => [s.key, s.title]));
  return {
    incident: i,
    playbook: { key: pb.key, name: pb.name },
    steps,
    done: steps.filter((s) => s.state === 'done').length,
    log: events.slice().reverse().map((e) => ({ ...e, title: stepTitle.get(e.step) ?? e.step })),
    breach: breachCheck(i.breach ?? {}),
    contacts: contacts.map((c) => ({ ...c, when: CONTACT_WHEN[c.party] ?? (c.outside ? 'After client lead approval' : '') })),
  };
}

/** Screen 15 · Incidents. Playbook with a time-stamped log, breach notice check, who to tell. */
export default async function incidents(app: FastifyInstance) {
  staffRoute(app, 'GET', '/clients/:id/incidents', 'client.read', {
    params: IdParams,
    querystring: z.object({ selected: Uuid.optional() }),
  }, async ({ db, params, query }) => {
    const org = (await db.query(`select id, name from organizations where id = $1`, [params.id])).rows[0];
    if (!org) throw notFound('Client');
    const items = (await db.query(
      `select i.id, i.ref, i.title, i.severity, i.status, i.playbook, i.opened_at, i.closed_at from incidents i where i.organization_id = $1
       order by (i.status <> 'closed') desc, i.opened_at desc`,
      [params.id],
    )).rows;
    const sel = query.selected ? items.find((x) => x.id === query.selected) : items[0];
    if (query.selected && !sel) throw notFound('Incident');
    const lead = (await db.query(`select name, title from contacts where organization_id = $1 and archived_at is null order by can_approve desc, created_at limit 1`, [params.id])).rows[0];
    return {
      org, items, client_lead_default: lead ? `${lead.name}${lead.title ? `, ${lead.title}` : ''}` : null,
      playbooks: Object.entries(PLAYBOOKS).map(([key, p]) => ({ key, name: p.name })),
      selected: sel ? await detail(db, sel.id) : null,
    };
  });

  staffRoute(app, 'POST', '/clients/:id/incidents', 'incident.write', {
    params: IdParams,
    body: z.object({
      title: z.string().trim().min(3).max(200),
      severity: z.enum(['critical', 'high', 'medium', 'low']),
      playbook: z.enum(Object.keys(PLAYBOOKS) as [string, ...string[]]),
      client_lead: z.string().trim().min(2).max(200).optional(),
      note: z.string().trim().max(1000).optional(),
    }),
  }, async ({ db, ctx, params, body, reply }) => {
    const org = (await db.query(`select id from organizations where id = $1`, [params.id])).rows[0];
    if (!org) throw notFound('Client');
    const lead = body.client_lead ?? (await db.query(`select name from contacts where organization_id = $1 and archived_at is null order by can_approve desc, created_at limit 1`, [params.id])).rows[0]?.name ?? null;
    const reportedAt = new Date();
    const breach = JSON.stringify({ discovered_on: incidentDiscoveryDate(reportedAt) });
    const i = (await db.query(
      `insert into incidents (organization_id, ref, title, severity, playbook, client_lead, breach, opened_at)
       values ($1, next_ref($1,'INC'), $2, $3, $4, $5, $6::jsonb, $7) returning id, ref`,
      [params.id, body.title, body.severity, body.playbook, lead, breach, reportedAt],
    )).rows[0];
    const by = await staffName(db, ctx);
    await db.query(`insert into incident_events (organization_id, incident_id, step, note, actor) values ($1,$2,'reported',$3,$4)`, [params.id, i.id, body.note ?? 'Incident opened', by]);
    for (const c of DEFAULT_CONTACTS) {
      await db.query(`insert into incident_contacts (organization_id, incident_id, party, outside) values ($1,$2,$3,$4)`, [params.id, i.id, c.party, c.outside]);
    }
    await audit(db, ctx, params.id, 'incident.open', 'incident', i.id, null, { ref: i.ref, title: body.title, severity: body.severity, playbook: body.playbook });
    reply.code(201);
    return detail(db, i.id);
  });

  /** Every step writes an event with the actor (staff name) and time. */
  staffRoute(app, 'POST', '/incidents/:id/events', 'incident.write', {
    params: IdParams,
    body: z.object({ step: z.string().trim().min(2).max(60), note: z.string().trim().max(2000).optional() }),
  }, async ({ db, ctx, params, body, reply }) => {
    const i = (await db.query(`select id, organization_id, status, playbook from incidents where id = $1`, [params.id])).rows[0];
    if (!i) throw notFound('Incident');
    if (i.status === 'closed') throw conflict('incident_closed', 'This incident is closed');
    const pb = resolvePlaybook(i.playbook);
    if (body.step !== 'note' && !pb.steps.some((s) => s.key === body.step)) throw badRequest('unknown_step', `Step "${body.step}" is not in the ${pb.name} playbook`);
    const by = await staffName(db, ctx);
    const e = (await db.query(
      `insert into incident_events (organization_id, incident_id, step, note, actor) values ($1,$2,$3,$4,$5) returning *`,
      [i.organization_id, i.id, body.step, body.note ?? null, by],
    )).rows[0];
    await audit(db, ctx, i.organization_id, 'incident.event', 'incident_event', e.id, null, { incident: i.id, step: body.step });
    reply.code(201);
    return e;
  });

  /** Who to tell. Outside parties cannot be marked notified until the client lead has approved. */
  staffRoute(app, 'PATCH', '/incident-contacts/:id', 'incident.write', {
    params: IdParams,
    body: z.object({ status: z.enum(['pending', 'approved', 'notified', 'not_needed']), approved_by: z.string().trim().min(2).max(200).optional() }),
  }, async ({ db, ctx, params, body }) => {
    const c = (await db.query(`select c.*, i.client_lead, i.status as incident_status from incident_contacts c join incidents i on i.id = c.incident_id where c.id = $1`, [params.id])).rows[0];
    if (!c) throw notFound('Contact');
    let approvedBy: string | null = c.approved_by;
    if (body.status === 'approved') {
      approvedBy = body.approved_by ?? c.client_lead;
      if (!approvedBy) throw badRequest('approver_required', 'Record who approved (the client lead)');
    }
    if (body.status === 'notified' && c.outside && !approvedBy) {
      throw conflict('approval_required', `Outside parties need the client lead's approval first. Record ${c.client_lead ?? 'the client lead'}'s approval, then mark notified.`);
    }
    const out = (await db.query(
      `update incident_contacts set status = $2, approved_by = $3, updated_at = now() where id = $1 returning *`,
      [c.id, body.status, approvedBy],
    )).rows[0];
    const by = await staffName(db, ctx);
    const note = body.status === 'approved' ? `${c.party}: approved by ${approvedBy}` : `${c.party}: ${body.status.replace('_', ' ')}`;
    await db.query(`insert into incident_events (organization_id, incident_id, step, note, actor) values ($1,$2,'contact',$3,$4)`, [c.organization_id, c.incident_id, note, by]);
    await audit(db, ctx, c.organization_id, 'incident.contact', 'incident_contact', c.id, { status: c.status, approved_by: c.approved_by }, { status: out.status, approved_by: out.approved_by });
    return out;
  });

  /** Breach inputs (stored in incidents.breach) and status (contained / closed). */
  staffRoute(app, 'PATCH', '/incidents/:id', 'incident.write', {
    params: IdParams,
    body: z.object({
      residents_affected: z.number().int().min(0).nullable().optional(),
      data_types: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
      discovered_on: z.string().refine(isIsoDate, 'Expected a valid YYYY-MM-DD date').nullable().optional(),
      status: z.enum(['open', 'contained', 'closed']).optional(),
      client_lead: z.string().trim().min(2).max(200).optional(),
    }),
  }, async ({ db, ctx, params, body }) => {
    const i = (await db.query(`select * from incidents where id = $1`, [params.id])).rows[0];
    if (!i) throw notFound('Incident');
    if (i.status === 'closed') throw conflict('incident_closed', 'This incident is closed');
    const breach = { ...(i.breach ?? {}) };
    for (const k of ['residents_affected', 'data_types', 'discovered_on'] as const) if (body[k] !== undefined) breach[k] = body[k];
    const status = body.status ?? i.status;
    const out = (await db.query(
      `update incidents set breach = $2, status = $3, client_lead = coalesce($4, client_lead), closed_at = case when $3 = 'closed' then now() else closed_at end where id = $1 returning *`,
      [i.id, JSON.stringify(breach), status, body.client_lead ?? null],
    )).rows[0];
    const by = await staffName(db, ctx);
    const changes: string[] = [];
    if (body.status && body.status !== i.status) changes.push(`Status: ${body.status}`);
    if (body.residents_affected !== undefined || body.data_types !== undefined || body.discovered_on !== undefined) changes.push('Breach check inputs updated');
    if (changes.length) {
      await db.query(`insert into incident_events (organization_id, incident_id, step, note, actor) values ($1,$2,$3,$4,$5)`,
        [i.organization_id, i.id, body.status === 'closed' ? 'close' : 'note', changes.join('. '), by]);
    }
    await audit(db, ctx, i.organization_id, 'incident.update', 'incident', i.id, { status: i.status, breach: i.breach }, { status: out.status, breach: out.breach });
    return detail(db, i.id);
  });
}
