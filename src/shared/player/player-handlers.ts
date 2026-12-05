import type { HandlerResponse } from '../modes/mode-handlers.ts';
import { RateLimiter } from '../modes/rate-limit.ts';
import { DEFAULT_IDENTITY_TIMEOUT_MS, rateSubjectFor, readRequestIdentity, resolvePlayerDetailed, settleWithin, type IdentitySource } from './identity.ts';
import { PLAYER_API_VERSION, type CurrentPlayer, type PlayerNotice, type PublicProfile } from './player.ts';
import type { PlayerProfileStore } from './profile-store.ts';

/**
 * SERVER-ONLY `GET /api/player` (Phase 6A), as a plain function so it is unit
 * tested without a web framework or a Reddit connection.
 *
 * The handler receives no request object at all: identity can only come from
 * the injected `IdentitySource` (the Devvit context), so a query string,
 * body or header sent by a client has nothing to influence.
 */

export type PlayerHandlerDeps = {
  readonly source: IdentitySource;
  readonly profiles: PlayerProfileStore;
  readonly limiter: RateLimiter;
  readonly now?: () => number;
  readonly timeoutMs?: number;
  /**
   * Diagnostic log (default `console.info`, visible with `devvit logs`). Lines carry categories only:
   * never a user id, username, logged-out id or avatar path.
   */
  readonly log?: (line: string) => void;
};

/** The endpoint may call the Reddit API: per player a burst of 6, then one every 5 s; overall 60, then 15/s. */
export function defaultPlayerLimiter(now: () => number): RateLimiter {
  return new RateLimiter(
    { capacity: 6, refillPerSecond: 0.2, maxKeys: 2000, now },
    { capacity: 60, refillPerSecond: 15, now },
    { capacity: 30, refillPerSecond: 5, now },
  );
}

const NO_STORE = { 'Cache-Control': 'private, no-store' } as const;

function error(status: number, code: string, message: string, extra?: Readonly<Record<string, string>>): HandlerResponse {
  return { status, body: { status: 'error', code, message }, headers: { ...NO_STORE, ...extra } };
}

export async function handleCurrentPlayer(deps: PlayerHandlerDeps): Promise<HandlerResponse> {
  const now = deps.now ?? (() => Date.now());
  const timeoutMs = deps.timeoutMs ?? DEFAULT_IDENTITY_TIMEOUT_MS;
  const log = deps.log ?? ((line: string) => console.info(line));
  const request = readRequestIdentity(deps.source);
  const decision = deps.limiter.take(rateSubjectFor(request));
  if (!decision.ok) {
    log(`[player] rate_limited identity=${request.kind}`);
    return error(429, 'rate_limited', 'Please wait a moment before refreshing your profile.', { 'Retry-After': String(Math.max(1, Math.ceil(decision.retryAfterMs / 1000))) });
  }

  const resolved = await resolvePlayerDetailed(deps.source, timeoutMs);
  if (resolved.kind === 'unavailable') {
    log('[player] identity=unavailable (the Devvit request context could not be read)');
    return error(503, 'identity_unavailable', 'Your Reddit profile could not be loaded right now.');
  }

  const serverTime = new Date(now()).toISOString();
  if (resolved.kind === 'anonymous') {
    const loid = request.kind === 'anonymous' && request.loid ? 'present' : 'absent';
    log(`[player] identity=anonymous reason=${resolved.reason} loid=${loid}`);
    const body: CurrentPlayer = { apiVersion: PLAYER_API_VERSION, status: 'anonymous', player: null, canCompete: false, profile: null, notices: [], serverTime };
    return { status: 200, body, headers: NO_STORE };
  }

  const notices = new Set<PlayerNotice>(resolved.notices);
  let profile: PublicProfile | null = null;
  const stored = await settleWithin(
    Promise.resolve().then(() => deps.profiles.getOrCreate(resolved.userId, now())),
    timeoutMs,
    null,
  );
  if (stored) profile = { memberSince: stored.createdAt.slice(0, 10) };
  else notices.add('profile_unavailable');

  const d = resolved.diagnostics;
  log(
    `[player] identity=authenticated username=${d.username} avatar=${d.avatar}` +
      (d.rejectedAvatarHost ? ` rejected_host=${d.rejectedAvatarHost}` : '') +
      ` profile=${stored ? 'ok' : 'unavailable'}`,
  );

  // Built field by field: the Reddit user id and logged-out id never leave the server.
  const body: CurrentPlayer = {
    apiVersion: PLAYER_API_VERSION,
    status: 'authenticated',
    player: { username: resolved.username, avatarUrl: resolved.avatarUrl },
    canCompete: true,
    profile,
    notices: [...notices],
    serverTime,
  };
  return { status: 200, body, headers: NO_STORE };
}
