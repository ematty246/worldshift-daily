import { createPuzzleState } from '../puzzle-engine.ts';
import { simulateResources } from '../resource-engine.ts';
import type { ResourceConfiguration } from '../resource-model.ts';
import { oppositeDirection, rotateDirection, type PortDirection, type ResourceType } from '../resource-types.ts';
import { ARCHETYPE_DEFINITIONS } from '../world-layout.ts';
import { GRID, ISLAND_ORDER, boardToConfig, encodeBoard, type BoardKey } from './board-key.ts';

/**
 * Every fully restored arrangement under `DEFAULT_RESOURCE_CONFIGURATION`
 * (`resources-v1`). Daily puzzles are built backwards from these.
 *
 * The list is exhaustive. `enumerateRestoredBoards` re-derives it, and a unit
 * test asserts equality, so a rules change can never silently leave the
 * generator with a stale or partial catalogue.
 */
export const RESTORED_BOARDS_V1: readonly BoardKey[] = [
  '58m0jc', '58m0jd', 'c35ris', 'c35riv', 'g79tmp', 'g79tmq', 'g79vmw', 'g79vmz',
  'hkycvo', 'hkycvp', 'hkyev2', 'hkyev3', 'itr5c1', 'itr5c2', 'itr7c8', 'itr7cb',
  'je0k5w', 'je0k5x', 'je0m5a', 'je0m5b', 'mxv9g5', 'mxv9g6', 'vqcyhm', 'vqcyhn',
];

const OFFSETS: Readonly<Record<PortDirection, readonly [number, number]>> = { north: [-1, 0], east: [0, 1], south: [1, 0], west: [0, -1] };

type SidePort = { readonly resource: ResourceType; readonly flow: string };

/**
 * Exhaustive search for fully restored boards. Backtracking over (cell,
 * rotation) per island; a branch is pruned only when a mandatory requirement
 * can no longer be met by any neighbour (a sound, necessary condition). Every
 * surviving board is then confirmed by the authoritative resource simulator.
 * No search states are stored, so memory stays flat. Takes a few seconds.
 */
export function enumerateRestoredBoards(config: ResourceConfiguration): BoardKey[] {
  const sides = new Map<string, Map<PortDirection, SidePort>>();
  for (const archetype of ISLAND_ORDER) {
    for (let r = 0; r < 4; r += 1) {
      const map = new Map<PortDirection, SidePort>();
      for (const port of ARCHETYPE_DEFINITIONS[archetype].ports) map.set(rotateDirection(port.direction, r), { resource: port.resource, flow: port.flow });
      sides.set(`${archetype}${r}`, map);
    }
  }
  const cell: number[] = ISLAND_ORDER.map(() => -1);
  const rot: number[] = ISLAND_ORDER.map(() => 0);
  const occupant = new Map<number, number>();
  const found: BoardKey[] = [];

  /** false: impossible; null: still open; true: satisfied. */
  const demands = (i: number): boolean | null => {
    const archetype = ISLAND_ORDER[i];
    if (!archetype) return true;
    const mine = sides.get(`${archetype}${rot[i]}`);
    let open = false;
    for (const [resource, units] of Object.entries(config.islands[archetype].requires)) {
      if (!units) continue;
      let ok = false;
      let maybe = false;
      for (const [side, port] of mine ?? []) {
        if (port.resource !== resource || port.flow === 'output') continue;
        const row = Math.floor((cell[i] ?? 0) / GRID) + OFFSETS[side][0];
        const col = ((cell[i] ?? 0) % GRID) + OFFSETS[side][1];
        if (row < 0 || col < 0 || row >= GRID || col >= GRID) continue;
        const j = occupant.get(row * GRID + col);
        if (j === undefined) {
          maybe = true;
          continue;
        }
        const neighbour = ISLAND_ORDER[j];
        if (!neighbour) continue;
        const back = sides.get(`${neighbour}${rot[j]}`)?.get(oppositeDirection(side));
        if (back && back.resource === resource && back.flow !== 'input' && (config.islands[neighbour].produces[port.resource] ?? 0) > 0) ok = true;
      }
      if (!ok && !maybe) return false;
      if (!ok) open = true;
    }
    return open ? null : true;
  };

  const search = (i: number): void => {
    if (i === ISLAND_ORDER.length) {
      const key = encodeBoard(cell, rot);
      const puzzle = createPuzzleState(boardToConfig(key, 'enumerate', 'enumerate'));
      if (simulateResources(puzzle, config).fullyRestored) found.push(key);
      return;
    }
    for (let c = 0; c < GRID * GRID; c += 1) {
      if (occupant.has(c)) continue;
      for (let r = 0; r < 4; r += 1) {
        cell[i] = c;
        rot[i] = r;
        occupant.set(c, i);
        let ok = true;
        for (let k = 0; k <= i && ok; k += 1) if (demands(k) === false) ok = false;
        if (ok) search(i + 1);
        occupant.delete(c);
      }
    }
    cell[i] = -1;
  };
  search(0);
  return found.sort();
}
