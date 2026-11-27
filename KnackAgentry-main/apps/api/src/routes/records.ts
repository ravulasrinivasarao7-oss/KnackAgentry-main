import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { staffRoute, IdParams } from '../lib/route.js';
import { audit } from '../lib/audit.js';
import { notFound, conflict, badRequest } from '../lib/errors.js';
import { addBusinessDays, businessDaysBetween, calendarStrip, todayPacific } from '../lib/business-days.js';
import type { Ctx, Db } from '../db.js';
import { config } from '../config.js';

/** The six steps of a public records request. records_requests.step is the current step (1-6). */
export const RECORD_STEPS = ['Logged', '5-day response', 'Search', 'Review', 'Produce', 'Close'] as const;

const IsoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const RCW = /^RCW\s*\d+\.\d+\.\d+/i;

async function staffName(db: Db, ctx: Ctx) {
  return (await db.query(`select name from staff_users where id = $1`, [ctx.userId])).rows[0]?.name ?? ctx.actor;
}

const REQ_COLS = `id, organization_id, ref, requester, description, received_on::text as received_on, five_day_due::text as five_day_due, step, status, created_at`;

/** Screen 14 · Public records requests (RCW 42.56). */
export default async function records(app: FastifyInstance) {
  /** Log a request: 5-day due date from the business-day calculator; a hold goes on at once (RCW 42.56.100). */
  staffRoute(app, 'POST', '/clients/:id/records-requests', 'records.write', {
    params: IdParams,
    body: z.object({
      requester: z.string().trim().min(2).max(200),
      description: z.string().trim().min(3).max(2000),
      received_on: IsoDay.optional(),
      hold_scope: z.string().trim().min(3).max(500).optional(),
      hold_people: z.array(z.string().trim().min(1).max(120)).max(50).default([]),
    }),
  }, async ({ db, ctx, params, body, reply }) => {
    const org = (await db.query(`select id from organizations where id = $1`, [params.id])).rows[0];
    if (!org) throw notFound('Client');
    const received = body.received_on ?? todayPacific();
    if (received > todayPacific()) throw badRequest('future_date', 'The received date cannot be in the future');
    const due = addBusinessDays(received, 5, config.recordsHolidayCalendar);
    const rr = (await db.query(
      `insert into records_requests (organization_id, ref, requester, description, received_on, five_day_due, step)
       values ($1, next_ref($1,'PR'), $2, $3, $4, $5, 2) returning ${REQ_COLS}`,
      [params.id, body.requester, body.description, received, due],
    )).rows[0];
    const hold = (await db.query(
      `insert into holds (organization_id, records_request_id, scope, people) values ($1,$2,$3,$4) returning *`,
      [params.id, rr.id, body.hold_scope ?? `Records responsive to ${rr.ref}: ${body.description.slice(0, 200)}`, body.hold_people],
    )).rows[0];
    await audit(db, ctx, params.id, 'records.log', 'records_request', rr.id, null, { ref: rr.ref, received_on: received, five_day_due: due });
    await audit(db, ctx, params.id, 'records.hold_place', 'hold', hold.id, null, { scope: hold.scope, people: hold.people });
    reply.code(201);
    return { request: rr, hold };
  });

  /** Switcher list. */
  staffRoute(app, 'GET', '/clients/:id/records-requests', 'client.read', {
    params: IdParams,
    querystring: z.object({ status: z.enum(['open', 'closed', 'all']).default('all') }),
  }, async ({ db, params, query }) => {
    const org = (await db.query(`select id, name from organizations where id = $1`, [params.id])).rows[0];
    if (!org) throw notFound('Client');
    const items = (await db.query(
      `select r.id, r.ref, r.requester, r.description, r.received_on::text as received_on, r.five_day_due::text as five_day_due, r.step, r.status,
              (select max(installment) from productions p where p.records_request_id = r.id) as installments
       from records_requests r where r.organization_id = $1 and ($2 = 'all' or r.status = $2)
       order by (r.status = 'open') desc, r.received_on desc`,
      [params.id, query.status],
    )).rows;
    return {
      org,
      items: items.map((r) => {
        const due = addBusinessDays(r.received_on, 5, config.recordsHolidayCalendar);
        return { ...r, five_day_due: due, step_label: RECORD_STEPS[r.step - 1] };
      }),
    };
  });

  /** One request: six-step bar, business-day clock with a 30-day calendar, searches, funnel and review queue. */
  staffRoute(app, 'GET', '/records-requests/:id', 'client.read', { params: IdParams }, async ({ db, params }) => {
    const r = (await db.query(`select ${REQ_COLS} from records_requests where id = $1`, [params.id])).rows[0];
    if (!r) throw notFound('Records request');
    const today = todayPacific();
    const due = addBusinessDays(r.received_on, 5, config.recordsHolidayCalendar);
    r.five_day_due = due;
    const steps = RECORD_STEPS.map((label, i) => ({
      n: i + 1, label,
      state: r.status === 'closed' || i + 1 < r.step ? 'done' : i + 1 === r.step ? 'current' : 'todo',
    }));
    const elapsed = businessDaysBetween(r.received_on, today, config.recordsHolidayCalendar);
    const left = today <= r.five_day_due
      ? businessDaysBetween(today, r.five_day_due, config.recordsHolidayCalendar)
      : -businessDaysBetween(r.five_day_due, today, config.recordsHolidayCalendar);
    const clock = {
      received_on: r.received_on, due: r.five_day_due, today,
      business_day: Math.min(elapsed, 99),
      business_days_left: left,
      overdue: r.status === 'open' && r.step <= 2 && today > r.five_day_due,
      response_sent: r.step > 2 || r.status === 'closed',
      days: calendarStrip(r.received_on, r.five_day_due, today, 30, config.recordsHolidayCalendar),
    };
    const holds = (await db.query(`select id, scope, people, active, placed_at, released_at from holds where records_request_id = $1 order by placed_at`, [r.id])).rows;
    const searches = (await db.query(
      `select id, sources, date_from::text as date_from, date_to::text as date_to, people, query, approved, result_count, created_at from searches where records_request_id = $1 order by created_at desc`,
      [r.id],
    )).rows;
    const items = (await db.query(
      `select ri.id, ri.item_ref, ri.title, ri.source, ri.ai_tag, ri.ai_reason, ri.exemption, ri.state, ri.decided_by, ri.decided_at,
              (select json_agg(json_build_object('rcw', e.rcw, 'reason', e.reason, 'by', e.by_name, 'at', e.at) order by e.at)
                 from exemption_log e where e.review_item_id = ri.id) as exemptions
       from review_items ri where ri.records_request_id = $1 order by ri.item_ref`,
      [r.id],
    )).rows;
    const productions = (await db.query(`select id, installment, item_count, produced_on::text as produced_on from productions where records_request_id = $1 order by installment`, [r.id])).rows;
    const ready = items.filter((i) => i.state === 'responsive' || i.state === 'redact').length;
    const produced = productions.reduce((s, p) => s + Number(p.item_count), 0);
    const funnel = [
      { key: 'found', label: 'Found by searches', value: searches.reduce((s, x) => s + (x.result_count ?? 0), 0) },
      { key: 'queue', label: 'In review queue', value: items.length },
      { key: 'likely', label: 'AI: likely responsive', value: items.filter((i) => i.ai_tag === 'responsive').length },
      { key: 'redact', label: 'Redact or withhold', value: items.filter((i) => i.state === 'redact' || i.state === 'withhold').length },
      { key: 'ready', label: `Ready · installment ${productions.length + 1}`, value: Math.max(0, ready - produced) },
    ];
    return {
      request: { ...r, step_label: RECORD_STEPS[r.step - 1] },
      steps, clock, holds, searches, funnel, items, productions,
      counts: { to_review: items.filter((i) => i.state === 'to_review').length, ready_to_produce: Math.max(0, ready - produced) },
    };
  });

  /** Search with sources, date range, people and search text. result_count is a stub until the M365 search job lands. */
  staffRoute(app, 'POST', '/records-requests/:id/searches', 'records.write', {
    params: IdParams,
    body: z.object({
      sources: z.array(z.string().trim().min(1).max(80)).min(1).max(20),
      date_from: IsoDay.optional(),
      date_to: IsoDay.optional(),
      people: z.array(z.string().trim().min(1).max(120)).max(50).default([]),
      query: z.string().trim().min(2).max(1000),
      approved: z.boolean().default(false),
    }),
  }, async ({ db, ctx, params, body, reply }) => {
    const r = (await db.query(`select id, organization_id, step, status from records_requests where id = $1`, [params.id])).rows[0];
    if (!r) throw notFound('Records request');
    if (r.status === 'closed') throw conflict('request_closed', 'This request is closed');
    if (body.date_from && body.date_to && body.date_from > body.date_to) throw badRequest('bad_range', 'The start date must be before the end date');
    // Deterministic stub count; only an approved search runs
    const resultCount = body.approved ? body.sources.length * 37 + body.people.length * 11 + body.query.length : null;
    const s = (await db.query(
      `insert into searches (organization_id, records_request_id, sources, date_from, date_to, people, query, approved, result_count)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id, sources, date_from::text as date_from, date_to::text as date_to, people, query, approved, result_count, created_at`,
      [r.organization_id, r.id, body.sources, body.date_from ?? null, body.date_to ?? null, body.people, body.query, body.approved, resultCount],
    )).rows[0];
    if (body.approved && r.step < 3) await db.query(`update records_requests set step = 3 where id = $1`, [r.id]);
    await audit(db, ctx, r.organization_id, 'records.search', 'search', s.id, null, { sources: body.sources, query: body.query, approved: body.approved });
    reply.code(201);
    return s;
  });

  /** Decide a review item. Redact or withhold needs an exemption with an RCW cite and a reason (RCW 42.56.210). */
  staffRoute(app, 'PATCH', '/review-items/:id', 'records.write', {
    params: IdParams,
    body: z.object({
      state: z.enum(['to_review', 'responsive', 'not_responsive', 'redact', 'withhold']),
      exemption: z.object({ rcw: z.string().trim().max(120), reason: z.string().trim().max(1000) }).optional(),
    }),
  }, async ({ db, ctx, params, body }) => {
    const item = (await db.query(`select ri.*, rr.status as request_status from review_items ri join records_requests rr on rr.id = ri.records_request_id where ri.id = $1`, [params.id])).rows[0];
    if (!item) throw notFound('Review item');
    if (item.request_status === 'closed') throw conflict('request_closed', 'This request is closed');
    const needsExemption = body.state === 'redact' || body.state === 'withhold';
    if (needsExemption) {
      const ex = body.exemption;
      if (!ex || !RCW.test(ex.rcw) || ex.reason.length < 5) {
        throw badRequest('exemption_required', 'Redacting or withholding needs an exemption: an RCW cite (for example RCW 42.56.230(1)) and a written reason (RCW 42.56.210)');
      }
    }
    const by = await staffName(db, ctx);
    const exemptionText = needsExemption ? `${body.exemption!.rcw}: ${body.exemption!.reason}`.slice(0, 300) : body.state === 'to_review' ? item.exemption : null;
    const updated = (await db.query(
      `update review_items set state = $2, exemption = $3, decided_by = $4, decided_at = now() where id = $1 returning *`,
      [item.id, body.state, exemptionText, body.state === 'to_review' ? null : by],
    )).rows[0];
    if (needsExemption) {
      const e = (await db.query(
        `insert into exemption_log (organization_id, review_item_id, rcw, reason, by_name) values ($1,$2,$3,$4,$5) returning id`,
        [item.organization_id, item.id, body.exemption!.rcw, body.exemption!.reason, by],
      )).rows[0];
      await audit(db, ctx, item.organization_id, 'records.exemption', 'exemption_log', e.id, null, { item: item.item_ref, rcw: body.exemption!.rcw });
    }
    const rr = (await db.query(`select step from records_requests where id = $1`, [item.records_request_id])).rows[0];
    if (rr.step < 4) await db.query(`update records_requests set step = 4 where id = $1`, [item.records_request_id]);
    await audit(db, ctx, item.organization_id, 'records.review', 'review_item', item.id, { state: item.state }, { state: body.state });
    return updated;
  });

  /** Produce an installment of the responsive and redacted items not yet produced. */
  staffRoute(app, 'POST', '/records-requests/:id/productions', 'records.write', { params: IdParams }, async ({ db, ctx, params, reply }) => {
    const r = (await db.query(`select id, organization_id, step, status from records_requests where id = $1`, [params.id])).rows[0];
    if (!r) throw notFound('Records request');
    if (r.status === 'closed') throw conflict('request_closed', 'This request is closed');
    const c = (await db.query(
      `select (select count(*) from review_items where records_request_id = $1 and state in ('responsive','redact'))::int as ready,
              (select coalesce(sum(item_count), 0) from productions where records_request_id = $1)::int as produced,
              (select coalesce(max(installment), 0) from productions where records_request_id = $1)::int as last`,
      [r.id],
    )).rows[0];
    const count = c.ready - c.produced;
    if (count <= 0) throw conflict('nothing_to_produce', 'No newly reviewed responsive items to produce. Mark items responsive or redact first.');
    const p = (await db.query(
      `insert into productions (organization_id, records_request_id, installment, item_count, produced_on) values ($1,$2,$3,$4,$5)
       returning id, installment, item_count, produced_on::text as produced_on`,
      [r.organization_id, r.id, c.last + 1, count, todayPacific()],
    )).rows[0];
    if (r.step < 5) await db.query(`update records_requests set step = 5 where id = $1`, [r.id]);
    await audit(db, ctx, r.organization_id, 'records.produce', 'production', p.id, null, { installment: p.installment, item_count: count });
    reply.code(201);
    return p;
  });

  /** Advance the step or close. Closing releases the hold. */
  staffRoute(app, 'PATCH', '/records-requests/:id', 'records.write', {
    params: IdParams,
    body: z.object({ step: z.number().int().min(1).max(6).optional(), status: z.literal('closed').optional() }).refine((b) => b.step || b.status, 'Give a step or status'),
  }, async ({ db, ctx, params, body }) => {
    const r = (await db.query(`select ${REQ_COLS} from records_requests where id = $1`, [params.id])).rows[0];
    if (!r) throw notFound('Records request');
    if (r.status === 'closed') throw conflict('request_closed', 'This request is already closed');
    if (body.step && body.step < r.step) throw conflict('step_backwards', 'Steps only move forward');
    const closing = body.status === 'closed' || body.step === 6;
    const next = closing ? 6 : body.step!;
    const out = (await db.query(
      `update records_requests set step = $2, status = $3 where id = $1 returning ${REQ_COLS}`,
      [r.id, next, closing ? 'closed' : 'open'],
    )).rows[0];
    if (closing) {
      const released = (await db.query(`update holds set active = false, released_at = now() where records_request_id = $1 and active returning id`, [r.id])).rows;
      for (const h of released) await audit(db, ctx, r.organization_id, 'records.hold_release', 'hold', h.id, { active: true }, { active: false });
    }
    await audit(db, ctx, r.organization_id, closing ? 'records.close' : 'records.step', 'records_request', r.id, { step: r.step, status: r.status }, { step: out.step, status: out.status });
    return { ...out, step_label: RECORD_STEPS[out.step - 1] };
  });
}
