import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { closePool } from '../src/db.js';
import { ORG } from '../seeds/sample-ids.js';

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await closePool();
});

describe('approved proposal retrieval', () => {
  it('returns the existing approved proposal for its organization without creating another', async () => {
    const response = await app.inject({
      method: 'GET',
      url: `/v1/clients/${ORG.nepda}/proposal`,
      headers: { 'x-dev-user': 'madhu@knackhook.com' },
    });

    expect(response.statusCode).toBe(200);
    const result = response.json();
    expect(result.org.id).toBe(ORG.nepda);
    expect(result.proposal).toMatchObject({ status: 'approved', version: 1 });
    expect(result.approvals.some((approval: { kind: string }) => approval.kind === 'proposal')).toBe(true);
  });
});
