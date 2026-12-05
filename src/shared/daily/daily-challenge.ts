import { parseRating, type PerformanceRating } from './rating.ts';
import { DEFAULT_RESOURCE_CONFIGURATION } from '../resource-model.ts';
import { MOVE_BUDGET } from '../world-layout.ts';
import { ISLAND_ARCHETYPES, type IslandArchetype, type Rotation } from '../world-types.ts';
import {
  DAILY_DIFFICULTIES,
  DAILY_FORMAT_VERSION,
  DAILY_GENERATOR_VERSION,
  dailySeed,
  toDailyDate,
  type DailyDate,
  type DailyDifficulty,
  type DailyPuzzle,
} from './daily-format.ts';

/**
 * The daily challenge as the server sends it (client-safe). Public puzzle data
 * only: nothing here can reveal a solution or how the puzzle was generated.
 * The client validates every response strictly (`parseDailyChallenge`) and
 * rejects anything with unexpected fields.
 */

export const DAILY_API_VERSION = 1;
/** Provisional launch day (challenge #1). The server can override it with `WORLDSHIFT_LAUNCH_DATE`. */
export const DEFAULT_LAUNCH_DATE = '2026-12-02';
export const DAY_MS = 86_400_000;

export type DailyChallenge = {
  readonly apiVersion: typeof DAILY_API_VERSION;
  /** 1 on the launch date, counting up daily. 0 means a pre-launch preview. */
  readonly challengeNumber: number;
  /** UTC date, YYYY-MM-DD. */
  readonly date: string;
  readonly puzzle: DailyPuzzle;
  /** ISO instant of the next UTC midnight, when the next challenge begins. */
  readonly nextChallengeAt: string;
  /** Server clock when the response was built; the client corrects its countdown with it. */
  readonly serverTime: string;
  /** Medal thresholds (Phase 5.3). Optional so an older server's response still loads; no medal is shown without it. */
  readonly rating?: PerformanceRating;
};

export type ApiErrorResponse = { readonly status: 'error'; readonly message: string };

// --------------------------------------------------------------- launch date

/** The configured launch date, falling back to the default for a missing or invalid value. */
export function resolveLaunchDate(value: string | null | undefined): DailyDate {
  if (value) {
    try {
      return toDailyDate(value.trim());
    } catch {
      // Fall through: a bad setting must never take the daily challenge down.
    }
  }
  return toDailyDate(DEFAULT_LAUNCH_DATE);
}

/** Challenge number for a date: 1 on launch day, 0 before launch (never negative). */
export function challengeNumberFor(date: DailyDate, launch: DailyDate): number {
  return Math.max(0, date.dayNumber - launch.dayNumber + 1);
}

/** The instant (ms since epoch) the day after `dayNumber` begins. */
export function nextChallengeAtMs(dayNumber: number): number {
  return (dayNumber + 1) * DAY_MS;
}

export function buildDailyChallenge(puzzle: DailyPuzzle, nowMs: number, launch: DailyDate): DailyChallenge {
  const date = toDailyDate(puzzle.date);
  return {
    apiVersion: DAILY_API_VERSION,
    challengeNumber: challengeNumberFor(date, launch),
    date: date.key,
    puzzle,
    nextChallengeAt: new Date(nextChallengeAtMs(date.dayNumber)).toISOString(),
    serverTime: new Date(nowMs).toISOString(),
  };
}

// ---------------------------------------------------------------- countdown

/** Offset between the server clock and this device's clock, measured when a response arrived. */
export type ServerClock = { readonly offsetMs: number };

export function clockFromChallenge(challenge: DailyChallenge, clientNowMs: number): ServerClock {
  return { offsetMs: Date.parse(challenge.serverTime) - clientNowMs };
}

/** Server time right now, so a wrong device clock or time zone cannot move midnight. */
export function serverNowMs(clock: ServerClock, clientNowMs: number): number {
  return clientNowMs + clock.offsetMs;
}

export function msUntilNextChallenge(challenge: DailyChallenge, nowMs: number): number {
  return Math.max(0, Date.parse(challenge.nextChallengeAt) - nowMs);
}

/** HH:MM:SS, rounding up so the display reaches 00:00:00 only when the day has truly ended. */
export function formatCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return [hours, minutes, seconds].map((n) => String(n).padStart(2, '0')).join(':');
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** "Dec 2", from a YYYY-MM-DD key, with no dependence on the device's locale or time zone. */
export function formatChallengeDate(dateKey: string): string {
  const date = toDailyDate(dateKey);
  const month = MONTHS[Number(date.key.slice(5, 7)) - 1] ?? '';
  return `${month} ${Number(date.key.slice(8, 10))}`;
}

export function difficultyLabel(difficulty: DailyDifficulty): string {
  return difficulty.charAt(0).toUpperCase() + difficulty.slice(1);
}

// ------------------------------------------------------------------ parsing

export type ParseResult = { readonly ok: true; readonly challenge: DailyChallenge } | { readonly ok: false; readonly reason: string };

type Rec = Record<string, unknown>;

export function isRecord(value: unknown): value is Rec {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isArchetype(value: unknown): value is IslandArchetype {
  return typeof value === 'string' && ISLAND_ARCHETYPES.some((archetype) => archetype === value);
}

export function isDifficulty(value: unknown): value is DailyDifficulty {
  return typeof value === 'string' && DAILY_DIFFICULTIES.some((difficulty) => difficulty === value);
}

function isRotation(value: unknown): value is Rotation {
  return value === 0 || value === 1 || value === 2 || value === 3;
}

export function isInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

/** Returns a problem description, or null when `record` has exactly the expected fields. */
export function fieldProblem(record: Rec, keys: readonly string[], label: string): string | null {
  for (const key of Object.keys(record)) if (!keys.includes(key)) return `${label} has an unexpected field "${key}"`;
  for (const key of keys) if (!(key in record)) return `${label} is missing "${key}"`;
  return null;
}

const CHALLENGE_KEYS = ['apiVersion', 'challengeNumber', 'date', 'puzzle', 'nextChallengeAt', 'serverTime'] as const;
const PUZZLE_KEYS = ['formatVersion', 'generatorVersion', 'date', 'puzzleId', 'seed', 'difficulty', 'moveBudget', 'resourceRules', 'islands'] as const;
const ISLAND_KEYS = ['archetype', 'row', 'col', 'rotation'] as const;

export type IslandsResult = { ok: true; islands: DailyPuzzle['islands'][number][] } | { ok: false; reason: string };

/** Strict validation of the six island placements shared by every puzzle kind. */
export function parseIslands(islands: unknown): IslandsResult {
  if (!Array.isArray(islands) || islands.length !== ISLAND_ARCHETYPES.length) return { ok: false, reason: 'puzzle must list exactly six islands' };
  const seenArchetypes = new Set<IslandArchetype>();
  const seenCells = new Set<string>();
  const parsed: DailyPuzzle['islands'][number][] = [];
  for (const entry of islands) {
    if (!isRecord(entry)) return { ok: false, reason: 'island is not an object' };
    const islandProblem = fieldProblem(entry, ISLAND_KEYS, 'island');
    if (islandProblem) return { ok: false, reason: islandProblem };
    const { archetype, row, col, rotation } = entry;
    if (!isArchetype(archetype)) return { ok: false, reason: 'unknown island archetype' };
    if (!isInt(row) || !isInt(col) || row < 0 || col < 0 || row > 2 || col > 2) return { ok: false, reason: 'island is outside the 3x3 board' };
    if (!isRotation(rotation)) return { ok: false, reason: 'invalid island rotation' };
    if (seenArchetypes.has(archetype)) return { ok: false, reason: `duplicate island ${archetype}` };
    if (seenCells.has(`${row},${col}`)) return { ok: false, reason: 'two islands share a cell' };
    seenArchetypes.add(archetype);
    seenCells.add(`${row},${col}`);
    parsed.push({ archetype, row, col, rotation });
  }
  return { ok: true, islands: parsed };
}

export function parsePuzzle(input: unknown, dateKey: string): { ok: true; puzzle: DailyPuzzle } | { ok: false; reason: string } {
  if (!isRecord(input)) return { ok: false, reason: 'puzzle is not an object' };
  const problem = fieldProblem(input, PUZZLE_KEYS, 'puzzle');
  if (problem) return { ok: false, reason: problem };
  const { formatVersion, generatorVersion, date, puzzleId, seed, difficulty, moveBudget, resourceRules, islands } = input;
  if (formatVersion !== DAILY_FORMAT_VERSION) return { ok: false, reason: 'unsupported puzzle format version' };
  if (generatorVersion !== DAILY_GENERATOR_VERSION) return { ok: false, reason: 'unsupported generator version' };
  if (date !== dateKey) return { ok: false, reason: 'puzzle date does not match the challenge date' };
  if (puzzleId !== `daily-${dateKey}`) return { ok: false, reason: 'unexpected puzzle id' };
  if (seed !== dailySeed(toDailyDate(dateKey))) return { ok: false, reason: 'unexpected puzzle seed' };
  if (!isDifficulty(difficulty)) return { ok: false, reason: 'unknown difficulty' };
  if (moveBudget !== MOVE_BUDGET) return { ok: false, reason: `move budget must be ${MOVE_BUDGET}` };
  if (resourceRules !== DEFAULT_RESOURCE_CONFIGURATION.id) return { ok: false, reason: 'unsupported resource rules' };
  const parsedIslands = parseIslands(islands);
  if (!parsedIslands.ok) return parsedIslands;
  const parsed = parsedIslands.islands;
  return {
    ok: true,
    puzzle: {
      formatVersion: DAILY_FORMAT_VERSION,
      generatorVersion: DAILY_GENERATOR_VERSION,
      date: dateKey,
      puzzleId: `daily-${dateKey}`,
      seed: dailySeed(toDailyDate(dateKey)),
      difficulty,
      moveBudget: MOVE_BUDGET,
      resourceRules: DEFAULT_RESOURCE_CONFIGURATION.id,
      islands: parsed,
    },
  };
}

/**
 * Strictly validates an untrusted server response. Unknown fields are rejected,
 * so a response that carried extra (private) data would be refused instead of used.
 */
export function parseDailyChallenge(input: unknown): ParseResult {
  if (!isRecord(input)) return { ok: false, reason: 'response is not an object' };
  const { rating: ratingInput, ...core } = input;
  const problem = fieldProblem(core, CHALLENGE_KEYS, 'response');
  if (problem) return { ok: false, reason: problem };
  const { apiVersion, challengeNumber, date, puzzle, nextChallengeAt, serverTime } = input;
  if (apiVersion !== DAILY_API_VERSION) return { ok: false, reason: 'unsupported API version' };
  if (!isInt(challengeNumber) || challengeNumber < 0) return { ok: false, reason: 'invalid challenge number' };
  if (typeof date !== 'string') return { ok: false, reason: 'date is not a string' };
  let day: DailyDate;
  try {
    day = toDailyDate(date);
  } catch {
    return { ok: false, reason: 'invalid challenge date' };
  }
  if (day.key !== date) return { ok: false, reason: 'challenge date is not normalised' };
  if (typeof nextChallengeAt !== 'string' || typeof serverTime !== 'string') return { ok: false, reason: 'timestamps must be strings' };
  const serverMs = Date.parse(serverTime);
  if (Number.isNaN(serverMs)) return { ok: false, reason: 'invalid server time' };
  if (toDailyDate(new Date(serverMs)).key !== date) return { ok: false, reason: 'server time is outside the challenge day' };
  if (nextChallengeAt !== new Date(nextChallengeAtMs(day.dayNumber)).toISOString()) return { ok: false, reason: 'next-challenge time is not the next UTC midnight' };
  const parsed = parsePuzzle(puzzle, date);
  if (!parsed.ok) return parsed;
  const base = { apiVersion: DAILY_API_VERSION, challengeNumber, date, puzzle: parsed.puzzle, nextChallengeAt, serverTime } as const;
  if (!('rating' in input)) return { ok: true, challenge: base };
  const rating = parseRating(ratingInput, MOVE_BUDGET);
  if (!rating.ok) return rating;
  return { ok: true, challenge: { ...base, rating: rating.rating } };
}
