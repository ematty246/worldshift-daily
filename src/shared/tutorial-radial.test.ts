import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createPrototypePuzzle } from './puzzles.ts';
import { countMatchedConnections, getRemainingMoves, type PuzzleAction, type PuzzleState, applyAction } from './puzzle-engine.ts';
import { RADIAL_TUTORIAL_STEPS, TUTORIAL_STEPS, actionMatches, isActionAllowed, tutorialStepsFor } from './tutorial-script.ts';

function accept(state: PuzzleState, action: PuzzleAction): PuzzleState {
  const result = applyAction(state, action);
  assert.ok(result.ok, 'the tutorial only asks for legal actions');
  return result.state;
}

void describe('phone tutorial (radial controls)', () => {
  const ids = RADIAL_TUTORIAL_STEPS.map((step) => step.id);

  void it('restores the original 20-step desktop and mobile sequences', () => {
    const desktop = TUTORIAL_STEPS.map((step) => step.id);
    assert.deepEqual(desktop, [
      'welcome', 'moves', 'restored', 'camera', 'compass', 'select', 'info', 'info-back',
      'destinations', 'turns', 'move', 'select-haven', 'rotate', 'connections', 'undo',
      'reset', 'tools', 'topbar', 'modes', 'done',
    ]);
    assert.deepEqual(ids, [
      'welcome', 'moves', 'restored', 'camera', 'select', 'radial-intro', 'radial-moves',
      'radial-turns', 'info', 'info-back', 'move', 'select-haven', 'rotate', 'connections',
      'radial-focus', 'radial-visit', 'undo', 'reset', 'tools', 'done',
    ]);
    assert.equal(TUTORIAL_STEPS.length, 20);
    assert.equal(RADIAL_TUTORIAL_STEPS.length, 20);
  });

  void it('guides selection, the radial controls, move, both turns, information, focus, explore and finishing', () => {
    for (const required of ['select', 'radial-intro', 'radial-moves', 'radial-turns', 'info', 'info-back', 'move', 'select-haven', 'rotate', 'radial-focus', 'radial-visit', 'undo', 'done']) {
      assert.ok(ids.includes(required), required);
    }
    const turns = RADIAL_TUTORIAL_STEPS.find((step) => step.id === 'radial-turns');
    assert.deepEqual([...(turns?.arrows ?? [])].sort(), ['anticlockwise', 'clockwise']);
    assert.equal(RADIAL_TUTORIAL_STEPS.at(-1)?.nextLabel, 'Start puzzle');
  });

  void it('points every lesson at the right radial control, with the right arrow', () => {
    const find = (id: string) => RADIAL_TUTORIAL_STEPS.find((step) => step.id === id);
    assert.deepEqual([find('move')?.focus, find('move')?.arrows], ['radial-left', ['left']]);
    assert.deepEqual([find('rotate')?.focus, find('rotate')?.arrows], ['radial-ccw', ['anticlockwise']]);
    assert.equal(find('info')?.focus, 'radial-info');
    assert.equal(find('radial-focus')?.focus, 'radial-focus');
    assert.equal(find('radial-visit')?.focus, 'radial-visit');
  });

  void it('opens information on demand and returns to the game, before any move is spent', () => {
    assert.ok(ids.indexOf('info') === ids.indexOf('select') + 2 || ids.indexOf('info') > ids.indexOf('select'));
    assert.equal(RADIAL_TUTORIAL_STEPS.find((step) => step.id === 'info')?.advance, 'info');
    assert.equal(RADIAL_TUTORIAL_STEPS.find((step) => step.id === 'info-back')?.advance, 'back');
    assert.ok(ids.indexOf('info-back') < ids.indexOf('move'));
  });

  void it('uses the same verified practice sequence as desktop, so it can never spend a real move', () => {
    const expected = (steps: typeof TUTORIAL_STEPS) => steps.filter((step) => step.advance === 'action').map((step) => step.expected);
    assert.deepEqual(expected(RADIAL_TUTORIAL_STEPS), expected(TUTORIAL_STEPS));
    let state = createPrototypePuzzle();
    for (const step of RADIAL_TUTORIAL_STEPS) {
      if (step.advance !== 'action' || !step.expected) continue;
      assert.ok(isActionAllowed(step, step.expected));
      state = accept(state, step.expected);
    }
    assert.equal(getRemainingMoves(state), 9);
    assert.equal(countMatchedConnections(state), 1);
  });

  void it('blocks every action that the current step did not ask for', () => {
    for (const step of RADIAL_TUTORIAL_STEPS.filter((candidate) => candidate.advance !== 'action')) {
      assert.equal(isActionAllowed(step, { type: 'UNDO' }), false, step.id);
      assert.equal(isActionAllowed(step, { type: 'RESET' }), false, step.id);
    }
    const rotate = RADIAL_TUTORIAL_STEPS.find((step) => step.id === 'rotate');
    assert.ok(rotate?.expected);
    assert.equal(isActionAllowed(rotate, { type: 'ROTATE_ISLAND', islandId: 'island-residential', direction: 'clockwise' }), false);
    assert.equal(actionMatches(rotate.expected, { type: 'ROTATE_ISLAND', islandId: 'island-residential', direction: 'anticlockwise' }), true);
  });

  void it('every step that needs an island to stay selected can recover through a real selection step', () => {
    for (const step of RADIAL_TUTORIAL_STEPS) {
      if (step.reselect === undefined) continue;
      const target = RADIAL_TUTORIAL_STEPS.find((candidate) => candidate.id === step.reselect);
      assert.equal(target?.advance, 'select', step.id);
      assert.ok(RADIAL_TUTORIAL_STEPS.indexOf(target ?? step) < RADIAL_TUTORIAL_STEPS.indexOf(step), `${step.id} returns backwards`);
    }
  });

  void it('step ids are unique and the right script is chosen for the device', () => {
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(tutorialStepsFor(true), RADIAL_TUTORIAL_STEPS);
    assert.equal(tutorialStepsFor(false), TUTORIAL_STEPS);
  });

  void it('desktop instructions are unchanged: they still name the pad and the Left / Right turn buttons', () => {
    const desktop = TUTORIAL_STEPS.map((step) => step.id);
    assert.ok(desktop.includes('destinations') && desktop.includes('turns'));
    assert.equal(TUTORIAL_STEPS.find((step) => step.id === 'move')?.focus, 'pad-west');
    assert.equal(TUTORIAL_STEPS.find((step) => step.id === 'rotate')?.focus, 'turn-ccw');
  });
});
