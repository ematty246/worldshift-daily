import type { HandlerResponse } from '../modes/mode-handlers.ts';
import { RateLimiter } from '../modes/rate-limit.ts';
import { rateSubjectFor, readRequestIdentity, requireCompetitor, type IdentitySource } from '../player/identity.ts';
import type { StatsService } from './stats-service.ts';

/**
 * SERVER-ONLY `GET /api/stats` (Phase 6E), as a plain function so every path is unit tested without Hono or Reddit.
 *
 * Statistics and achievements are the player's own: the record is chosen by the trusted Devvit identity alone (the
 * handler reads no query or body), guests get 401 and nothing is created for them, and the response carries no account
 * id, entry or action list.
 */

export type StatsHandlerDeps = {
  readonly source: IdentitySource;
  readonly service: StatsService;
  readonly limiter: RateLimiter;
  readonly log?: (line: string) => void;
};

/** Per player a burst of 10, then one every 2 s; overall 100, then 20/s. */
export function defaultStatsLimiter(now: () => number): RateLimiter {
  return new RateLimiter({ capacity: 10, refillPerSecond: 0.5, maxKeys: 4000, now }, { capacity: 100, refillPerSecond: 20, now });
}

const NO_STORE = { 'Cache-Control': 'private, no-store' } as const;

function error(status: number, code: string, message: string, extra?: Readonly<Record<string, string>>): HandlerResponse {
  return { status, body: { status: 'error', code, message }, headers: { ...NO_STORE, ...extra } };
}

export async function handleStats(deps: StatsHandlerDeps): Promise<HandlerResponse> {
  const log = deps.log ?? ((line: string) => console.info(line));
  const identity = readRequestIdentity(deps.source);
  const decision = deps.limiter.take(rateSubjectFor(identity));
  if (!decision.ok) {
    log('[stats] rate_limited');
    return error(429, 'rate_limited', 'Refreshing very quickly. Please wait a moment.', { 'Retry-After': String(Math.max(1, Math.ceil(decision.retryAfterMs / 1000))) });
  }
  const competitor = requireCompetitor(identity);
  if (!competitor.ok) {
    const message = competitor.code === 'login_required' ? 'Log in to Reddit to track statistics and earn achievements.' : competitor.message;
    return error(competitor.status, competitor.code, message);
  }
  try {
    return { status: 200, body: await deps.service.get(competitor.userId), headers: NO_STORE };
  } catch {
    log('[stats] storage error');
    return error(503, 'storage_unavailable', 'Your statistics could not be loaded right now. Please try again.', { 'Retry-After': '2' });
  }
}
