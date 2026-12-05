import { derivePortStatuses, getEmptyCells, type PuzzleState } from './puzzle-engine.ts';
import type { ResourceSimulationResult } from './resource-engine.ts';
import type { PortStatus } from './resource-types.ts';
import type { RestorationState, WorldState } from './world-types.ts';

export type PortStatusChange = { readonly islandId: string; readonly portId: string; readonly status: PortStatus };

export type WorldSyncResult = {
  /** Islands whose cell changed. */
  readonly moved: readonly string[];
  /** Islands whose orientation changed. */
  readonly rotated: readonly string[];
  readonly ports: readonly PortStatusChange[];
  /** Islands whose restoration state changed (only when a simulation is supplied). */
  readonly restoration: readonly { readonly islandId: string; readonly state: RestorationState }[];
};

/**
 * Projects the authoritative puzzle state onto the render-facing world model
 * (cells, orientations, empty cells and port link status). The puzzle state is
 * the only source of truth; the world is a cache the renderer reads.
 * Mutates `world` in place, matching how the client store already works.
 */
export function applyPuzzleToWorld(
  world: WorldState,
  puzzle: PuzzleState,
  /** Port statuses to show; defaults to the geometric (Phase 3) statuses. */
  portStatuses: ReadonlyMap<string, PortStatus> = derivePortStatuses(puzzle),
  /** Resource simulation for this puzzle state; when given, island restoration follows it. */
  simulation?: ResourceSimulationResult,
): WorldSyncResult {
  const moved: string[] = [];
  const rotated: string[] = [];
  const ports: PortStatusChange[] = [];
  const restoration: { islandId: string; state: RestorationState }[] = [];
  const statuses = portStatuses;

  for (const island of world.islands) {
    const source = puzzle.islands.find((candidate) => candidate.id === island.id);
    if (!source) throw new Error(`Puzzle has no island ${island.id}`);
    if (island.cell.row !== source.cell.row || island.cell.col !== source.cell.col) {
      island.cell = { row: source.cell.row, col: source.cell.col };
      moved.push(island.id);
    }
    if (island.rotation !== source.rotation) {
      island.rotation = source.rotation;
      rotated.push(island.id);
    }
    const report = simulation?.islands.find((candidate) => candidate.islandId === island.id);
    if (report && island.restoration !== report.state) {
      island.restoration = report.state;
      restoration.push({ islandId: island.id, state: report.state });
    }
    for (const port of island.ports) {
      const status: PortStatus = statuses.get(port.id) ?? 'inactive';
      if (port.status !== status) {
        port.status = status;
        ports.push({ islandId: island.id, portId: port.id, status });
      }
    }
  }
  if (world.islands.length !== puzzle.islands.length) throw new Error('World and puzzle disagree about the island count');
  world.emptyCells.splice(0, world.emptyCells.length, ...getEmptyCells(puzzle));
  return { moved, rotated, ports, restoration };
}
