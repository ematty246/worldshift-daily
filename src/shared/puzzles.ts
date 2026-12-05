import { createPuzzleState, type PuzzleConfig, type PuzzleState } from './puzzle-engine.ts';

/**
 * Handcrafted prototype puzzle. The six islands start in the Phase 2 layout,
 * all unrotated, with three empty cells. Daily generation arrives later; this
 * stays as the deterministic reference puzzle and the tutorial board.
 */
export const PROTOTYPE_PUZZLE: PuzzleConfig = {
  id: 'prototype-001',
  seed: 'handcrafted:prototype-001',
  islands: [
    { archetype: 'residential', row: 0, col: 0 },
    { archetype: 'power', row: 0, col: 2 },
    { archetype: 'water', row: 1, col: 0 },
    { archetype: 'factory', row: 1, col: 1 },
    { archetype: 'farm', row: 2, col: 1 },
    { archetype: 'forest', row: 2, col: 2 },
  ],
};

export function createPrototypePuzzle(): PuzzleState {
  return createPuzzleState(PROTOTYPE_PUZZLE);
}

/**
 * Phase 4A fully restorable prototype. Under `DEFAULT_RESOURCE_CONFIGURATION`
 * it starts at 33% (only the two bootstrap islands run) and is exactly seven
 * actions from full restoration (shortest solution proven by a breadth-first
 * search from all 24 fully restored boards). The Phase 3 layout above is kept
 * unchanged for the tutorial and its regression tests; it needs more than ten
 * actions to restore fully under the resource rules.
 *
 * Solutions live in `fixtures/restoration-fixtures.ts`, which the client never imports.
 */
export const RESTORATION_PUZZLE: PuzzleConfig = {
  id: 'restoration-001',
  seed: 'handcrafted:restoration-001',
  islands: [
    { archetype: 'farm', row: 0, col: 0, rotation: 3 },
    { archetype: 'residential', row: 0, col: 1, rotation: 2 },
    { archetype: 'power', row: 0, col: 2, rotation: 1 },
    { archetype: 'forest', row: 1, col: 1, rotation: 0 },
    { archetype: 'factory', row: 1, col: 2, rotation: 3 },
    { archetype: 'water', row: 2, col: 2, rotation: 3 },
  ],
};

export function createRestorationPuzzle(): PuzzleState {
  return createPuzzleState(RESTORATION_PUZZLE);
}

/**
 * A verified four-move line through the prototype puzzle that reaches five
 * matched port connections (found by breadth-first search of every board
 * reachable in six actions; five was the best seen). It is a demonstration of
 * what the geometry allows, not a claim of full civilisation restoration:
 * resource flow and restoration are Phase 4.
 */
export const PROTOTYPE_FIVE_LINK_SEQUENCE = [
  { type: 'MOVE_ISLAND', islandId: 'island-residential', to: { row: 0, col: 1 } },
  { type: 'MOVE_ISLAND', islandId: 'island-factory', to: { row: 1, col: 2 } },
  { type: 'MOVE_ISLAND', islandId: 'island-residential', to: { row: 1, col: 1 } },
  { type: 'ROTATE_ISLAND', islandId: 'island-farm', direction: 'anticlockwise' },
] as const;

/** Scripted onboarding moves, verified by tests to create a matched connection each. */
export const TUTORIAL_ACTIONS = [
  { type: 'MOVE_ISLAND', islandId: 'island-power', to: { row: 0, col: 1 } },
  { type: 'ROTATE_ISLAND', islandId: 'island-residential', direction: 'anticlockwise' },
] as const;
