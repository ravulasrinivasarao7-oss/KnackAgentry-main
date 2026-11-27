import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { CODE_REQUIRED, PORTAL_PATH, type LinkPurpose } from '@kh/shared';
import { config } from '../config.js';
import { systemQuery, type Ctx, type Db } from '../db.js';
import { audit, queueMail } from './audit.js';
import { ApiError } from './errors.js';

/** Secure links (spec 8.4): 32 random bytes, base64url, only the SHA-256 hash is stored. */
export const sha256 = (s: string) => createHash('sha256').update(s).digest();
export const newToken = () => randomBytes(32).toString('base64url');

export function portalUrl(purpose: LinkPurpose, token: string) {
  return `${config.publicBaseUrl}${PORTAL_PATH[purpose]}${token}`;
}

export async function createLink(
  db: Db,
  ctx: Ctx,
  args: { orgId: string; contactId?: string | null; purpose: LinkPurpose; expiryDays?: number | null; settings?: Record<string, unknown>; refId?: string | null; email?: boolean },
) {
  const token = newToken();
  const expires = args.purpose === 'request' || !args.expiryDays ? null : new Date(Date.now() + args.expiryDays * 86400_000);
  const status = args.purpose === 'request' ? 'active' : 'sent';
  const { rows } = await db.query(
    `insert into client_links (organization_id, contact_id, purpose, token_hash, status, expires_at, settings, ref_id, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
    [args.orgId, args.contactId ?? null, args.purpose, sha256(token), status, expires, JSON.stringify(args.settings ?? {}), args.refId ?? null, ctx.userId ?? null],
  );
  const link = rows[0];
  await db.query(`insert into link_events (organization_id, link_id, kind, ip, user_agent) values ($1,$2,'created',$3,$4)`, [args.orgId, link.id, ctx.ip ?? null, ctx.userAgent ?? null]);
  await audit(db, ctx, args.orgId, 'link.create', 'client_link', link.id, null, { purpose: args.purpose });
  const url = portalUrl(args.purpose, token);
  if (args.email !== false && args.contactId) {
    const c = (await db.query(`select name, email from contacts where id = $1`, [args.contactId])).rows[0];
    if (c?.email) {
      await queueMail(db, args.orgId, { to: c.email, template: `link_${args.purpose}`, data: { name: c.name, url } });
      await db.query(`insert into link_events (organization_id, link_id, kind) values ($1,$2,'emailed')`, [args.orgId, link.id]);
    }
  }
  return { link: publicLink(link), token, url };
}

export function publicLink(l: any) {
  const { token_hash, ...rest } = l;
  return rest;
}

export type SavedAnswersState = 'saved' | 'unsaved' | 'unavailable';
export type ResolvedLink = {
  id: string; organization_id: string; purpose: LinkPurpose; status: string; ref_id: string | null; contact_id: string | null;
  progress: number; uses: number;
};

export function inactiveLinkAnswerState(link: Pick<ResolvedLink, 'purpose' | 'progress' | 'uses'>): SavedAnswersState {
  if (link.purpose === 'intake') return Number(link.progress) > 0 ? 'saved' : 'unsaved';
  if (link.purpose === 'request') return Number(link.uses) > 0 ? 'saved' : 'unsaved';
  return 'unavailable';
}

export class InactiveLinkError extends ApiError {
  constructor(code: string, message: string, public answersState: SavedAnswersState) {
    super(410, code, message);
  }
}

/**
 * Resolve a token to its link. Runs outside RLS because the organization is not known yet.
 * Revoked/expired links raise 410 so the portal shows the friendly page.
 */
export async function resolveToken(token: string, purpose: LinkPurpose): Promise<ResolvedLink> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new ApiError(404, 'link_not_found', 'This link is not valid');
  const { rows } = await systemQuery(`select id, organization_id, purpose, status, expires_at, ref_id, contact_id, progress, uses from client_links where token_hash = $1`, [sha256(token)]);
  const l = rows[0];
  if (!l || l.purpose !== purpose) throw new ApiError(404, 'link_not_found', 'This link is not valid');
  if (l.status === 'revoked') throw new InactiveLinkError('link_revoked', 'This link has been replaced or turned off', inactiveLinkAnswerState(l));
  if (l.status === 'expired') throw new InactiveLinkError('link_expired', 'This link has expired', inactiveLinkAnswerState(l));
  if (l.expires_at && new Date(l.expires_at) < new Date()) {
    if (l.status !== 'expired') {
      await systemQuery(`update client_links set status = 'expired' where id = $1`, [l.id]);
      await systemQuery(`insert into link_events (organization_id, link_id, kind) values ($1,$2,'expired')`, [l.organization_id, l.id]);
    }
    throw new InactiveLinkError('link_expired', 'This link has expired', inactiveLinkAnswerState(l));
  }
  return l;
}

export const needsCode = (purpose: LinkPurpose) => CODE_REQUIRED.includes(purpose);

/** Issue a 6-digit email code: valid 10 minutes, 5 tries, then a 15-minute lock. */
export async function issueCode(db: Db, link: ResolvedLink, ctx: Ctx): Promise<{ sentTo: string; devCode?: string }> {
  const lock = (await db.query(`select locked_until from link_codes where link_id = $1 and locked_until > now() order by created_at desc limit 1`, [link.id])).rows[0];
  if (lock) throw new ApiError(429, 'code_locked', 'Too many tries. Please wait 15 minutes and try again.');
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  await db.query(`insert into link_codes (organization_id, link_id, code_hash, expires_at) values ($1,$2,$3, now() + interval '10 minutes')`, [link.organization_id, link.id, sha256(code + link.id)]);
  const c = (await db.query(`select name, email from contacts where id = $1`, [link.contact_id])).rows[0];
  if (c?.email) await queueMail(db, link.organization_id, { to: c.email, template: 'link_code', data: { code } });
  await db.query(`insert into link_events (organization_id, link_id, kind, ip, user_agent) values ($1,$2,'code_sent',$3,$4)`, [link.organization_id, link.id, ctx.ip, ctx.userAgent]);
  const masked = c?.email ? c.email.replace(/^(.).*(@.*)$/, '$1•••$2') : 'the contact on file';
  return { sentTo: masked, devCode: config.authMode === 'dev' ? code : undefined };
}

export async function verifyCode(db: Db, link: ResolvedLink, code: string, ctx: Ctx): Promise<string> {
  const row = (await db.query(`select * from link_codes where link_id = $1 and used_at is null order by created_at desc limit 1`, [link.id])).rows[0];
  if (!row) throw new ApiError(400, 'code_missing', 'Ask for a new code');
  if (row.locked_until && new Date(row.locked_until) > new Date()) throw new ApiError(429, 'code_locked', 'Too many tries. Please wait 15 minutes and try again.');
  if (new Date(row.expires_at) < new Date()) throw new ApiError(400, 'code_expired', 'This code has expired. Ask for a new one.');
  const ok = timingSafeEqual(Buffer.from(row.code_hash), sha256(code + link.id));
  if (!ok) {
    const attempts = row.attempts + 1;
    const locked = attempts >= 5;
    await db.query(`update link_codes set attempts = $2, locked_until = case when $3 then now() + interval '15 minutes' else null end where id = $1`, [row.id, attempts, locked]);
    await db.query(`insert into link_events (organization_id, link_id, kind, ip, user_agent, detail) values ($1,$2,$3,$4,$5,$6)`, [link.organization_id, link.id, locked ? 'code_locked' : 'code_failed', ctx.ip, ctx.userAgent, JSON.stringify({ attempts })]);
    throw new ApiError(400, locked ? 'code_locked' : 'code_wrong', locked ? 'Too many tries. Please wait 15 minutes.' : `That code is not right. ${5 - attempts} tries left.`);
  }
  await db.query(`update link_codes set used_at = now() where id = $1`, [row.id]);
  const session = newToken();
  await db.query(`insert into portal_sessions (organization_id, link_id, session_hash, expires_at) values ($1,$2,$3, now() + interval '12 hours')`, [link.organization_id, link.id, sha256(session)]);
  await db.query(`insert into link_events (organization_id, link_id, kind, ip, user_agent) values ($1,$2,'verified',$3,$4)`, [link.organization_id, link.id, ctx.ip, ctx.userAgent]);
  return session;
}

export async function hasSession(linkId: string, session: string | undefined): Promise<boolean> {
  if (!session) return false;
  const { rows } = await systemQuery(`select 1 from portal_sessions where link_id = $1 and session_hash = $2 and expires_at > now()`, [linkId, sha256(session)]);
  return rows.length > 0;
}

export async function logLinkEvent(db: Db, link: { id: string; organization_id: string }, kind: string, ctx: Ctx, detail: Record<string, unknown> = {}) {
  await db.query(`insert into link_events (organization_id, link_id, kind, ip, user_agent, detail) values ($1,$2,$3,$4,$5,$6)`, [link.organization_id, link.id, kind, ctx.ip ?? null, ctx.userAgent ?? null, JSON.stringify(detail)]);
}
