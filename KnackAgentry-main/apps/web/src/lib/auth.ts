import { setAuthToken } from './api';
import { sameSiteReturnPath, withValidOAuthState, generateOAuthState } from './oauth-state';

/**
 * Staff sign-in. In AWS, /config.json (written by the deploy) names the Cognito Hosted UI;
 * sign-in uses the authorization code flow with PKCE and MFA enforced on the user pool.
 * Locally there is no config.json, so the app runs in dev mode with a staff picker.
 */
type RuntimeConfig = { authMode: 'cognito' | 'dev'; cognitoDomain?: string; clientId?: string };
let cfg: RuntimeConfig = { authMode: 'dev' };

const b64url = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const redirectUri = () => `${location.origin}/auth/callback`;

function store(k: string, v: string | null) {
  try {
    if (v === null) sessionStorage.removeItem(k);
    else sessionStorage.setItem(k, v);
  } catch { /* storage unavailable: sign-in lasts for this page only */ }
}
function load(k: string) {
  try { return sessionStorage.getItem(k); } catch { return null; }
}

function storeRequired(k: string, value: string) {
  sessionStorage.setItem(k, value);
  if (sessionStorage.getItem(k) !== value) throw new Error('Browser session storage is required for secure sign-in');
}

function replacePath(path: string) {
  history.replaceState(null, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

function rejectOAuthCallback() {
  store('kh_id_token', null);
  store('kh_pkce', null);
  store('kh_oauth_state', null);
  store('kh_return', null);
  setAuthToken(null);
  replacePath('/auth/error');
}

export async function initAuth(): Promise<'ready' | 'redirecting'> {
  try {
    const r = await fetch('/config.json', { cache: 'no-store' });
    if (r.ok && r.headers.get('content-type')?.includes('json')) cfg = await r.json();
  } catch { /* dev */ }
  if (cfg.authMode !== 'cognito') return 'ready';

  if (location.pathname === '/auth/error') return 'ready';

  // Client links never need staff sign-in
  if (location.pathname.startsWith('/p/')) return 'ready';

  if (location.pathname === '/auth/callback') {
    const params = new URLSearchParams(location.search);
    const code = params.get('code');
    const verifier = load('kh_pkce');
    try {
      const callback = await withValidOAuthState(params.get('state'), sessionStorage, async () => {
        if (!code || !verifier) return null;
        const res = await fetch(`https://${cfg.cognitoDomain}/oauth2/token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ grant_type: 'authorization_code', client_id: cfg.clientId!, code, redirect_uri: redirectUri(), code_verifier: verifier }),
        });
        if (!res.ok) return null;
        return res.json() as Promise<{ id_token?: string }>;
      });
      if (!callback.valid || !callback.value?.id_token) {
        rejectOAuthCallback();
        return 'ready';
      }
      const back = sameSiteReturnPath(load('kh_return'), location.origin);
      store('kh_id_token', callback.value.id_token);
      store('kh_pkce', null);
      store('kh_return', null);
      replacePath(back);
    } catch (error) {
      console.error('OAuth callback failed', error);
      rejectOAuthCallback();
      return 'ready';
    }
  }
  const token = load('kh_id_token');
  if (token && !expired(token)) {
    setAuthToken(token);
    return 'ready';
  }
  await signIn();
  return 'redirecting';
}

function expired(jwt: string) {
  try {
    const p = JSON.parse(atob(jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return p.exp * 1000 < Date.now() + 60_000;
  } catch {
    return true;
  }
}

export async function signIn() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)).buffer);
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const returnPath = sameSiteReturnPath(`${location.pathname}${location.search}${location.hash}`, location.origin);
  storeRequired('kh_pkce', verifier);
  storeRequired('kh_return', returnPath);
  const state = generateOAuthState(sessionStorage);
  if (sessionStorage.getItem('kh_oauth_state') !== state) throw new Error('Could not persist OAuth state');
  const q = new URLSearchParams({ response_type: 'code', client_id: cfg.clientId!, redirect_uri: redirectUri(), scope: 'openid email profile', code_challenge_method: 'S256', code_challenge: challenge, state });
  location.assign(`https://${cfg.cognitoDomain}/oauth2/authorize?${q}`);
}

export function signOut() {
  store('kh_id_token', null);
  setAuthToken(null);
  if (cfg.authMode === 'cognito') {
    location.assign(`https://${cfg.cognitoDomain}/logout?client_id=${cfg.clientId}&logout_uri=${encodeURIComponent(location.origin + '/')}`);
  } else {
    location.reload();
  }
}

export const isDevAuth = () => cfg.authMode !== 'cognito';
