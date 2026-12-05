import { challengeNumberFor, resolveLaunchDate, DEFAULT_LAUNCH_DATE } from '../daily/daily-challenge.ts';
import { DAILY_DIFFICULTIES, difficultyForDate, toDailyDate, type DailyDifficulty } from '../daily/daily-format.ts';
import { MEDALS, type Medal } from '../daily/rating.ts';
import { isRealDate } from '../leaderboard/leaderboard.ts';
import type { Parsed } from '../modes/modes.ts';
import { MAX_SAVED_ACTIONS } from '../progress/progress.ts';

/**
 * Client-safe community rules and wire format (Phase 6F). Pure functions only.
 *
 * Per UTC daily challenge the community counts, from verified server data only:
 *   participants   unique signed-in players who made at least one valid on-time daily action
 *   restorations   unique players whose verified on-time result restored the world
 *   medals         each restorer's best verified medal (an improvement replaces the old one)
 * The restoration percentage is restorations / participants. Nothing is estimated, padded or invented.
 */

export const COMMUNITY_API_VERSION = 1;
export const COMMUNITY_ENDPOINT = '/api/community';

/** Permanent daily milestones, in unique verified restorations. Counts only ever grow, so a reached milestone stays reached. */
export const COMMUNITY_MILESTONES = [1, 10, 25, 50, 100, 250, 500, 1000] as const;

export type MilestoneState = {
  /** Milestones reached so far, ascending. */
  readonly reached: readonly number[];
  /** The next one to reach, or null once all are reached. */
  readonly next: number | null;
  /** The last milestone reached (0 before the first). */
  readonly previous: number;
  readonly count: number;
  /** Restorations still needed for `next`, or null. */
  readonly remaining: number | null;
  /** Progress between `previous` and `next`, 0..1 (1 when everything is reached). */
  readonly fraction: number;
};

export function milestoneState(restorations: number): MilestoneState {
  const count = Math.max(0, Math.floor(Number.isFinite(restorations) ? restorations : 0));
  const reached = COMMUNITY_MILESTONES.filter((m) => count >= m);
  const next = COMMUNITY_MILESTONES.find((m) => count < m) ?? null;
  const previous = reached[reached.length - 1] ?? 0;
  if (next === null) return { reached, next, previous, count, remaining: null, fraction: 1 };
  return { reached, next, previous, count, remaining: next - count, fraction: (count - previous) / (next - previous) };
}

/** Whole-number restoration percentage, or null with no participants (never a made-up 0% or 100%). */
export function restorationPercent(participants: number, restorations: number): number | null {
  if (participants <= 0) return null;
  return Math.min(100, Math.round((Math.min(restorations, participants) / participants) * 100));
}

export type ContributionStatus = 'none' | 'participated' | 'restored';

/** The signed-in viewer's own part in the day (private to them). */
export type YourContribution = {
  readonly status: ContributionStatus;
  readonly medal: Medal | null;
  readonly moves: number | null;
};

export type MedalCounts = { readonly gold: number; readonly silver: number; readonly bronze: number };

export type CommunityResponse = {
  readonly apiVersion: typeof COMMUNITY_API_VERSION;
  readonly date: string;
  /** True until the end of the UTC day. */
  readonly open: boolean;
  readonly current: boolean;
  readonly challengeNumber: number;
  readonly difficulty: DailyDifficulty;
  readonly participants: number;
  readonly restorations: number;
  readonly restorationPercent: number | null;
  readonly medals: MedalCounts;
  readonly viewer: 'signed_in' | 'guest';
  /** Null for guests: they can read public numbers but have no contribution. */
  readonly you: YourContribution | null;
  readonly serverTime: string;
};

/** What a day's public facts are, from the calendar alone (shared by the server and the share text). */
export function dayFacts(date: string, launchDate: string = DEFAULT_LAUNCH_DATE): { readonly challengeNumber: number; readonly difficulty: DailyDifficulty } {
  const day = toDailyDate(date);
  return { challengeNumber: challengeNumberFor(day, resolveLaunchDate(launchDate)), difficulty: difficultyForDate(day) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function onlyKeys(record: Record<string, unknown>, allowed: readonly string[], where: string): string | null {
  for (const key of Object.keys(record)) if (!allowed.includes(key)) return `${where} has an unexpected field "${key}"`;
  return null;
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100_000_000;
}

function isTime(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value));
}

function parseYou(input: unknown): Parsed<YourContribution> {
  if (!isRecord(input)) return { ok: false, reason: 'you must be an object' };
  const extra = onlyKeys(input, ['status', 'medal', 'moves'], 'you');
  if (extra) return { ok: false, reason: extra };
  const { status, medal, moves } = input;
  if (status === 'restored') {
    if (!MEDALS.some((m) => m === medal) || typeof medal !== 'string' || typeof moves !== 'number' || !Number.isInteger(moves) || moves < 1 || moves > MAX_SAVED_ACTIONS) return { ok: false, reason: 'a restoration needs its medal and moves' };
    const known = MEDALS.find((m) => m === medal);
    return known ? { ok: true, value: { status, medal: known, moves } } : { ok: false, reason: 'medal is not valid' };
  }
  if ((status === 'none' || status === 'participated') && medal === null && moves === null) return { ok: true, value: { status, medal: null, moves: null } };
  return { ok: false, reason: 'you is not valid' };
}

export function parseCommunityResponse(input: unknown): Parsed<CommunityResponse> {
  if (!isRecord(input)) return { ok: false, reason: 'response must be an object' };
  const extra = onlyKeys(input, ['apiVersion', 'date', 'open', 'current', 'challengeNumber', 'difficulty', 'participants', 'restorations', 'restorationPercent', 'medals', 'viewer', 'you', 'serverTime'], 'response');
  if (extra) return { ok: false, reason: extra };
  if (input['apiVersion'] !== COMMUNITY_API_VERSION) return { ok: false, reason: 'unsupported apiVersion' };
  const { date, open, current, challengeNumber, difficulty, participants, restorations, viewer, serverTime } = input;
  if (typeof date !== 'string' || !isRealDate(date) || typeof open !== 'boolean' || typeof current !== 'boolean') return { ok: false, reason: 'date is not valid' };
  if (typeof challengeNumber !== 'number' || !Number.isInteger(challengeNumber) || challengeNumber < 1 || challengeNumber > 100_000) return { ok: false, reason: 'challengeNumber is not valid' };
  const level = DAILY_DIFFICULTIES.find((d) => d === difficulty);
  if (!level) return { ok: false, reason: 'difficulty is not valid' };
  if (!count(participants) || !count(restorations) || restorations > participants) return { ok: false, reason: 'counts are not valid: every restorer is a participant' };
  const rawMedals = input['medals'];
  if (!isRecord(rawMedals) || onlyKeys(rawMedals, ['gold', 'silver', 'bronze'], 'medals')) return { ok: false, reason: 'medals are not valid' };
  const { gold, silver, bronze } = rawMedals;
  if (!count(gold) || !count(silver) || !count(bronze) || gold + silver + bronze !== restorations) return { ok: false, reason: 'medals must add up to the restorations' };
  if (input['restorationPercent'] !== restorationPercent(participants, restorations)) return { ok: false, reason: 'restorationPercent does not match the counts' };
  if (viewer !== 'signed_in' && viewer !== 'guest') return { ok: false, reason: 'viewer is not valid' };
  if (!isTime(serverTime)) return { ok: false, reason: 'serverTime is not a time' };
  let you: YourContribution | null = null;
  if (viewer === 'guest') {
    if (input['you'] !== null) return { ok: false, reason: 'a guest has no contribution' };
  } else {
    const parsed = parseYou(input['you']);
    if (!parsed.ok) return parsed;
    you = parsed.value;
  }
  return {
    ok: true,
    value: {
      apiVersion: COMMUNITY_API_VERSION,
      date,
      open,
      current,
      challengeNumber,
      difficulty: level,
      participants,
      restorations,
      restorationPercent: restorationPercent(participants, restorations),
      medals: { gold, silver, bronze },
      viewer,
      you,
      serverTime,
    },
  };
}
