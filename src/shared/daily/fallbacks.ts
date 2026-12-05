import type { PuzzleAction } from '../puzzle-engine.ts';
import type { BoardKey } from './board-key.ts';
import type { DailyDifficulty } from './daily-format.ts';

/**
 * SERVER-ONLY validated fallback puzzles, one per tier. Used only if every
 * deterministic retry fails (never observed over the tested date range). Each
 * is re-verified through the puzzle and resource engines whenever it is used,
 * and unit tests check that its proven minimum matches its tier.
 *
 * Taken from generator output (2026-12-01 easy, 2026-12-02 medium, 2026-12-05 hard).
 */
export type FallbackPuzzle = { readonly start: BoardKey; readonly target: BoardKey; readonly solution: readonly PuzzleAction[] };

export const FALLBACK_PUZZLES: Readonly<Record<DailyDifficulty, FallbackPuzzle>> = {
  // Proven minimum 4.
  easy: {
    start: '68l1ic',
    target: '58m0jc',
    solution: [
      { type: 'ROTATE_ISLAND', islandId: 'island-farm', direction: 'anticlockwise' },
      { type: 'ROTATE_ISLAND', islandId: 'island-water', direction: 'clockwise' },
      { type: 'ROTATE_ISLAND', islandId: 'island-residential', direction: 'anticlockwise' },
      { type: 'ROTATE_ISLAND', islandId: 'island-factory', direction: 'clockwise' },
    ],
  },
  // Proven minimum 5 (verified solution 8).
  medium: {
    start: 'nsr7f9',
    target: 'itr7cb',
    solution: [
      { type: 'MOVE_ISLAND', islandId: 'island-factory', to: { row: 0, col: 0 } },
      { type: 'ROTATE_ISLAND', islandId: 'island-power', direction: 'clockwise' },
      { type: 'MOVE_ISLAND', islandId: 'island-residential', to: { row: 1, col: 1 } },
      { type: 'ROTATE_ISLAND', islandId: 'island-forest', direction: 'anticlockwise' },
      { type: 'ROTATE_ISLAND', islandId: 'island-factory', direction: 'clockwise' },
      { type: 'ROTATE_ISLAND', islandId: 'island-forest', direction: 'anticlockwise' },
      { type: 'ROTATE_ISLAND', islandId: 'island-residential', direction: 'anticlockwise' },
      { type: 'MOVE_ISLAND', islandId: 'island-factory', to: { row: 1, col: 0 } },
    ],
  },
  // Proven minimum 8 (verified solution 10).
  hard: {
    start: 'id394u',
    target: 'je0k5x',
    solution: [
      { type: 'ROTATE_ISLAND', islandId: 'island-farm', direction: 'clockwise' },
      { type: 'ROTATE_ISLAND', islandId: 'island-forest', direction: 'anticlockwise' },
      { type: 'ROTATE_ISLAND', islandId: 'island-residential', direction: 'clockwise' },
      { type: 'ROTATE_ISLAND', islandId: 'island-power', direction: 'clockwise' },
      { type: 'ROTATE_ISLAND', islandId: 'island-farm', direction: 'anticlockwise' },
      { type: 'MOVE_ISLAND', islandId: 'island-forest', to: { row: 2, col: 2 } },
      { type: 'ROTATE_ISLAND', islandId: 'island-factory', direction: 'clockwise' },
      { type: 'ROTATE_ISLAND', islandId: 'island-farm', direction: 'anticlockwise' },
      { type: 'MOVE_ISLAND', islandId: 'island-farm', to: { row: 1, col: 2 } },
      { type: 'ROTATE_ISLAND', islandId: 'island-water', direction: 'clockwise' },
    ],
  },
};
