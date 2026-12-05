import { MEDALS, type Medal } from '../daily/rating.ts';
import type { Parsed } from '../modes/modes.ts';
import { isTrustedAvatarUrl, USERNAME_PATTERN } from '../player/player.ts';
import { MAX_SAVED_ACTIONS } from '../progress/progress.ts';

/**
 * Client-safe leaderboard rules and wire format (Phase 6D). Pure functions only: no Redis, no identity.
 *
 * Daily board   rank = the Phase 6C entry score (fewer moves, then the earlier server-verified time).
 * Weekly board  Monday 00:00 UTC to Sunday 23:59:59.999 UTC, ISO weeks. Each day contributes the player's best
 *               verified result of that day: Gold 100, Silver 75, Bronze 50 points. Rank by
 *                 1. total points (more is better),
 *                 2. completed days (more is better),
 *                 3. total moves over those days (fewer is better),
 *                 4. the earlier server time the standing was reached (the latest change to the week),
 *                 5. the member id, which Redis uses for exact ties (deterministic, hidden from players).
 */

export const LEADERBOARD_API_VERSION = 1;
export const LEADERBOARD_ENDPOINT = '/api/leaderboard';
export const LEADERBOARD_PAGE_SIZE = 20;
export const MAX_LEADERBOARD_PAGE = 500;

export const LEADERBOARD_KINDS = ['daily', 'weekly'] as const;
export type LeaderboardKind = (typeof LEADERBOARD_KINDS)[number];

export const MEDAL_POINTS: Readonly<Record<Medal, number>> = { gold: 100, silver: 75, bronze: 50 };
export const WEEK_DAYS = 7;
const DAY_MS = 86_400_000;
/** Moves per daily result are bounded by the move budget; a week by seven of them. */
export const MAX_WEEK_MOVES = WEEK_DAYS * MAX_SAVED_ACTIONS;

// ---------------------------------------------------------------- calendar

const DATE_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;
const WEEK_KEY = /^(\d{4})-W(\d{2})$/;

export function isRealDate(key: string): boolean {
  const match = DATE_KEY.exec(key);
  if (!match) return false;
  const time = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return new Date(time).toISOString().slice(0, 10) === key;
}

export function dateKeyAt(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDays(dateKey: string, days: number): string {
  return dateKeyAt(Date.parse(`${dateKey}T00:00:00Z`) + days * DAY_MS);
}

/** ISO-8601 week of a UTC date (weeks start on Monday): 2026-12-09 -> "2026-W50". */
export function weekKeyOf(dateKey: string): string {
  const date = new Date(`${dateKey}T00:00:00Z`);
  const weekday = date.getUTCDay() === 0 ? 7 : date.getUTCDay();
  const thursday = new Date(date.getTime() + (4 - weekday) * DAY_MS);
  const year = thursday.getUTCFullYear();
  const week = Math.floor((thursday.getTime() - Date.UTC(year, 0, 1)) / (7 * DAY_MS)) + 1;
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/** The seven dates (Monday first) of an ISO week, or null if the key is not a real week. */
export function weekDates(weekKey: string): string[] | null {
  const match = WEEK_KEY.exec(weekKey);
  if (!match) return null;
  const year = Number(match[1]);
  const week = Number(match[2]);
  if (week < 1 || week > 53) return null;
  // January 4th is always in ISO week 1.
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const jan4Weekday = jan4.getUTCDay() === 0 ? 7 : jan4.getUTCDay();
  const monday = jan4.getTime() - (jan4Weekday - 1) * DAY_MS + (week - 1) * 7 * DAY_MS;
  const first = dateKeyAt(monday);
  const dates = Array.from({ length: WEEK_DAYS }, (_, i) => addDays(first, i));
  return weekKeyOf(first) === weekKey ? dates : null;
}

export function previousWeekKey(weekKey: string): string | null {
  const dates = weekDates(weekKey);
  return dates?.[0] ? weekKeyOf(addDays(dates[0], -7)) : null;
}

export function nextWeekKey(weekKey: string): string | null {
  const dates = weekDates(weekKey);
  return dates?.[0] ? weekKeyOf(addDays(dates[0], 7)) : null;
}

// ------------------------------------------------------------ weekly points

/** One day's contribution to a week: the player's best verified result of that day. */
export type WeekDay = { readonly medal: Medal; readonly moves: number };

export type WeekRecord = {
  readonly week: string;
  /** Date -> contribution. A later improvement of the same date replaces it; it never adds. */
  readonly days: Readonly<Record<string, WeekDay>>;
  /** Server time (whole seconds) of the latest change: earlier standings win ties. */
  readonly atSec: number;
};

export type WeekTotals = { readonly points: number; readonly days: number; readonly totalMoves: number };

export function weekTotals(record: WeekRecord | null): WeekTotals {
  let points = 0;
  let days = 0;
  let totalMoves = 0;
  for (const day of Object.values(record?.days ?? {})) {
    points += MEDAL_POINTS[day.medal];
    days += 1;
    totalMoves += day.moves;
  }
  return { points, days, totalMoves };
}

/** Replaces (never adds to) the contribution of `date`. */
export function applyDay(record: WeekRecord | null, week: string, date: string, day: WeekDay, atSec: number): WeekRecord {
  return { week, days: { ...(record?.days ?? {}), [date]: day }, atSec: Math.max(record?.atSec ?? 0, atSec) };
}

// ----------------------------------------------------------- score packing
// Redis sorted sets order by one number (lower = better). Both packings stay exact integers below 2^53.

/** The weekly standing in one integer: missing points, missing days, total moves, then time in seconds. */
export const WEEK_TIME_WEIGHT = 10_000_000_000;
const UNIT_POINTS = 25;
const MAX_UNITS = (WEEK_DAYS * MEDAL_POINTS.gold) / UNIT_POINTS;
const MOVE_BASE = MAX_WEEK_MOVES + 1;

export function weeklyScore(totals: WeekTotals, atSec: number): number {
  const missingUnits = MAX_UNITS - totals.points / UNIT_POINTS;
  const missingDays = WEEK_DAYS - totals.days;
  const key = (missingUnits * (WEEK_DAYS + 1) + missingDays) * MOVE_BASE + totals.totalMoves;
  return key * WEEK_TIME_WEIGHT + Math.min(atSec, WEEK_TIME_WEIGHT - 1);
}

export function decodeWeeklyScore(score: number): WeekTotals & { readonly atSec: number } {
  const key = Math.floor(score / WEEK_TIME_WEIGHT);
  const atSec = score - key * WEEK_TIME_WEIGHT;
  const totalMoves = key % MOVE_BASE;
  const rest = (key - totalMoves) / MOVE_BASE;
  const missingDays = rest % (WEEK_DAYS + 1);
  const missingUnits = (rest - missingDays) / (WEEK_DAYS + 1);
  return { points: (MAX_UNITS - missingUnits) * UNIT_POINTS, days: WEEK_DAYS - missingDays, totalMoves, atSec };
}

// ----------------------------------------------------------------- wire format

/** A period selector entry: the key the client sends back to select it. */
export type BoardPeriod = {
  /** `YYYY-MM-DD` (daily) or `YYYY-Www` (weekly). */
  readonly key: string;
  readonly start: string;
  /** Exclusive end (the next period's start). */
  readonly end: string;
  readonly open: boolean;
  readonly current: boolean;
  readonly previous: string | null;
  readonly next: string | null;
};

export type BoardRow = {
  readonly rank: number;
  /** Reddit username (never the account id), or null when WorldShift has not seen it yet. */
  readonly username: string | null;
  readonly avatarUrl: string | null;
  /** Daily: the medal earned. Weekly: null. */
  readonly medal: Medal | null;
  /** Daily: best moves. Weekly: null. */
  readonly moves: number | null;
  /** Weekly: total points, completed days and total moves. Daily: null. */
  readonly points: number | null;
  readonly days: number | null;
  readonly totalMoves: number | null;
  readonly you: boolean;
};

export type YouSummary = { readonly rank: number | null; readonly row: BoardRow | null };

export type LeaderboardResponse = {
  readonly apiVersion: typeof LEADERBOARD_API_VERSION;
  readonly kind: LeaderboardKind;
  readonly period: BoardPeriod;
  /** Players with a verified result in this period. */
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly rows: readonly BoardRow[];
  readonly viewer: 'signed_in' | 'guest';
  readonly you: YouSummary | null;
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

function isMedal(value: unknown): value is Medal {
  return MEDALS.some((medal) => medal === value);
}

function periodKeyOk(kind: LeaderboardKind, key: unknown): key is string {
  if (typeof key !== 'string') return false;
  return kind === 'daily' ? isRealDate(key) : weekDates(key) !== null;
}

function parsePeriod(kind: LeaderboardKind, input: unknown): Parsed<BoardPeriod> {
  if (!isRecord(input)) return { ok: false, reason: 'period must be an object' };
  const extra = onlyKeys(input, ['key', 'start', 'end', 'open', 'current', 'previous', 'next'], 'period');
  if (extra) return { ok: false, reason: extra };
  const { key, start, end, open, current, previous, next } = input;
  if (!periodKeyOk(kind, key) || !isTime(start) || !isTime(end) || typeof open !== 'boolean' || typeof current !== 'boolean') return { ok: false, reason: 'period is not valid' };
  for (const neighbour of [previous, next]) if (neighbour !== null && !periodKeyOk(kind, neighbour)) return { ok: false, reason: 'period neighbour is not valid' };
  return { ok: true, value: { key, start, end, open, current, previous: typeof previous === 'string' ? previous : null, next: typeof next === 'string' ? next : null } };
}

function parseRow(kind: LeaderboardKind, input: unknown, expectedRank: number | null): Parsed<BoardRow> {
  if (!isRecord(input)) return { ok: false, reason: 'row must be an object' };
  const extra = onlyKeys(input, ['rank', 'username', 'avatarUrl', 'medal', 'moves', 'points', 'days', 'totalMoves', 'you'], 'row');
  if (extra) return { ok: false, reason: extra };
  const { rank, username, avatarUrl, medal, moves, points, days, totalMoves, you } = input;
  if (!intIn(rank, 1, MAX_LEADERBOARD_PAGE * LEADERBOARD_PAGE_SIZE) || (expectedRank !== null && rank !== expectedRank)) return { ok: false, reason: 'row rank is not valid' };
  if (username !== null && (typeof username !== 'string' || !USERNAME_PATTERN.test(username))) return { ok: false, reason: 'row username is not a Reddit username' };
  if (avatarUrl !== null && (typeof avatarUrl !== 'string' || !isTrustedAvatarUrl(avatarUrl))) return { ok: false, reason: 'row avatar is not a Reddit image' };
  if (typeof you !== 'boolean') return { ok: false, reason: 'row you flag is not valid' };
  const base = { rank, username, avatarUrl, you };
  if (kind === 'daily') {
    if (!isMedal(medal) || !intIn(moves, 1, MAX_SAVED_ACTIONS) || points !== null || days !== null || totalMoves !== null) return { ok: false, reason: 'daily row fields are not valid' };
    return { ok: true, value: { ...base, medal, moves, points: null, days: null, totalMoves: null } };
  }
  if (medal !== null || moves !== null || !intIn(points, 0, WEEK_DAYS * MEDAL_POINTS.gold) || points % UNIT_POINTS !== 0 || !intIn(days, 1, WEEK_DAYS) || !intIn(totalMoves, 1, MAX_WEEK_MOVES)) {
    return { ok: false, reason: 'weekly row fields are not valid' };
  }
  return { ok: true, value: { ...base, medal: null, moves: null, points, days, totalMoves } };
}

export function parseLeaderboardResponse(input: unknown): Parsed<LeaderboardResponse> {
  if (!isRecord(input)) return { ok: false, reason: 'response must be an object' };
  const extra = onlyKeys(input, ['apiVersion', 'kind', 'period', 'total', 'page', 'pageSize', 'rows', 'viewer', 'you', 'serverTime'], 'response');
  if (extra) return { ok: false, reason: extra };
  if (input['apiVersion'] !== LEADERBOARD_API_VERSION) return { ok: false, reason: 'unsupported apiVersion' };
  const kind = LEADERBOARD_KINDS.find((k) => k === input['kind']);
  if (!kind) return { ok: false, reason: 'kind is not valid' };
  const period = parsePeriod(kind, input['period']);
  if (!period.ok) return period;
  const { total, page, pageSize, viewer, serverTime } = input;
  if (!intIn(total, 0, 10_000_000) || !intIn(page, 0, MAX_LEADERBOARD_PAGE) || pageSize !== LEADERBOARD_PAGE_SIZE) return { ok: false, reason: 'paging is not valid' };
  if (viewer !== 'signed_in' && viewer !== 'guest') return { ok: false, reason: 'viewer is not valid' };
  if (!isTime(serverTime)) return { ok: false, reason: 'serverTime is not a time' };
  const rawRows = input['rows'];
  if (!Array.isArray(rawRows) || rawRows.length > pageSize || (rawRows.length > 0 && page * pageSize + rawRows.length > total)) return { ok: false, reason: 'rows do not fit the paging' };
  const rows: BoardRow[] = [];
  for (let i = 0; i < rawRows.length; i += 1) {
    const row = parseRow(kind, rawRows[i], page * pageSize + i + 1);
    if (!row.ok) return row;
    rows.push(row.value);
  }
  let you: YouSummary | null = null;
  const rawYou = input['you'];
  if (viewer === 'guest') {
    if (rawYou !== null) return { ok: false, reason: 'a guest has no personal rank' };
  } else {
    if (!isRecord(rawYou) || onlyKeys(rawYou, ['rank', 'row'], 'you')) return { ok: false, reason: 'you is not valid' };
    const rank = rawYou['rank'];
    const row = rawYou['row'] === null ? ({ ok: true, value: null } as const) : parseRow(kind, rawYou['row'], null);
    if (!row.ok) return row;
    if (rank !== null && !intIn(rank, 1, total)) return { ok: false, reason: 'you.rank is not valid' };
    if ((rank === null) !== (row.value === null) || (row.value !== null && row.value.rank !== rank)) return { ok: false, reason: 'you is inconsistent' };
    you = { rank, row: row.value };
  }
  return { ok: true, value: { apiVersion: LEADERBOARD_API_VERSION, kind, period: period.value, total, page, pageSize, rows, viewer, you, serverTime } };
}

// ----------------------------------------------------------------- labels

/** "Dec 9" for a date key, "Dec 7 – Dec 13" for an ISO week. */
export function periodLabel(kind: LeaderboardKind, key: string): string {
  const fmt = (dateKey: string): string => new Date(`${dateKey}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  if (kind === 'daily') return fmt(key);
  const dates = weekDates(key);
  const first = dates?.[0];
  const last = dates?.[6];
  return first && last ? `${fmt(first)} – ${fmt(last)}` : key;
}
