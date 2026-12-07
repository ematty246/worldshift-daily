import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { evaluateBoard } from './resource-engine.ts';
import { DEFAULT_RESOURCE_CONFIGURATION } from './resource-model.ts';
import { createPrototypePuzzle } from './puzzles.ts';
import { canShowPuzzleClue, clueSnapshotMatches, CLUE_INACTIVITY_MS, contextualGameplayHint, shouldShowGameplayGuidance } from './gameplay-hints.ts';

const evaluation = evaluateBoard(createPrototypePuzzle(), DEFAULT_RESOURCE_CONFIGURATION);

void describe('contextual gameplay hints', () => {
  void it('guides selection, move management, and restoration', () => {
    const selectionHint = contextualGameplayHint({ restored: false, movesRemaining: 10, selected: null, simulation: evaluation.simulation });
    const movesHint = contextualGameplayHint({ restored: false, movesRemaining: 3, selected: null, simulation: evaluation.simulation });
    assert.ok(selectionHint);
    assert.ok(movesHint);
    assert.match(selectionHint, /Select an island/);
    assert.match(movesHint, /Undo refunds/);
    const restoredBoard = { restored: true, movesRemaining: 0, selected: null, simulation: evaluation.simulation };
    assert.equal(shouldShowGameplayGuidance(restoredBoard.restored), false);
    assert.equal(contextualGameplayHint(restoredBoard), null);
  });

  void it('names only a selected island’s currently unmet required resources', () => {
    const report = evaluation.simulation.islands.find((island) => island.islandId === 'island-residential');
    assert.ok(report);
    const hint = contextualGameplayHint({
      restored: false,
      movesRemaining: 10,
      selected: { name: 'Haven', report, profile: DEFAULT_RESOURCE_CONFIGURATION.islands[report.archetype] },
      simulation: evaluation.simulation,
    });
    assert.ok(hint);
    assert.match(hint, /Haven still needs/);
    for (const resource of ['Electricity', 'Food', 'Materials']) assert.ok(hint.includes(resource));
  });

  void it('waits eight seconds of inactivity and excludes tutorial, modal, tour, and completed states', () => {
    assert.equal(CLUE_INACTIVITY_MS, 8000);
    const available = { tutorial: false, intro: false, cinematic: false, exploration: false, modal: false, restored: false, exhausted: false, movesRemaining: 4 };
    assert.equal(canShowPuzzleClue(available), true);
    assert.equal(canShowPuzzleClue({ ...available, tutorial: true }), false);
    assert.equal(canShowPuzzleClue({ ...available, modal: true }), false);
    assert.equal(canShowPuzzleClue({ ...available, exploration: true }), false);
    assert.equal(canShowPuzzleClue({ ...available, cinematic: true }), false);
    assert.equal(canShowPuzzleClue({ ...available, restored: true }), false);
    assert.equal(canShowPuzzleClue({ ...available, exhausted: true }), false);
    assert.equal(canShowPuzzleClue({ ...available, movesRemaining: 0 }), false);
  });

  void it('rejects a clue response after the board or mode snapshot changes', () => {
    const captured = JSON.stringify(['daily', 'daily-2026-12-07', []]);
    assert.equal(clueSnapshotMatches(captured, JSON.stringify(['daily', 'daily-2026-12-07', []])), true);
    assert.equal(clueSnapshotMatches(captured, JSON.stringify(['daily', 'daily-2026-12-07', [{ type: 'ROTATE_ISLAND' }]])), false);
    assert.equal(clueSnapshotMatches(captured, JSON.stringify(['archive', 'daily-2026-12-06', []])), false);
  });
});
