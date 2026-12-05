import type { PuzzleAction } from '../puzzle-engine.ts';

/**
 * Development / test fixtures for `RESTORATION_PUZZLE`. Never import this from
 * client code: it contains the solutions.
 */

/** Shortest solution (7 actions). The final move restores three islands at once. */
export const RESTORATION_SOLUTION: readonly PuzzleAction[] = [
  { type: 'ROTATE_ISLAND', islandId: 'island-residential', direction: 'anticlockwise' },
  { type: 'ROTATE_ISLAND', islandId: 'island-power', direction: 'anticlockwise' },
  { type: 'ROTATE_ISLAND', islandId: 'island-water', direction: 'anticlockwise' },
  { type: 'ROTATE_ISLAND', islandId: 'island-farm', direction: 'clockwise' },
  { type: 'MOVE_ISLAND', islandId: 'island-forest', to: { row: 1, col: 0 } },
  { type: 'MOVE_ISLAND', islandId: 'island-factory', to: { row: 1, col: 1 } },
  { type: 'MOVE_ISLAND', islandId: 'island-water', to: { row: 1, col: 2 } },
];

/**
 * A ten-action line that reaches full restoration only on its tenth action
 * (and ends on a different fully restored board: Verdantia faces another way,
 * which shows victory is rule-based, not tied to one arrangement).
 */
export const RESTORATION_TEN_ACTION_LINE: readonly PuzzleAction[] = [
  { type: 'ROTATE_ISLAND', islandId: 'island-residential', direction: 'clockwise' },
  { type: 'ROTATE_ISLAND', islandId: 'island-residential', direction: 'clockwise' },
  { type: 'ROTATE_ISLAND', islandId: 'island-forest', direction: 'clockwise' },
  { type: 'ROTATE_ISLAND', islandId: 'island-residential', direction: 'clockwise' },
  { type: 'ROTATE_ISLAND', islandId: 'island-power', direction: 'anticlockwise' },
  { type: 'ROTATE_ISLAND', islandId: 'island-water', direction: 'anticlockwise' },
  { type: 'ROTATE_ISLAND', islandId: 'island-farm', direction: 'clockwise' },
  { type: 'MOVE_ISLAND', islandId: 'island-forest', to: { row: 1, col: 0 } },
  { type: 'MOVE_ISLAND', islandId: 'island-factory', to: { row: 1, col: 1 } },
  { type: 'MOVE_ISLAND', islandId: 'island-water', to: { row: 1, col: 2 } },
];

/** Number of fully restored boards found by exhaustive constraint search for the default rules. */
export const FULLY_RESTORED_BOARD_COUNT = 24;
/** Exact shortest solution length for `RESTORATION_PUZZLE` (proven by bounded breadth-first search). */
export const RESTORATION_OPTIMAL_LENGTH = 7;
