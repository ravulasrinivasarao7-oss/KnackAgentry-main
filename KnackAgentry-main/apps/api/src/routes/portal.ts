import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { LinkPurpose } from '@kh/shared';
import { withTx } from '../db.js';
import { config } from '../config.js';
import { portalCtx } from '../plugins/auth.js';
import { PORTAL_COOKIE } from '../lib/route.js';
import { hasSession, inactiveLinkAnswerState, InactiveLinkError, issueCode, logLinkEvent, needsCode, resolveToken, verifyCode } from '../lib/links.js';
import { ApiError } from '../lib/errors.js';

const SEG: Record<string, LinkPurpose> = { intake: 'intake', approve: 'approve', ok: 'step_ok', request: 'request' };
const Params = z.object({ kind: z.enum(['intake', 'approve', 'ok', 'request']), token: z.string() });

/**
 * Shared secure-link entry for every client touchpoint (spec 8.4):
 * status (friendly page data), email code send and verify. Purpose-specific routes live with their screens.
 */
export default async function portal(app: FastifyInstance) {
  const contact = { email: config.supportEmail, phone: config.supportPhone };

  app.get('/portal/:kind/:token', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } }, schema: { params: Params } }, async (req) => {
    const { kind, token } = req.params as z.infer<typeof Params>;
    try {
      const link = await resolveToken(token, SEG[kind]);
      const ctx = portalCtx(req, link);
      return await withTx(ctx, async (db) => {
        const org = (await db.query(`select name from organizations where id = $1`, [link.organization_id])).rows[0];
        const first = (await db.query(`select opened_at from client_links where id = $1`, [link.id])).rows[0];
        if (!first.opened_at) {
          await db.query(`update client_links set opened_at = now(), last_activity_at = now(), status = case when status = 'sent' then 'opened' else status end where id = $1`, [link.id]);
          await logLinkEvent(db, link, 'opened', ctx);
        }
        const verified = !needsCode(link.purpose) || (await hasSession(link.id, req.cookies[PORTAL_COOKIE]));
        return {
          ok: true, purpose: link.purpose, org_name: org?.name, status: link.status,
          needs_code: needsCode(link.purpose), verified, contact, answers_state: inactiveLinkAnswerState(link),
        };
      });
    } catch (e) {
      if (e instanceof ApiError && (e.status === 410 || e.status === 404)) {
        return {
          ok: false, reason: e.code, message: e.message, contact,
          answers_state: e instanceof InactiveLinkError ? e.answersState : 'unavailable',
        };
      }
      throw e;
    }
  });

  app.post('/portal/:kind/:token/code', { config: { rateLimit: { max: 5, timeWindow: '10 minutes' } }, schema: { params: Params } }, async (req) => {
    const { kind, token } = req.params as z.infer<typeof Params>;
    const link = await resolveToken(token, SEG[kind]);
    const ctx = portalCtx(req, link);
    return withTx(ctx, (db) => issueCode(db, link, ctx));
  });

  app.post('/portal/:kind/:token/verify', {
    config: { rateLimit: { max: 10, timeWindow: '10 minutes' } },
    schema: { params: Params, body: z.object({ code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code') }) },
  }, async (req, reply) => {
    const { kind, token } = req.params as z.infer<typeof Params>;
    const link = await resolveToken(token, SEG[kind]);
    const ctx = portalCtx(req, link);
    const session = await withTx(ctx, (db) => verifyCode(db, link, (req.body as any).code, ctx));
    reply.setCookie(PORTAL_COOKIE, session, { httpOnly: true, secure: config.isProd, sameSite: 'strict', path: '/', maxAge: 12 * 3600 });
    return { verified: true };
  });
}
