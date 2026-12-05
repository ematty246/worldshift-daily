import { MEDALS, type Medal } from '../daily/rating.ts';
import type { PlayerDisplay } from '../player/identity.ts';
import { isTrustedAvatarUrl, USERNAME_PATTERN } from '../player/player.ts';
import { playerKeys } from '../player/player-keys.ts';
import type { StoredEntry } from '../progress/competitive-record.ts';
import type { KvHSet, KvWrite, KvZAdd } from '../progress/progress-store.ts';
import { MAX_SAVED_ACTIONS } from '../progress/progress.ts';
import { applyDay, weekDates, weekKeyOf, weekTotals, weeklyScore, type WeekDay, type WeekRecord } from './leaderboard.ts';

/**
 * SERVER-ONLY storage records for the leaderboards (Phase 6D).
 *
 * Everything on a board is derived from one source of truth: the player's Phase 6C competitive entry for each day.
 * The records below are caches of that truth, written in the same transaction as the entry and rebuildable from the
 * entries at any time (reconciliation).
 */

const SCHEMA = 1;
/** A week record is cheap to rebuild from the seven entries, so it can expire. */
export const WEEK_RECORD_TTL_SECONDS = 400 * 86_400;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isMedal(value: unknown): value is Medal {
  return MEDALS.some((medal) => medal === value);
}

// ------------------------------------------------------------- week record

export function readWeekRecord(raw: string | null, week: string): WeekRecord | null {
  if (raw === null) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  const dates = weekDates(week);
  if (!dates || !isRecord(data) || data['schema'] !== SCHEMA || data['week'] !== week) return null;
  const { days, atSec } = data;
  if (!isRecord(days) || typeof atSec !== 'number' || !Number.isSafeInteger(atSec) || atSec < 0) return null;
  const clean: Record<string, WeekDay> = {};
  for (const [date, value] of Object.entries(days)) {
    if (!dates.includes(date) || !isRecord(value)) return null;
    const { medal, moves } = value;
    if (!isMedal(medal) || typeof moves !== 'number' || !Number.isInteger(moves) || moves < 1 || moves > MAX_SAVED_ACTIONS) return null;
    clean[date] = { medal, moves };
  }
  return { week, days: clean, atSec };
}

export function serializeWeekRecord(record: WeekRecord): string {
  return JSON.stringify({ schema: SCHEMA, week: record.week, days: record.days, atSec: record.atSec });
}

/** The week as the seven competitive entries say it is: one best result per date, never summed twice. */
export function buildWeekRecord(week: string, entries: readonly (StoredEntry | null)[]): WeekRecord | null {
  const dates = weekDates(week);
  if (!dates) return null;
  let record: WeekRecord | null = null;
  dates.forEach((date, index) => {
    const entry = entries[index];
    if (!entry || entry.date !== date) return;
    record = applyDay(record, week, date, { medal: entry.bestMedal, moves: entry.bestMovesUsed }, Math.floor(Date.parse(entry.bestAchievedAt) / 1000));
  });
  return record;
}

export function sameWeek(a: WeekRecord | null, b: WeekRecord | null): boolean {
  if (!a || !b) return a === b;
  return a.atSec === b.atSec && JSON.stringify(a.days) === JSON.stringify(b.days);
}

// ------------------------------------------------------------------ people

export function peopleValue(display: PlayerDisplay | null): string | null {
  if (!display || (display.username === null && display.avatarUrl === null)) return null;
  return JSON.stringify({ u: display.username, a: display.avatarUrl });
}

/** Defensive read: a damaged or unsafe record is shown as an unnamed player, never trusted. */
export function parsePerson(raw: string | null): PlayerDisplay {
  if (raw === null) return { username: null, avatarUrl: null };
  try {
    const data: unknown = JSON.parse(raw);
    if (!isRecord(data)) return { username: null, avatarUrl: null };
    const { u, a } = data;
    return {
      username: typeof u === 'string' && USERNAME_PATTERN.test(u) ? u : null,
      avatarUrl: typeof a === 'string' && isTrustedAvatarUrl(a) ? a : null,
    };
  } catch {
    return { username: null, avatarUrl: null };
  }
}

// -------------------------------------------------------------- board writes

export type BoardOps = { readonly writes: readonly KvWrite[]; readonly zadds: readonly KvZAdd[]; readonly hsets: readonly KvHSet[]; readonly week: WeekRecord };

/**
 * Everything the boards need after one player's entry for `entry.date` was created or improved: the daily row, the
 * medal, the weekly contribution (replacing that date's earlier one) and the weekly row. `weekRecord` is the player's
 * current week, so a retry or a reconciliation that computes the same entry produces the same rows.
 */
export function boardOps(userId: string, entry: StoredEntry, weekRecord: WeekRecord | null, display: PlayerDisplay | null): BoardOps {
  const week = weekKeyOf(entry.date);
  const atSec = Math.floor(Date.parse(entry.bestAchievedAt) / 1000);
  const next = applyDay(weekRecord, week, entry.date, { medal: entry.bestMedal, moves: entry.bestMovesUsed }, atSec);
  const person = peopleValue(display);
  return {
    week: next,
    writes: [{ key: playerKeys.week(userId, week), value: serializeWeekRecord(next), ttlSeconds: WEEK_RECORD_TTL_SECONDS }],
    zadds: [
      { key: playerKeys.dailyLeaderboard(entry.date), member: userId, score: entry.score },
      { key: playerKeys.weeklyLeaderboard(week), member: userId, score: weeklyScore(weekTotals(next), next.atSec) },
    ],
    hsets: [{ key: playerKeys.dailyMedals(entry.date), field: userId, value: entry.bestMedal }, ...(person ? [{ key: playerKeys.people(), field: userId, value: person }] : [])],
  };
}

/** Only the daily row and medal (a day repair): the weekly row is rebuilt from all seven entries, never from a guess. */
export function dailyOps(userId: string, entry: StoredEntry, display: PlayerDisplay | null): Pick<BoardOps, 'zadds' | 'hsets'> {
  const person = peopleValue(display);
  return {
    zadds: [{ key: playerKeys.dailyLeaderboard(entry.date), member: userId, score: entry.score }],
    hsets: [{ key: playerKeys.dailyMedals(entry.date), field: userId, value: entry.bestMedal }, ...(person ? [{ key: playerKeys.people(), field: userId, value: person }] : [])],
  };
}

/** Only the weekly rows, for a rebuilt week (reconciliation). */
export function weeklyOps(userId: string, record: WeekRecord, display: PlayerDisplay | null): BoardOps {
  const person = peopleValue(display);
  return {
    week: record,
    writes: [{ key: playerKeys.week(userId, record.week), value: serializeWeekRecord(record), ttlSeconds: WEEK_RECORD_TTL_SECONDS }],
    zadds: [{ key: playerKeys.weeklyLeaderboard(record.week), member: userId, score: weeklyScore(weekTotals(record), record.atSec) }],
    hsets: person ? [{ key: playerKeys.people(), field: userId, value: person }] : [],
  };
}
