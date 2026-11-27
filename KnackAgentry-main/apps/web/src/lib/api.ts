/** Typed fetch wrapper. Errors are application/problem+json with a stable code (spec 8.5). */
export class ApiProblem extends Error {
  constructor(public status: number, public code: string, message: string, public fields?: { path: string; message: string }[]) {
    super(message);
  }
}

export function devUser(): string | null {
  try {
    return localStorage.getItem('kh_dev_user');
  } catch {
    return null;
  }
}

let authToken: string | null = null;
export function setAuthToken(t: string | null) {
  authToken = t;
}

export async function api<T = any>(path: string, init: RequestInit & { json?: unknown; idempotent?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json', ...(init.headers as Record<string, string>) };
  if (init.json !== undefined) headers['Content-Type'] = 'application/json';
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  const du = devUser();
  if (du) headers['X-Dev-User'] = du;
  if (init.idempotent || (init.method === 'POST' && !path.startsWith('/v1/portal'))) headers['Idempotency-Key'] = crypto.randomUUID();
  const res = await fetch(path, { ...init, headers, credentials: 'same-origin', body: init.json !== undefined ? JSON.stringify(init.json) : init.body });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiProblem(res.status, data?.code ?? 'error', data?.title ?? res.statusText, data?.fields);
  return data as T;
}

export const get = <T = any>(path: string) => api<T>(path);
export const post = <T = any>(path: string, json?: unknown) => api<T>(path, { method: 'POST', json: json ?? {} });
export const patch = <T = any>(path: string, json: unknown) => api<T>(path, { method: 'PATCH', json });
