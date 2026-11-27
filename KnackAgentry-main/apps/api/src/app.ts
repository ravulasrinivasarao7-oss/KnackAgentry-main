import Fastify, { type FastifyError } from 'fastify';
import cors from '@fastify/cors';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { randomUUID } from 'node:crypto';
import { serializerCompiler, validatorCompiler, jsonSchemaTransform, hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod';
import { config } from './config.js';
import { ApiError } from './lib/errors.js';
import { registerSecurityHeaders } from './lib/security-headers.js';
import { routes } from './routes/index.js';

export async function buildApp() {
  const app = Fastify({
    logger: {
      level: process.env.LOG_LEVEL ?? 'info',
      // Structured logs with request ID; no personal data (spec 8.6)
      redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-dev-user"]'],
    },
    genReqId: (req) => (req.headers['x-request-id'] as string) ?? randomUUID(),
    trustProxy: true,
    bodyLimit: 5 * 1024 * 1024,
  });

  registerSecurityHeaders(app, {
    isProductionEnvironment: config.isProductionEnvironment,
    swaggerUiEnabled: !config.isProd,
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(cors, { origin: [config.webOrigin], credentials: true });
  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  await app.register(swagger, {
    openapi: { info: { title: 'KnackAgentry API', version: '1.0.0' } },
    transform: jsonSchemaTransform,
  });
  if (!config.isProd) await app.register(swaggerUi, { routePrefix: '/docs' });

  // Errors as application/problem+json with a stable code (spec 8.5)
  app.setErrorHandler((err: FastifyError | ApiError, req, reply) => {
    if (hasZodFastifySchemaValidationErrors(err)) {
      return reply.code(400).type('application/problem+json').send({
        type: 'about:blank', status: 400, code: 'validation_failed', title: 'Some fields are not valid',
        fields: err.validation.map((v) => ({ path: v.instancePath || (v.params as any)?.issue?.path?.join('.') || '', message: v.message })),
      });
    }
    if (err instanceof ApiError) {
      return reply.code(err.status).type('application/problem+json').send({ type: 'about:blank', status: err.status, code: err.code, title: err.message, fields: err.fields });
    }
    const status = (err as FastifyError).statusCode ?? 500;
    if (status >= 500) req.log.error({ err }, 'unhandled');
    // RLS violations on insert surface as 404 so other clients' data is never confirmed
    if ((err as any).code === '42501') return reply.code(404).type('application/problem+json').send({ status: 404, code: 'not_found', title: 'Not found' });
    return reply.code(status).type('application/problem+json').send({ type: 'about:blank', status, code: status === 429 ? 'rate_limited' : 'internal', title: status >= 500 ? 'Something went wrong' : err.message });
  });

  app.get('/health', async () => ({ ok: true }));
  // Route registry: used by the isolation test to cover every endpoint (spec 8.1)
  const registered: { method: string; url: string }[] = [];
  app.addHook('onRoute', (r) => {
    for (const m of [r.method].flat()) if (m !== 'HEAD') registered.push({ method: m, url: r.url });
  });
  app.decorate('registeredRoutes', registered);
  await app.register(routes, { prefix: '/v1' });
  return app;
}
