import type { HandlerResponse } from '../modes/mode-handlers.ts';
import { RateLimiter } from '../modes/rate-limit.ts';
import { rateSubjectFor, readRequestIdentity, type IdentitySource } from '../player/identity.ts';
import type { CommunityService } from './community-service.ts';

/**
 * SERVER-ONLY `GET /api/community[?date=YYYY-MM-DD]` (Phase 6F), as a plain function so every path is unit tested
 * without Hono or Reddit.
 *
 * The totals are public: a guest reads the same numbers as everyone, but has no contribution and can contribute
 * nothing (only signed-in saves ever reach the counters). The viewer is the trusted Devvit identity only; no query can
 * name a player. Responses carry counts and the viewer's own status, never an account id, a Redis key or another
 * player's record.
 */

export type CommunityHandlerDeps = {
  readonly source: IdentitySource;
  readonly service: CommunityService;
  readonly limiter: RateLimiter;
  readonly log?: (line: string) => void;
};

/** Per player a burst of 20, then one a second; logged-out visitors also share 40, then 5/s; overall 200, then 40/s. */
export function defaultCommunityLimiter(now: () => number): RateLimiter {
  return new RateLimiter({ capacity: 20, refillPerSecond: 1, maxKeys: 4000, now }, { capacity: 200, refillPerSecond: 40, now }, { capacity: 40, refillPerSecond: 5, now });
}

const NO_STORE = { 'Cache-Control': 'private, no-store' } as const;

function error(status: number, code: string, message: string, extra?: Readonly<Record<string, string>>): HandlerResponse {
  return { status, body: { status: 'error', code, message }, headers: { ...NO_STORE, ...extra } };
}

export async function handleCommunity(deps: CommunityHandlerDeps, query: { readonly date?: string | null | undefined }): Promise<HandlerResponse> {
  const log = deps.log ?? ((line: string) => console.info(line));
  const identity = readRequestIdentity(deps.source);
  const decision = deps.limiter.take(rateSubjectFor(identity));
  if (!decision.ok) {
    log(`[community] rate_limited viewer=${identity.kind === 'authenticated' ? 'signed_in' : 'guest'}`);
    return error(429, 'rate_limited', 'Refreshing very quickly. Please wait a moment.', { 'Retry-After': String(Math.max(1, Math.ceil(decision.retryAfterMs / 1000))) });
  }
  const raw = query.date;
  const date = raw === undefined || raw === null || raw === '' ? null : raw;
  if (date !== null && date.length > 10) return error(400, 'invalid_date', 'That is not a valid date.');
  const viewer = identity.kind === 'authenticated' ? { userId: identity.userId } : null;
  let outcome;
  try {
    outcome = await deps.service.view(date, viewer);
  } catch {
    log('[community] storage error');
    return error(503, 'storage_unavailable', 'Community totals could not be loaded right now. Please try again.', { 'Retry-After': '2' });
  }
  if (!outcome.ok) return error(outcome.status, outcome.code, outcome.message);
  return { status: 200, body: outcome.response, headers: NO_STORE };
}
