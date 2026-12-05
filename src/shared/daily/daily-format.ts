import { createPuzzleState, type PuzzleConfig, type PuzzleState } from '../puzzle-engine.ts';
import { MOVE_BUDGET } from '../world-layout.ts';
import type { IslandArchetype, Rotation } from '../world-types.ts';

/**
 * Public daily puzzle format (client-safe). This is everything a player's
 * client needs. It deliberately contains no solution, target arrangement,
 * difficulty measurements or generation metadata; those live in
 * `daily-generator.ts` and never leave the server.
 */

export const DAILY_FORMAT_VERSION = 1;
export const DAILY_GENERATOR_VERSION = 'daily-v1';

export const DAILY_DIFFICULTIES = ['easy', 'medium', 'hard'] as const;
export type DailyDifficulty = (typeof DAILY_DIFFICULTIES)[number];

export type DailyPuzzle = {
  readonly formatVersion: typeof DAILY_FORMAT_VERSION;
  readonly generatorVersion: typeof DAILY_GENERATOR_VERSION;
  /** UTC calendar date, YYYY-MM-DD. */
  readonly date: string;
  readonly puzzleId: string;
  readonly seed: string;
  readonly difficulty: DailyDifficulty;
  readonly moveBudget: number;
  /** Resource rules the puzzle was verified against. */
  readonly resourceRules: string;
  readonly islands: readonly { readonly archetype: IslandArchetype; readonly row: number; readonly col: number; readonly rotation: Rotation }[];
};

export type DailyDate = {
  /** YYYY-MM-DD in UTC. */
  readonly key: string;
  /** Whole days since 1970-01-01 (UTC). */
  readonly dayNumber: number;
  /** 0 = Sunday ... 6 = Saturday (UTC). */
  readonly weekday: number;
};

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0');
}

/**
 * Normalises a date to its UTC calendar day. A `Date` is read in UTC, so every
 * player, in any time zone, gets the same puzzle at the same instant. A string
 * must be a real YYYY-MM-DD date (e.g. 2026-02-30 is rejected).
 */
export function toDailyDate(input: string | Date): DailyDate {
  let ms: number;
  if (typeof input === 'string') {
    const match = DATE_PATTERN.exec(input);
    if (!match) throw new Error(`Daily date must be YYYY-MM-DD, got "${input}"`);
    const [, y, m, d] = match;
    ms = Date.UTC(Number(y), Number(m) - 1, Number(d));
    const check = new Date(ms);
    if (check.getUTCFullYear() !== Number(y) || check.getUTCMonth() + 1 !== Number(m) || check.getUTCDate() !== Number(d)) {
      throw new Error(`Not a real calendar date: ${input}`);
    }
  } else {
    if (Number.isNaN(input.getTime())) throw new Error('Invalid Date');
    ms = Date.UTC(input.getUTCFullYear(), input.getUTCMonth(), input.getUTCDate());
  }
  const date = new Date(ms);
  const key = `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1, 2)}-${pad(date.getUTCDate(), 2)}`;
  return { key, dayNumber: Math.floor(ms / DAY_MS), weekday: date.getUTCDay() };
}

/** Versioned seed: changing the generator version changes every future puzzle, never silently. */
export function dailySeed(date: DailyDate): string {
  return `worldshift:${DAILY_GENERATOR_VERSION}:${date.key}`;
}

/**
 * Difficulty ramps through the UTC week: easy Mon-Tue, medium Wed-Fri,
 * hard at the weekend, when players have more time.
 */
export function difficultyForDate(date: DailyDate): DailyDifficulty {
  switch (date.weekday) {
    case 1:
    case 2:
      return 'easy';
    case 3:
    case 4:
    case 5:
      return 'medium';
    default:
      return 'hard';
  }
}

/** What the engines need to play any puzzle (daily, archive or practice). A `DailyPuzzle` satisfies it. */
export type PlayablePuzzle = Pick<DailyPuzzle, 'formatVersion' | 'puzzleId' | 'seed' | 'difficulty' | 'moveBudget' | 'resourceRules' | 'islands'>;

export function dailyPuzzleConfig(puzzle: PlayablePuzzle): PuzzleConfig {
  return {
    id: puzzle.puzzleId,
    seed: puzzle.seed,
    moveBudget: puzzle.moveBudget,
    islands: puzzle.islands.map((island) => ({ archetype: island.archetype, row: island.row, col: island.col, rotation: island.rotation })),
  };
}

/** Builds the authoritative puzzle state for a daily puzzle (client or server). */
export function createDailyPuzzleState(puzzle: PlayablePuzzle): PuzzleState {
  if (puzzle.formatVersion !== DAILY_FORMAT_VERSION) throw new Error(`Unsupported daily format ${String(puzzle.formatVersion)}`);
  if (puzzle.moveBudget !== MOVE_BUDGET) throw new Error(`Daily puzzles use the ${MOVE_BUDGET}-move budget`);
  return createPuzzleState(dailyPuzzleConfig(puzzle));
}
