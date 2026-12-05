import { applyAction, detectGeometricConnections, type ActionResult, type PuzzleAction, type PuzzleState } from '../../shared/puzzle-engine';
import type { PuzzleCommitSource } from '../../shared/cinematic/victory';
import { diffSimulations, evaluateBoard, type BoardEvaluation, type CascadeTransition } from '../../shared/resource-engine';
import { DEFAULT_RESOURCE_CONFIGURATION, type ResourceConfiguration } from '../../shared/resource-model';
import { cascadeDuration, cascadeSchedule, portStatusesFromSimulation, type ScheduledRestoration } from '../../shared/restoration-presentation';
import type { PortStatus } from '../../shared/resource-types';
import type { IslandState, PortSpec, RestorationState, WorldState } from '../../shared/world-types';
import { applyPuzzleToWorld } from '../../shared/world-sync';

/** Seconds the visual cascade waits for an island glide (move) or turn (rotation) to finish. */
const GLIDE_DELAY = 0.6;
const TURN_DELAY = 0.4;
const WAVE_STEP = 0.55;

export type WorldEvent =
  | {
      readonly type: 'restoration';
      readonly islandId: string;
      readonly state: RestorationState;
      readonly immediate: boolean;
      /** Seconds to wait before the visual change starts (cascade waves). */
      readonly delay?: number;
    }
  | { readonly type: 'port'; readonly islandId: string; readonly portId: string; readonly status: PortStatus }
  /** Islands whose cell or orientation changed; fired before `puzzle` so views can start animating. */
  | { readonly type: 'layout'; readonly moved: readonly string[]; readonly rotated: readonly string[] }
  | {
      readonly type: 'puzzle';
      readonly state: PuzzleState;
      readonly evaluation: BoardEvaluation;
      readonly transition: CascadeTransition;
      /** Seconds until the last cascade wave has started visually. */
      readonly cascadeSeconds: number;
      /** When each island visibly changes state, and the delay before the first change. */
      readonly schedule: readonly ScheduledRestoration[];
      readonly baseDelay: number;
      /** Phase 7E: a player action, or a whole-state swap (load, restore, tutorial, mode change). */
      readonly source: PuzzleCommitSource;
      /** The action that produced this state (null for swaps). */
      readonly action: PuzzleAction['type'] | null;
      /** Bridges that exist now but did not before this commit (the "final connection" of a win). */
      readonly newlyMatched: readonly string[];
    };

/**
 * The single source of truth for logical state on the client.
 *
 * The puzzle state is authoritative. The resource simulation is evaluated once
 * per committed change (never per frame) and cached here, and `world` is the
 * render-facing projection of both: cells, orientations, port status and
 * restoration state. Selection, hover, camera and animation progress live
 * elsewhere on purpose.
 */
export class WorldStore {
  private readonly listeners = new Set<(event: WorldEvent) => void>();
  private current: PuzzleState;
  private currentEvaluation: BoardEvaluation;
  private lastTransition: CascadeTransition | null = null;

  constructor(
    readonly world: WorldState,
    puzzle: PuzzleState,
    readonly resources: ResourceConfiguration = DEFAULT_RESOURCE_CONFIGURATION,
  ) {
    this.current = puzzle;
    this.currentEvaluation = evaluateBoard(puzzle, resources);
    // Initial projection is silent: no views exist yet and they read the result when built.
    applyPuzzleToWorld(world, puzzle, portStatusesFromSimulation(puzzle, this.currentEvaluation.simulation), this.currentEvaluation.simulation);
  }

  get puzzle(): PuzzleState {
    return this.current;
  }

  /** What the most recent commit changed (null before the first change). */
  get transition(): CascadeTransition | null {
    return this.lastTransition;
  }

  /** Simulation and outcome for the current puzzle state. */
  get evaluation(): BoardEvaluation {
    return this.currentEvaluation;
  }

  get islands(): readonly IslandState[] {
    return this.world.islands;
  }

  getIsland(id: string): IslandState | undefined {
    return this.world.islands.find((island) => island.id === id);
  }

  findPort(portId: string): { island: IslandState; port: PortSpec } | undefined {
    for (const island of this.world.islands) {
      const port = island.ports.find((candidate) => candidate.id === portId);
      if (port) return { island, port };
    }
    return undefined;
  }

  subscribe(listener: (event: WorldEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Runs one action through the engine. Rejections change nothing. */
  dispatch(action: PuzzleAction): ActionResult {
    const result = applyAction(this.current, action);
    if (result.ok) this.commit(result.state, 'action', action.type);
    return result;
  }

  /** Swaps in a whole puzzle state (used by the tutorial's practice board and to restore afterwards). */
  replacePuzzle(state: PuzzleState): void {
    this.commit(state, 'replace', null);
  }

  private commit(next: PuzzleState, source: PuzzleCommitSource, action: PuzzleAction['type'] | null): void {
    const before = new Set(detectGeometricConnections(this.current).filter((c) => c.kind === 'matched').map((c) => c.id));
    const previous = this.currentEvaluation;
    const evaluation = evaluateBoard(next, this.resources);
    const transition = diffSimulations(previous.simulation, evaluation.simulation);
    this.current = next;
    this.currentEvaluation = evaluation;
    this.lastTransition = transition;
    const sync = applyPuzzleToWorld(this.world, next, portStatusesFromSimulation(next, evaluation.simulation), evaluation.simulation);
    if (sync.moved.length > 0 || sync.rotated.length > 0) this.emit({ type: 'layout', moved: sync.moved, rotated: sync.rotated });
    for (const change of sync.ports) this.emit({ type: 'port', islandId: change.islandId, portId: change.portId, status: change.status });

    // Visual restoration follows the activation waves, after any glide or turn has finished.
    const base = sync.moved.length > 0 ? GLIDE_DELAY : sync.rotated.length > 0 ? TURN_DELAY : 0;
    const schedule = cascadeSchedule(transition, evaluation.simulation, { base, step: WAVE_STEP });
    for (const entry of schedule) this.emit({ type: 'restoration', islandId: entry.islandId, state: entry.state, immediate: false, delay: entry.delay });
    const newlyMatched = detectGeometricConnections(next).filter((c) => c.kind === 'matched' && !before.has(c.id)).map((c) => c.id);
    this.emit({ type: 'puzzle', state: next, evaluation, transition, cascadeSeconds: schedule.length > 0 ? cascadeDuration(schedule) : base, schedule, baseDelay: base, source, action, newlyMatched });
  }

  /** Developer preview only: overrides the simulated state until the next puzzle change. */
  setRestoration(islandId: string, state: RestorationState, immediate = false): void {
    const island = this.getIsland(islandId);
    if (!island || island.restoration === state) return;
    island.restoration = state;
    this.emit({ type: 'restoration', islandId, state, immediate });
  }

  /** Developer preview only: overrides the simulated status until the next puzzle change. */
  setPortStatus(portId: string, status: PortStatus): void {
    const found = this.findPort(portId);
    if (!found || found.port.status === status) return;
    found.port.status = status;
    this.emit({ type: 'port', islandId: found.island.id, portId, status });
  }

  private emit(event: WorldEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}
