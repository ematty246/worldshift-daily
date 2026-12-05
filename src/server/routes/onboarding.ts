import { Hono } from 'hono';
import type { Context } from 'hono';
import type { HandlerResponse } from '../../shared/modes/mode-handlers';
import { OnboardingStore, defaultOnboardingLimiter, handleGetOnboarding, handleRecordOnboarding } from '../../shared/onboarding/onboarding';
import { devvitIdentity } from '../core/identity';
import { devvitProgressKV } from '../core/progress-kv';

/**
 * /api/onboarding: whether the signed-in player has already completed or dismissed the first-time tutorial. The
 * player is the trusted Devvit identity (never the body), and the response carries no account id.
 */

const deps = { source: devvitIdentity, store: new OnboardingStore(devvitProgressKV), limiter: defaultOnboardingLimiter(() => Date.now()) };

function send(c: Context, response: HandlerResponse): Response {
  for (const [name, value] of Object.entries(response.headers ?? {})) c.header(name, value);
  const status = response.status;
  return c.json(response.body, status === 200 ? 200 : status === 400 ? 400 : status === 401 ? 401 : status === 429 ? 429 : status === 503 ? 503 : 500);
}

function failure(c: Context): Response {
  c.header('Cache-Control', 'private, no-store');
  return c.json({ status: 'error', code: 'server_error', message: 'Your tutorial progress is temporarily unavailable.' }, 500);
}

export const onboarding = new Hono();

onboarding.get('/', async (c) => {
  try {
    return send(c, await handleGetOnboarding(deps));
  } catch {
    return failure(c);
  }
});

onboarding.post('/', async (c) => {
  try {
    const declared = Number(c.req.header('content-length') ?? '0');
    if (declared > 1024) return send(c, { status: 400, body: { status: 'error', code: 'bad_request', message: 'That request is too large.' }, headers: { 'Cache-Control': 'private, no-store' } });
    return send(c, await handleRecordOnboarding(deps, await c.req.text()));
  } catch {
    return failure(c);
  }
});
