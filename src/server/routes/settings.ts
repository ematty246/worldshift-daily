import { Hono } from 'hono';
import type { Context } from 'hono';
import type { HandlerResponse } from '../../shared/modes/mode-handlers';
import { SettingsStore, defaultSettingsLimiter, handleGetSettings, handlePutSettings } from '../../shared/settings/settings';
import { devvitIdentity } from '../core/identity';
import { devvitProgressKV } from '../core/progress-kv';

/**
 * /api/settings: the signed-in player's preferences (audio, graphics, motion, environment time, weather). The player is
 * the trusted Devvit identity (never the body), every value is validated before it is stored, and the response
 * carries no account id.
 */

const deps = { source: devvitIdentity, store: new SettingsStore(devvitProgressKV), limiter: defaultSettingsLimiter(() => Date.now()) };

function send(c: Context, response: HandlerResponse): Response {
  for (const [name, value] of Object.entries(response.headers ?? {})) c.header(name, value);
  const status = response.status;
  return c.json(response.body, status === 200 ? 200 : status === 400 ? 400 : status === 401 ? 401 : status === 429 ? 429 : status === 503 ? 503 : 500);
}

function failure(c: Context): Response {
  c.header('Cache-Control', 'private, no-store');
  return c.json({ status: 'error', code: 'server_error', message: 'Your settings are temporarily unavailable.' }, 500);
}

export const settings = new Hono();

settings.get('/', async (c) => {
  try {
    return send(c, await handleGetSettings(deps));
  } catch {
    return failure(c);
  }
});

settings.put('/', async (c) => {
  try {
    const declared = Number(c.req.header('content-length') ?? '0');
    if (declared > 2048) return send(c, { status: 400, body: { status: 'error', code: 'bad_request', message: 'That request is too large.' }, headers: { 'Cache-Control': 'private, no-store' } });
    return send(c, await handlePutSettings(deps, await c.req.text()));
  } catch {
    return failure(c);
  }
});
