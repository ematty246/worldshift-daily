import { getRemainingMoves, getValidMoves, type MoveOption, type PuzzleState } from './puzzle-engine.ts';
import type { CascadeTransition, ConnectionFlowState, PuzzleOutcome, ResourceSimulationResult } from './resource-engine.ts';
import type { PortStatus } from './resource-types.ts';
import type { RestorationState } from './world-types.ts';

/**
 * Pure helpers that turn a simulation result into presentation data. The
 * client never recomputes resources; it only reads these.
 */

/**
 * Whether movement and rotation are available. Derived from the authoritative
 * outcome: a restored world is final until the player undoes or resets.
 */
export function canMakeMoves(puzzle: PuzzleState, outcome: PuzzleOutcome): boolean {
  return outcome !== 'restored' && getRemainingMoves(puzzle) > 0;
}

/** Destinations to offer the player: none once restored or out of moves. */
export function actionableMoves(puzzle: PuzzleState, outcome: PuzzleOutcome, islandId: string): MoveOption[] {
  return canMakeMoves(puzzle, outcome) ? getValidMoves(puzzle, islandId) : [];
}

/** How a bridge should look. */
export type BridgeState =
  /** Resources are flowing (animated packets). */
  | 'delivering'
  /** Ports match but nothing needs to move. */
  | 'standby'
  /** Ports match but the producer is down or its capacity is spent: supply is interrupted. */
  | 'interrupted';

export function bridgeStateFor(state: ConnectionFlowState): BridgeState | null {
  switch (state) {
    case 'delivering':
      return 'delivering';
    case 'idle':
      return 'standby';
    case 'awaiting_supply':
    case 'insufficient_supply':
      return 'interrupted';
    case 'resource_mismatch':
    case 'flow_conflict':
      return null;
  }
}

/**
 * Port ring status from the simulation:
 * - delivering -> connected
 * - matched but not delivering -> available
 * - incompatible -> incompatible
 * - unconnected -> inactive
 */
export function portStatusesFromSimulation(puzzle: PuzzleState, simulation: ResourceSimulationResult): Map<string, PortStatus> {
  const statuses = new Map<string, PortStatus>();
  for (const island of puzzle.islands) for (const port of island.ports) statuses.set(port.id, 'inactive');
  for (const connection of simulation.connections) {
    const status: PortStatus =
      connection.state === 'delivering'
        ? 'connected'
        : connection.state === 'resource_mismatch' || connection.state === 'flow_conflict'
          ? 'incompatible'
          : 'available';
    for (const portId of connection.connectionId.split('|')) statuses.set(portId, status);
  }
  return statuses;
}

export type ScheduledRestoration = { readonly islandId: string; readonly state: RestorationState; readonly delay: number };

export type CascadeTiming = {
  /** Seconds before the first visual change (lets island glides finish first). */
  readonly base: number;
  /** Seconds between activation waves. */
  readonly step: number;
};

export const DEFAULT_CASCADE_TIMING: CascadeTiming = { base: 0, step: 0.55 };

/**
 * When each island should visibly change state. Restorations follow the
 * activation waves in order; shutdowns and every other change start right
 * after the base delay. Logic is already final; only the visuals are staged.
 */
export function cascadeSchedule(transition: CascadeTransition, next: ResourceSimulationResult, timing: CascadeTiming = DEFAULT_CASCADE_TIMING): ScheduledRestoration[] {
  const waveOf = new Map<string, number>();
  transition.activationStages.forEach((wave, index) => {
    for (const id of wave) waveOf.set(id, index);
  });
  const schedule: ScheduledRestoration[] = [];
  for (const change of transition.stateChanges) {
    const report = next.islands.find((r) => r.islandId === change.islandId);
    if (!report) continue;
    const wave = waveOf.get(change.islandId);
    schedule.push({ islandId: change.islandId, state: change.to, delay: timing.base + (wave ?? 0) * timing.step });
  }
  return schedule.sort((a, b) => a.delay - b.delay || (a.islandId < b.islandId ? -1 : 1));
}

/** Seconds until the last scheduled visual change has started. */
export function cascadeDuration(schedule: readonly ScheduledRestoration[]): number {
  return schedule.reduce((max, entry) => Math.max(max, entry.delay), 0);
}
