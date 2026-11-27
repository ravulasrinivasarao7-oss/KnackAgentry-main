import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { validatorCompiler } from 'fastify-type-provider-zod';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/lib/errors.js';

const mocks = vi.hoisted(() => ({
  systemQuery: vi.fn(),
  withTx: vi.fn(),
}));

vi.mock('../src/db.js', () => ({
  systemQuery: mocks.systemQuery,
  withTx: mocks.withTx,
}));
vi.mock('../src/plugins/auth.js', () => ({
  portalCtx: () => ({}),
}));
vi.mock('../src/config.js', () => ({
  config: { supportEmail: undefined, supportPhone: undefined, authMode: 'cognito', isProd: false },
}));

import portal from '../src/routes/portal.js';

const token = 'A'.repeat(43);

async function createApp() {
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setErrorHandler((error, _request, reply) => {
    const status = error instanceof ApiError ? error.status : 500;
    return reply.code(status).send({ status });
  });
  await app.register(cookie);
  await app.register(portal);
  await app.ready();
  return app;
}

describe('public portal link status', () => {
  beforeEach(() => {
    mocks.systemQuery.mockReset();
    mocks.withTx.mockReset();
  });

  it('distinguishes expired links with confirmed saved answers without exposing client data', async () => {
    mocks.systemQuery.mockResolvedValue({
      rows: [{
        id: 'link-id', organization_id: 'private-org-id', purpose: 'intake', status: 'expired',
        expires_at: new Date('2020-01-01T00:00:00Z'), ref_id: null, contact_id: null, progress: 35, uses: 0,
      }],
    });
    const app = await createApp();
    try {
      const response = await app.inject({ method: 'GET', url: `/portal/intake/${token}` });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        ok: false, reason: 'link_expired', answers_state: 'saved',
        contact: {},
      });
      expect(response.json()).not.toHaveProperty('org_name');
      expect(response.json()).not.toHaveProperty('organization_id');
    } finally {
      await app.close();
    }
  });

  it('distinguishes revoked links with no saved answers', async () => {
    mocks.systemQuery.mockResolvedValue({
      rows: [{
        id: 'link-id', organization_id: 'private-org-id', purpose: 'intake', status: 'revoked',
        expires_at: null, ref_id: null, contact_id: null, progress: 0, uses: 0,
      }],
    });
    const app = await createApp();
    try {
      const response = await app.inject({ method: 'GET', url: `/portal/intake/${token}` });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ ok: false, reason: 'link_revoked', answers_state: 'unsaved' });
      expect(response.json()).not.toHaveProperty('organization_id');
    } finally {
      await app.close();
    }
  });

  it('marks invalid links unavailable and does not reveal organization details', async () => {
    const app = await createApp();
    try {
      const response = await app.inject({ method: 'GET', url: '/portal/intake/not-a-token' });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ ok: false, reason: 'link_not_found', answers_state: 'unavailable' });
      expect(response.json()).not.toHaveProperty('org_name');
      expect(response.json()).not.toHaveProperty('organization_id');
      expect(mocks.systemQuery).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('keeps a submitted intake link as a saved read-only link, not an invalid link', async () => {
    mocks.systemQuery
      .mockResolvedValueOnce({
        rows: [{
          id: 'link-id', organization_id: 'private-org-id', purpose: 'intake', status: 'submitted',
          expires_at: null, ref_id: null, contact_id: null, progress: 100, uses: 0,
        }],
      })
      .mockResolvedValueOnce({ rows: [] });
    mocks.withTx.mockImplementation(async (_ctx, handler) => {
      const query = vi.fn()
        .mockResolvedValueOnce({ rows: [{ name: 'Private organization' }] })
        .mockResolvedValueOnce({ rows: [{ opened_at: new Date('2026-11-27T12:00:00Z') }] });
      return handler({ query });
    });
    const app = await createApp();
    try {
      const response = await app.inject({ method: 'GET', url: `/portal/intake/${token}` });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        ok: true, status: 'submitted', answers_state: 'saved',
      });
      expect(response.json()).not.toHaveProperty('reason');
    } finally {
      await app.close();
    }
  });
});
