import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { can, type Permission, type LinkPurpose } from '@kh/shared';
import { withTx, systemQuery, type Ctx, type Db } from '../db.js';
import { authenticateStaff, portalCtx, staffCtx } from '../plugins/auth.js';
import { forbidden, ApiError } from './errors.js';
import { hasSession, needsCode, resolveToken, type ResolvedLink } from './links.js';

type Schemas = { params?: z.ZodTypeAny; querystring?: z.ZodTypeAny; body?: z.ZodTypeAny };
type Inferred<S extends Schemas> = {
  params: S['params'] extends z.ZodTypeAny ? z.infer<S['params']> : Record<string, never>;
  query: S['querystring'] extends z.ZodTypeAny ? z.infer<S['querystring']> : Record<string, never>;
  body: S['body'] extends z.ZodTypeAny ? z.infer<S['body']> : undefined;
};
type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export const Uuid = z.string().uuid();
export const IdParams = z.object({ id: Uuid });

/**
 * Staff route: authenticates, checks the permission table (deny by default),
 * and runs the handler in one RLS-scoped transaction. Client B's rows are invisible to
 * a user assigned only to client A, so lookups return 404 (spec 8.1).
 * POSTs honour Idempotency-Key (spec 8.3).
 */
export function staffRoute<S extends Schemas>(
  app: FastifyInstance,
  method: Method,
  url: string,
  perm: Permission,
  schema: S,
  handler: (a: Inferred<S> & { ctx: Ctx; db: Db; req: FastifyRequest; reply: FastifyReply }) => Promise<unknown>,
) {
  const authenticatedStaff = new WeakMap<FastifyRequest, Awaited<ReturnType<typeof authenticateStaff>>>();
  app.withTypeProvider<ZodTypeProvider>().route({
    method,
    url,
    schema: { ...schema, tags: [url.split('/')[2] ?? 'api'] } as any,
    onRequest: async (req) => {
      const staff = await authenticateStaff(req);
      if (!can(staff.role, perm)) throw forbidden();
      authenticatedStaff.set(req, staff);
    },
    handler: async (req, reply) => {
      const staff = authenticatedStaff.get(req);
      if (!staff) throw new Error('Staff authentication hook did not run');
      const ctx = staffCtx(req, staff);
      const idem = method === 'POST' ? (req.headers['idempotency-key'] as string | undefined) : undefined;
      if (idem) {
        const prior = (await systemQuery(`select status, response from idempotency_keys where key = $1 and actor = $2`, [idem, ctx.actor])).rows[0];
        if (prior) return reply.code(prior.status).send(prior.response);
      }
      const out = await withTx(ctx, (db) => handler({ params: req.params as any, query: req.query as any, body: req.body as any, ctx, db, req, reply }));
      if (idem) {
        await systemQuery(`insert into idempotency_keys (key, actor, status, response) values ($1,$2,$3,$4) on conflict do nothing`, [idem, ctx.actor, reply.statusCode, JSON.stringify(out ?? null)]);
      }
      return out;
    },
  });
}

export const PORTAL_COOKIE = 'kh_portal';

/**
 * Client-facing route on a secure link: /v1/portal/<purpose>/:token/...
 * Resolves the token, enforces the email code where required, then runs scoped to that one organization.
 */
export function portalRoute<S extends Schemas>(
  app: FastifyInstance,
  method: Method,
  url: string,
  purpose: LinkPurpose,
  schema: S,
  handler: (a: Inferred<S> & { ctx: Ctx; db: Db; link: ResolvedLink; req: FastifyRequest; reply: FastifyReply }) => Promise<unknown>,
  opts: { skipCode?: boolean } = {},
) {
  app.withTypeProvider<ZodTypeProvider>().route({
    method,
    url,
    config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
    schema: { ...schema, tags: ['portal'] } as any,
    handler: async (req, reply) => {
      const token = (req.params as any).token as string;
      const link = await resolveToken(token, purpose);
      if (!opts.skipCode && needsCode(purpose) && !(await hasSession(link.id, req.cookies[PORTAL_COOKIE]))) {
        throw new ApiError(401, 'code_required', 'Enter the code we emailed you');
      }
      const ctx = portalCtx(req, link);
      return withTx(ctx, (db) => handler({ params: req.params as any, query: req.query as any, body: req.body as any, ctx, db, link, req, reply }));
    },
  });
}
