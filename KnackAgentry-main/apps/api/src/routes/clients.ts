import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { STAGE_BAR, landingScreen, stageBarIndex, STAGE_LABEL, type Stage } from '@kh/shared';
import { staffRoute, IdParams } from '../lib/route.js';
import { notFound } from '../lib/errors.js';
import { transition } from '../lib/lifecycle.js';
import { audit } from '../lib/audit.js';

/** Client switcher list, client header (stage bar + next gate), stage moves to exits. */
export default async function clients(app: FastifyInstance) {
  staffRoute(app, 'GET', '/clients', 'home.read', { querystring: z.object({ q: z.string().optional() }) }, async ({ db, query }) => {
    const { rows } = await db.query(
      `select id, name, type, staff_count, state, stage, is_sample from organizations
       where archived_at is null and ($1::text is null or name ilike '%' || $1 || '%') order by name`,
      [query.q ?? null],
    );
    return { items: rows.map((o) => ({ ...o, stage_label: STAGE_LABEL[o.stage as Stage], landing: landingScreen(o.stage) })) };
  });

  staffRoute(app, 'GET', '/clients/:id', 'client.read', { params: IdParams }, async ({ db, params }) => {
    const o = (await db.query(`select * from organizations where id = $1`, [params.id])).rows[0];
    if (!o) throw notFound('Client');
    const idx = stageBarIndex(o.stage);
    const supported = o.stage === 'supported';
    return {
      org: o,
      stage_label: STAGE_LABEL[o.stage as Stage],
      landing: landingScreen(o.stage),
      stage_bar: STAGE_BAR.map((s, i) => ({ ...s, state: i < idx || (supported && i <= idx) ? 'done' : i === idx ? 'current' : 'todo' })),
      next_gate: STAGE_BAR[idx]?.gate ?? '',
    };
  });

  staffRoute(app, 'PATCH', '/clients/:id', 'intake.write', {
    params: IdParams,
    body: z.object({ triggers: z.record(z.string(), z.boolean()).optional(), staff_count: z.number().int().positive().optional(), domain: z.string().optional() }),
  }, async ({ db, ctx, params, body }) => {
    const before = (await db.query(`select triggers, staff_count, domain from organizations where id = $1`, [params.id])).rows[0];
    if (!before) throw notFound('Client');
    const after = (await db.query(
      `update organizations set triggers = coalesce($2, triggers), staff_count = coalesce($3, staff_count), domain = coalesce($4, domain), last_activity_at = now()
       where id = $1 returning triggers, staff_count, domain`,
      [params.id, body.triggers ? JSON.stringify(body.triggers) : null, body.staff_count ?? null, body.domain ?? null],
    )).rows[0];
    await audit(db, ctx, params.id, 'org.update', 'organization', params.id, before, after);
    return after;
  });

  staffRoute(app, 'POST', '/clients/:id/stage', 'proposal.sign', {
    params: IdParams,
    body: z.object({ to: z.enum(['declined', 'closed_no_response', 'analysis']), reason: z.string().optional() }),
  }, async ({ db, ctx, params, body }) => transition(db, ctx, params.id, body.to, { reason: body.reason }));
}
