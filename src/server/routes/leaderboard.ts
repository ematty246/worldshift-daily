import { Hono } from 'hono';
import type { Context } from 'hono';
import type { HandlerResponse } from '../../shared/modes/mode-handlers';
import { defaultLeaderboardLimiter, handleLeaderboard } from '../../shared/leaderboard/leaderboard-handlers';
import { LeaderboardService } from '../../shared/leaderboard/leaderboard-service';
import { devvitIdentity } from '../core/identity';
import { devvitProgressKV } from '../core/progress-kv';
import { modeService } from './modes';

/**
 * GET /api/leaderboard: daily and weekly rankings (Phase 6D). All logic lives in `shared/leaderboard` (unit tested).
 * The service is shared with /api/progress, which writes board rows in its competitive transaction and drops this
 * instance's cached pages after each write.
 */

export const leaderboardService = new LeaderboardService({ kv: devvitProgressKV, launchDate: modeService.launchDate.key, cacheCapacity: 0 });
const deps = { source: devvitIdentity, service: leaderboardService, limiter: defaultLeaderboardLimiter(() => Date.now()) };

function send(c: Context, response: HandlerResponse): Response {
  for (const [name, value] of Object.entries(response.headers ?? {})) c.header(name, value);
  const status = response.status;
  return c.json(response.body, status === 200 ? 200 : status === 400 ? 400 : status === 403 ? 403 : status === 404 ? 404 : status === 429 ? 429 : status === 503 ? 503 : 500);
}

export const leaderboard = new Hono();

leaderboard.get('/', async (c) => {
  try {
    return send(c, await handleLeaderboard(deps, { kind: c.req.query('kind'), date: c.req.query('date'), week: c.req.query('week'), page: c.req.query('page') }));
  } catch (error) {
    console.error('Leaderboard error:', error instanceof Error ? error.message : 'unknown');
    c.header('Cache-Control', 'private, no-store');
    return c.json({ status: 'error', code: 'server_error', message: 'The leaderboard is temporarily unavailable.' }, 500);
  }
});
