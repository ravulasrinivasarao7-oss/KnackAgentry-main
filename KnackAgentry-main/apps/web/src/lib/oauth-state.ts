type SessionStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const encode = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export function generateOAuthState(storage: SessionStore): string {
  const state = encode(globalThis.crypto.getRandomValues(new Uint8Array(32)));
  storage.setItem('kh_oauth_state', state);
  return state;
}

export function consumeOAuthState(received: string | null, storage: SessionStore): boolean {
  const expected = storage.getItem('kh_oauth_state');
  storage.removeItem('kh_oauth_state');
  return !!expected && !!received && /^[A-Za-z0-9_-]{43}$/.test(expected) && received === expected;
}

export async function withValidOAuthState<T>(
  received: string | null,
  storage: SessionStore,
  exchange: () => Promise<T>,
): Promise<{ valid: false } | { valid: true; value: T }> {
  if (!consumeOAuthState(received, storage)) return { valid: false };
  return { valid: true, value: await exchange() };
}

export function sameSiteReturnPath(next: string | null, origin: string): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || /[\\\u0000-\u001f\u007f-\u009f]/.test(next) || /%(?![0-9a-f]{2})/i.test(next)) return '/home';
  try {
    const decoded = decodeURIComponent(next);
    if (/[\\\u0000-\u001f\u007f-\u009f]/.test(decoded)) return '/home';
    const url = new URL(next, origin);
    const isAuthPath = ['/auth/callback', '/auth/error'].some((path) => url.pathname === path || url.pathname.startsWith(`${path}/`));
    if (url.origin !== origin || isAuthPath) return '/home';
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return '/home';
  }
}
