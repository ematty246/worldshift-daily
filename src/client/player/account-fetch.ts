// One grant per open game. A tab holding an erased grant must never renew it
// automatically and replay its pending saves into a newly created profile.
import { requiresPlayerSession } from '../../shared/player/account-routes';

let session: Promise<string | null> | undefined;

async function readGrant() {
  const response = await fetch('/api/privacy/session', { method: 'POST', cache: 'no-store' });
  if (!response.ok) throw new Error('Player session unavailable');
  const body: unknown = await response.json();
  if (!body || typeof body !== 'object' || !('token' in body) || (body.token !== null && typeof body.token !== 'string'))
    throw new Error('Invalid player session');
  return body.token;
}

export async function accountFetch(url: string, init: RequestInit) {
  if (!requiresPlayerSession(url)) return fetch(url, init);
  session ??= readGrant().catch((error: unknown) => { session = undefined; throw error; });
  const token = await session;
  const headers = new Headers(init.headers);
  if (token) headers.set('X-WorldShift-Session', token);
  return fetch(url, { ...init, headers });
}
