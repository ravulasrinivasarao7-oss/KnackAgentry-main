import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import type { Db } from '../db.js';
import { staffRoute, portalRoute, IdParams } from '../lib/route.js';
import { audit, emit, queueMail } from '../lib/audit.js';
import { logLinkEvent } from '../lib/links.js';
import { notFound, conflict, badRequest } from '../lib/errors.js';
import { rejectBannedWords, AiBlocked } from '../lib/ai.js';
import { addBusinessDays, todayPacific } from '../lib/business-days.js';
import { draftReply, redactForDesk, routeRequest, sortRequest, type Category } from '../lib/ai-desk.js';

/**
 * Screens 10 and 11 · Service desk and the client request form.
 * Nothing reaches the client before a technician approves it; anything that looks like an attack
 * skips the AI and opens an incident (spec 6 · 10-11).
 */

const FILTERS = ['all', 'escalated', 'needs_review', 'records', 'waiting'] as const;

/** One lane per open request, so the filter counts add up. */
const LANE = `case when r.status = 'escalated' then 'escalated'
                  when r.kind = 'records' then 'records'
                  when r.status = 'waiting' then 'waiting'
                  else 'needs_review' end`;

const short = (n: string) => n.replace(' (sample)', '').replace(/ (Water|Library|Fire|Cemetery|Port) District$/, '').replace(/ District$/, '').replace(/ Council$/, '');

/** Reply targets come from code, by urgency (spec 6 · 11). */
const REPLY_HOURS: Record<string, number> = { urgent: 1, high: 2, normal: 8, low: 16 };
export function expectedReply(urgency: string, escalated: boolean) {
  if (escalated) return 'A technician will call you within 1 hour.';
  if (urgency === 'urgent') return 'Because you can’t work at all, we aim to reply within 1 business hour.';
  if (urgency === 'high') return 'Because you said a deadline is at risk, we aim to reply within 2 business hours.';
  return 'We aim to reply by the end of the next business day.';
}

async function hoursUsedThisMonth(db: Db, orgId: string) {
  const r = (await db.query(
    `select coalesce(sum(minutes),0)::int as minutes from time_entries where organization_id = $1 and at >= date_trunc('month', now())`, [orgId],
  )).rows[0];
  return Number(r.minutes);
}

export default async function desk(app: FastifyInstance) {
  // ───────────── Screen 10 · Queue ─────────────
  staffRoute(app, 'GET', '/desk', 'desk.work', {
    querystring: z.object({
      filter: z.enum(FILTERS).default('all'),
      cursor: z.string().uuid().optional(),
      limit: z.coerce.number().int().min(1).max(200).default(50),
    }),
  }, async ({ db, query }) => {
    const { rows } = await db.query(
      `select r.id, r.ref, r.organization_id, o.name as org_name, r.description, r.category, r.kind, r.status, r.urgency, r.received_at,
              r.incident_id, i.ref as incident_ref, r.records_request_id, rr.ref as records_ref, rr.five_day_due, rr.received_on as records_received,
              ${LANE} as lane
       from requests r
       join organizations o on o.id = r.organization_id
       left join incidents i on i.id = r.incident_id
       left join records_requests rr on rr.id = r.records_request_id
       where r.status <> 'closed' and ($1 = 'all' or ${LANE} = $1) and ($2::uuid is null or r.id < $2)
       order by case ${LANE} when 'escalated' then 0 when 'needs_review' then 1 when 'records' then 2 else 3 end, r.id desc
       limit $3`,
      [query.filter, query.cursor ?? null, query.limit + 1],
    );
    const more = rows.length > query.limit;
    const items = rows.slice(0, query.limit).map((r) => ({
      id: r.id,
      ref: r.ref,
      org_id: r.organization_id,
      org: short(r.org_name),
      org_name: r.org_name,
      title: r.description.length > 80 ? `${r.description.slice(0, 77)}…` : r.description,
      category: r.kind === 'records' ? 'Records' : r.kind === 'security' ? 'Security' : r.category ?? 'General',
      status: r.status,
      lane: r.lane,
      urgency: r.urgency,
      received_at: r.received_at,
      incident_ref: r.incident_ref,
      records_ref: r.records_ref,
      five_day_due: r.five_day_due,
      reply_due: r.lane === 'needs_review' ? new Date(new Date(r.received_at).getTime() + (REPLY_HOURS[r.urgency] ?? 8) * 3600_000) : null,
      // Escalated rows open the incident; records rows open the records request
      href: r.lane === 'escalated' ? `/clients/${r.organization_id}/incidents` : r.lane === 'records' ? `/clients/${r.organization_id}/records` : null,
    }));
    const c = (await db.query(`select ${LANE} as lane, count(*)::int as n from requests r where r.status <> 'closed' group by 1`)).rows;
    const counts: Record<string, number> = { all: 0, escalated: 0, needs_review: 0, records: 0, waiting: 0 };
    for (const x of c) { counts[x.lane] = x.n; counts.all += x.n; }
    return { items, next_cursor: more ? items[items.length - 1].id : null, counts };
  });

  // ───────────── Screen 10 · Request detail ─────────────
  staffRoute(app, 'GET', '/requests/:id', 'desk.work', {
    params: IdParams,
    querystring: z.object({ draft_id: z.string().optional() }),
  }, async ({ db, params, query }) => {
    const r = (await db.query(
      `select r.*, o.name as org_name, o.monthly_hours, i.ref as incident_ref, i.title as incident_title, i.status as incident_status,
              rr.ref as records_ref, rr.five_day_due
       from requests r join organizations o on o.id = r.organization_id
       left join incidents i on i.id = r.incident_id left join records_requests rr on rr.id = r.records_request_id
       where r.id = $1`, [params.id],
    )).rows[0];
    if (!r) throw notFound('Request');
    if (query.draft_id !== undefined && !z.string().uuid().safeParse(query.draft_id).success) throw notFound('AI draft');
    const draft = query.draft_id !== undefined
      ? (await db.query(`select * from drafts where id = $1 and request_id = $2`, [query.draft_id, r.id])).rows[0]
      : (await db.query(`select * from drafts where request_id = $1 order by created_at desc limit 1`, [r.id])).rows[0];
    if (query.draft_id !== undefined && !draft) throw notFound('AI draft');
    const decisions = (await db.query(
      `select d.decision, d.final_reply, d.at, s.name as decided_by from request_decisions d left join staff_users s on s.id = d.decided_by where d.request_id = $1 order by d.at`, [r.id],
    )).rows;
    const spent = Number((await db.query(`select coalesce(sum(minutes),0)::int as m from time_entries where request_id = $1`, [r.id])).rows[0].m);
    const monthMinutes = await hoursUsedThisMonth(db, r.organization_id);
    const rejected = decisions.some((d) => d.decision === 'reject') && !decisions.some((d) => d.decision !== 'reject');
    const lane = r.status === 'escalated' ? 'escalated' : r.kind === 'records' ? 'records' : r.status === 'waiting' ? 'waiting' : r.status === 'closed' ? 'closed' : 'needs_review';
    return {
      request: {
        id: r.id, ref: r.ref, org_id: r.organization_id, org_name: r.org_name, requester_name: r.requester_name, requester_email: r.requester_email,
        description: r.description, urgency: r.urgency, category: r.category, kind: r.kind, status: r.status, lane, received_at: r.received_at,
        screenshot_key: r.screenshot_key,
        incident: r.incident_id ? { id: r.incident_id, ref: r.incident_ref, title: r.incident_title, status: r.incident_status, href: `/clients/${r.organization_id}/incidents` } : null,
        records: r.records_request_id ? { id: r.records_request_id, ref: r.records_ref, five_day_due: r.five_day_due, href: `/clients/${r.organization_id}/records` } : null,
      },
      // Escalations never carry an AI draft; the shown description is the redacted text the AI saw
      draft: r.status === 'escalated' || !draft ? null : {
        reply: draft.reply, steps: draft.steps, guardrails: draft.guardrails, quality: draft.quality == null ? null : Number(draft.quality),
        redaction_note: draft.redaction_note, prompt_version: draft.prompt_version, created_at: draft.created_at, blocked: draft.reply === '',
        rejected,
      },
      redacted_description: redactForDesk(r.description).text,
      models: { draft: 'claude-sonnet-5-5', sort: 'claude-haiku-5-5' },
      decisions,
      time: { request_minutes: spent, month_minutes: monthMinutes, monthly_hours: Number(r.monthly_hours) },
      reply_due: lane === 'needs_review' ? new Date(new Date(r.received_at).getTime() + (REPLY_HOURS[r.urgency] ?? 8) * 3600_000) : null,
    };
  });

  // ───────────── Screen 10 · Decision ─────────────
  staffRoute(app, 'POST', '/requests/:id/decision', 'desk.work', {
    params: IdParams,
    body: z.object({
      decision: z.enum(['approve', 'edit', 'reject']),
      reply: z.string().trim().min(10, 'Write a reply of at least 10 characters').max(5000).optional(),
      minutes: z.number().int().min(0).max(600).default(0),
      next_status: z.enum(['closed', 'waiting']).default('closed'),
    }),
  }, async ({ db, ctx, params, body }) => {
    const r = (await db.query(`select * from requests where id = $1 for update`, [params.id])).rows[0];
    if (!r) throw notFound('Request');
    if (r.status === 'escalated') throw conflict('escalated_no_draft', 'Escalated requests are handled as incidents and never get an AI draft.');
    if (r.kind === 'records') throw conflict('records_request', 'Records requests are handled on the Records screen.');
    if (r.status === 'closed') throw conflict('already_closed', 'This request is already closed.');
    const draft = (await db.query(`select * from drafts where request_id = $1 order by created_at desc limit 1`, [r.id])).rows[0];

    let finalReply: string | null = null;
    if (body.decision === 'approve') {
      if (!draft || !draft.reply) throw conflict('no_draft', 'There is no usable AI draft. Use Edit to write the reply.');
      finalReply = draft.reply;
    } else if (body.decision === 'edit') {
      if (!body.reply) throw badRequest('reply_required', 'Write the reply to send');
      try { rejectBannedWords(body.reply); } catch (e) { throw badRequest('banned_words', e instanceof AiBlocked ? e.reason : 'Reply contains a banned phrase'); }
      finalReply = body.reply;
    }

    await db.query(`insert into request_decisions (organization_id, request_id, decision, final_reply, decided_by) values ($1,$2,$3,$4,$5)`,
      [r.organization_id, r.id, body.decision, finalReply, ctx.userId ?? null]);
    if (body.minutes > 0) {
      await db.query(`insert into time_entries (organization_id, request_id, minutes, staff_user_id) values ($1,$2,$3,$4)`, [r.organization_id, r.id, body.minutes, ctx.userId ?? null]);
    }
    // Reject drops the AI draft; the request stays open for a written reply
    const status = body.decision === 'reject' ? 'needs_review' : body.next_status;
    await db.query(`update requests set status = $2 where id = $1`, [r.id, status]);
    if (finalReply) {
      // Approved: only now does anything reach the client
      if (r.requester_email) {
        await queueMail(db, r.organization_id, { to: r.requester_email, template: 'desk_reply', data: { ref: r.ref, name: r.requester_name, reply: finalReply } });
      }
    }
    await db.query(`update organizations set last_activity_at = now() where id = $1`, [r.organization_id]);
    await audit(db, ctx, r.organization_id, `request.${body.decision}`, 'request', r.id, { status: r.status }, { status, minutes: body.minutes, sent: !!finalReply });
    await emit(db, r.organization_id, 'request.decided', { request_id: r.id, decision: body.decision, status });
    return { id: r.id, status, sent: !!finalReply && !!r.requester_email, minutes_logged: body.minutes, month_minutes: await hoursUsedThisMonth(db, r.organization_id) };
  });

  // ───────────── Screen 11 · Client request form (no login, rate-limited) ─────────────
  portalRoute(app, 'POST', '/portal/request/:token', 'request', {
    params: z.object({ token: z.string() }),
    body: z.object({
      name: z.string().trim().min(1, 'Enter your name').max(120),
      email: z.string().trim().email('Enter a work email like name@example.org').max(200),
      description: z.string().trim().min(5, 'Tell us a little more').max(4000),
      urgency: z.enum(['normal', 'high', 'urgent']).default('normal'),
      screenshot_name: z.string().max(200).optional(),
    }),
  }, async ({ db, ctx, link, body, reply }) => {
    const orgId = link.organization_id;
    const route = routeRequest(body.description);
    const ref = (await db.query(`select next_ref($1,'SD') as ref`, [orgId])).rows[0].ref as string;
    // Upload storage is not wired locally: keep a key placeholder only
    const screenshotKey = body.screenshot_name ? `uploads/requests/${orgId}/${ref}/${body.screenshot_name.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100)}` : null;

    let out: { ref: string; escalated: boolean; kind: string };
    let requestId: string;
    if (route.kind === 'security') {
      // Rules decide: urgent security words open an incident and skip the AI entirely
      const incRef = (await db.query(`select next_ref($1,'INC') as ref`, [orgId])).rows[0].ref;
      const inc = (await db.query(
        `insert into incidents (organization_id, ref, title, severity, playbook, status, client_lead) values ($1,$2,$3,'high',$4,'open',$5) returning id`,
        [orgId, incRef, route.incident_title, route.playbook, body.name],
      )).rows[0];
      await db.query(`insert into incident_events (organization_id, incident_id, step, note, actor) values ($1,$2,$3,$4,$5)`,
        [orgId, inc.id, 'reported', `Reported through the request form (${ref}). Security words ("${route.matched}") skipped the AI draft.`, `${body.name} (request form)`]);
      requestId = (await db.query(
        `insert into requests (organization_id, ref, requester_name, requester_email, description, urgency, category, kind, status, incident_id, screenshot_key)
         values ($1,$2,$3,$4,$5,'urgent','Security','security','escalated',$6,$7) returning id`,
        [orgId, ref, body.name, body.email, body.description, inc.id, screenshotKey],
      )).rows[0].id;
      await audit(db, ctx, orgId, 'incident.open', 'incident', inc.id, null, { ref: incRef, playbook: route.playbook, from: ref });
      await emit(db, orgId, 'incident.opened', { incident_id: inc.id, ref: incRef, severity: 'high', playbook: route.playbook, source: 'request_form' });
      out = { ref, escalated: true, kind: 'security' };
    } else if (route.kind === 'records') {
      const prRef = (await db.query(`select next_ref($1,'PR') as ref`, [orgId])).rows[0].ref;
      const today = todayPacific();
      const rr = (await db.query(
        `insert into records_requests (organization_id, ref, requester, description, received_on, five_day_due) values ($1,$2,$3,$4,$5,$6) returning id`,
        [orgId, prRef, body.name, body.description, today, addBusinessDays(today, 5, config.recordsHolidayCalendar)],
      )).rows[0];
      requestId = (await db.query(
        `insert into requests (organization_id, ref, requester_name, requester_email, description, urgency, category, kind, status, records_request_id, screenshot_key)
         values ($1,$2,$3,$4,$5,$6,'Records','records','new',$7,$8) returning id`,
        [orgId, ref, body.name, body.email, body.description, body.urgency, rr.id, screenshotKey],
      )).rows[0].id;
      await audit(db, ctx, orgId, 'records.open', 'records_request', rr.id, null, { ref: prRef, from: ref });
      await emit(db, orgId, 'records.opened', { records_request_id: rr.id, ref: prRef });
      out = { ref, escalated: false, kind: 'records' };
    } else {
      const red = redactForDesk(body.description);
      const category = await sortRequest(db, orgId, red.text);
      const req = (await db.query(
        `insert into requests (organization_id, ref, requester_name, requester_email, description, urgency, category, kind, status, screenshot_key)
         values ($1,$2,$3,$4,$5,$6,$7,'support','needs_review',$8) returning id`,
        [orgId, ref, body.name, body.email, body.description, body.urgency, category, screenshotKey],
      )).rows[0];
      requestId = req.id;
      await saveDraft(db, orgId, req.id, red, category);
      out = { ref, escalated: false, kind: 'support' };
    }

    await db.query(`update client_links set uses = uses + 1, last_activity_at = now() where id = $1`, [link.id]);
    await logLinkEvent(db, link, 'submitted', ctx, { ref });
    await audit(db, ctx, orgId, 'request.create', 'request', requestId, null, { ref, kind: out.kind });
    await emit(db, orgId, 'request.received', { ref, kind: out.kind, escalated: out.escalated });
    reply.code(201);
    return { ...out, expected_reply: expectedReply(out.escalated ? 'urgent' : body.urgency, out.escalated), phone: config.supportPhone };
  });
}

async function saveDraft(db: Db, orgId: string, requestId: string, red: { text: string; note: string }, category: Category) {
  const approver = (await db.query(`select title from contacts where organization_id = $1 and can_approve and archived_at is null order by created_at limit 1`, [orgId])).rows[0];
  const holds = Number((await db.query(`select count(*)::int as n from holds where organization_id = $1 and active`, [orgId])).rows[0].n);
  const known = new Set<string>((await db.query(`select id from requirements`)).rows.map((x) => x.id));
  const d = await draftReply(db, { orgId, redacted: red.text, redactionNote: red.note, category, approverTitle: approver?.title ?? null, activeHolds: holds, knownRuleIds: known });
  await db.query(
    `insert into drafts (organization_id, request_id, reply, steps, guardrails, quality, redaction_note, prompt_version) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [orgId, requestId, d.reply, JSON.stringify(d.steps), JSON.stringify(d.guardrails), d.quality, d.redaction_note, d.prompt_version],
  );
}

