import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyAction,
  countMatchedConnections,
  getRemainingMoves,
  replayActions,
  type PuzzleAction,
  type PuzzleState,
} from './puzzle-engine.ts';
import { PROTOTYPE_FIVE_LINK_SEQUENCE, TUTORIAL_ACTIONS, createPrototypePuzzle } from './puzzles.ts';
import { TUTORIAL_STEPS, actionMatches, isActionAllowed } from './tutorial-script.ts';
import { applyPuzzleToWorld } from './world-sync.ts';
import { createFoundationWorld, validateWorld } from './world-layout.ts';

function accept(state: PuzzleState, action: PuzzleAction): PuzzleState {
  const result = applyAction(state, action);
  assert.ok(result.ok);
  return result.state;
}

void describe('world sync', () => {
  void it('starts in agreement with the foundation world', () => {
    const world = createFoundationWorld();
    const result = applyPuzzleToWorld(world, createPrototypePuzzle());
    assert.deepEqual(result.moved, []);
    assert.deepEqual(result.rotated, []);
    assert.deepEqual(validateWorld(world), []);
  });

  void it('projects moves, rotations, empty cells and port status onto the world', () => {
    const world = createFoundationWorld();
    const start = createPrototypePuzzle();
    applyPuzzleToWorld(world, start);
    const next = accept(accept(start, TUTORIAL_ACTIONS[0]), TUTORIAL_ACTIONS[1]);
    const result = applyPuzzleToWorld(world, next);
    assert.deepEqual(result.moved, ['island-power']);
    assert.deepEqual(result.rotated, ['island-residential']);
    const power = world.islands.find((island) => island.id === 'island-power');
    assert.deepEqual(power?.cell, { row: 0, col: 1 });
    assert.equal(world.islands.find((island) => island.id === 'island-residential')?.rotation, 3);
    assert.deepEqual(validateWorld(world), [], 'the world must stay a valid 3x3 cover');
    assert.ok(world.emptyCells.some((cell) => cell.row === 0 && cell.col === 2));
    assert.equal(power?.ports.find((port) => port.id === 'island-power:port-south')?.status, 'connected');
    assert.ok(result.ports.length > 0);
  });

  void it('reports nothing the second time, and returns to the start after undo and reset', () => {
    const world = createFoundationWorld();
    const start = createPrototypePuzzle();
    applyPuzzleToWorld(world, start);
    const moved = accept(start, TUTORIAL_ACTIONS[0]);
    applyPuzzleToWorld(world, moved);
    const again = applyPuzzleToWorld(world, moved);
    assert.deepEqual([again.moved, again.rotated, again.ports], [[], [], []]);
    applyPuzzleToWorld(world, accept(moved, { type: 'UNDO' }));
    const fresh = createFoundationWorld();
    applyPuzzleToWorld(fresh, start);
    assert.deepEqual(world, fresh);
    applyPuzzleToWorld(world, accept(accept(moved, TUTORIAL_ACTIONS[1]), { type: 'RESET' }));
    assert.deepEqual(world, fresh);
  });

  void it('rejects a puzzle that does not match the world', () => {
    const world = createFoundationWorld();
    world.islands.pop();
    assert.throws(() => applyPuzzleToWorld(world, createPrototypePuzzle()));
  });
});

void describe('prototype sequences', () => {
  void it('the documented four-move line reaches five matched connections', () => {
    const result = replayActions(createPrototypePuzzle(), PROTOTYPE_FIVE_LINK_SEQUENCE);
    assert.ok(result.ok);
    assert.equal(countMatchedConnections(result.state), 5);
    assert.equal(getRemainingMoves(result.state), 6);
  });
});

void describe('tutorial script', () => {
  void it('covers the whole interface and every core lesson, ending on a clean handover', () => {
    const ids = TUTORIAL_STEPS.map((step) => step.id);
    assert.deepEqual(ids, [
      'welcome', 'moves', 'restored', 'camera', 'compass', 'select', 'info', 'info-back', 'destinations', 'turns',
      'move', 'select-haven', 'rotate', 'connections', 'undo', 'reset', 'tools', 'topbar', 'modes', 'done',
    ]);
    assert.equal(TUTORIAL_STEPS.at(-1)?.nextLabel, 'Start puzzle');
  });

  void it('teaches the island information page right after selection, before movement, and never spends a move there', () => {
    const ids = TUTORIAL_STEPS.map((step) => step.id);
    assert.ok(ids.indexOf('info') === ids.indexOf('select') + 1 && ids.indexOf('info-back') === ids.indexOf('info') + 1 && ids.indexOf('info-back') < ids.indexOf('move'));
    const info = TUTORIAL_STEPS.find((step) => step.id === 'info');
    const back = TUTORIAL_STEPS.find((step) => step.id === 'info-back');
    assert.equal(info?.title, 'Discover your island');
    assert.ok(info?.body.startsWith('Tap the information icon') && info.desktopBody?.startsWith('Click the information icon'));
    assert.equal(info?.advance, 'info');
    assert.ok(back?.body.includes('Select the back arrow to return to the island controls.') && back.advance === 'back');
    for (const step of [info, back]) {
      assert.ok(step);
      assert.equal(isActionAllowed(step, { type: 'MOVE_ISLAND', islandId: 'island-power', to: { row: 1, col: 2 } }), false);
      assert.equal(isActionAllowed(step, { type: 'UNDO' }), false);
    }
  });

  void it('points the move and turn steps at the right control and arrow, and every reselect target exists', () => {
    const move = TUTORIAL_STEPS.find((step) => step.id === 'move');
    const rotate = TUTORIAL_STEPS.find((step) => step.id === 'rotate');
    assert.deepEqual([move?.focus, move?.arrows], ['pad-west', ['left']]);
    assert.deepEqual([rotate?.focus, rotate?.arrows], ['turn-ccw', ['anticlockwise']]);
    for (const step of TUTORIAL_STEPS) {
      if (step.reselect !== undefined) assert.ok(TUTORIAL_STEPS.some((candidate) => candidate.id === step.reselect && candidate.advance === 'select'));
    }
  });

  void it('walks through legal actions that the steps themselves allow', () => {
    let state = createPrototypePuzzle();
    for (const step of TUTORIAL_STEPS) {
      if (step.advance !== 'action' || !step.expected) continue;
      assert.ok(isActionAllowed(step, step.expected));
      state = accept(state, step.expected);
    }
    assert.equal(getRemainingMoves(state), 9, 'two actions spent, one refunded by undo');
    assert.equal(countMatchedConnections(state), 1);
  });

  void it('blocks every other action during an action step', () => {
    const move = TUTORIAL_STEPS.find((step) => step.id === 'move');
    assert.ok(move);
    assert.equal(isActionAllowed(move, { type: 'MOVE_ISLAND', islandId: 'island-power', to: { row: 1, col: 2 } }), false);
    assert.equal(isActionAllowed(move, { type: 'ROTATE_ISLAND', islandId: 'island-power', direction: 'clockwise' }), false);
    assert.equal(isActionAllowed(move, { type: 'RESET' }), false);
    assert.equal(isActionAllowed(move, { type: 'UNDO' }), false);
  });

  void it('blocks all actions during select, info and finish steps, and allows all with no tutorial', () => {
    for (const step of TUTORIAL_STEPS.filter((candidate) => candidate.advance !== 'action')) {
      assert.equal(isActionAllowed(step, { type: 'UNDO' }), false);
    }
    assert.equal(isActionAllowed(undefined, { type: 'RESET' }), true);
    assert.equal(actionMatches({ type: 'UNDO' }, { type: 'UNDO' }), true);
  });
});
