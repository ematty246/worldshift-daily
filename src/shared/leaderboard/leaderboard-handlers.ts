import type { HandlerResponse } from '../modes/mode-handlers.ts';
import { RateLimiter } from '../modes/rate-limit.ts';
import { rateSubjectFor, readDisplay, readRequestIdentity, type IdentitySource } from '../player/identity.ts';
import { LEADERBOARD_KINDS, MAX_LEADERBOARD_PAGE } from './leaderboard.ts';
import type { LeaderboardService } from './leaderboard-service.ts';

/**
 * SERVER-ONLY `GET /api/leaderboard?kind=daily|weekly[&date=YYYY-MM-DD | &week=YYYY-Www][&page=N]`, as a plain
 * function so every path is unit tested without Hono or Reddit.
 *
 * Boards are public to read: a guest sees the same rows as everyone, but has no personal rank. The viewer is the
 * trusted Devvit identity only; nothing in the query can name a player. Reads are rate limited, bounded to 20 rows
 * and never return account ids, actions or solutions.
 */

export type LeaderboardHandlerDeps = {
  readonly source: IdentitySource;
  readonly service: LeaderboardService;
  readonly limiter: RateLimiter;
  readonly log?: (line: string) => void;
};

/** Per player a burst of 20, then one a second; logged-out visitors also share 40, then 5/s; overall 200, then 40/s. */
export function defaultLeaderboardLimiter(now: () => number): RateLimiter {
  return new RateLimiter({ capacity: 20, refillPerSecond: 1, maxKeys: 4000, now }, { capacity: 200, refillPerSecond: 40, now }, { capacity: 40, refillPerSecond: 5, now });
}

const NO_STORE = { 'Cache-Control': 'private, no-store' } as const;

function error(status: number, code: string, message: string, extra?: Readonly<Record<string, string>>): HandlerResponse {
  return { status, body: { status: 'error', code, message }, headers: { ...NO_STORE, ...extra } };
}

export type LeaderboardQuery = {
  readonly kind?: string | null | undefined;
  readonly date?: string | null | undefined;
  readonly week?: string | null | undefined;
  readonly page?: string | null | undefined;
};

export async function handleLeaderboard(deps: LeaderboardHandlerDeps, query: LeaderboardQuery): Promise<HandlerResponse> {
  const log = deps.log ?? ((line: string) => console.info(line));
  const identity = readRequestIdentity(deps.source);
  const decision = deps.limiter.take(rateSubjectFor(identity));
  if (!decision.ok) {
    log(`[leaderboard] rate_limited viewer=${identity.kind === 'authenticated' ? 'signed_in' : 'guest'}`);
    return error(429, 'rate_limited', 'Refreshing very quickly. Please wait a moment.', { 'Retry-After': String(Math.max(1, Math.ceil(decision.retryAfterMs / 1000))) });
  }
  const kind = LEADERBOARD_KINDS.find((k) => k === query.kind);
  if (!kind) return error(400, 'invalid_kind', 'Choose the daily or the weekly leaderboard.');
  let page = 0;
  if (query.page !== undefined && query.page !== null && query.page !== '') {
    if (!/^\d{1,3}$/.test(query.page) || Number(query.page) > MAX_LEADERBOARD_PAGE) return error(400, 'invalid_page', 'That page number is not valid.');
    page = Number(query.page);
  }
  const raw = kind === 'daily' ? query.date : query.week;
  const key = raw === undefined || raw === null || raw === '' ? null : raw;
  if (key !== null && key.length > 12) return error(400, 'invalid_period', 'That period is not valid.');

  // Only a verified Reddit account has a place on a board; the name shown is the one in the trusted context.
  const viewer = identity.kind === 'authenticated' ? { userId: identity.userId, display: readDisplay(deps.source) } : null;
  let outcome;
  try {
    outcome = await deps.service.view({ kind, key, page }, viewer);
  } catch {
    log('[leaderboard] storage error');
    return error(503, 'storage_unavailable', 'The leaderboard could not be loaded right now. Please try again.', { 'Retry-After': '2' });
  }
  if (!outcome.ok) return error(outcome.status, outcome.code, outcome.message);
  return { status: 200, body: outcome.response, headers: NO_STORE };
}
