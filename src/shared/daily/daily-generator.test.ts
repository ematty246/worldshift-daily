import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { applyAction, createPuzzleState, getValidMoves, type PuzzleAction, type PuzzleState } from '../puzzle-engine.ts';
import { createRestorationPuzzle, RESTORATION_PUZZLE } from '../puzzles.ts';
import { evaluateBoard, simulateResources } from '../resource-engine.ts';
import { DEFAULT_RESOURCE_CONFIGURATION as CFG } from '../resource-model.ts';
import { SeededRandom } from '../seeded-random.ts';
import { actionBetween, boardToConfig, configToBoard, decodeBoard, emptyCellsOf, encodeBoard, neighbourBoards } from './board-key.ts';
import { DAILY_DIFFICULTIES, createDailyPuzzleState, dailySeed, difficultyForDate, toDailyDate, type DailyDifficulty } from './daily-format.ts';
import { DIFFICULTY_RULES, PRIVATE_GENERATION_MARKER, REPEAT_LOOKBACK_DAYS, generateDailyPuzzle, targetIndexForDay, verifySolution, type DailyGeneration } from './daily-generator.ts';
import { FALLBACK_PUZZLES } from './fallbacks.ts';
import { RESTORED_BOARDS_V1, enumerateRestoredBoards } from './restored-boards.ts';
import { PROVABLE_LIMIT, measureMinimumSolution } from './solution-distance.ts';

const DAY_MS = 86_400_000;
const FIRST_DAY = Date.UTC(2026, 11, 1);
const DAYS = 365;

/** One shared year of generation, computed once for every test below. */
const YEAR: DailyGeneration[] = Array.from({ length: DAYS }, (_, d) => generateDailyPuzzle(new Date(FIRST_DAY + d * DAY_MS)));

function replay(start: PuzzleState, actions: readonly PuzzleAction[]): PuzzleState[] {
  const states = [start];
  for (const action of actions) {
    const result = applyAction(states[states.length - 1] as PuzzleState, action);
    assert.ok(result.ok, `illegal action ${JSON.stringify(action)}`);
    states.push(result.state);
  }
  return states;
}

void describe('restored board catalogue', () => {
  void it('every catalogued board is fully restored and distinct', () => {
    assert.equal(new Set(RESTORED_BOARDS_V1).size, RESTORED_BOARDS_V1.length);
    for (const key of RESTORED_BOARDS_V1) assert.equal(simulateResources(createPuzzleState(boardToConfig(key, 't', 't')), CFG).fullyRestored, true, key);
  });

  void it('is complete: an exhaustive search finds exactly these boards', () => {
    assert.deepEqual(enumerateRestoredBoards(CFG), [...RESTORED_BOARDS_V1].sort());
  });
});

void describe('board keys', () => {
  void it('round-trip through puzzle configs', () => {
    const key = configToBoard(RESTORATION_PUZZLE);
    assert.equal(configToBoard(boardToConfig(key, 'x', 'y')), key);
    assert.throws(() => decodeBoard('000000'), /two islands/);
    assert.throws(() => decodeBoard('abc'), /6 characters/);
  });

  void it('generate exactly the legal engine actions (checked on 200 random boards)', () => {
    const rng = new SeededRandom('board-key-equivalence');
    for (let n = 0; n < 200; n += 1) {
      const cells = Array.from({ length: 9 }, (_, i) => i);
      for (let i = 8; i > 0; i -= 1) {
        const j = rng.int(0, i);
        const t = cells[i] ?? 0;
        cells[i] = cells[j] ?? 0;
        cells[j] = t;
      }
      const key = encodeBoard(cells.slice(0, 6), Array.from({ length: 6 }, () => rng.int(0, 3)));
      const state = createPuzzleState(boardToConfig(key, 't', 't'));
      const fromEngine = new Set<string>();
      for (const island of state.islands) {
        const actions: PuzzleAction[] = [
          ...getValidMoves(state, island.id).map((m): PuzzleAction => ({ type: 'MOVE_ISLAND', islandId: island.id, to: m.cell })),
          { type: 'ROTATE_ISLAND', islandId: island.id, direction: 'clockwise' },
          { type: 'ROTATE_ISLAND', islandId: island.id, direction: 'anticlockwise' },
        ];
        for (const action of actions) {
          const result = applyAction(state, action);
          assert.ok(result.ok);
          fromEngine.add(configToBoard({ id: 't', seed: 't', islands: result.state.islands.map((i) => ({ archetype: i.archetype, row: i.cell.row, col: i.cell.col, rotation: i.rotation })) }));
        }
      }
      const fromKeys = neighbourBoards(key);
      assert.deepEqual(new Set(fromKeys), fromEngine);
      for (const next of fromKeys) {
        const result = applyAction(state, actionBetween(key, next));
        assert.ok(result.ok);
      }
    }
  });
});

void describe('proven minimum solution length', () => {
  void it('is 0 on a restored board and 1 next to one', () => {
    const restored = RESTORED_BOARDS_V1[0] ?? '';
    assert.deepEqual(measureMinimumSolution(restored, RESTORED_BOARDS_V1), { kind: 'exact', value: 0 });
    const near = neighbourBoards(restored).find((k) => !RESTORED_BOARDS_V1.includes(k)) ?? '';
    assert.deepEqual(measureMinimumSolution(near, RESTORED_BOARDS_V1), { kind: 'exact', value: 1 });
  });

  void it('agrees with the independent Phase 4A proof: the restoration prototype needs exactly 7', () => {
    assert.deepEqual(measureMinimumSolution(configToBoard(RESTORATION_PUZZLE), RESTORED_BOARDS_V1), { kind: 'exact', value: 7 });
  });

  void it('reports a lower bound beyond the provable limit (Phase 3 tutorial board needs more than 10)', () => {
    const tutorial = encodeBoard([0, 2, 3, 7, 4, 8], [0, 0, 0, 0, 0, 0]);
    assert.deepEqual(measureMinimumSolution(tutorial, RESTORED_BOARDS_V1), { kind: 'at_least', value: PROVABLE_LIMIT + 1 });
  });
});

void describe('UTC dates', () => {
  void it('the same instant gives the same day everywhere; midnight UTC is the boundary', () => {
    assert.equal(toDailyDate(new Date('2026-12-31T23:59:59.999Z')).key, '2026-12-31');
    assert.equal(toDailyDate(new Date('2027-01-01T00:00:00.000Z')).key, '2027-01-01');
    assert.equal(toDailyDate(new Date('2026-12-31T20:00:00-05:00')).key, '2027-01-01');
    assert.equal(toDailyDate('2027-01-01').dayNumber - toDailyDate('2026-12-31').dayNumber, 1);
  });

  void it('accepts leap days and rejects impossible or malformed dates', () => {
    assert.equal(toDailyDate('2028-02-29').key, '2028-02-29');
    assert.throws(() => toDailyDate('2027-02-29'));
    assert.throws(() => toDailyDate('2026-02-30'));
    assert.throws(() => toDailyDate('2026-1-5'));
    assert.throws(() => toDailyDate(new Date('nope')));
  });

  void it('strings and Date objects for the same day give the same puzzle', () => {
    assert.deepEqual(generateDailyPuzzle('2027-03-14'), generateDailyPuzzle(new Date('2027-03-14T18:30:00Z')));
  });

  void it('seeds are versioned and per-day', () => {
    assert.equal(dailySeed(toDailyDate('2026-12-05')), 'worldshift:daily-v1:2026-12-05');
  });

  void it('difficulty ramps through the week (Mon-Tue easy, Wed-Fri medium, weekend hard)', () => {
    const tiers = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13'].map((d) => difficultyForDate(toDailyDate(d)));
    assert.deepEqual(tiers, ['easy', 'easy', 'medium', 'medium', 'medium', 'hard', 'hard']);
  });
});

void describe(`a year of daily puzzles (${DAYS} days from 2026-12-01)`, () => {
  void it('is deterministic: regenerating gives identical puzzles and secrets', () => {
    for (let d = 0; d < DAYS; d += 23) assert.deepEqual(generateDailyPuzzle(new Date(FIRST_DAY + d * DAY_MS)), YEAR[d]);
  });

  void it('every puzzle is solvable within ten moves, replayed independently through the engines', () => {
    for (const { puzzle, secret } of YEAR) {
      const start = createDailyPuzzleState(puzzle);
      assert.equal(start.moveBudget, 10);
      assert.equal(start.islands.length, 6);
      assert.ok(!evaluateBoard(start, CFG).simulation.fullyRestored, `${puzzle.date} starts solved`);
      assert.ok(secret.solution.length >= 1 && secret.solution.length <= 10);
      const states = replay(start, secret.solution);
      const last = states[states.length - 1] as PuzzleState;
      assert.equal(evaluateBoard(last, CFG).outcome, 'restored', puzzle.date);
      for (const mid of states.slice(1, -1)) assert.ok(!evaluateBoard(mid, CFG).simulation.fullyRestored, `${puzzle.date} restores early`);
      const boards = states.map((s) => JSON.stringify(s.islands));
      assert.equal(new Set(boards).size, boards.length, `${puzzle.date} repeats a board`);
      assert.deepEqual(verifySolution(start, secret.solution, CFG).ok, true);
    }
  });

  void it('never uses the fallback and needs few deterministic retries', () => {
    for (const { secret } of YEAR) {
      assert.equal(secret.usedFallback, false);
      assert.ok(secret.attempts <= 32, `${secret.date} needed ${secret.attempts} attempts`);
    }
  });

  void it('matches each tier on the proven minimum, not just the scramble length', () => {
    for (const { puzzle, secret } of YEAR) {
      const rule = DIFFICULTY_RULES[puzzle.difficulty];
      const min = secret.minimumSolution;
      assert.equal(puzzle.difficulty, difficultyForDate(toDailyDate(puzzle.date)));
      assert.ok(min.value >= rule.minimum[0] && min.value <= rule.minimum[1], `${puzzle.date} ${puzzle.difficulty} minimum ${min.value}`);
      assert.ok(min.value <= secret.verifiedSolutionLength, 'the minimum can never exceed a verified solution');
      if (min.kind === 'at_least') assert.equal(puzzle.difficulty, 'hard');
      // The proof is independent of the generator: recompute it from the published board.
      assert.deepEqual(measureMinimumSolution(configToBoard({ id: 'x', seed: 'x', islands: [...puzzle.islands] }), RESTORED_BOARDS_V1), min);
    }
  });

  void it('distributes difficulty across all three tiers, harder tiers needing more moves', () => {
    const minimums: Record<DailyDifficulty, number[]> = { easy: [], medium: [], hard: [] };
    for (const { puzzle, secret } of YEAR) minimums[puzzle.difficulty].push(secret.minimumSolution.value);
    const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
    for (const tier of DAILY_DIFFICULTIES) assert.ok(minimums[tier].length >= 90, `${tier} has ${minimums[tier].length} days`);
    // Regression: every verified day is counted in exactly one tier (the Phase 5.1 benchmark once summed to 364).
    const total = DAILY_DIFFICULTIES.reduce((n, tier) => n + minimums[tier].length, 0);
    assert.equal(total, DAYS);
    assert.deepEqual(
      DAILY_DIFFICULTIES.map((tier) => minimums[tier].length),
      [105, 156, 104],
    );
    assert.ok(mean(minimums.easy) < mean(minimums.medium) && mean(minimums.medium) < mean(minimums.hard));
  });

  void it('never repeats a starting board, and consecutive days start from clearly different arrangements', () => {
    const starts = YEAR.map((g) => g.secret.startBoard);
    assert.equal(new Set(starts).size, DAYS, 'every starting board in the year is unique');
    // The guarantee the generator enforces directly: no reuse within the lookback window.
    for (let d = 0; d < DAYS; d += 1) {
      for (let back = 1; back <= Math.min(d, REPEAT_LOOKBACK_DAYS); back += 1) assert.notEqual(starts[d], starts[d - back]);
    }
    for (let d = 1; d < DAYS; d += 1) {
      const a = YEAR[d - 1]?.secret.targetBoard ?? '';
      const b = YEAR[d]?.secret.targetBoard ?? '';
      let diff = 0;
      for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) diff += 1;
      assert.ok(diff >= 2, `${YEAR[d]?.puzzle.date} reuses a near-identical target`);
    }
  });

  void it('varies island positions, rotations and empty cells', () => {
    const emptyPatterns = new Set(YEAR.map((g) => emptyCellsOf(g.secret.startBoard).join(',')));
    const targets = new Set(YEAR.map((g) => g.secret.targetBoard));
    const rotations = new Set(YEAR.map((g) => decodeBoard(g.secret.startBoard).rotations.join('')));
    assert.equal(targets.size, RESTORED_BOARDS_V1.length, 'every restored arrangement is used');
    assert.ok(emptyPatterns.size >= 20, `only ${emptyPatterns.size} empty-cell patterns`);
    assert.ok(rotations.size >= 150, `only ${rotations.size} rotation patterns`);
    for (const { secret } of YEAR) assert.ok(secret.metrics.islandsTouched >= 3, 'no trivial scrambles');
  });

  void it('targets cycle through every arrangement before repeating', () => {
    for (let block = 0; block < 4; block += 1) {
      const start = Math.floor(toDailyDate('2026-12-01').dayNumber / 24) * 24 + block * 24;
      const used = new Set(Array.from({ length: 24 }, (_, i) => targetIndexForDay(start + i, RESTORED_BOARDS_V1)));
      assert.equal(used.size, 24);
    }
  });
});

void describe('fallbacks', () => {
  for (const tier of DAILY_DIFFICULTIES) {
    void it(`the ${tier} fallback is verified and matches its tier`, () => {
      const fallback = FALLBACK_PUZZLES[tier];
      const start = createPuzzleState(boardToConfig(fallback.start, 'f', 'f'));
      assert.equal(verifySolution(start, fallback.solution, CFG).ok, true);
      const min = measureMinimumSolution(fallback.start, RESTORED_BOARDS_V1);
      const rule = DIFFICULTY_RULES[tier];
      assert.ok(min.value >= rule.minimum[0] && min.value <= rule.minimum[1]);
    });
  }

  void it('is used, verified and still dated correctly when every retry fails', () => {
    const date = '2026-12-12';
    const generation = generateDailyPuzzle(date, { maxAttempts: 0 });
    assert.equal(generation.secret.usedFallback, true);
    assert.equal(generation.puzzle.date, date);
    assert.equal(generation.puzzle.difficulty, 'hard');
    assert.equal(generation.secret.startBoard, FALLBACK_PUZZLES.hard.start);
  });
});

void describe('privacy and the public format', () => {
  const ALLOWED = ['date', 'difficulty', 'formatVersion', 'generatorVersion', 'islands', 'moveBudget', 'puzzleId', 'resourceRules', 'seed'];

  void it('the public puzzle carries no solution, target or generation metadata', () => {
    for (const { puzzle, secret } of YEAR.slice(0, 30)) {
      assert.deepEqual(Object.keys(puzzle).sort(), ALLOWED);
      const json = JSON.stringify(puzzle);
      assert.ok(!json.includes(PRIVATE_GENERATION_MARKER));
      assert.ok(!json.includes('solution') && !json.includes(secret.targetBoard) && !json.includes('MOVE_ISLAND'));
      assert.equal(secret.marker, PRIVATE_GENERATION_MARKER);
    }
  });

  void it('client code never imports the generator, its fallbacks, the catalogue or fixtures', () => {
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (path.endsWith('.ts')) files.push(path);
      }
    };
    walk(join(import.meta.dirname, '..', '..', 'client'));
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      for (const forbidden of ['daily-generator', 'daily/fallbacks', 'restored-boards', 'solution-distance', 'fixtures/', 'daily-service', 'daily-interfaces', 'practice-generator', 'mode-service', 'mode-handlers', 'rate-limit', 'mode-interfaces', 'player/identity', 'player-keys', 'profile-store', 'player-handlers', 'player-interfaces', 'progress-service', 'progress-store', 'progress-handlers', 'puzzle-source', 'competitive-record', 'leaderboard-service', 'leaderboard-handlers', 'leaderboard-records', 'stats-service', 'stats-handlers', 'stats-records', 'community-service', 'community-handlers', 'community-records']) {
        assert.ok(!text.includes(forbidden), `${file} imports ${forbidden}`);
      }
    }
  });

  void it('the Phase 4A prototype is unchanged (same board, ten moves)', () => {
    assert.equal(configToBoard(RESTORATION_PUZZLE), '69z3ng');
    assert.equal(createRestorationPuzzle().moveBudget, 10);
  });
});
