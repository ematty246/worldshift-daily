import { applyAction, createPuzzleState, type PuzzleAction, type PuzzleState } from '../puzzle-engine.ts';
import { evaluateBoard } from '../resource-engine.ts';
import { DEFAULT_RESOURCE_CONFIGURATION, type ResourceConfiguration } from '../resource-model.ts';
import { SeededRandom } from '../seeded-random.ts';
import { MOVE_BUDGET } from '../world-layout.ts';
import { ISLAND_ORDER, actionBetween, boardToConfig, decodeBoard, neighbourBoards, type BoardKey } from './board-key.ts';
import {
  DAILY_FORMAT_VERSION,
  DAILY_GENERATOR_VERSION,
  dailySeed,
  difficultyForDate,
  toDailyDate,
  type DailyDate,
  type DailyDifficulty,
  type DailyPuzzle,
} from './daily-format.ts';
import { FALLBACK_PUZZLES } from './fallbacks.ts';
import { RESTORED_BOARDS_V1 } from './restored-boards.ts';
import { measureMinimumSolution, type MinimumSolution } from './solution-distance.ts';

/**
 * SERVER-ONLY daily puzzle generator (Phase 5.1).
 *
 * Constructive and verified:
 *   1. pick a fully restored arrangement (scheduled so consecutive days differ),
 *   2. scramble it with a seeded random walk of legal actions: no immediate
 *      inverses, no revisited boards, and no pass through another restored board,
 *   3. prove the minimum solution length with a bounded meet-in-the-middle search
 *      and accept the scramble only if it matches the day's difficulty tier,
 *   4. replay the reversed walk through the authoritative puzzle engine and
 *      resource simulator and reject anything that does not end fully restored.
 *
 * Deterministic retries use forked seeds; validated fallbacks cover the
 * (never observed in testing) case of every retry failing.
 *
 * Never import this module from client code: its result carries the solution.
 */

/** Marker present only in private metadata; `check:production` fails if it reaches a client bundle. */
export const PRIVATE_GENERATION_MARKER = 'worldshift-daily-private-v1';

export type DifficultyRule = {
  /** Inclusive range for the proven minimum number of actions. */
  readonly minimum: readonly [number, number];
  /** Inclusive range for the scramble (verified solution) length. Always within the move budget. */
  readonly scramble: readonly [number, number];
};

/**
 * Difficulty is measured, not assumed: the tier is decided by the *proven
 * minimum* solution length (spare moves = budget - minimum). The scramble
 * length is only the length of the verified solution, an upper bound.
 */
export const DIFFICULTY_RULES: Readonly<Record<DailyDifficulty, DifficultyRule>> = {
  easy: { minimum: [3, 4], scramble: [4, 6] },
  medium: { minimum: [5, 6], scramble: [6, 8] },
  hard: { minimum: [7, MOVE_BUDGET], scramble: [8, MOVE_BUDGET] },
};

export const MAX_ATTEMPTS = 64;
/** A starting board is never reused within this many previous days. */
export const REPEAT_LOOKBACK_DAYS = 90;

export type DailyPuzzleSecret = {
  readonly marker: typeof PRIVATE_GENERATION_MARKER;
  readonly date: string;
  /** Verified solution, replayed through the puzzle engine and resource simulator. */
  readonly solution: readonly PuzzleAction[];
  readonly verifiedSolutionLength: number;
  /** Proven minimum: exact when it is at most 8, otherwise a proven lower bound. */
  readonly minimumSolution: MinimumSolution;
  readonly startBoard: BoardKey;
  readonly targetBoard: BoardKey;
  readonly attempts: number;
  readonly usedFallback: boolean;
  readonly metrics: {
    readonly islandsTouched: number;
    readonly moveActions: number;
    readonly rotateActions: number;
    readonly startPercent: number;
    /** Spare moves when playing optimally (budget - proven minimum, or its upper bound). */
    readonly spareMoves: number;
  };
};

export type DailyGeneration = { readonly puzzle: DailyPuzzle; readonly secret: DailyPuzzleSecret };

export type GenerationSeeds = {
  readonly scramble: (date: DailyDate) => string;
  readonly targets: (block: number) => string;
};

const legacySeeds: GenerationSeeds = {
  scramble: dailySeed,
  targets: (block) => `worldshift:${DAILY_GENERATOR_VERSION}:targets:${block}`,
};

export type GenerateOptions = {
  readonly seedsForDay?: (date: DailyDate) => GenerationSeeds | undefined;
  readonly resources?: ResourceConfiguration;
  readonly restoredBoards?: readonly BoardKey[];
  /** For tests: force the fallback path by allowing zero attempts. */
  readonly maxAttempts?: number;
};

type CoreCandidate = { readonly start: BoardKey; readonly attempt: number };

// ----------------------------------------------------------- target schedule

function differsInAtMostOne(a: BoardKey, b: BoardKey): boolean {
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) diff += 1;
  return diff <= 1;
}

/** Groups arrangements that differ by at most one island's cell or facing (near-duplicates). */
function families(restored: readonly BoardKey[]): number[][] {
  const parent = restored.map((_, i) => i);
  const find = (i: number): number => {
    let r = i;
    while (parent[r] !== r) r = parent[r] ?? r;
    return r;
  };
  for (let i = 0; i < restored.length; i += 1) {
    for (let j = i + 1; j < restored.length; j += 1) {
      if (differsInAtMostOne(restored[i] ?? '', restored[j] ?? '')) parent[find(j)] = find(i);
    }
  }
  const groups = new Map<number, number[]>();
  restored.forEach((_, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), i]));
  return [...groups.values()];
}

function shuffled<T>(items: readonly T[], rng: SeededRandom): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = rng.int(0, i);
    const tmp = out[i];
    const other = out[j];
    if (tmp === undefined || other === undefined) continue;
    out[i] = other;
    out[j] = tmp;
  }
  return out;
}

/**
 * One block's schedule, depending only on the block number. Each pass uses
 * one member of every family, so consecutive days inside a pass always come
 * from different families. The first entry of each later pass is swapped away
 * from the previous pass's last family.
 */
function blockSchedule(block: number, restored: readonly BoardKey[], seeds: GenerationSeeds): { index: number; family: number }[] {
  const rng = new SeededRandom(seeds.targets(block));
  const groups = families(restored).map((members) => shuffled(members, rng));
  const passes = Math.max(...groups.map((g) => g.length));
  const schedule: { index: number; family: number }[] = [];
  for (let pass = 0; pass < passes; pass += 1) {
    const order = shuffled(
      groups.map((_, f) => f).filter((f) => (groups[f]?.length ?? 0) > pass),
      rng,
    );
    const lastFamily = schedule[schedule.length - 1]?.family;
    if (order.length > 1 && order[0] === lastFamily) {
      const first = order[0];
      const second = order[1];
      if (first !== undefined && second !== undefined) {
        order[0] = second;
        order[1] = first;
      }
    }
    for (const f of order) schedule.push({ index: groups[f]?.[pass] ?? 0, family: f });
  }
  return schedule;
}

/**
 * Which restored arrangement a date starts from. Every arrangement is used
 * exactly once per block of N days, and two near-identical arrangements are
 * never scheduled on consecutive days, including across block boundaries.
 * Each block depends only on itself and the previous block's (unadjusted) last
 * entry, so there is no recursion over history.
 */
export function targetIndexForDay(dayNumber: number, restored: readonly BoardKey[], seeds = legacySeeds): number {
  const count = restored.length;
  const block = Math.floor(dayNumber / count);
  const position = dayNumber - block * count;
  const schedule = blockSchedule(block, restored, seeds);
  const previousLast = blockSchedule(block - 1, restored, seeds).at(-1)?.family;
  // The swap touches only the first two entries of the first pass, never a block's last entry.
  if (schedule.length > 1 && schedule[0]?.family === previousLast) {
    const first = schedule[0];
    const second = schedule[1];
    if (first && second && second.family !== previousLast) {
      schedule[0] = second;
      schedule[1] = first;
    }
  }
  return schedule[position]?.index ?? 0;
}

// --------------------------------------------------------------- verification

export type VerificationResult = { readonly ok: true; readonly startPercent: number } | { readonly ok: false; readonly problem: string };

/**
 * Replays a solution through the authoritative engines: the start must not be
 * restored, every action must be legal, no board may repeat, nothing before the
 * last action may be restored, the end must be fully restored, and the whole
 * solution must fit the move budget.
 */
export function verifySolution(start: PuzzleState, solution: readonly PuzzleAction[], resources: ResourceConfiguration): VerificationResult {
  const initial = evaluateBoard(start, resources);
  if (initial.simulation.fullyRestored) return { ok: false, problem: 'start is already restored' };
  if (solution.length === 0 || solution.length > start.moveBudget) return { ok: false, problem: `solution length ${solution.length} outside 1..${start.moveBudget}` };
  const seen = new Set<string>([JSON.stringify(start.islands)]);
  let state = start;
  for (let i = 0; i < solution.length; i += 1) {
    const action = solution[i];
    if (!action) return { ok: false, problem: `missing action ${i}` };
    const result = applyAction(state, action);
    if (!result.ok) return { ok: false, problem: `action ${i + 1} rejected: ${result.reason}` };
    state = result.state;
    const key = JSON.stringify(state.islands);
    if (seen.has(key)) return { ok: false, problem: `board repeats at action ${i + 1}` };
    seen.add(key);
    const evaluation = evaluateBoard(state, resources);
    const last = i === solution.length - 1;
    if (!last && evaluation.simulation.fullyRestored) return { ok: false, problem: `restored early at action ${i + 1}` };
    if (last && (evaluation.outcome !== 'restored' || !evaluation.simulation.fullyRestored)) return { ok: false, problem: 'final board is not restored' };
  }
  return { ok: true, startPercent: initial.simulation.restorationPercent };
}

// ------------------------------------------------------------------ generator

function inRange(value: number, [lo, hi]: readonly [number, number]): boolean {
  return value >= lo && value <= hi;
}

export function minimumMatches(minimum: MinimumSolution, rule: DifficultyRule, scrambleLength: number): boolean {
  if (minimum.kind === 'exact') return inRange(minimum.value, rule.minimum) && minimum.value <= scrambleLength;
  // Only a hard puzzle can exceed the provable limit; its verified solution still bounds it within the budget.
  return minimum.value <= rule.minimum[1] && minimum.value >= rule.minimum[0] && scrambleLength >= minimum.value;
}

type Candidate = { readonly path: BoardKey[] };

/** Seeded random walk away from a restored board. Returns null when the walk gets stuck. */
export function scramble(target: BoardKey, length: number, rng: SeededRandom, restored: ReadonlySet<BoardKey>): Candidate | null {
  const path: BoardKey[] = [target];
  const visited = new Set<BoardKey>(path);
  for (let step = 0; step < length; step += 1) {
    const current = path[path.length - 1] ?? target;
    // Excluding visited boards also excludes the immediate inverse of the last action.
    const options = neighbourBoards(current).filter((next) => !visited.has(next) && !restored.has(next));
    if (options.length === 0) return null;
    const next = options[rng.int(0, options.length - 1)] ?? options[0];
    if (next === undefined) return null;
    path.push(next);
    visited.add(next);
  }
  return { path };
}

export function islandsTouched(path: readonly BoardKey[]): number {
  const touched = new Set<number>();
  for (let i = 1; i < path.length; i += 1) {
    const a = decodeBoard(path[i - 1] ?? '');
    const b = decodeBoard(path[i] ?? '');
    for (let k = 0; k < ISLAND_ORDER.length; k += 1) if (a.cells[k] !== b.cells[k] || a.rotations[k] !== b.rotations[k]) touched.add(k);
  }
  return touched.size;
}

function publicPuzzle(date: DailyDate, difficulty: DailyDifficulty, start: BoardKey, resources: ResourceConfiguration): DailyPuzzle {
  const seed = dailySeed(date);
  const config = boardToConfig(start, `daily-${date.key}`, seed);
  return {
    formatVersion: DAILY_FORMAT_VERSION,
    generatorVersion: DAILY_GENERATOR_VERSION,
    date: date.key,
    puzzleId: `daily-${date.key}`,
    seed,
    difficulty,
    moveBudget: MOVE_BUDGET,
    resourceRules: resources.id,
    islands: config.islands.map((island) => ({ archetype: island.archetype, row: island.row, col: island.col, rotation: island.rotation ?? 0 })),
  };
}

function finish(
  date: DailyDate,
  difficulty: DailyDifficulty,
  start: BoardKey,
  target: BoardKey,
  solution: readonly PuzzleAction[],
  minimum: MinimumSolution,
  touched: number,
  attempts: number,
  usedFallback: boolean,
  resources: ResourceConfiguration,
): DailyGeneration | null {
  const puzzle = publicPuzzle(date, difficulty, start, resources);
  const verification = verifySolution(createPuzzleState(boardToConfig(start, puzzle.puzzleId, puzzle.seed)), solution, resources);
  if (!verification.ok) return null;
  return {
    puzzle,
    secret: {
      marker: PRIVATE_GENERATION_MARKER,
      date: date.key,
      solution,
      verifiedSolutionLength: solution.length,
      minimumSolution: minimum,
      startBoard: start,
      targetBoard: target,
      attempts,
      usedFallback,
      metrics: {
        islandsTouched: touched,
        moveActions: solution.filter((a) => a.type === 'MOVE_ISLAND').length,
        rotateActions: solution.filter((a) => a.type === 'ROTATE_ISLAND').length,
        startPercent: verification.startPercent,
        spareMoves: MOVE_BUDGET - minimum.value,
      },
    },
  };
}

const coreCache = new Map<string, CoreCandidate | null>();

/**
 * The first accepted starting board for a day, ignoring history. It depends
 * only on that day's seed and target, so it can be computed for any earlier
 * day without recursion. Memoised (bounded) because neighbouring days share
 * most of their lookback window.
 */
function coreCandidate(date: DailyDate, restoredList: readonly BoardKey[], resources: ResourceConfiguration, seeds: GenerationSeeds): CoreCandidate | null {
  const seed = seeds.scramble(date);
  const cacheKey = `${resources.id}:${seed}:${restoredList.length}`;
  if (coreCache.has(cacheKey)) return coreCache.get(cacheKey) ?? null;
  const rule = DIFFICULTY_RULES[difficultyForDate(date)];
  const restored = new Set(restoredList);
  const target = restoredList[targetIndexForDay(date.dayNumber, restoredList, seeds)] ?? restoredList[0] ?? '';
  let result: CoreCandidate | null = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS && !result; attempt += 1) {
    const rng = new SeededRandom(`${seed}:attempt:${attempt}`);
    const length = rng.int(rule.scramble[0], rule.scramble[1]);
    const candidate = scramble(target, length, rng, restored);
    if (!candidate) continue;
    const start = candidate.path[candidate.path.length - 1] ?? target;
    if (islandsTouched(candidate.path) < Math.min(3, length)) continue;
    if (!minimumMatches(measureMinimumSolution(start, restoredList), rule, length)) continue;
    result = { start, attempt };
  }
  if (coreCache.size > 2048) coreCache.clear();
  coreCache.set(cacheKey, result);
  return result;
}

function recentStarts(dayNumber: number, restoredList: readonly BoardKey[], resources: ResourceConfiguration, seedsForDay: GenerateOptions['seedsForDay']): Set<BoardKey> {
  const starts = new Set<BoardKey>();
  for (let back = 1; back <= REPEAT_LOOKBACK_DAYS; back += 1) {
    const date = toDailyDate(new Date((dayNumber - back) * 86_400_000));
    const core = coreCandidate(date, restoredList, resources, seedsForDay?.(date) ?? legacySeeds);
    if (core) starts.add(core.start);
  }
  return starts;
}

/** Generates (and verifies) the puzzle for a UTC date. Pure and deterministic. */
export function generateDailyPuzzle(input: string | Date, options: GenerateOptions = {}): DailyGeneration {
  const resources = options.resources ?? DEFAULT_RESOURCE_CONFIGURATION;
  const restoredList = options.restoredBoards ?? RESTORED_BOARDS_V1;
  const restored = new Set(restoredList);
  const date = toDailyDate(input);
  const seeds = options.seedsForDay?.(date) ?? legacySeeds;
  const difficulty = difficultyForDate(date);
  const rule = DIFFICULTY_RULES[difficulty];
  const target = restoredList[targetIndexForDay(date.dayNumber, restoredList, seeds)] ?? restoredList[0];
  if (target === undefined) throw new Error('No restored boards to build from');
  const seed = seeds.scramble(date);
  const maxAttempts = options.maxAttempts ?? MAX_ATTEMPTS;
  // Starting boards the previous days would use (history-free, so no recursion).
  const recent = options.maxAttempts === undefined ? recentStarts(date.dayNumber, restoredList, resources, options.seedsForDay) : new Set<BoardKey>();

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const rng = new SeededRandom(`${seed}:attempt:${attempt}`);
    const length = rng.int(rule.scramble[0], rule.scramble[1]);
    const candidate = scramble(target, length, rng, restored);
    if (!candidate) continue;
    const path = candidate.path;
    const start = path[path.length - 1] ?? target;
    if (recent.has(start)) continue;
    // Trivial scrambles (one or two islands shuffled about) are rejected.
    const touched = islandsTouched(path);
    if (touched < Math.min(3, length)) continue;
    const minimum = measureMinimumSolution(start, restoredList);
    if (!minimumMatches(minimum, rule, length)) continue;
    const solution: PuzzleAction[] = [];
    for (let i = path.length - 1; i > 0; i -= 1) solution.push(actionBetween(path[i] ?? '', path[i - 1] ?? ''));
    const result = finish(date, difficulty, start, target, solution, minimum, touched, attempt, false, resources);
    if (result) return result;
  }

  const fallback = FALLBACK_PUZZLES[difficulty];
  const minimum = measureMinimumSolution(fallback.start, restoredList);
  const touched = new Set(fallback.solution.map((a) => (a.type === 'MOVE_ISLAND' || a.type === 'ROTATE_ISLAND' ? a.islandId : ''))).size;
  const result = finish(date, difficulty, fallback.start, fallback.target, fallback.solution, minimum, touched, maxAttempts, true, resources);
  if (!result) throw new Error(`Fallback puzzle for ${difficulty} failed verification`);
  return result;
}
