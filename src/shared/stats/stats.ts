import { MEDALS, type Medal } from '../daily/rating.ts';
import type { Parsed } from '../modes/modes.ts';
import { MEDAL_POINTS, isRealDate } from '../leaderboard/leaderboard.ts';
import { ACHIEVEMENT_IDS, isAchievementId, parseAchievementIds, type AchievementId } from './achievement-ids.ts';

/**
 * Client-safe statistics and achievement rules (Phase 6E). Pure functions: no Redis, no identity.
 *
 * Everything is derived from one fact per UTC day: the player's best verified, on-time result of that daily challenge
 * (medal, moves, and whether the moves match the puzzle's proven minimum). A day is replaced when it improves and
 * never counted twice, so replays, duplicate saves, archive, practice, the tutorial and late results cannot move any
 * number.
 */

export const STATS_API_VERSION = 1;
export const STATS_ENDPOINT = '/api/stats';
const DAY_MS = 86_400_000;

/** `1` matches the proven minimum, `0` does not, `2` is not known yet (an older result still being checked). */
export type PerfectFlag = 0 | 1 | 2;

export type DayStat = { readonly medal: Medal; readonly moves: number; readonly perfect: PerfectFlag };

export type PlayerStats = {
  readonly completedDays: number;
  /** Consecutive UTC days ending today, or yesterday (today can still extend it). 0 once a day was missed. */
  readonly currentStreak: number;
  readonly longestStreak: number;
  readonly gold: number;
  readonly silver: number;
  readonly bronze: number;
  /** Days whose best result equals a proven minimum. */
  readonly perfectDays: number;
  /** Average of each day's best moves, one decimal; null before the first result. */
  readonly averageBestMoves: number | null;
  /** Completed days over the days since the first one (through yesterday, or today once completed), 0-100. */
  readonly completionRate: number | null;
  /** Sum of each day's medal points (Gold 100, Silver 75, Bronze 50): the lifetime total of weekly points. */
  readonly totalPoints: number;
  readonly firstDay: string | null;
  readonly lastDay: string | null;
};

const dayNumber = (date: string): number => Math.floor(Date.parse(`${date}T00:00:00Z`) / DAY_MS);

/** Derives every statistic from the per-day facts and the server clock. */
export function computeStats(days: Readonly<Record<string, DayStat>>, nowMs: number): PlayerStats {
  const dates = Object.keys(days).sort();
  let gold = 0;
  let silver = 0;
  let bronze = 0;
  let perfectDays = 0;
  let moves = 0;
  let points = 0;
  for (const date of dates) {
    const day = days[date];
    if (!day) continue;
    if (day.medal === 'gold') gold += 1;
    else if (day.medal === 'silver') silver += 1;
    else bronze += 1;
    if (day.perfect === 1) perfectDays += 1;
    moves += day.moves;
    points += MEDAL_POINTS[day.medal];
  }
  let longest = 0;
  let run = 0;
  let previous = Number.NaN;
  for (const date of dates) {
    const n = dayNumber(date);
    run = n === previous + 1 ? run + 1 : 1;
    previous = n;
    longest = Math.max(longest, run);
  }
  const first = dates[0] ?? null;
  const last = dates[dates.length - 1] ?? null;
  const today = Math.floor(nowMs / DAY_MS);
  // `run` is now the streak ending at the latest completed day; it is alive only while that day is today or yesterday.
  const current = last !== null && dayNumber(last) >= today - 1 ? run : 0;
  let completionRate: number | null = null;
  if (first !== null && last !== null) {
    const span = Math.max(dayNumber(last), today - 1) - dayNumber(first) + 1;
    completionRate = Math.min(100, Math.round((dates.length / Math.max(1, span)) * 100));
  }
  return {
    completedDays: dates.length,
    currentStreak: current,
    longestStreak: longest,
    gold,
    silver,
    bronze,
    perfectDays,
    averageBestMoves: dates.length > 0 ? Math.round((moves / dates.length) * 10) / 10 : null,
    completionRate,
    totalPoints: points,
    firstDay: first,
    lastDay: last,
  };
}

// ------------------------------------------------------------ achievements

export { ACHIEVEMENT_IDS, isAchievementId, type AchievementId };

export type AchievementMetric = 'days' | 'gold' | 'streak' | 'perfect';

export type AchievementDef = {
  readonly id: AchievementId;
  readonly name: string;
  readonly description: string;
  readonly metric: AchievementMetric;
  readonly target: number;
};

/** Permanent: once unlocked an achievement is never removed, whatever happens to a streak or a medal later. */
export const ACHIEVEMENTS: readonly AchievementDef[] = [
  { id: 'first_restoration', name: 'First Restoration', description: 'Win your first verified daily challenge.', metric: 'days', target: 1 },
  { id: 'golden_architect', name: 'Golden Architect', description: 'Earn your first Gold medal.', metric: 'gold', target: 1 },
  { id: 'on_a_roll', name: 'On a Roll', description: 'Complete the daily challenge 3 days in a row.', metric: 'streak', target: 3 },
  { id: 'weekly_guardian', name: 'Weekly Guardian', description: 'Keep a 7-day streak.', metric: 'streak', target: 7 },
  { id: 'master_architect', name: 'Master Architect', description: 'Earn Gold on 10 different days.', metric: 'gold', target: 10 },
  { id: 'world_guardian', name: 'World Guardian', description: 'Win 30 different daily challenges.', metric: 'days', target: 30 },
  { id: 'perfect_efficiency', name: 'Perfect Efficiency', description: 'Match a puzzle’s proven minimum number of moves.', metric: 'perfect', target: 1 },
  { id: 'legendary_restorer', name: 'Legendary Restorer', description: 'Keep a 30-day streak.', metric: 'streak', target: 30 },
];

export function achievementDef(id: string): AchievementDef | null {
  return ACHIEVEMENTS.find((def) => def.id === id) ?? null;
}

/** How far the player is towards an achievement. The streak counts the best streak ever, so progress never goes back. */
export function achievementValue(def: AchievementDef, stats: PlayerStats): number {
  switch (def.metric) {
    case 'days':
      return stats.completedDays;
    case 'gold':
      return stats.gold;
    case 'streak':
      return stats.longestStreak;
    case 'perfect':
      return stats.perfectDays;
  }
}

/** The achievements these statistics earn (a subset of the eight; permanence is the caller's job). */
export function earnedAchievements(stats: PlayerStats): AchievementId[] {
  return ACHIEVEMENTS.filter((def) => achievementValue(def, stats) >= def.target).map((def) => def.id);
}

// -------------------------------------------------------------- wire format

export type AchievementStatus = {
  readonly id: AchievementId;
  /** ISO time the server unlocked it, or null while locked. */
  readonly unlockedAt: string | null;
  readonly value: number;
  readonly target: number;
};

export type StatsResponse = {
  readonly apiVersion: typeof STATS_API_VERSION;
  readonly stats: PlayerStats;
  /** All eight, in catalogue order. */
  readonly achievements: readonly AchievementStatus[];
  /** Unlocked by this request (an older result found while catching up); live unlocks arrive with the save. */
  readonly newlyUnlocked: readonly AchievementId[];
  readonly serverTime: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function onlyKeys(record: Record<string, unknown>, allowed: readonly string[], where: string): string | null {
  for (const key of Object.keys(record)) if (!allowed.includes(key)) return `${where} has an unexpected field "${key}"`;
  return null;
}

function intIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function isTime(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value));
}

const MAX_DAYS = 100_000;

function parseStats(input: unknown): Parsed<PlayerStats> {
  if (!isRecord(input)) return { ok: false, reason: 'stats must be an object' };
  const extra = onlyKeys(input, ['completedDays', 'currentStreak', 'longestStreak', 'gold', 'silver', 'bronze', 'perfectDays', 'averageBestMoves', 'completionRate', 'totalPoints', 'firstDay', 'lastDay'], 'stats');
  if (extra) return { ok: false, reason: extra };
  const { completedDays, currentStreak, longestStreak, gold, silver, bronze, perfectDays, averageBestMoves, completionRate, totalPoints, firstDay, lastDay } = input;
  if (!intIn(completedDays, 0, MAX_DAYS) || !intIn(currentStreak, 0, completedDays) || !intIn(longestStreak, currentStreak, completedDays)) return { ok: false, reason: 'stats counts are not valid' };
  if (!intIn(gold, 0, completedDays) || !intIn(silver, 0, completedDays) || !intIn(bronze, 0, completedDays) || gold + silver + bronze !== completedDays) return { ok: false, reason: 'stats medals do not add up' };
  if (!intIn(perfectDays, 0, gold)) return { ok: false, reason: 'stats perfect days are not valid' };
  if (!intIn(totalPoints, 0, MAX_DAYS * 100) || totalPoints !== gold * 100 + silver * 75 + bronze * 50) return { ok: false, reason: 'stats points do not match the medals' };
  if (completedDays === 0) {
    if (averageBestMoves !== null || completionRate !== null || firstDay !== null || lastDay !== null) return { ok: false, reason: 'an empty record has no averages or dates' };
    return { ok: true, value: { completedDays, currentStreak, longestStreak, gold, silver, bronze, perfectDays, averageBestMoves: null, completionRate: null, totalPoints, firstDay: null, lastDay: null } };
  }
  if (typeof averageBestMoves !== 'number' || averageBestMoves < 1 || averageBestMoves > 10) return { ok: false, reason: 'stats average is not valid' };
  if (!intIn(completionRate, 0, 100)) return { ok: false, reason: 'stats completion rate is not valid' };
  if (typeof firstDay !== 'string' || typeof lastDay !== 'string' || !isRealDate(firstDay) || !isRealDate(lastDay) || firstDay > lastDay) return { ok: false, reason: 'stats dates are not valid' };
  return { ok: true, value: { completedDays, currentStreak, longestStreak, gold, silver, bronze, perfectDays, averageBestMoves, completionRate, totalPoints, firstDay, lastDay } };
}

export function parseStatsResponse(input: unknown): Parsed<StatsResponse> {
  if (!isRecord(input)) return { ok: false, reason: 'response must be an object' };
  const extra = onlyKeys(input, ['apiVersion', 'stats', 'achievements', 'newlyUnlocked', 'serverTime'], 'response');
  if (extra) return { ok: false, reason: extra };
  if (input['apiVersion'] !== STATS_API_VERSION) return { ok: false, reason: 'unsupported apiVersion' };
  const stats = parseStats(input['stats']);
  if (!stats.ok) return stats;
  const rawList = input['achievements'];
  if (!Array.isArray(rawList) || rawList.length !== ACHIEVEMENTS.length) return { ok: false, reason: 'achievements must list all of them' };
  const achievements: AchievementStatus[] = [];
  for (let i = 0; i < ACHIEVEMENTS.length; i += 1) {
    const def = ACHIEVEMENTS[i];
    const item = rawList[i];
    if (!def || !isRecord(item) || onlyKeys(item, ['id', 'unlockedAt', 'value', 'target'], 'achievement')) return { ok: false, reason: 'achievement is not valid' };
    const { id, unlockedAt, value, target } = item;
    if (id !== def.id || target !== def.target || !intIn(value, 0, MAX_DAYS) || (unlockedAt !== null && !isTime(unlockedAt))) return { ok: false, reason: 'achievement fields are not valid' };
    achievements.push({ id: def.id, unlockedAt, value, target: def.target });
  }
  const rawNew = input['newlyUnlocked'];
  if (!Array.isArray(rawNew) || rawNew.length > ACHIEVEMENTS.length) return { ok: false, reason: 'newlyUnlocked is not valid' };
  const newlyUnlocked: AchievementId[] = [];
  for (const id of rawNew) {
    if (!isAchievementId(id) || newlyUnlocked.includes(id) || !achievements.some((a) => a.id === id && a.unlockedAt !== null)) return { ok: false, reason: 'newlyUnlocked names an achievement that is not unlocked' };
    newlyUnlocked.push(id);
  }
  if (!isTime(input['serverTime'])) return { ok: false, reason: 'serverTime is not a time' };
  return { ok: true, value: { apiVersion: STATS_API_VERSION, stats: stats.value, achievements, newlyUnlocked, serverTime: input['serverTime'] } };
}

/** Unlock notices that travel with a save response. */
export const parseUnlockedList = parseAchievementIds;

export function isMedalName(value: unknown): value is Medal {
  return MEDALS.some((medal) => medal === value);
}
