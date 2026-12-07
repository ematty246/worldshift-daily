import type { PuzzleAction, PuzzleConfig } from '../puzzle-engine.ts';
import { ISLAND_ARCHETYPES, type GridCell, type IslandArchetype, type Rotation } from '../world-types.ts';

/**
 * Compact board encoding for bounded search (Phase 5.1).
 *
 * A board is six characters, one per island in `ISLAND_ARCHETYPES` order
 * (Haven, Voltspire, Aquafall, Harvest, Forge, Verdantia). Each character is
 * base-36 of `cell * 4 + rotation`, where cell = row * 3 + col on the 3x3 grid.
 * Neighbour generation mirrors the authoritative puzzle engine exactly (tests
 * cross-check every action), but is cheap enough for searches over thousands of
 * boards without building engine state objects.
 */

export type BoardKey = string;

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';
export const GRID = 3;
export const ISLAND_ORDER: readonly IslandArchetype[] = ISLAND_ARCHETYPES;

export type DecodedBoard = { readonly cells: number[]; readonly rotations: Rotation[] };

function toRotation(value: number): Rotation {
  const r = ((value % 4) + 4) % 4;
  return r === 1 ? 1 : r === 2 ? 2 : r === 3 ? 3 : 0;
}

export function encodeBoard(cells: readonly number[], rotations: readonly number[]): BoardKey {
  return cells.map((cell, i) => ALPHABET.charAt(cell * 4 + toRotation(rotations[i] ?? 0))).join('');
}

export function decodeBoard(key: BoardKey): DecodedBoard {
  if (key.length !== ISLAND_ORDER.length) throw new Error(`Board key must have ${ISLAND_ORDER.length} characters: ${key}`);
  const cells: number[] = [];
  const rotations: Rotation[] = [];
  for (const ch of key) {
    const value = ALPHABET.indexOf(ch);
    if (value < 0 || value >= GRID * GRID * 4) throw new Error(`Invalid board key character "${ch}" in ${key}`);
    cells.push(Math.floor(value / 4));
    rotations.push(toRotation(value % 4));
  }
  if (new Set(cells).size !== cells.length) throw new Error(`Board key places two islands on one cell: ${key}`);
  return { cells, rotations };
}

export function cellOf(index: number): GridCell {
  return { row: Math.floor(index / GRID), col: index % GRID };
}

export function boardToConfig(key: BoardKey, id: string, seed: string): PuzzleConfig {
  const { cells, rotations } = decodeBoard(key);
  return {
    id,
    seed,
    islands: ISLAND_ORDER.map((archetype, i) => {
      const cell = cellOf(cells[i] ?? 0);
      return { archetype, row: cell.row, col: cell.col, rotation: rotations[i] ?? 0 };
    }),
  };
}

export function configToBoard(config: PuzzleConfig): BoardKey {
  const cells: number[] = [];
  const rotations: number[] = [];
  for (const archetype of ISLAND_ORDER) {
    const island = config.islands.find((candidate) => candidate.archetype === archetype);
    if (!island) throw new Error(`Config has no ${archetype}`);
    cells.push(island.row * GRID + island.col);
    rotations.push(island.rotation ?? 0);
  }
  return encodeBoard(cells, rotations);
}

/** Every board one legal action away (moves into adjacent empty cells, quarter turns either way). */
export function neighbourBoards(key: BoardKey): BoardKey[] {
  const { cells, rotations } = decodeBoard(key);
  const occupied = new Set(cells);
  const out: BoardKey[] = [];
  cells.forEach((cell, i) => {
    const row = Math.floor(cell / GRID);
    const col = cell % GRID;
    for (const [dr, dc] of [
      [-1, 0],
      [0, 1],
      [1, 0],
      [0, -1],
    ] as const) {
      const nr = row + dr;
      const nc = col + dc;
      if (nr < 0 || nc < 0 || nr >= GRID || nc >= GRID) continue;
      const target = nr * GRID + nc;
      if (occupied.has(target)) continue;
      const next = [...cells];
      next[i] = target;
      out.push(encodeBoard(next, rotations));
    }
    for (const turn of [1, 3]) {
      const next = [...rotations];
      next[i] = toRotation((rotations[i] ?? 0) + turn);
      out.push(encodeBoard(cells, next));
    }
  });
  return out;
}

/** The single legal engine action that turns `from` into `to` (they must be neighbours). */
export function actionBetween(from: BoardKey, to: BoardKey): Exclude<PuzzleAction, { type: 'UNDO' | 'RESET' }> {
  const a = decodeBoard(from);
  const b = decodeBoard(to);
  for (let i = 0; i < ISLAND_ORDER.length; i += 1) {
    const islandId = `island-${ISLAND_ORDER[i]}`;
    if (a.cells[i] !== b.cells[i]) return { type: 'MOVE_ISLAND', islandId, to: cellOf(b.cells[i] ?? 0) };
    if (a.rotations[i] !== b.rotations[i]) {
      const delta = toRotation((b.rotations[i] ?? 0) - (a.rotations[i] ?? 0));
      return { type: 'ROTATE_ISLAND', islandId, direction: delta === 1 ? 'clockwise' : 'anticlockwise' };
    }
  }
  throw new Error(`Boards ${from} and ${to} are identical`);
}

/** Set of grid cells left empty by a board (for variety measurements). */
export function emptyCellsOf(key: BoardKey): number[] {
  const { cells } = decodeBoard(key);
  return Array.from({ length: GRID * GRID }, (_, i) => i).filter((i) => !cells.includes(i));
}
