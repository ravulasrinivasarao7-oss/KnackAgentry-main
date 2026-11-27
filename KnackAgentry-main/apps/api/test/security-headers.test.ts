import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerSecurityHeaders } from '../src/lib/security-headers.js';

function createTestApp(isProductionEnvironment: boolean, swaggerUiEnabled = true) {
  const app = Fastify({ trustProxy: true, logger: false });
  registerSecurityHeaders(app, { isProductionEnvironment, swaggerUiEnabled });
  app.get('/ok', async () => ({ ok: true }));
  app.get('/error', async (_request, reply) => reply.code(400).send({ error: 'bad request' }));
  app.get('/docs', async () => '<html></html>');
  app.get('/docs-extra', async () => '<html></html>');
  return app;
}

function expectRequiredHeaders(headers: Record<string, unknown>) {
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
  expect(headers['x-frame-options']).toBe('DENY');
  expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
}

describe('API security headers', () => {
  it('sets headers on successful responses and error responses', async () => {
    const app = createTestApp(false);
    try {
      const success = await app.inject('/ok');
      expect(success.statusCode).toBe(200);
      expectRequiredHeaders(success.headers);

      const error = await app.inject('/error');
      expect(error.statusCode).toBe(400);
      expectRequiredHeaders(error.headers);
      expect(error.headers['strict-transport-security']).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('sets HSTS only for secure production requests', async () => {
    const productionApp = createTestApp(true);
    const developmentApp = createTestApp(false);
    try {
      const secureProduction = await productionApp.inject({
        url: '/ok',
        headers: { 'x-forwarded-proto': 'https' },
      });
      expect(secureProduction.headers['strict-transport-security']).toBe('max-age=31536000; includeSubDomains');

      const httpProduction = await productionApp.inject('/ok');
      expect(httpProduction.headers['strict-transport-security']).toBeUndefined();

      const secureDevelopment = await developmentApp.inject({
        url: '/ok',
        headers: { 'x-forwarded-proto': 'https' },
      });
      expect(secureDevelopment.headers['strict-transport-security']).toBeUndefined();
    } finally {
      await productionApp.close();
      await developmentApp.close();
    }
  });

  it('keeps Swagger UI inline bootstrap scoped to the development docs path', async () => {
    const app = createTestApp(false);
    try {
      const docs = await app.inject('/docs');
      expect(docs.headers['content-security-policy']).toContain("script-src 'self' 'unsafe-inline'");
      expect(docs.headers['content-security-policy']).not.toContain('unsafe-eval');

      const api = await app.inject('/ok');
      expect(api.headers['content-security-policy']).toContain("default-src 'none'");
      expect(api.headers['content-security-policy']).not.toContain('unsafe-inline');

      const similarlyNamedPath = await app.inject('/docs-extra');
      expect(similarlyNamedPath.headers['content-security-policy']).toContain("default-src 'none'");

      const deploymentWithoutDocs = createTestApp(false, false);
      try {
        const missingDocs = await deploymentWithoutDocs.inject('/docs');
        expect(missingDocs.headers['content-security-policy']).toContain("default-src 'none'");
      } finally {
        await deploymentWithoutDocs.close();
      }
    } finally {
      await app.close();
    }
  });
});
