import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { applyAction, getRemainingMoves, getValidMoves, type PuzzleAction, type PuzzleState } from './puzzle-engine.ts';
import { createRestorationPuzzle } from './puzzles.ts';
import { RESTORATION_SOLUTION } from './fixtures/restoration-fixtures.ts';
import { diffSimulations, evaluateBoard, simulateResources } from './resource-engine.ts';
import { DEFAULT_RESOURCE_CONFIGURATION as CFG } from './resource-model.ts';
import { actionableMoves, bridgeStateFor, canMakeMoves, cascadeDuration, cascadeSchedule, portStatusesFromSimulation } from './restoration-presentation.ts';
import { applyPuzzleToWorld } from './world-sync.ts';
import { createFoundationWorld, validateWorld } from './world-layout.ts';

function play(line: readonly PuzzleAction[]): PuzzleState[] {
  const states = [createRestorationPuzzle()];
  for (const action of line) {
    const result = applyAction(states[states.length - 1] as PuzzleState, action);
    assert.ok(result.ok);
    states.push(result.state);
  }
  return states;
}

void describe('controls after victory (regression: controls stayed enabled at 100%)', () => {
  const states = play(RESTORATION_SOLUTION);
  const solved = states.at(-1) as PuzzleState;
  const evaluate = (s: PuzzleState) => evaluateBoard(s, CFG).outcome;

  void it('a restored world offers no movement, rotation or destinations even with moves left', () => {
    assert.equal(evaluate(solved), 'restored');
    assert.ok(getRemainingMoves(solved) > 0, 'three moves are still in the budget');
    assert.equal(canMakeMoves(solved, evaluate(solved)), false);
    for (const island of solved.islands) assert.deepEqual(actionableMoves(solved, evaluate(solved), island.id), []);
    // The engine itself still knows legal moves exist; only the restored outcome hides them.
    assert.ok(solved.islands.some((island) => getValidMoves(solved, island.id).length > 0));
  });

  void it('undo after victory restores controls and destinations', () => {
    const undone = applyAction(solved, { type: 'UNDO' });
    assert.ok(undone.ok);
    assert.equal(evaluate(undone.state), 'playing');
    assert.equal(canMakeMoves(undone.state, evaluate(undone.state)), true);
    assert.ok(actionableMoves(undone.state, evaluate(undone.state), 'island-water').length > 0);
  });

  void it('reset after victory restores 33% and the full ten-move budget', () => {
    const reset = applyAction(solved, { type: 'RESET' });
    assert.ok(reset.ok);
    const evaluation = evaluateBoard(reset.state, CFG);
    assert.equal(evaluation.simulation.restorationPercent, 33);
    assert.equal(getRemainingMoves(reset.state), 10);
    assert.equal(canMakeMoves(reset.state, evaluation.outcome), true);
  });

  void it('out of moves also disables controls; playing boards with moves keep them', () => {
    let state = createRestorationPuzzle();
    assert.equal(canMakeMoves(state, evaluate(state)), true);
    for (let i = 0; i < 10; i += 1) {
      const next = applyAction(state, { type: 'ROTATE_ISLAND', islandId: 'island-power', direction: 'clockwise' });
      assert.ok(next.ok);
      state = next.state;
    }
    assert.equal(evaluate(state), 'moves_exhausted');
    assert.equal(canMakeMoves(state, evaluate(state)), false);
    assert.deepEqual(actionableMoves(state, evaluate(state), 'island-forest'), []);
  });
});

void describe('restoration presentation', () => {
  const states = play(RESTORATION_SOLUTION);
  const beforeLast = simulateResources(states.at(-2) as PuzzleState, CFG);
  const solved = simulateResources(states.at(-1) as PuzzleState, CFG);

  void it('maps every connection state to a bridge look (or none for incompatible ports)', () => {
    assert.equal(bridgeStateFor('delivering'), 'delivering');
    assert.equal(bridgeStateFor('idle'), 'standby');
    assert.equal(bridgeStateFor('awaiting_supply'), 'interrupted');
    assert.equal(bridgeStateFor('insufficient_supply'), 'interrupted');
    assert.equal(bridgeStateFor('resource_mismatch'), null);
    assert.equal(bridgeStateFor('flow_conflict'), null);
  });

  void it('port rings show flowing ports as connected and the rest as matched, mismatched or open', () => {
    const statuses = portStatusesFromSimulation(states.at(-1) as PuzzleState, solved);
    for (const flow of solved.flows) {
      assert.equal(statuses.get(flow.fromPort), 'connected');
      assert.equal(statuses.get(flow.toPort), 'connected');
    }
    for (const connection of solved.connections) {
      const [a] = connection.connectionId.split('|');
      if (connection.state === 'resource_mismatch' || connection.state === 'flow_conflict') assert.equal(statuses.get(a ?? ''), 'incompatible');
    }
    assert.ok([...statuses.values()].includes('inactive'));
  });

  void it('schedules the winning cascade wave by wave, after the glide delay', () => {
    const transition = diffSimulations(beforeLast, solved);
    const schedule = cascadeSchedule(transition, solved, { base: 0.6, step: 0.5 });
    const byIsland = new Map(schedule.map((entry) => [entry.islandId, entry]));
    assert.equal(byIsland.get('island-water')?.delay, 0.6);
    assert.equal(byIsland.get('island-factory')?.delay, 1.1);
    assert.equal(byIsland.get('island-residential')?.delay, 1.6);
    assert.equal(byIsland.get('island-residential')?.state, 'operational');
    assert.equal(cascadeDuration(schedule), 1.6);
    // Sorted by delay, so visuals play in order.
    const delays = schedule.map((entry) => entry.delay);
    assert.deepEqual(delays, [...delays].sort((x, y) => x - y));
  });

  void it('shutdowns start immediately (no wave delay)', () => {
    const transition = diffSimulations(solved, beforeLast);
    const schedule = cascadeSchedule(transition, beforeLast, { base: 0.4, step: 0.5 });
    assert.ok(schedule.length >= 3);
    for (const entry of schedule) assert.equal(entry.delay, 0.4);
  });

  void it('world sync applies the simulated restoration state and stays a valid world', () => {
    const world = createFoundationWorld();
    const start = states[0] as PuzzleState;
    const initial = simulateResources(start, CFG);
    applyPuzzleToWorld(world, start, portStatusesFromSimulation(start, initial), initial);
    assert.deepEqual(validateWorld(world), []);
    assert.equal(world.islands.find((i) => i.id === 'island-power')?.restoration, 'operational');
    assert.equal(world.islands.find((i) => i.id === 'island-residential')?.restoration, 'dormant');
    const final = states.at(-1) as PuzzleState;
    const result = applyPuzzleToWorld(world, final, portStatusesFromSimulation(final, solved), solved);
    assert.ok(result.restoration.length >= 4);
    assert.ok(world.islands.every((i) => i.restoration === 'operational' || i.restoration === 'flourishing'));
  });
});
