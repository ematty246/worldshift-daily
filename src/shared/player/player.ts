import type { Parsed } from '../modes/modes.ts';

/**
 * Client-safe player identity shapes (Phase 6A).
 *
 * The client only ever *receives* identity: the server derives it from the
 * Devvit request context and Reddit APIs. Nothing here is sent back as proof
 * of who someone is. The public response deliberately carries no Reddit user
 * id, logged-out id or other internal identifier.
 */

export const PLAYER_API_VERSION = 1;

export type PlayerStatus = 'authenticated' | 'anonymous';

/** Something about the profile could not be fetched; the rest is still accurate. */
export type PlayerNotice = 'reddit_unavailable' | 'profile_unavailable';
export const PLAYER_NOTICES: readonly PlayerNotice[] = ['reddit_unavailable', 'profile_unavailable'];

export type PublicPlayer = {
  /** Reddit username without `u/`; null when Reddit could not tell us right now. */
  readonly username: string | null;
  /** A Reddit-hosted https avatar image, or null (the client draws a monogram). */
  readonly avatarUrl: string | null;
};

/** What WorldShift itself knows about the player. Phase 6A stores only when we first saw them. */
export type PublicProfile = {
  /** UTC calendar date, YYYY-MM-DD. */
  readonly memberSince: string;
};

export type CurrentPlayer = {
  readonly apiVersion: typeof PLAYER_API_VERSION;
  readonly status: PlayerStatus;
  /** Present exactly when authenticated. */
  readonly player: PublicPlayer | null;
  /** Only logged-in Reddit players may submit competitive results (Phase 6B onwards). */
  readonly canCompete: boolean;
  readonly profile: PublicProfile | null;
  readonly notices: readonly PlayerNotice[];
  readonly serverTime: string;
};

/** Reddit usernames: letters, digits, `_` and `-` (older accounts may be shorter than today's 3-character minimum). */
export const USERNAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

const AVATAR_HOSTS = ['redd.it', 'redditmedia.com', 'redditstatic.com', 'reddit.com'];

/** Only https images hosted by Reddit are ever shown; anything else falls back to the monogram. */
export function isTrustedAvatarUrl(value: string): boolean {
  if (value.length === 0 || value.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== '') return false;
  const host = url.hostname.toLowerCase();
  return AVATAR_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

/**
 * Server-side normalisation of an avatar URL Reddit gave us: a protocol-relative URL (`//i.redd.it/…`) is read as
 * https. Plain `http:` is still refused (no mixed content). Anything else must already be trusted.
 * Returns null when the URL is not a Reddit-hosted image.
 */
export function normalizeAvatarUrl(value: string): string | null {
  let candidate = value.trim();
  if (candidate.startsWith('//')) candidate = `https:${candidate}`;
  return isTrustedAvatarUrl(candidate) ? candidate : null;
}

/** The host of a URL for diagnostics (never the path, which can identify an account). */
export function urlHost(value: string): string {
  try {
    return new URL(value.startsWith('//') ? `https:${value}` : value).hostname.toLowerCase() || 'invalid';
  } catch {
    return 'invalid';
  }
}

/** `u/name`, or a neutral label when the username is unknown. */
export function playerDisplayName(player: PublicPlayer | null): string {
  if (!player) return 'Guest';
  return player.username ? `u/${player.username}` : 'Reddit player';
}

/** One letter for the fallback avatar. */
export function avatarMonogram(username: string | null): string {
  const letter = (username ?? '').replace(/^[^A-Za-z0-9]+/, '').charAt(0);
  return letter ? letter.toUpperCase() : '';
}

export const AVATAR_TONES = 6;

/** A stable tone (0..5) per username so fallback avatars are distinguishable but always on-theme. */
export function avatarTone(username: string | null): number {
  if (!username) return 0;
  let hash = 0;
  for (let i = 0; i < username.length; i += 1) hash = (hash * 31 + username.toLowerCase().charCodeAt(i)) >>> 0;
  return hash % AVATAR_TONES;
}

/** "Dec 2, 2026" from YYYY-MM-DD (UTC). */
export function formatMemberSince(dateKey: string): string {
  const time = Date.parse(`${dateKey}T00:00:00Z`);
  if (Number.isNaN(time)) return dateKey;
  return new Date(time).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

// ------------------------------------------------------------------ parsing

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function onlyKeys(record: Record<string, unknown>, allowed: readonly string[], where: string): string | null {
  for (const key of Object.keys(record)) if (!allowed.includes(key)) return `${where} has an unexpected field "${key}"`;
  return null;
}

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

function parsePlayer(input: unknown): Parsed<PublicPlayer> {
  if (!isRecord(input)) return { ok: false, reason: 'player must be an object' };
  const extra = onlyKeys(input, ['username', 'avatarUrl'], 'player');
  if (extra) return { ok: false, reason: extra };
  const { username, avatarUrl } = input;
  if (username !== null && (typeof username !== 'string' || !USERNAME_PATTERN.test(username))) return { ok: false, reason: 'player.username is not a Reddit username' };
  if (avatarUrl !== null && (typeof avatarUrl !== 'string' || !isTrustedAvatarUrl(avatarUrl))) return { ok: false, reason: 'player.avatarUrl is not a Reddit image' };
  return { ok: true, value: { username, avatarUrl } };
}

function parseProfile(input: unknown): Parsed<PublicProfile> {
  if (!isRecord(input)) return { ok: false, reason: 'profile must be an object' };
  const extra = onlyKeys(input, ['memberSince'], 'profile');
  if (extra) return { ok: false, reason: extra };
  const { memberSince } = input;
  if (typeof memberSince !== 'string' || !DATE_KEY.test(memberSince) || Number.isNaN(Date.parse(`${memberSince}T00:00:00Z`))) {
    return { ok: false, reason: 'profile.memberSince is not a date' };
  }
  return { ok: true, value: { memberSince } };
}

function isNotice(value: unknown): value is PlayerNotice {
  return PLAYER_NOTICES.some((notice) => notice === value);
}

/** Strict validation of `GET /api/player`: unknown fields and inconsistent states are rejected. */
export function parseCurrentPlayer(input: unknown): Parsed<CurrentPlayer> {
  if (!isRecord(input)) return { ok: false, reason: 'response must be an object' };
  const extra = onlyKeys(input, ['apiVersion', 'status', 'player', 'canCompete', 'profile', 'notices', 'serverTime'], 'response');
  if (extra) return { ok: false, reason: extra };
  if (input['apiVersion'] !== PLAYER_API_VERSION) return { ok: false, reason: 'unsupported apiVersion' };
  const status = input['status'];
  if (status !== 'authenticated' && status !== 'anonymous') return { ok: false, reason: 'status is not valid' };
  const canCompete = input['canCompete'];
  if (typeof canCompete !== 'boolean') return { ok: false, reason: 'canCompete must be a boolean' };
  const serverTime = input['serverTime'];
  if (typeof serverTime !== 'string' || Number.isNaN(Date.parse(serverTime))) return { ok: false, reason: 'serverTime is not a time' };
  const rawNotices = input['notices'];
  if (!Array.isArray(rawNotices) || rawNotices.length > PLAYER_NOTICES.length) return { ok: false, reason: 'notices must be a short list' };
  const notices: PlayerNotice[] = [];
  for (const notice of rawNotices) {
    if (!isNotice(notice)) return { ok: false, reason: 'notices contains an unknown notice' };
    notices.push(notice);
  }

  if (status === 'anonymous') {
    if (input['player'] !== null || input['profile'] !== null || canCompete) return { ok: false, reason: 'an anonymous player has no identity, profile or competitive access' };
    return { ok: true, value: { apiVersion: PLAYER_API_VERSION, status, player: null, canCompete: false, profile: null, notices, serverTime } };
  }
  const player = parsePlayer(input['player']);
  if (!player.ok) return player;
  if (!canCompete) return { ok: false, reason: 'an authenticated player can compete' };
  let profile: PublicProfile | null = null;
  if (input['profile'] !== null) {
    const parsed = parseProfile(input['profile']);
    if (!parsed.ok) return parsed;
    profile = parsed.value;
  }
  return { ok: true, value: { apiVersion: PLAYER_API_VERSION, status, player: player.value, canCompete: true, profile, notices, serverTime } };
}

// ------------------------------------------------------------------ client copy

export type ProfileFailureKind = 'network' | 'timeout' | 'server' | 'invalid' | 'rejected' | 'rate_limited';

/** Player-facing wording for a profile that could not load. Gameplay never depends on it. */
export function profileFailureMessage(kind: ProfileFailureKind): string {
  switch (kind) {
    case 'network':
    case 'timeout':
      return 'We couldn’t reach Reddit just now. Your game is unaffected.';
    case 'rate_limited':
      return 'Your profile was refreshed a lot just now. Try again in a few seconds.';
    case 'invalid':
      return 'Your profile arrived in a form this version can’t read. Reloading the post should fix it.';
    default:
      return 'Your Reddit profile couldn’t be loaded right now. Your game is unaffected.';
  }
}

export const PLAYER_NOTICE_COPY: Readonly<Record<PlayerNotice, string>> = {
  reddit_unavailable: 'Some Reddit details couldn’t be loaded right now.',
  profile_unavailable: 'Your WorldShift profile couldn’t be opened right now.',
};
