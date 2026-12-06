import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { evaluateBoard } from './resource-engine.ts';
import { DEFAULT_RESOURCE_CONFIGURATION } from './resource-model.ts';
import { createPrototypePuzzle } from './puzzles.ts';
import { contextualGameplayHint } from './gameplay-hints.ts';

const evaluation = evaluateBoard(createPrototypePuzzle(), DEFAULT_RESOURCE_CONFIGURATION);

void describe('contextual gameplay hints', () => {
  void it('guides selection, move management, and restoration', () => {
    assert.match(contextualGameplayHint({ restored: false, movesRemaining: 10, selected: null, simulation: evaluation.simulation }), /Select an island/);
    assert.match(contextualGameplayHint({ restored: false, movesRemaining: 3, selected: null, simulation: evaluation.simulation }), /Undo refunds/);
    assert.match(contextualGameplayHint({ restored: true, movesRemaining: 0, selected: null, simulation: evaluation.simulation }), /Civilization restored/);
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
    assert.match(hint, /Haven still needs/);
    for (const resource of ['Electricity', 'Food', 'Materials']) assert.ok(hint.includes(resource));
  });
});
