import { Hono } from 'hono';
import type { Context } from 'hono';
import type { HandlerResponse } from '../../shared/modes/mode-handlers';
import { defaultStatsLimiter, handleStats } from '../../shared/stats/stats-handlers';
import { StatsService } from '../../shared/stats/stats-service';
import { devvitIdentity } from '../core/identity';
import { devvitProgressKV } from '../core/progress-kv';
import { puzzleSource } from '../core/puzzles';
import { modeService } from './modes';

/**
 * GET /api/stats: the signed-in player's own statistics and achievements (Phase 6E). All logic lives in `shared/stats`
 * (unit tested). The service is shared with /api/progress, which updates statistics inside its competitive transaction.
 */

export const statsService = new StatsService({
  kv: devvitProgressKV,
  launchDate: modeService.launchDate.key,
  ratings: async (date) => {
    const found = await puzzleSource.resolve('daily', { kind: 'dated', date }, `daily-${date}`, 'load', Date.now());
    return found.ok ? { gold: found.rating.gold, provenOptimal: found.rating.provenOptimal } : null;
  },
});
const deps = { source: devvitIdentity, service: statsService, limiter: defaultStatsLimiter(() => Date.now()) };

function send(c: Context, response: HandlerResponse): Response {
  for (const [name, value] of Object.entries(response.headers ?? {})) c.header(name, value);
  const status = response.status;
  return c.json(response.body, status === 200 ? 200 : status === 401 ? 401 : status === 429 ? 429 : status === 503 ? 503 : 500);
}

export const stats = new Hono();

stats.get('/', async (c) => {
  try {
    return send(c, await handleStats(deps));
  } catch (error) {
    console.error('Stats error:', error instanceof Error ? error.message : 'unknown');
    c.header('Cache-Control', 'private, no-store');
    return c.json({ status: 'error', code: 'server_error', message: 'Statistics are temporarily unavailable.' }, 500);
  }
});
