import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { actionBetween, boardToConfig, neighbourBoards } from '../../shared/daily/board-key.ts';
import { RESTORED_BOARDS_V1 } from '../../shared/daily/restored-boards.ts';
import { backwardDistances } from '../../shared/daily/solution-distance.ts';
import { applyAction, createPuzzleState } from '../../shared/puzzle-engine.ts';
import { createDailyPuzzleState } from '../../shared/daily/daily-format.ts';
import { generateDailyPuzzle } from '../../shared/daily/daily-generator.ts';
import { generatePracticePuzzle } from '../../shared/modes/practice-generator.ts';
import { findVerifiedClue, replayClueHistory } from './clue-solver.ts';

void describe('solution-aware clue solver', () => {
  void it('reports bounded search timeouts as unavailable, never unsolvable', () => {
    const target = RESTORED_BOARDS_V1[2];
    assert.ok(target);
    const start = neighbourBoards(target)[0];
    assert.ok(start);
    const state = createPuzzleState(boardToConfig(start, 'test', 'private'));
    let calls = 0;
    const result = findVerifiedClue(state, 10, () => (calls++ === 0 ? 0 : 10000));
    assert.equal(result.status, 'unavailable');
  });

  void it('returns only a partial clue after verifying a real restoration path', () => {
    // Puzzle generation populates this shared distance cache before the player can request a clue.
    backwardDistances(RESTORED_BOARDS_V1);
    const target = RESTORED_BOARDS_V1[0];
    assert.ok(target);
    const start = neighbourBoards(target)[0];
    assert.ok(start);
    const config = boardToConfig(start, 'test-practice', 'server-only-seed');
    const state = createPuzzleState(config);
    const clue = findVerifiedClue(state, 10);
    assert.equal(clue.status, 'clue');
    if (clue.status !== 'clue') return;
    assert.deepEqual(Object.keys(clue).sort(), ['islandIds', 'status', 'text', ...(clue.resource ? ['resource'] : [])].sort());
    assert.match(clue.text, /port alignment|connection/);
    assert.equal(JSON.stringify(clue).includes('server-only-seed'), false);
    assert.equal(JSON.stringify(clue).includes('MOVE_ISLAND'), false);
    assert.equal(JSON.stringify(clue).includes('ROTATE_ISLAND'), false);
  });

  void it('returns a clue for an untouched Daily #5 Hard start from its generator-verified path', () => {
    const generation = generateDailyPuzzle('2026-12-06', { maxAttempts: 64 });
    assert.equal(generation.puzzle.difficulty, 'hard');
    const state = createDailyPuzzleState(generation.puzzle);
    const clue = findVerifiedClue(state, generation.puzzle.moveBudget, Date.now, generation.secret.solution);
    assert.equal(clue.status, 'clue');
  });

  void it('verifies untouched Daily, Archive, and Practice generated starts', () => {
    const daily = generateDailyPuzzle('2026-12-06', { maxAttempts: 64 });
    const archive = generateDailyPuzzle('2026-12-05', { maxAttempts: 64 });
    const practice = generatePracticePuzzle('easy', 'abc234');
    const cases = [
      { mode: 'Daily', state: createDailyPuzzleState(daily.puzzle), budget: daily.puzzle.moveBudget, solution: daily.secret.solution },
      { mode: 'Archive', state: createDailyPuzzleState(archive.puzzle), budget: archive.puzzle.moveBudget, solution: archive.secret.solution },
      { mode: 'Practice', state: createDailyPuzzleState(practice.puzzle), budget: practice.puzzle.moveBudget, solution: practice.secret.solution },
    ];
    for (const entry of cases) assert.equal(findVerifiedClue(entry.state, entry.budget, Date.now, entry.solution).status, 'clue', `${entry.mode} clue`);
  });

  void it('replays arbitrary accepted action history before solving the resulting board', () => {
    const target = RESTORED_BOARDS_V1[1];
    assert.ok(target);
    const start = neighbourBoards(target)[0];
    assert.ok(start);
    const config = boardToConfig(start, 'test-practice', 'server-only-seed');
    const initial = createPuzzleState(config);
    const nextBoard = neighbourBoards(start).find((key) => key !== target);
    assert.ok(nextBoard);
    const action = actionBetween(start, nextBoard);
    const moved = applyAction(initial, action);
    assert.ok(moved.ok);
    const replayed = replayClueHistory(config, [action]);
    assert.ok(replayed);
    assert.deepEqual(replayed.islands, moved.state.islands);
    assert.notEqual(findVerifiedClue(replayed, 2).status, 'unavailable');
  });

  void it('reports unsolvable only after exhausting a one-move search', () => {
    const restored = new Set(RESTORED_BOARDS_V1);
    let proven = false;
    for (const target of RESTORED_BOARDS_V1) {
      for (const first of neighbourBoards(target)) {
        for (const candidate of neighbourBoards(first)) {
          if (restored.has(candidate)) continue;
          const state = createPuzzleState(boardToConfig(candidate, 'test', 'private'));
          if (findVerifiedClue(state, 1).status === 'unsolvable') { proven = true; break; }
        }
        if (proven) break;
      }
      if (proven) break;
    }
    assert.equal(proven, true);
  });
});
