import type { PuzzleState } from '../puzzle-engine.ts';
import type { PuzzleOutcome } from '../resource-engine.ts';
import { DEFAULT_RESOURCE_CONFIGURATION } from '../resource-model.ts';
import { MOVE_BUDGET } from '../world-layout.ts';
import {
  DAY_MS,
  challengeNumberFor,
  fieldProblem,
  formatChallengeDate,
  isDifficulty,
  isInt,
  isRecord,
  parseIslands,
  parsePuzzle,
  type DailyChallenge,
} from '../daily/daily-challenge.ts';
import {
  DAILY_FORMAT_VERSION,
  DAILY_GENERATOR_VERSION,
  difficultyForDate,
  toDailyDate,
  type DailyDate,
  type DailyDifficulty,
  type DailyPuzzle,
  type PlayablePuzzle,
} from '../daily/daily-format.ts';
import { awardMedal, parseRating, type Medal, type PerformanceRating } from '../daily/rating.ts';

/**
 * Game modes (Phase 5.3, client-safe): Today's Challenge, Puzzle Archive and
 * Practice. This module holds the public formats, strict parsers and the pure
 * rules (archive boundaries, switching, result separation). Generation lives in
 * server-only modules.
 *
 * The tutorial is deliberately not a mode: it runs on its own practice board
 * and never produces a result.
 */

export const MODE_API_VERSION = 1;
export const ARCHIVE_ENDPOINT = '/api/archive';
export const PRACTICE_ENDPOINT = '/api/practice';
export const ARCHIVE_PAGE_SIZE = 20;

export const GAME_MODES = ['daily', 'archive', 'practice'] as const;
export type GameMode = (typeof GAME_MODES)[number];

export const MODE_TITLES: Readonly<Record<GameMode, string>> = {
  daily: 'Today’s Challenge',
  archive: 'Puzzle Archive',
  practice: 'Practice Mode',
};

// ------------------------------------------------------------------ identity

/** What the player is currently playing, for the header, victory card and (later) saved results. */
export type PlayIdentity = {
  readonly mode: GameMode;
  readonly puzzleId: string;
  readonly difficulty: DailyDifficulty;
  /** Daily and archive only. */
  readonly challengeNumber: number | null;
  /** Daily and archive only (YYYY-MM-DD). */
  readonly date: string | null;
  /** Practice only: the short code that names the puzzle. */
  readonly code: string | null;
  readonly rating: PerformanceRating | null;
};

/** "Daily #1 · Dec 2", "Archive #3 · Dec 4" or "Practice · K7M2QX". */
export function identityTitle(identity: PlayIdentity): { readonly title: string; readonly detail: string } {
  if (identity.mode === 'practice') return { title: 'Practice', detail: identity.code ? `· ${identity.code.toUpperCase()}` : '' };
  const number = identity.challengeNumber ?? 0;
  const title = number <= 0 ? 'Daily preview' : identity.mode === 'archive' ? `Archive #${number}` : `Daily #${number}`;
  return { title, detail: identity.date ? `· ${formatChallengeDate(identity.date)}` : '' };
}

export function dailyIdentity(challenge: DailyChallenge): PlayIdentity {
  return {
    mode: 'daily',
    puzzleId: challenge.puzzle.puzzleId,
    difficulty: challenge.puzzle.difficulty,
    challengeNumber: challenge.challengeNumber,
    date: challenge.date,
    code: null,
    rating: challenge.rating ?? null,
  };
}

export function archiveIdentity(challenge: ArchiveChallenge): PlayIdentity {
  return {
    mode: 'archive',
    puzzleId: challenge.puzzle.puzzleId,
    difficulty: challenge.puzzle.difficulty,
    challengeNumber: challenge.challengeNumber,
    date: challenge.date,
    code: null,
    rating: challenge.rating,
  };
}

export function practiceIdentity(challenge: PracticeChallenge): PlayIdentity {
  return {
    mode: 'practice',
    puzzleId: challenge.puzzle.puzzleId,
    difficulty: challenge.puzzle.difficulty,
    challengeNumber: null,
    date: null,
    code: challenge.code,
    rating: challenge.rating,
  };
}

// ------------------------------------------------------------------- archive

export type ArchiveEntry = {
  readonly challengeNumber: number;
  readonly date: string;
  readonly difficulty: DailyDifficulty;
};

export type ArchivePage = {
  readonly apiVersion: typeof MODE_API_VERSION;
  readonly mode: 'archive';
  readonly page: number;
  readonly pageSize: number;
  /** Completed daily challenges: launch day up to yesterday. */
  readonly total: number;
  /** Newest first. */
  readonly entries: readonly ArchiveEntry[];
  readonly serverTime: string;
};

export type ArchiveChallenge = {
  readonly apiVersion: typeof MODE_API_VERSION;
  readonly mode: 'archive';
  readonly challengeNumber: number;
  readonly date: string;
  readonly puzzle: DailyPuzzle;
  readonly rating: PerformanceRating;
  readonly serverTime: string;
};

export type ArchiveDateCheck =
  | { readonly ok: true; readonly date: DailyDate }
  | { readonly ok: false; readonly status: 400 | 403 | 404 | 409; readonly code: 'invalid_date' | 'future' | 'before_launch' | 'today'; readonly message: string };

/**
 * Which dates the archive may serve. Only days that have *ended* in UTC and
 * began on or after the launch date: launch <= date < today. Today's puzzle is
 * served by the daily endpoint, and anything later must never be revealed.
 */
export function checkArchiveDate(input: string, launch: DailyDate, nowMs: number): ArchiveDateCheck {
  let date: DailyDate;
  try {
    date = toDailyDate(input);
  } catch {
    return { ok: false, status: 400, code: 'invalid_date', message: 'That is not a valid challenge date.' };
  }
  if (date.key !== input) return { ok: false, status: 400, code: 'invalid_date', message: 'That is not a valid challenge date.' };
  const today = toDailyDate(new Date(nowMs));
  if (date.dayNumber > today.dayNumber) return { ok: false, status: 403, code: 'future', message: 'That challenge has not happened yet.' };
  if (date.dayNumber === today.dayNumber) return { ok: false, status: 409, code: 'today', message: 'That is today’s challenge. Play it from Today’s Challenge.' };
  if (date.dayNumber < launch.dayNumber) return { ok: false, status: 404, code: 'before_launch', message: 'There was no challenge on that date.' };
  return { ok: true, date };
}

/** Number of archived challenges (launch day up to yesterday). Zero on launch day and before. */
export function archiveCount(launch: DailyDate, nowMs: number): number {
  const today = toDailyDate(new Date(nowMs));
  return Math.max(0, today.dayNumber - launch.dayNumber);
}

/** One page of the archive, newest first. A page past the end is simply empty. */
export function archiveEntries(launch: DailyDate, nowMs: number, page: number, pageSize = ARCHIVE_PAGE_SIZE): ArchiveEntry[] {
  const total = archiveCount(launch, nowMs);
  const today = toDailyDate(new Date(nowMs));
  const out: ArchiveEntry[] = [];
  for (let i = page * pageSize; i < Math.min(total, (page + 1) * pageSize); i += 1) {
    const dayNumber = today.dayNumber - 1 - i;
    const date = toDailyDate(new Date(dayNumber * DAY_MS));
    out.push({ challengeNumber: challengeNumberFor(date, launch), date: date.key, difficulty: difficultyForDate(date) });
  }
  return out;
}

// ------------------------------------------------------------------ practice

export const PRACTICE_GENERATOR_VERSION = 'practice-v1';
/** Letters and digits without look-alikes (no i, l, o, 0, 1). */
export const PRACTICE_CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export const PRACTICE_CODE_LENGTH = 6;
export const PRACTICE_CODE_PATTERN = /^[abcdefghjkmnpqrstuvwxyz23456789]{6}$/;

export function practiceSeed(difficulty: DailyDifficulty, code: string): string {
  return `worldshift:${PRACTICE_GENERATOR_VERSION}:${difficulty}:${code}`;
}

export function practiceId(difficulty: DailyDifficulty, code: string): string {
  return `practice-${difficulty}-${code}`;
}

export type PracticePuzzle = PlayablePuzzle & { readonly generatorVersion: typeof DAILY_GENERATOR_VERSION };

export type PracticeChallenge = {
  readonly apiVersion: typeof MODE_API_VERSION;
  readonly mode: 'practice';
  readonly code: string;
  readonly puzzle: PracticePuzzle;
  readonly rating: PerformanceRating;
};

// ------------------------------------------------------------------- parsing

export type Parsed<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string };

function fail(reason: string): { readonly ok: false; readonly reason: string } {
  return { ok: false, reason };
}

export function parseArchivePage(input: unknown): Parsed<ArchivePage> {
  if (!isRecord(input)) return fail('response is not an object');
  const problem = fieldProblem(input, ['apiVersion', 'mode', 'page', 'pageSize', 'total', 'entries', 'serverTime'], 'archive page');
  if (problem) return fail(problem);
  const { apiVersion, mode, page, pageSize, total, entries, serverTime } = input;
  if (apiVersion !== MODE_API_VERSION || mode !== 'archive') return fail('unsupported archive response');
  if (!isInt(page) || page < 0 || !isInt(pageSize) || pageSize < 1 || pageSize > 100 || !isInt(total) || total < 0) return fail('invalid archive paging');
  if (typeof serverTime !== 'string' || Number.isNaN(Date.parse(serverTime))) return fail('invalid server time');
  if (!Array.isArray(entries) || entries.length > pageSize) return fail('invalid archive entries');
  const todayNumber = toDailyDate(new Date(Date.parse(serverTime))).dayNumber;
  const parsed: ArchiveEntry[] = [];
  for (const entry of entries) {
    if (!isRecord(entry)) return fail('archive entry is not an object');
    const entryProblem = fieldProblem(entry, ['challengeNumber', 'date', 'difficulty'], 'archive entry');
    if (entryProblem) return fail(entryProblem);
    const { challengeNumber, date, difficulty } = entry;
    if (!isInt(challengeNumber) || challengeNumber < 1 || typeof date !== 'string' || !isDifficulty(difficulty)) return fail('invalid archive entry');
    let day: DailyDate;
    try {
      day = toDailyDate(date);
    } catch {
      return fail('invalid archive entry date');
    }
    if (day.key !== date || difficultyForDate(day) !== difficulty) return fail('archive entry difficulty does not match its date');
    if (day.dayNumber >= todayNumber) return fail('archive lists a day that has not ended');
    parsed.push({ challengeNumber, date, difficulty });
  }
  return { ok: true, value: { apiVersion: MODE_API_VERSION, mode: 'archive', page, pageSize, total, entries: parsed, serverTime } };
}

export function parseArchiveChallenge(input: unknown): Parsed<ArchiveChallenge> {
  if (!isRecord(input)) return fail('response is not an object');
  const problem = fieldProblem(input, ['apiVersion', 'mode', 'challengeNumber', 'date', 'puzzle', 'rating', 'serverTime'], 'archive challenge');
  if (problem) return fail(problem);
  const { apiVersion, mode, challengeNumber, date, puzzle, rating, serverTime } = input;
  if (apiVersion !== MODE_API_VERSION || mode !== 'archive') return fail('unsupported archive response');
  if (!isInt(challengeNumber) || challengeNumber < 1) return fail('invalid challenge number');
  if (typeof date !== 'string' || typeof serverTime !== 'string' || Number.isNaN(Date.parse(serverTime))) return fail('invalid date or time');
  let day: DailyDate;
  try {
    day = toDailyDate(date);
  } catch {
    return fail('invalid challenge date');
  }
  if (day.key !== date) return fail('challenge date is not normalised');
  if (day.dayNumber >= toDailyDate(new Date(Date.parse(serverTime))).dayNumber) return fail('archive challenge has not ended yet');
  const parsedPuzzle = parsePuzzle(puzzle, date);
  if (!parsedPuzzle.ok) return parsedPuzzle;
  const parsedRating = parseRating(rating, MOVE_BUDGET);
  if (!parsedRating.ok) return parsedRating;
  return { ok: true, value: { apiVersion: MODE_API_VERSION, mode: 'archive', challengeNumber, date, puzzle: parsedPuzzle.puzzle, rating: parsedRating.rating, serverTime } };
}

export function parsePracticeChallenge(input: unknown): Parsed<PracticeChallenge> {
  if (!isRecord(input)) return fail('response is not an object');
  const problem = fieldProblem(input, ['apiVersion', 'mode', 'code', 'puzzle', 'rating'], 'practice challenge');
  if (problem) return fail(problem);
  const { apiVersion, mode, code, puzzle, rating } = input;
  if (apiVersion !== MODE_API_VERSION || mode !== 'practice') return fail('unsupported practice response');
  if (typeof code !== 'string' || !PRACTICE_CODE_PATTERN.test(code)) return fail('invalid practice code');
  if (!isRecord(puzzle)) return fail('puzzle is not an object');
  const puzzleProblem = fieldProblem(puzzle, ['formatVersion', 'generatorVersion', 'puzzleId', 'seed', 'difficulty', 'moveBudget', 'resourceRules', 'islands'], 'puzzle');
  if (puzzleProblem) return fail(puzzleProblem);
  const { formatVersion, generatorVersion, puzzleId, seed, difficulty, moveBudget, resourceRules, islands } = puzzle;
  if (formatVersion !== DAILY_FORMAT_VERSION || generatorVersion !== DAILY_GENERATOR_VERSION) return fail('unsupported puzzle version');
  if (!isDifficulty(difficulty)) return fail('unknown difficulty');
  if (puzzleId !== practiceId(difficulty, code)) return fail('unexpected puzzle id');
  if (seed !== practiceSeed(difficulty, code)) return fail('unexpected puzzle seed');
  if (moveBudget !== MOVE_BUDGET) return fail(`move budget must be ${MOVE_BUDGET}`);
  if (resourceRules !== DEFAULT_RESOURCE_CONFIGURATION.id) return fail('unsupported resource rules');
  const parsedIslands = parseIslands(islands);
  if (!parsedIslands.ok) return parsedIslands;
  const parsedRating = parseRating(rating, MOVE_BUDGET);
  if (!parsedRating.ok) return parsedRating;
  return {
    ok: true,
    value: {
      apiVersion: MODE_API_VERSION,
      mode: 'practice',
      code,
      puzzle: {
        formatVersion: DAILY_FORMAT_VERSION,
        generatorVersion: DAILY_GENERATOR_VERSION,
        puzzleId: practiceId(difficulty, code),
        seed: practiceSeed(difficulty, code),
        difficulty,
        moveBudget: MOVE_BUDGET,
        resourceRules: DEFAULT_RESOURCE_CONFIGURATION.id,
        islands: parsedIslands.islands,
      },
      rating: parsedRating.rating,
    },
  };
}

// ----------------------------------------------------------------- switching

/** An unfinished puzzle is one the player has started and neither restored nor run out of moves on. */
export function isUnfinished(state: PuzzleState, outcome: PuzzleOutcome): boolean {
  return state.history.length > 0 && outcome === 'playing';
}

export type SwitchTarget =
  | { readonly mode: 'daily' }
  | { readonly mode: 'archive'; readonly date: string }
  /** `code` reopens one practice puzzle; `resume` reopens this difficulty's unfinished saved puzzle if there is one (Phase 6B). */
  | { readonly mode: 'practice'; readonly difficulty: DailyDifficulty; readonly code?: string; readonly resume?: boolean };

/** Message for the confirmation card, naming what would be lost. */
export function discardMessage(current: PlayIdentity, target: SwitchTarget): string {
  const here = current.mode === 'practice' ? 'this practice puzzle' : current.mode === 'archive' ? 'this archive puzzle' : 'today’s puzzle';
  const next = target.mode === 'daily' ? 'Today’s Challenge' : target.mode === 'archive' ? 'that archive puzzle' : 'practice';
  return `You have moves in progress on ${here}. Progress isn’t saved yet, so switching to ${next} starts a fresh board and discards these moves.`;
}

/** Copy for the "Leave tutorial?" confirmation (the tutorial is never a mode, so leaving it is its own step). */
export const TUTORIAL_LEAVE_COPY = {
  title: 'Leave tutorial?',
  message: 'The tutorial is still in progress. Leaving ends it, and you can replay it any time from the Help menu.',
  leave: 'Leave tutorial',
  stay: 'Continue tutorial',
} as const;

export type TutorialExit =
  /** No tutorial is running: switch as usual. */
  | 'none'
  /** Confirm, end the tutorial, then continue to the chosen puzzle. */
  | 'leave-then-switch'
  /** Confirm and end the tutorial only: the player is already on the daily puzzle they chose. */
  | 'leave-only';

/**
 * What choosing `target` means while the tutorial may be running. Choosing Today's Challenge while
 * already on today's (current) daily puzzle only ends the tutorial; anything else also switches.
 */
export function tutorialExit(tutorialActive: boolean, current: GameMode, target: GameMode, rolloverDue: boolean): TutorialExit {
  if (!tutorialActive) return 'none';
  return target === 'daily' && current === 'daily' && !rolloverDue ? 'leave-only' : 'leave-then-switch';
}

// ------------------------------------------------------------------- results

export type ModeResult = {
  readonly mode: GameMode;
  readonly puzzleId: string;
  readonly difficulty: DailyDifficulty;
  readonly outcome: 'restored' | 'moves_exhausted';
  readonly movesUsed: number;
  readonly moveBudget: number;
  readonly percent: number;
  /** Null unless the world was restored and a rating was available. */
  readonly medal: Medal | null;
};

/** Builds the result of a finished attempt; a medal is awarded only for a restoration. */
export function buildResult(identity: PlayIdentity, outcome: 'restored' | 'moves_exhausted', movesUsed: number, moveBudget: number, percent: number): ModeResult {
  const medal = outcome === 'restored' && identity.rating ? awardMedal(identity.rating, movesUsed) : null;
  return { mode: identity.mode, puzzleId: identity.puzzleId, difficulty: identity.difficulty, outcome, movesUsed, moveBudget, percent, medal };
}

/**
 * In-memory results, kept per mode so daily, archive and practice can never
 * mix. A result is accepted only if its puzzle id belongs to its mode (practice
 * ids start with "practice-", daily and archive ids with "daily-"). Nothing is
 * persisted: Phase 6 will put a store behind `ResultSink` (mode-interfaces.ts).
 */
export class ResultLedger {
  private readonly buckets: Record<GameMode, Map<string, ModeResult[]>> = { daily: new Map(), archive: new Map(), practice: new Map() };

  record(result: ModeResult): boolean {
    const expectedPrefix = result.mode === 'practice' ? 'practice-' : 'daily-';
    if (!result.puzzleId.startsWith(expectedPrefix)) return false;
    if (result.movesUsed < 1 || result.movesUsed > result.moveBudget) return false;
    const bucket = this.buckets[result.mode];
    bucket.set(result.puzzleId, [...(bucket.get(result.puzzleId) ?? []), result]);
    return true;
  }

  attempts(mode: GameMode, puzzleId: string): readonly ModeResult[] {
    return this.buckets[mode].get(puzzleId) ?? [];
  }

  /** The best restoration (fewest moves) on a puzzle in a mode, or null. */
  best(mode: GameMode, puzzleId: string): ModeResult | null {
    let best: ModeResult | null = null;
    for (const result of this.attempts(mode, puzzleId)) {
      if (result.outcome !== 'restored') continue;
      if (!best || result.movesUsed < best.movesUsed) best = result;
    }
    return best;
  }

  count(mode: GameMode): number {
    let n = 0;
    for (const list of this.buckets[mode].values()) n += list.length;
    return n;
  }
}
