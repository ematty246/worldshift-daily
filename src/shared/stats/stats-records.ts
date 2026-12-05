import { isRealDate } from '../leaderboard/leaderboard.ts';
import { MAX_SAVED_ACTIONS } from '../progress/progress.ts';
import {
  ACHIEVEMENTS,
  STATS_API_VERSION,
  achievementValue,
  computeStats,
  earnedAchievements,
  isAchievementId,
  isMedalName,
  type AchievementId,
  type AchievementStatus,
  type DayStat,
  type PerfectFlag,
  type StatsResponse,
} from './stats.ts';

/**
 * SERVER-ONLY stored form of a player's statistics (Phase 6E): `ws:v1:player:{t2_id}:stats`, one small JSON string.
 *
 *   days      date -> [medal, moves, perfect]   the best verified on-time result of each UTC day (replaced on improvement)
 *   unlocked  achievement id -> ISO time        permanent; written once, never removed
 *   sync      marker: results from before Phase 6E have been folded in
 *
 * Statistics are *derived* from `days` every time they are read, so there is no counter that could drift, double-count
 * or disagree with the days it summarises. The record is a cache of the player's competitive entries and can be rebuilt
 * from them (reconciliation).
 */

const SCHEMA = 1;
export const SYNC_VERSION = 'v1';

export type StatsRecord = {
  readonly days: Readonly<Record<string, DayStat>>;
  readonly unlocked: Readonly<Record<string, string>>;
  readonly sync: string | null;
};

export const EMPTY_RECORD: StatsRecord = { days: {}, unlocked: {}, sync: null };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPerfect(value: unknown): value is PerfectFlag {
  return value === 0 || value === 1 || value === 2;
}

/** A damaged or unexpected record reads as empty: it can never invent a day, a streak or an unlock. */
export function readStatsRecord(raw: string | null): StatsRecord {
  if (raw === null) return EMPTY_RECORD;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return EMPTY_RECORD;
  }
  if (!isRecord(data) || data['schema'] !== SCHEMA || !isRecord(data['days']) || !isRecord(data['unlocked'])) return EMPTY_RECORD;
  const days: Record<string, DayStat> = {};
  for (const [date, value] of Object.entries(data['days'])) {
    if (!isRealDate(date) || !Array.isArray(value) || value.length !== 3) return EMPTY_RECORD;
    const [medal, moves, perfect] = value;
    if (!isMedalName(medal) || typeof moves !== 'number' || !Number.isInteger(moves) || moves < 1 || moves > MAX_SAVED_ACTIONS || !isPerfect(perfect)) return EMPTY_RECORD;
    days[date] = { medal, moves, perfect };
  }
  const unlocked: Record<string, string> = {};
  for (const [id, at] of Object.entries(data['unlocked'])) {
    if (!isAchievementId(id) || typeof at !== 'string' || Number.isNaN(Date.parse(at))) return EMPTY_RECORD;
    unlocked[id] = at;
  }
  const sync = typeof data['sync'] === 'string' ? data['sync'] : null;
  return { days, unlocked, sync };
}

export function serializeStatsRecord(record: StatsRecord): string {
  const days: Record<string, [string, number, number]> = {};
  for (const date of Object.keys(record.days).sort()) {
    const day = record.days[date];
    if (day) days[date] = [day.medal, day.moves, day.perfect];
  }
  return JSON.stringify({ schema: SCHEMA, days, unlocked: record.unlocked, sync: record.sync });
}

/** Of two facts about the same day, the better one: fewer moves; at equal moves, a known perfect flag beats an unknown. */
export function betterDay(a: DayStat, b: DayStat): DayStat {
  if (a.moves !== b.moves) return a.moves < b.moves ? a : b;
  if (a.perfect === 2 && b.perfect !== 2) return b;
  return a;
}

/** Folds days found in competitive entries into a record without ever making a day worse (so it is safe to repeat). */
export function mergeDays(record: StatsRecord, found: Readonly<Record<string, DayStat>>): StatsRecord {
  const days: Record<string, DayStat> = { ...record.days };
  for (const [date, day] of Object.entries(found)) {
    const existing = days[date];
    days[date] = existing ? betterDay(existing, day) : day;
  }
  return { ...record, days };
}

export type UnlockResult = { readonly record: StatsRecord; readonly newlyUnlocked: readonly AchievementId[] };

/**
 * Unlocks whatever the days now earn, once. An id already in `unlocked` is never touched, so a retry, a race or a
 * second reconciliation cannot unlock it again, and nothing ever locks.
 */
export function unlockEarned(record: StatsRecord, nowMs: number): UnlockResult {
  const earned = earnedAchievements(computeStats(record.days, nowMs));
  const fresh = earned.filter((id) => record.unlocked[id] === undefined);
  if (fresh.length === 0) return { record, newlyUnlocked: [] };
  const at = new Date(nowMs).toISOString();
  const unlocked: Record<string, string> = { ...record.unlocked };
  for (const id of fresh) unlocked[id] = at;
  return { record: { ...record, unlocked }, newlyUnlocked: fresh };
}

/**
 * A verified, on-time, genuine daily completion that created or improved the day's entry. The day is *replaced*, so a
 * better medal swaps the old one out of the counts instead of adding to them.
 */
export function applyCompetitiveDay(record: StatsRecord, date: string, day: DayStat, nowMs: number): UnlockResult {
  return unlockEarned({ ...record, days: { ...record.days, [date]: day } }, nowMs);
}

/** The API view: derived statistics plus all eight achievements with their progress. */
export function statsView(record: StatsRecord, nowMs: number, newlyUnlocked: readonly AchievementId[]): StatsResponse {
  const stats = computeStats(record.days, nowMs);
  const achievements: AchievementStatus[] = ACHIEVEMENTS.map((def) => ({
    id: def.id,
    unlockedAt: record.unlocked[def.id] ?? null,
    value: Math.min(achievementValue(def, stats), 100_000),
    target: def.target,
  }));
  return { apiVersion: STATS_API_VERSION, stats, achievements, newlyUnlocked, serverTime: new Date(nowMs).toISOString() };
}
