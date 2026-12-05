import { SHARED_ANONYMOUS_KEY, type RateSubject } from '../modes/rate-limit.ts';
import { normalizeAvatarUrl, urlHost, USERNAME_PATTERN, type PlayerNotice } from './player.ts';

/**
 * SERVER-ONLY: who is making this request (Phase 6A).
 *
 * Identity comes exclusively from an `IdentitySource`, which in production
 * reads the Devvit server request context (`context.userId`, `username`,
 * `snoovatar`, `loid`, filled by the Devvit runtime from Reddit's request
 * metadata) and the Reddit API (`reddit.getCurrentUser`,
 * `reddit.getSnoovatarUrl`). Nothing a client puts in a query, body or its own
 * header is ever consulted, so a client cannot claim to be someone else.
 *
 * Everything degrades gracefully:
 *   - no user in the context            -> anonymous (can play, cannot compete)
 *   - a malformed user id               -> anonymous (logged, never trusted)
 *   - the context cannot be read at all -> `unavailable` (the endpoint answers 503)
 *   - Reddit API slow or failing        -> still authenticated by id; username or avatar may be null
 */

export type ContextSnapshot = {
  readonly userId: string | undefined;
  readonly username: string | undefined;
  readonly snoovatar: string | undefined;
  readonly loid: string | undefined;
};

export type RedditUserSummary = { readonly id: string; readonly username: string };

export type IdentitySource = {
  /** The trusted request context. May throw when no request context exists. */
  readContext(): ContextSnapshot;
  /** `reddit.getCurrentUser()`; undefined when logged out. May throw or be slow. */
  fetchCurrentUser(): Promise<RedditUserSummary | undefined>;
  /** `reddit.getSnoovatarUrl(username)`; undefined when the player has no snoovatar. May throw. */
  fetchSnoovatar(username: string): Promise<string | undefined>;
};

/** Cheap, synchronous, no API calls: enough for rate limiting and the competitive gate. */
export type RequestIdentity =
  | { readonly kind: 'authenticated'; readonly userId: string }
  | { readonly kind: 'anonymous'; readonly loid: string | null; readonly reason: 'logged_out' | 'invalid_identity' }
  | { readonly kind: 'unavailable' };

/** `ResolvedPlayer` plus, when authenticated, where each piece came from (for server logs only). */
export type DetailedPlayer =
  | (Extract<ResolvedPlayer, { kind: 'authenticated' }> & { readonly diagnostics: IdentityDiagnostics })
  | Exclude<ResolvedPlayer, { kind: 'authenticated' }>;

export type ResolvedPlayer =
  | {
      readonly kind: 'authenticated';
      readonly userId: string;
      readonly username: string | null;
      readonly avatarUrl: string | null;
      readonly notices: readonly PlayerNotice[];
    }
  | { readonly kind: 'anonymous'; readonly reason: 'logged_out' | 'invalid_identity' }
  | { readonly kind: 'unavailable' };

/** Reddit account ids are `t2_` followed by a base-36 id. */
export const REDDIT_USER_ID_PATTERN = /^t2_[a-z0-9]{1,24}$/;
const LOID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
export const DEFAULT_IDENTITY_TIMEOUT_MS = 2500;

export function isRedditUserId(value: unknown): value is string {
  return typeof value === 'string' && REDDIT_USER_ID_PATTERN.test(value);
}

function cleanUsername(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/^u\//, '');
  return USERNAME_PATTERN.test(trimmed) ? trimmed : null;
}

/**
 * Where each piece of the profile came from, for server logs. Never contains a user id, username, logged-out
 * id or URL path: only categories and, for a rejected avatar, the host name.
 */
export type IdentityDiagnostics = {
  readonly username: 'context' | 'reddit_api' | 'missing' | 'api_failed' | 'api_other_account';
  /** `none`: Reddit reports no Snoovatar for this account. `rejected`: a URL that is not a Reddit image host. */
  readonly avatar: 'context' | 'reddit_api' | 'none' | 'rejected' | 'api_failed' | 'skipped_no_username';
  readonly rejectedAvatarHost: string | null;
};

type AvatarCheck = { readonly url: string | null; readonly rejectedHost: string | null };

function checkAvatar(value: unknown): AvatarCheck {
  if (typeof value !== 'string' || value.trim() === '') return { url: null, rejectedHost: null };
  const url = normalizeAvatarUrl(value);
  return url ? { url, rejectedHost: null } : { url: null, rejectedHost: urlHost(value) };
}

function safeContext(source: IdentitySource): ContextSnapshot | null {
  try {
    return source.readContext();
  } catch {
    return null;
  }
}

/** The identity of the current request from the trusted context alone. */
/** What a leaderboard may show about the current player. Both parts are validated; either may be null. */
export type PlayerDisplay = { readonly username: string | null; readonly avatarUrl: string | null };

/**
 * The current player's display name and avatar from the trusted request context alone (no Reddit API call, so it is
 * cheap enough for every leaderboard request). Null when there is no usable context.
 */
export function readDisplay(source: IdentitySource): PlayerDisplay | null {
  const snapshot = safeContext(source);
  if (!snapshot) return null;
  return { username: cleanUsername(snapshot.username), avatarUrl: checkAvatar(snapshot.snoovatar).url };
}

export function readRequestIdentity(source: IdentitySource): RequestIdentity {
  const snapshot = safeContext(source);
  if (!snapshot) return { kind: 'unavailable' };
  const loid = typeof snapshot.loid === 'string' && LOID_PATTERN.test(snapshot.loid) ? snapshot.loid : null;
  if (snapshot.userId === undefined || snapshot.userId === '') return { kind: 'anonymous', loid, reason: 'logged_out' };
  if (!isRedditUserId(snapshot.userId)) return { kind: 'anonymous', loid, reason: 'invalid_identity' };
  return { kind: 'authenticated', userId: snapshot.userId };
}

/**
 * The rate-limit subject for a request. Logged-in players are keyed by their Reddit id. Logged-out players
 * are keyed by Reddit's logged-out id when the context provides one, and always charged to the shared
 * anonymous pool as well; with no usable id they are limited by the anonymous pool alone (see SHARED_ANONYMOUS_KEY).
 */
export function rateSubjectFor(identity: RequestIdentity): RateSubject {
  if (identity.kind === 'authenticated') return { key: `user:${identity.userId}`, anonymous: false };
  if (identity.kind === 'anonymous' && identity.loid) return { key: `loid:${identity.loid}`, anonymous: true };
  return { key: SHARED_ANONYMOUS_KEY, anonymous: true };
}

export type CompetitorCheck =
  | { readonly ok: true; readonly userId: string }
  | { readonly ok: false; readonly status: 401 | 503; readonly code: 'login_required' | 'identity_unavailable'; readonly message: string };

/** Gate for every future competitive write (Phase 6B): only a verified Reddit account may submit. */
export function requireCompetitor(identity: RequestIdentity): CompetitorCheck {
  if (identity.kind === 'authenticated') return { ok: true, userId: identity.userId };
  if (identity.kind === 'unavailable') return { ok: false, status: 503, code: 'identity_unavailable', message: 'Your Reddit account could not be confirmed right now. Please try again.' };
  return { ok: false, status: 401, code: 'login_required', message: 'Log in to Reddit to submit competitive results. You can still play every mode.' };
}

/** Resolves to `fallback` if `promise` rejects or takes longer than `ms`. Never rejects. */
export function settleWithin<T, F>(promise: Promise<T>, ms: number, fallback: F): Promise<T | F> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

const FAILED = Symbol('failed');

/**
 * Full identity for the profile endpoint. The user id always comes from the context; the Reddit API is
 * only used to fill in a missing username or avatar, and its answer is ignored if it names another account.
 */
export async function resolvePlayer(source: IdentitySource, timeoutMs = DEFAULT_IDENTITY_TIMEOUT_MS): Promise<ResolvedPlayer> {
  const detailed = await resolvePlayerDetailed(source, timeoutMs);
  if (detailed.kind !== 'authenticated') return detailed;
  return { kind: 'authenticated', userId: detailed.userId, username: detailed.username, avatarUrl: detailed.avatarUrl, notices: detailed.notices };
}

/** `resolvePlayer` with diagnostics: the profile endpoint logs them (categories only). */
export async function resolvePlayerDetailed(source: IdentitySource, timeoutMs = DEFAULT_IDENTITY_TIMEOUT_MS): Promise<DetailedPlayer> {
  const identity = readRequestIdentity(source);
  if (identity.kind === 'unavailable') return { kind: 'unavailable' };
  if (identity.kind === 'anonymous') return { kind: 'anonymous', reason: identity.reason };

  const snapshot = safeContext(source);
  let username = cleanUsername(snapshot?.username);
  let usernameSource: IdentityDiagnostics['username'] = username ? 'context' : 'missing';
  const fromContext = checkAvatar(snapshot?.snoovatar);
  let avatarUrl = fromContext.url;
  let avatarSource: IdentityDiagnostics['avatar'] = avatarUrl ? 'context' : 'none';
  let rejectedHost = fromContext.rejectedHost;
  const notices = new Set<PlayerNotice>();

  if (!username) {
    const fetched = await settleWithin(Promise.resolve().then(() => source.fetchCurrentUser()), timeoutMs, FAILED);
    if (fetched === FAILED) {
      notices.add('reddit_unavailable');
      usernameSource = 'api_failed';
    } else if (fetched && fetched.id === identity.userId) {
      username = cleanUsername(fetched.username);
      if (username) usernameSource = 'reddit_api';
    } else if (fetched) usernameSource = 'api_other_account';
  }
  if (!avatarUrl) {
    if (!username) avatarSource = 'skipped_no_username';
    else {
      // The SDK answers from the request context for the current user, else from Reddit's API (undefined = no Snoovatar).
      const name = username;
      const fetched = await settleWithin(Promise.resolve().then(() => source.fetchSnoovatar(name)), timeoutMs, FAILED);
      if (fetched === FAILED) {
        notices.add('reddit_unavailable');
        avatarSource = 'api_failed';
      } else {
        const checked = checkAvatar(fetched);
        avatarUrl = checked.url;
        rejectedHost = rejectedHost ?? checked.rejectedHost;
        avatarSource = avatarUrl ? 'reddit_api' : rejectedHost ? 'rejected' : 'none';
      }
    }
  }
  return {
    kind: 'authenticated',
    userId: identity.userId,
    username,
    avatarUrl,
    notices: [...notices],
    diagnostics: { username: usernameSource, avatar: avatarSource, rejectedAvatarHost: avatarUrl ? null : rejectedHost },
  };
}
