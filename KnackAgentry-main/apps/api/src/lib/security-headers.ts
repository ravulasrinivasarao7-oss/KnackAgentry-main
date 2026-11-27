import type { FastifyInstance } from 'fastify';

const API_CSP = [
  "default-src 'none'",
  "base-uri 'none'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'none'",
].join('; ');

const DOCS_CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
].join('; ');

export function registerSecurityHeaders(app: FastifyInstance, options: {
  isProductionEnvironment: boolean;
  swaggerUiEnabled: boolean;
}) {
  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    reply.header('X-Frame-Options', 'DENY');
    const path = request.url.split('?')[0];
    const isSwaggerDocsRequest = options.swaggerUiEnabled && (path === '/docs' || path.startsWith('/docs/'));
    reply.header('Content-Security-Policy', isSwaggerDocsRequest ? DOCS_CSP : API_CSP);

    if (options.isProductionEnvironment && request.protocol === 'https') {
      reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    return payload;
  });
}
