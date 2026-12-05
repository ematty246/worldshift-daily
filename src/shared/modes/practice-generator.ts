import { createPuzzleState, type PuzzleAction } from '../puzzle-engine.ts';
import { DEFAULT_RESOURCE_CONFIGURATION, type ResourceConfiguration } from '../resource-model.ts';
import { SeededRandom } from '../seeded-random.ts';
import { MOVE_BUDGET } from '../world-layout.ts';
import { actionBetween, boardToConfig, type BoardKey } from '../daily/board-key.ts';
import { DAILY_FORMAT_VERSION, DAILY_GENERATOR_VERSION, type DailyDifficulty } from '../daily/daily-format.ts';
import { DIFFICULTY_RULES, MAX_ATTEMPTS, islandsTouched, minimumMatches, scramble, verifySolution } from '../daily/daily-generator.ts';
import { FALLBACK_PUZZLES } from '../daily/fallbacks.ts';
import { RESTORED_BOARDS_V1 } from '../daily/restored-boards.ts';
import { computeRating, type PerformanceRating } from '../daily/rating.ts';
import { measureMinimumSolution, type MinimumSolution } from '../daily/solution-distance.ts';
import { practiceId, practiceSeed, type PracticePuzzle } from './modes.ts';

/**
 * SERVER-ONLY practice puzzle generator (Phase 5.3).
 *
 * Same constructive method as the daily generator (restored board, seeded
 * reversible scramble, proven minimum, engine replay), so a practice puzzle is
 * always solvable within the ten-move budget. It differs in two ways:
 *   - the seed is a short random code, not a date, so practice is unlimited
 *     and can never collide with or reveal a daily puzzle;
 *   - there is no repeat history: variety comes from the code.
 *
 * Never import this from client code: its result carries the solution.
 */

export type PracticeSecret = {
  readonly solution: readonly PuzzleAction[];
  readonly verifiedSolutionLength: number;
  readonly minimumSolution: MinimumSolution;
  readonly attempts: number;
  readonly usedFallback: boolean;
};

export type PracticeGeneration = {
  readonly puzzle: PracticePuzzle;
  readonly rating: PerformanceRating;
  readonly secret: PracticeSecret;
};

export type PracticeGenerateOptions = {
  readonly resources?: ResourceConfiguration;
  readonly restoredBoards?: readonly BoardKey[];
  /** For tests: force the fallback path. */
  readonly maxAttempts?: number;
};

export function generatePracticePuzzle(difficulty: DailyDifficulty, code: string, options: PracticeGenerateOptions = {}): PracticeGeneration {
  const resources = options.resources ?? DEFAULT_RESOURCE_CONFIGURATION;
  const restoredList = options.restoredBoards ?? RESTORED_BOARDS_V1;
  const restored = new Set(restoredList);
  const rule = DIFFICULTY_RULES[difficulty];
  const seed = practiceSeed(difficulty, code);
  const maxAttempts = options.maxAttempts ?? MAX_ATTEMPTS;
  const id = practiceId(difficulty, code);

  const build = (start: BoardKey, solution: readonly PuzzleAction[], minimum: MinimumSolution, attempts: number, usedFallback: boolean): PracticeGeneration | null => {
    const config = boardToConfig(start, id, seed);
    if (!verifySolution(createPuzzleState(config), solution, resources).ok) return null;
    return {
      puzzle: {
        formatVersion: DAILY_FORMAT_VERSION,
        generatorVersion: DAILY_GENERATOR_VERSION,
        puzzleId: id,
        seed,
        difficulty,
        moveBudget: MOVE_BUDGET,
        resourceRules: resources.id,
        islands: config.islands.map((island) => ({ archetype: island.archetype, row: island.row, col: island.col, rotation: island.rotation ?? 0 })),
      },
      rating: computeRating({ minimum, verifiedLength: solution.length, moveBudget: MOVE_BUDGET }),
      secret: { solution, verifiedSolutionLength: solution.length, minimumSolution: minimum, attempts, usedFallback },
    };
  };

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const rng = new SeededRandom(`${seed}:attempt:${attempt}`);
    const target = restoredList[rng.int(0, restoredList.length - 1)];
    if (target === undefined) break;
    const length = rng.int(rule.scramble[0], rule.scramble[1]);
    const candidate = scramble(target, length, rng, restored);
    if (!candidate) continue;
    const path = candidate.path;
    const start = path[path.length - 1] ?? target;
    if (islandsTouched(path) < Math.min(3, length)) continue;
    const minimum = measureMinimumSolution(start, restoredList);
    if (!minimumMatches(minimum, rule, length)) continue;
    const solution: PuzzleAction[] = [];
    for (let i = path.length - 1; i > 0; i -= 1) solution.push(actionBetween(path[i] ?? '', path[i - 1] ?? ''));
    const result = build(start, solution, minimum, attempt, false);
    if (result) return result;
  }

  const fallback = FALLBACK_PUZZLES[difficulty];
  const result = build(fallback.start, fallback.solution, measureMinimumSolution(fallback.start, restoredList), maxAttempts, true);
  if (!result) throw new Error(`Fallback puzzle for ${difficulty} failed verification`);
  return result;
}
