// Secure links (spec 8.4)
export const LINK_PURPOSES = ['intake', 'approve', 'step_ok', 'request'] as const;
export type LinkPurpose = (typeof LINK_PURPOSES)[number];
export const LINK_STATUSES = ['sent', 'opened', 'in_progress', 'submitted', 'awaiting_decision', 'active', 'expired', 'revoked'] as const;
export type LinkStatus = (typeof LINK_STATUSES)[number];
export const LINK_EXPIRY_DAYS = [14, 30, 60] as const;
/** Purposes that require a 6-digit email code before opening. */
export const CODE_REQUIRED: readonly LinkPurpose[] = ['intake', 'approve'];
export const PORTAL_PATH: Record<LinkPurpose, string> = {
  intake: '/p/intake/',
  approve: '/p/approve/',
  step_ok: '/p/ok/',
  request: '/p/request/',
};
/** Phrases client-facing text may never contain (spec 1). */
export const BANNED_CLIENT_WORDS = ['guarantee', 'never lose data', 'fully compliant'];
