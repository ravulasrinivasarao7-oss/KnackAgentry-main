import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { LINK_EXPIRY_DAYS, LINK_PURPOSES, LINK_STATUSES } from '@kh/shared';
import { staffRoute, IdParams } from '../lib/route.js';
import { audit } from '../lib/audit.js';
import { createLink, publicLink } from '../lib/links.js';
import { notFound, conflict } from '../lib/errors.js';

/** Screen 2 · Invite and links. Create organization; create, send, track, resend, revoke secure links. */
export default async function links(app: FastifyInstance) {
  staffRoute(app, 'POST', '/organizations', 'org.create', {
    body: z.object({
      name: z.string().min(2).max(200),
      type: z.string().min(2),
      staff_count: z.number().int().positive().optional(),
      domain: z.string().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/i, 'Enter a domain like example.org').optional().or(z.literal('')),
      state: z.string().length(2).default('WA'),
      contact_name: z.string().min(2),
      contact_email: z.string().email(),
    }),
  }, async ({ db, ctx, body, reply }) => {
    // The new row is invisible under RLS until the creator is assigned, so no RETURNING here
    const id = (await db.query(`select uuid_v7() as id`)).rows[0].id;
    await db.query(
      `insert into organizations (id, name, type, staff_count, domain, state, stage, created_by, triggers) values ($1,$2,$3,$4,$5,$6,'invited',$7,$8)`,
      [id, body.name, body.type, body.staff_count ?? null, body.domain || null, body.state, ctx.userId, JSON.stringify(body.state === 'WA' && /agency|district|port|pda|city|county/i.test(body.type) ? { wa: true, res: true } : {})],
    );
    await db.query(`insert into staff_assignments (staff_user_id, organization_id) values ($1,$2) on conflict do nothing`, [ctx.userId, id]);
    const org = (await db.query(`select * from organizations where id = $1`, [id])).rows[0];
    const contact = (await db.query(
      `insert into contacts (organization_id, name, email, role) values ($1,$2,$3,'contact') returning *`,
      [org.id, body.contact_name, body.contact_email],
    )).rows[0];
    await audit(db, ctx, org.id, 'org.create', 'organization', org.id, null, { name: org.name });
    reply.code(201);
    return { org, contact };
  });

  staffRoute(app, 'POST', '/organizations/:id/links', 'link.manage', {
    params: IdParams,
    body: z.object({
      purpose: z.enum(LINK_PURPOSES),
      contact_id: z.string().uuid().optional(),
      expiry_days: z.union(LINK_EXPIRY_DAYS.map((d) => z.literal(d)) as any).default(30),
      reminders: z.boolean().default(true),
      email_code: z.boolean().default(true),
      copy_account_manager: z.boolean().default(false),
      send_email: z.boolean().default(true),
      ref_id: z.string().uuid().optional(),
    }),
  }, async ({ db, ctx, params, body, reply }) => {
    const org = (await db.query(`select id from organizations where id = $1`, [params.id])).rows[0];
    if (!org) throw notFound('Organization');
    const contactId = body.contact_id ?? (await db.query(`select id from contacts where organization_id = $1 order by can_approve desc, created_at limit 1`, [params.id])).rows[0]?.id;
    if (body.purpose === 'request') {
      const active = (await db.query(`select id from client_links where organization_id = $1 and purpose = 'request' and status = 'active'`, [params.id])).rows[0];
      if (active) throw conflict('request_link_exists', 'This client already has an active request form link. Resend it to replace it.');
    }
    const out = await createLink(db, ctx, {
      orgId: params.id, contactId, purpose: body.purpose, expiryDays: body.expiry_days as number, refId: body.ref_id,
      settings: { reminders: body.reminders, email_code: body.email_code, copy_account_manager: body.copy_account_manager },
      email: body.send_email,
    });
    reply.code(201);
    return out; // URL shown once; only the hash is stored
  });

  staffRoute(app, 'GET', '/links', 'link.manage', {
    querystring: z.object({ status: z.enum(LINK_STATUSES).optional(), org: z.string().uuid().optional(), cursor: z.string().optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }),
  }, async ({ db, query }) => {
    const { rows } = await db.query(
      `select l.*, o.name as org_name, o.is_sample, c.name as contact_name, c.email as contact_email,
              (select count(*) from intake_answers a where a.organization_id = l.organization_id and a.value is not null and l.purpose = 'intake') as answered
       from client_links l join organizations o on o.id = l.organization_id left join contacts c on c.id = l.contact_id
       where ($1::text is null or l.status = $1) and ($2::uuid is null or l.organization_id = $2)
         and ($3::uuid is null or l.id < $3)
       order by l.id desc limit $4`,
      [query.status ?? null, query.org ?? null, query.cursor ?? null, query.limit + 1],
    );
    const more = rows.length > query.limit;
    const items = rows.slice(0, query.limit).map((l) => {
      const progress = l.purpose === 'intake' ? Math.round((Number(l.answered) / 47) * 100) : l.progress;
      return { ...publicLink(l), progress };
    });
    const counts = (await db.query(`select status, count(*)::int as n from client_links group by status`)).rows;
    return { items, next_cursor: more ? items[items.length - 1].id : null, counts: Object.fromEntries(counts.map((c) => [c.status, c.n])) };
  });

  staffRoute(app, 'POST', '/links/:id/revoke', 'link.manage', { params: IdParams }, async ({ db, ctx, params }) => {
    const l = (await db.query(`update client_links set status = 'revoked', revoked_at = now() where id = $1 and status <> 'revoked' returning *`, [params.id])).rows[0];
    if (!l) throw notFound('Link');
    await db.query(`insert into link_events (organization_id, link_id, kind, ip, user_agent) values ($1,$2,'revoked',$3,$4)`, [l.organization_id, l.id, ctx.ip, ctx.userAgent]);
    await audit(db, ctx, l.organization_id, 'link.revoke', 'client_link', l.id);
    return publicLink(l);
  });

  /** Resend issues a new token and revokes the old one (spec 8.4). */
  staffRoute(app, 'POST', '/links/:id/resend', 'link.manage', { params: IdParams }, async ({ db, ctx, params, reply }) => {
    const old = (await db.query(`select * from client_links where id = $1`, [params.id])).rows[0];
    if (!old) throw notFound('Link');
    const days = old.expires_at ? Math.max(14, Math.round((new Date(old.expires_at).getTime() - new Date(old.created_at).getTime()) / 86400000)) : null;
    await db.query(`update client_links set status = 'revoked', revoked_at = now() where id = $1`, [old.id]);
    const out = await createLink(db, ctx, { orgId: old.organization_id, contactId: old.contact_id, purpose: old.purpose, expiryDays: days, settings: old.settings, refId: old.ref_id });
    await db.query(`update client_links set replaced_by = $2 where id = $1`, [old.id, out.link.id]);
    await db.query(`insert into link_events (organization_id, link_id, kind) values ($1,$2,'resent')`, [old.organization_id, old.id]);
    reply.code(201);
    return out;
  });

  staffRoute(app, 'GET', '/links/:id/events', 'link.manage', { params: IdParams }, async ({ db, params }) => {
    if (!(await db.query(`select 1 from client_links where id = $1`, [params.id])).rows.length) throw notFound('Link');
    const { rows } =await db.query(`select kind, at, detail from link_events where link_id = $1 order by at desc limit 100`, [params.id]);
    return { items: rows };
  });
}
