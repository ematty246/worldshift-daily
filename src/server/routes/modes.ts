import { Hono } from 'hono';
import type { Context } from 'hono';
import { DEFAULT_LAUNCH_DATE } from '../../shared/daily/daily-challenge';
import { handleArchiveChallenge, handleArchiveList, handlePractice, type HandlerResponse } from '../../shared/modes/mode-handlers';
import { ModeService } from '../../shared/modes/mode-service';
import { currentRateSubject } from '../core/identity';

/**
 * GET /api/archive?page=N          finished daily challenges, newest first
 * GET /api/archive/:date           one finished challenge (400/403/404/409 outside the allowed range)
 * GET /api/practice?difficulty=&code=   a generated practice puzzle (rate limited)
 *
 * All the logic lives in `shared/modes` (unit tested); these routes only read
 * the request and write the response. Responses never contain solutions.
 *
 * Rate limits are charged to the trusted Devvit identity (Reddit user id, or
 * Reddit's logged-out id plus a shared anonymous pool), never to anything the
 * client sends.
 */

function readLaunchDate(): string {
  try {
    return process.env['WORLDSHIFT_LAUNCH_DATE'] ?? DEFAULT_LAUNCH_DATE;
  } catch {
    return DEFAULT_LAUNCH_DATE;
  }
}

export const modeService = new ModeService({ launchDate: readLaunchDate() });

function send(c: Context, response: HandlerResponse): Response {
  const headers: Readonly<Record<string, string>> = response.headers ?? {};
  for (const [name, value] of Object.entries(headers)) c.header(name, value);
  return c.json(response.body, response.status === 200 ? 200 : response.status === 400 ? 400 : response.status === 403 ? 403 : response.status === 404 ? 404 : response.status === 409 ? 409 : response.status === 429 ? 429 : 500);
}

/** Pre-generates the newest archive days in the background after startup. Failures are logged, never fatal. */
export function warmArchive(): void {
  setTimeout(() => {
    modeService.warm().catch((error: unknown) => console.error('Archive warm-up failed:', error));
  }, 0);
}

export const archive = new Hono();
archive.get('/', async (c) => send(c, await handleArchiveList(modeService, c.req.query('page'))));
archive.get('/:date', async (c) => {
  try {
    return send(c, await handleArchiveChallenge(modeService, c.req.param('date'), currentRateSubject()));
  } catch (error) {
    console.error('Archive error:', error);
    c.header('Cache-Control', 'no-store');
    return c.json({ status: 'error', code: 'server_error', message: 'That challenge could not be prepared.' }, 500);
  }
});

export const practice = new Hono();
practice.get('/', async (c) => {
  try {
    return send(c, await handlePractice(modeService, { difficulty: c.req.query('difficulty'), code: c.req.query('code') }, currentRateSubject()));
  } catch (error) {
    console.error('Practice error:', error);
    c.header('Cache-Control', 'no-store');
    return c.json({ status: 'error', code: 'server_error', message: 'A practice puzzle could not be prepared.' }, 500);
  }
});
