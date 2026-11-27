import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/lib/errors.js';
import { buildApp } from '../src/app.js';

const mocks = vi.hoisted(() => ({
  authenticateStaff: vi.fn(),
  withTx: vi.fn(),
}));

vi.mock('../src/plugins/auth.js', () => ({
  authenticateStaff: mocks.authenticateStaff,
  staffCtx: () => ({ actor: 'staff:test', userId: 'staff-id', role: 'admin' }),
  portalCtx: vi.fn(),
}));
vi.mock('../src/db.js', () => ({
  withTx: mocks.withTx,
  systemQuery: vi.fn(),
}));

import { staffRoute } from '../src/lib/route.js';

describe('staff route authentication order', () => {
  beforeEach(() => {
    mocks.authenticateStaff.mockReset();
    mocks.authenticateStaff.mockImplementation((req: { headers: Record<string, string> }) => {
      if (req.headers.authorization !== 'Bearer valid') throw new ApiError(401, 'unauthenticated', 'Sign in required');
      return { id: 'staff-id', name: 'Test', email: 'test@example.org', role: 'admin' };
    });
    mocks.withTx.mockReset();
    mocks.withTx.mockImplementation(async (_ctx: unknown, handler: (db: unknown) => Promise<unknown>) =>
      handler({ query: vi.fn(async () => ({ rows: [] })) }));
  });

  it('authenticates before request validation for protected methods', async () => {
    const app = Fastify();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    app.setErrorHandler((error, _request, reply) => {
      const status = error instanceof ApiError ? error.status
        : typeof error === 'object' && error !== null && 'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode
        : 500;
      return reply.code(status).send({ status });
    });
    const body = z.object({ required: z.string().min(1) });
    staffRoute(app, 'GET', '/get', 'home.read', {
      querystring: z.object({ required: z.string().min(1) }),
    }, async () => ({ ok: true }));
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
      staffRoute(app, method, `/${method.toLowerCase()}`, 'home.read', { body }, async () => ({ ok: true }));
    }
    await app.ready();
    try {
      const signedOutGet = await app.inject({ method: 'GET', url: '/get' });
      expect(signedOutGet.statusCode).toBe(401);
      const authenticatedInvalidGet = await app.inject({ method: 'GET', url: '/get', headers: { authorization: 'Bearer valid' } });
      expect(authenticatedInvalidGet.statusCode).toBe(400);

      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
        const signedOut = await app.inject({ method, url: `/${method.toLowerCase()}`, payload: {} });
        expect(signedOut.statusCode).toBe(401);
        const authenticatedInvalid = await app.inject({
          method, url: `/${method.toLowerCase()}`, headers: { authorization: 'Bearer valid' }, payload: {},
        });
        expect(authenticatedInvalid.statusCode).toBe(400);
      }
    } finally {
      await app.close();
    }
  });

  it('rejects authenticated users without permission before request validation', async () => {
    mocks.authenticateStaff.mockResolvedValue({
      id: 'staff-id', name: 'Test', email: 'test@example.org', role: 'technician',
    });
    const app = Fastify();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    app.setErrorHandler((error, _request, reply) => {
      const status = error instanceof ApiError ? error.status : 500;
      return reply.code(status).send({ status });
    });
    staffRoute(app, 'POST', '/library-write', 'library.write', {
      body: z.object({ required: z.string().min(1) }),
    }, async () => ({ ok: true }));
    await app.ready();
    try {
      const response = await app.inject({
        method: 'POST', url: '/library-write', headers: { authorization: 'Bearer valid' }, payload: {},
      });
      expect(response.statusCode).toBe(403);
      expect(mocks.withTx).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('keeps the public health endpoint accessible without staff authentication', async () => {
    const app = await buildApp();
    await app.ready();
    try {
      const response = await app.inject({ method: 'GET', url: '/health' });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ ok: true });
    } finally {
      await app.close();
    }
  });
});
