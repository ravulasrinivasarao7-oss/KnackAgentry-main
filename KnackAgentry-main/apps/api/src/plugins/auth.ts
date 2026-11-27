import type { FastifyRequest } from 'fastify';
import { CognitoJwtVerifier } from 'aws-jwt-verify';
import { STAFF_ROLES, type StaffRole } from '@kh/shared';
import { config } from '../config.js';
import { systemQuery, type Ctx } from '../db.js';
import { ApiError } from '../lib/errors.js';
import { staffAccountAllowed } from '../lib/seed-policy.js';

type Staff = { id: string; role: StaffRole; name: string; email: string };

let verifier: ReturnType<typeof CognitoJwtVerifier.create> | undefined;

/**
 * Staff auth. In AWS: Cognito (MFA enforced on the user pool) ID token in Authorization: Bearer.
 * Locally (AUTH_MODE=dev only): X-Dev-User: <email> picks a seeded staff user.
 */
export async function authenticateStaff(req: FastifyRequest): Promise<Staff> {
  let email: string | undefined;
  let sub: string | undefined;
  if (config.authMode === 'dev') {
    email = (req.headers['x-dev-user'] as string | undefined) ?? 'madhu@knackhook.com';
  } else {
    const h = req.headers.authorization;
    if (!h?.startsWith('Bearer ')) throw new ApiError(401, 'unauthenticated', 'Sign in required');
    verifier ??= CognitoJwtVerifier.create({ userPoolId: config.cognitoUserPoolId, tokenUse: 'id', clientId: config.cognitoClientId });
    try {
      const payload = await verifier.verify(h.slice(7));
      sub = payload.sub;
      email = String(payload.email ?? '');
    } catch {
      throw new ApiError(401, 'unauthenticated', 'Session expired. Sign in again.');
    }
  }
  const { rows } = await systemQuery<Staff & { active: boolean }>(
    `select id, role, name, email, active from staff_users where ${sub ? 'cognito_sub = $1 or ' : ''}lower(email) = lower($${sub ? 2 : 1})`,
    sub ? [sub, email] : [email],
  );
  const s = rows[0];
  if (!s || !s.active || !STAFF_ROLES.includes(s.role)) throw new ApiError(403, 'not_staff', 'This account has no access');
  if (!staffAccountAllowed(config.isProductionEnvironment, s.email, s.name, s.id)) throw new ApiError(403, 'not_staff', 'This account has no access');
  return s;
}

export function staffCtx(req: FastifyRequest, s: Staff): Ctx {
  return {
    actor: `staff:${s.id}`,
    userId: s.id,
    role: s.role,
    requestId: req.id,
    ip: req.ip,
    userAgent: req.headers['user-agent'],
  };
}

export function portalCtx(req: FastifyRequest, link: { id: string; organization_id: string }): Ctx {
  return {
    actor: `portal:${link.id}`,
    orgId: link.organization_id,
    requestId: req.id,
    ip: req.ip,
    userAgent: req.headers['user-agent'],
  };
}
