import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { applyAction, getEmptyCells, getRemainingMoves, getValidMoves, replayActions, validatePuzzleState, type PuzzleAction, type PuzzleState } from './puzzle-engine.ts';
import { createPrototypePuzzle, createRestorationPuzzle } from './puzzles.ts';
import { RESTORATION_SOLUTION, RESTORATION_TEN_ACTION_LINE } from './fixtures/restoration-fixtures.ts';
import { diffSimulations, evaluateBoard, evaluateOutcome, simulateResources, type BoardEvaluation } from './resource-engine.ts';
import { DEFAULT_RESOURCE_CONFIGURATION as CFG } from './resource-model.ts';
import { SeededRandom } from './seeded-random.ts';

function accept(state: PuzzleState, action: PuzzleAction): PuzzleState {
  const result = applyAction(state, action);
  assert.ok(result.ok, `${action.type} rejected`);
  return result.state;
}

function walk(line: readonly PuzzleAction[]): { states: PuzzleState[]; evaluations: BoardEvaluation[] } {
  const states = [createRestorationPuzzle()];
  for (const action of line) states.push(accept(states[states.length - 1] as PuzzleState, action));
  return { states, evaluations: states.map((s) => evaluateBoard(s, CFG)) };
}

void describe('restoration prototype', () => {
  const start = createRestorationPuzzle();
  const initial = evaluateBoard(start, CFG);

  void it('is a valid six-island board with three empty cells and ten moves', () => {
    assert.deepEqual(validatePuzzleState(start), []);
    assert.equal(start.islands.length, 6);
    assert.equal(getEmptyCells(start).length, 3);
    assert.equal(getRemainingMoves(start), 10);
  });

  void it('starts unsolved: only the two bootstrap islands run (33% baseline)', () => {
    assert.equal(initial.outcome, 'playing');
    assert.equal(initial.simulation.restorationPercent, 33);
    assert.deepEqual(
      initial.simulation.islands.filter((r) => r.operational).map((r) => r.islandId),
      ['island-power', 'island-forest'],
    );
  });

  void it('the verified seven-action solution restores 100% with three moves to spare', () => {
    const { states, evaluations } = walk(RESTORATION_SOLUTION);
    assert.deepEqual(
      evaluations.map((e) => e.simulation.restorationPercent),
      [33, 36, 36, 36, 36, 55, 55, 100],
    );
    const final = evaluations.at(-1);
    assert.equal(final?.outcome, 'restored');
    assert.equal(final?.simulation.fullyRestored, true);
    assert.equal(getRemainingMoves(states.at(-1) as PuzzleState), 3);
    // Nothing before the last action wins.
    for (const e of evaluations.slice(0, -1)) assert.notEqual(e.outcome, 'restored');
  });

  void it('its final move triggers a three-wave cascade (Aquafall, then Forge, then Haven)', () => {
    const { evaluations } = walk(RESTORATION_SOLUTION);
    const before = evaluations.at(-2)?.simulation;
    const after = evaluations.at(-1)?.simulation;
    assert.ok(before && after);
    const change = diffSimulations(before, after);
    assert.deepEqual(change.activationStages, [['island-water'], ['island-factory'], ['island-residential']]);
    assert.equal(change.victoryAchieved, true);
    assert.equal(change.percentDelta, 45);
    assert.ok(change.flowsStarted.length >= 3);
    assert.deepEqual(after.stages, [
      ['island-power', 'island-forest'],
      ['island-water', 'island-farm'],
      ['island-factory'],
      ['island-residential'],
    ]);
  });

  void it('victory on the tenth action wins over move exhaustion', () => {
    const { states, evaluations } = walk(RESTORATION_TEN_ACTION_LINE);
    assert.equal(getRemainingMoves(states.at(-1) as PuzzleState), 0);
    assert.equal(evaluations.at(-1)?.outcome, 'restored');
    for (const e of evaluations.slice(0, -1)) assert.equal(e.outcome, 'playing');
  });

  void it('spending all ten moves without restoring is moves_exhausted, below 100%', () => {
    let state = start;
    for (let i = 0; i < 10; i += 1) state = accept(state, { type: 'ROTATE_ISLAND', islandId: 'island-forest', direction: 'clockwise' });
    const result = evaluateBoard(state, CFG);
    assert.equal(result.outcome, 'moves_exhausted');
    assert.ok(result.simulation.restorationPercent < 100);
  });

  void it('victory is rule-based: different arrangements also win', () => {
    const solved = walk(RESTORATION_SOLUTION).states.at(-1) as PuzzleState;
    const tenLine = walk(RESTORATION_TEN_ACTION_LINE).states.at(-1) as PuzzleState;
    assert.notDeepEqual(tenLine.islands, solved.islands, 'the two lines end on different boards');
    assert.equal(simulateResources(tenLine, CFG).fullyRestored, true);
    // Shifting the whole restored civilisation down a row is another valid arrangement.
    const shifted: PuzzleState = { ...solved, islands: solved.islands.map((i) => ({ ...i, cell: { row: i.cell.row + 1, col: i.cell.col } })) };
    assert.deepEqual(validatePuzzleState(shifted), []);
    assert.equal(simulateResources(shifted, CFG).fullyRestored, true);
  });

  void it('breaking a link causes a shutdown cascade', () => {
    const solved = walk(RESTORATION_SOLUTION).states.at(-1) as PuzzleState;
    const broken = accept(solved, { type: 'MOVE_ISLAND', islandId: 'island-water', to: { row: 2, col: 2 } });
    const change = diffSimulations(simulateResources(solved, CFG), simulateResources(broken, CFG));
    assert.deepEqual(change.deactivated, ['island-residential', 'island-water', 'island-factory']);
    assert.equal(change.victoryLost, true);
    assert.equal(evaluateBoard(broken, CFG).outcome, 'playing');
  });

  void it('undo returns exactly the previous simulation, reset the initial one', () => {
    const { states, evaluations } = walk(RESTORATION_SOLUTION);
    for (let i = states.length - 1; i > 0; i -= 1) {
      const undone = accept(states[i] as PuzzleState, { type: 'UNDO' });
      assert.deepEqual(evaluateBoard(undone, CFG), evaluations[i - 1]);
    }
    const reset = accept(states.at(-1) as PuzzleState, { type: 'RESET' });
    assert.deepEqual(evaluateBoard(reset, CFG), initial);
  });

  void it('serialisation and replay reproduce identical results', () => {
    const replayed = replayActions(start, RESTORATION_SOLUTION);
    assert.ok(replayed.ok);
    const roundTrip: PuzzleState = JSON.parse(JSON.stringify(replayed.state));
    assert.deepEqual(evaluateBoard(roundTrip, CFG), evaluateBoard(replayed.state, CFG));
    assert.equal(JSON.stringify(evaluateBoard(roundTrip, CFG)), JSON.stringify(evaluateBoard(replayed.state, CFG)));
  });

  void it('seeded random play: outcomes stay consistent and undo is exact at every step', () => {
    const rng = new SeededRandom('phase-4a-random-play');
    for (let game = 0; game < 40; game += 1) {
      let state = start;
      let previous = evaluateBoard(state, CFG);
      for (let step = 0; step < 10; step += 1) {
        const options: PuzzleAction[] = [];
        for (const island of state.islands) {
          for (const move of getValidMoves(state, island.id)) options.push({ type: 'MOVE_ISLAND', islandId: island.id, to: move.cell });
          options.push({ type: 'ROTATE_ISLAND', islandId: island.id, direction: rng.chance(0.5) ? 'clockwise' : 'anticlockwise' });
        }
        const action = options[rng.int(0, options.length - 1)];
        if (!action) break;
        const next = accept(state, action);
        const evaluation = evaluateBoard(next, CFG);
        assert.equal(evaluation.outcome === 'restored', evaluation.simulation.restorationPercent === 100);
        if (getRemainingMoves(next) === 0 && evaluation.outcome !== 'restored') assert.equal(evaluation.outcome, 'moves_exhausted');
        assert.deepEqual(evaluateBoard(accept(next, { type: 'UNDO' }), CFG), previous);
        state = next;
        previous = evaluation;
      }
    }
  });
});

void describe('Phase 3 boards under the resource rules', () => {
  void it('the tutorial layout is evaluated without error and is not restored', () => {
    const result = evaluateBoard(createPrototypePuzzle(), CFG);
    assert.equal(result.outcome, 'playing');
    assert.ok(result.simulation.restorationPercent < 100);
  });

  void it('the evaluation is pure: outcome derives from state, never stored', () => {
    const state = createRestorationPuzzle();
    const sim = simulateResources(state, CFG);
    assert.equal(evaluateOutcome(state, sim), 'playing');
    assert.equal(JSON.stringify(state), JSON.stringify(createRestorationPuzzle()));
  });
});
