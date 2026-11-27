import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { closePool, systemQuery } from '../src/db.js';
import { ORG } from '../seeds/sample-ids.js';

/**
 * Spec 8.1: for every endpoint, a user of client A gets 404 for client B's IDs.
 * Alex (technician) is assigned only to Cedar Creek. Every client-scoped route is called with Northeast PDA's IDs.
 * Requires a seeded database (npm run db:reset).
 */
const ALEX = 'alex.sample@knackhook.com';
const OTHER = ORG.nepda;

// Which table holds the :id for each non-client route prefix
const TABLE_FOR: Record<string, string> = {
  'gap-items': 'gap_items', proposals: 'proposals', approvals: 'approvals', 'plan-steps': 'plan_steps', requests: 'requests',
  lifecycle: 'lifecycle_events', 'records-requests': 'records_requests', 'review-items': 'review_items', incidents: 'incidents',
  links: 'client_links', 'recurring-jobs': 'recurring_jobs', 'incident-contacts': 'incident_contacts', organizations: 'organizations',
};

let app: FastifyInstance;
let routes: { method: string; url: string }[];

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
  routes = (app as any).registeredRoutes;
});
afterAll(async () => {
  await app.close();
  await closePool();
});

async function idFor(prefix: string): Promise<string | null> {
  const table = TABLE_FOR[prefix];
  if (!table) return null;
  const col = table === 'organizations' ? 'id' : 'organization_id';
  const { rows } = await systemQuery(`select id from ${table} where ${col} = $1 limit 1`, [OTHER]);
  return rows[0]?.id ?? null;
}

describe('client isolation (spec 8.1)', () => {
  it('alex can see Cedar Creek', async () => {
    const r = await app.inject({ method: 'GET', url: `/v1/clients/${ORG.cedar}`, headers: { 'x-dev-user': ALEX } });
    expect(r.statusCode).toBe(200);
  });

  it('client list only shows assigned clients', async () => {
    const r = await app.inject({ method: 'GET', url: '/v1/clients', headers: { 'x-dev-user': ALEX } });
    const ids = r.json().items.map((c: any) => c.id);
    expect(ids).toEqual([ORG.cedar]);
  });

  it('rejects invalid and cross-client AI draft identifiers', async () => {
    const ownRequest = (await systemQuery(
      `select id from requests where organization_id = $1 limit 1`,
      [ORG.cedar],
    )).rows[0];
    expect(ownRequest).toBeDefined();
    const invalidDraft = await app.inject({
      method: 'GET',
      url: `/v1/requests/${ownRequest.id}?draft_id=00000000-0000-4000-8000-000000000000`,
      headers: { 'x-dev-user': ALEX },
    });
    expect(invalidDraft.statusCode).toBe(404);
    const malformedDraft = await app.inject({
      method: 'GET',
      url: `/v1/requests/${ownRequest.id}?draft_id=not-a-uuid`,
      headers: { 'x-dev-user': ALEX },
    });
    expect(malformedDraft.statusCode).toBe(404);

    const otherDraft = (await systemQuery(
      `select r.id as request_id, d.id as draft_id
       from requests r join drafts d on d.request_id = r.id
       where r.organization_id = $1 limit 1`,
      [OTHER],
    )).rows[0];
    expect(otherDraft).toBeDefined();
    const unauthorized = await app.inject({
      method: 'GET',
      url: `/v1/requests/${otherDraft.request_id}?draft_id=${otherDraft.draft_id}`,
      headers: { 'x-dev-user': ALEX },
    });
    expect(unauthorized.statusCode).toBe(404);
  });

  it('every client-scoped endpoint returns 404 for another client (never data)', async () => {
    const scoped = routes.filter((r) => /:id/.test(r.url) && r.url.startsWith('/v1/') && !r.url.startsWith('/v1/portal') && !r.url.startsWith('/v1/library'));
    expect(scoped.length).toBeGreaterThan(5);
    const failures: string[] = [];
    let checked = 0;
    for (const r of scoped) {
      const m = r.url.match(/^\/v1\/([^/]+)\/:id/);
      if (!m) continue;
      const id = m[1] === 'clients' ? OTHER : await idFor(m[1]);
      if (!id) continue; // no row of that kind for the other client in seed data
      const url = r.url.replace(':id', id).replace(/:n\b/, '0').replace(/:[a-zA-Z]+/g, '0');
      const res = await app.inject({ method: r.method as any, url, headers: { 'x-dev-user': ALEX, 'content-type': 'application/json' }, payload: r.method === 'GET' ? undefined : '{}' });
      checked++;
      const ok = r.method === 'GET' ? res.statusCode === 404 : [400, 403, 404].includes(res.statusCode);
      if (!ok) failures.push(`${r.method} ${r.url} -> ${res.statusCode}`);
    }
    expect(checked).toBeGreaterThan(5);
    expect(failures).toEqual([]);
  });
});
