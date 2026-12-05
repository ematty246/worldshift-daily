import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TUTORIAL_LEAVE_COPY, tutorialExit } from './modes.ts';

void describe('leaving the tutorial for another mode', () => {
  void it('never interferes when no tutorial is running', () => {
    for (const current of ['daily', 'archive', 'practice'] as const) {
      for (const target of ['daily', 'archive', 'practice'] as const) assert.equal(tutorialExit(false, current, target, false), 'none');
    }
  });

  void it('choosing Archive or Practice during the tutorial leaves it and then switches', () => {
    assert.equal(tutorialExit(true, 'daily', 'archive', false), 'leave-then-switch');
    assert.equal(tutorialExit(true, 'daily', 'practice', false), 'leave-then-switch');
    assert.equal(tutorialExit(true, 'practice', 'archive', false), 'leave-then-switch');
  });

  void it('choosing today’s challenge while already on it only ends the tutorial', () => {
    assert.equal(tutorialExit(true, 'daily', 'daily', false), 'leave-only');
  });

  void it('but moves to the new daily after midnight, or from another mode', () => {
    assert.equal(tutorialExit(true, 'daily', 'daily', true), 'leave-then-switch');
    assert.equal(tutorialExit(true, 'archive', 'daily', false), 'leave-then-switch');
  });

  void it('the confirmation offers Continue tutorial and Leave tutorial and mentions the Help menu', () => {
    assert.equal(TUTORIAL_LEAVE_COPY.title, 'Leave tutorial?');
    assert.equal(TUTORIAL_LEAVE_COPY.stay, 'Continue tutorial');
    assert.equal(TUTORIAL_LEAVE_COPY.leave, 'Leave tutorial');
    assert.match(TUTORIAL_LEAVE_COPY.message, /Help menu/);
  });
});
