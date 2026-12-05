import type { PuzzleAction } from '../puzzle-engine.ts';
import type { ConnectionReport, IslandStateChange, ResourceFlow } from '../resource-engine.ts';
import type { ResourceType } from '../resource-types.ts';
import type { IslandArchetype, RestorationState } from '../world-types.ts';
import type { CameraMode } from './camera-modes.ts';

/**
 * Phase 7E: when the restoration cinematic plays and what it shows. The
 * resource simulation stays the only authority: this module just reads its
 * cached results (the cascade transition and the connection reports) and
 * turns them into a cosmetic timeline. Nothing here changes puzzle state.
 */

/** Where a committed puzzle change came from. `replace` covers loading, resuming, mode switches and the tutorial board. */
export type PuzzleCommitSource = 'action' | 'replace';

export type VictoryTriggerInput = {
  readonly source: PuzzleCommitSource;
  readonly action: PuzzleAction['type'] | null;
  /** From the cascade transition: the board went from incomplete to fully restored. */
  readonly victoryAchieved: boolean;
  readonly tutorialActive: boolean;
  readonly cameraMode: CameraMode;
};

/** A player's own move or turn completed the restoration, outside the tutorial, tours and exploration. */
export function isVictoryTrigger(input: VictoryTriggerInput): boolean {
  if (input.source !== 'action' || !input.victoryAchieved || input.tutorialActive) return false;
  if (input.action !== 'MOVE_ISLAND' && input.action !== 'ROTATE_ISLAND') return false;
  return input.cameraMode === 'overview' || input.cameraMode === 'inspect';
}

/**
 * Plays the cinematic at most once per completion. It is armed while the
 * board is incomplete; the first legitimate completion fires and disarms it.
 * A board that arrives already restored (loading, resuming saved progress)
 * disarms it silently. Undo, reset or Play Again re-arm it.
 */
export class VictoryGate {
  private armed: boolean;

  constructor(initiallyRestored: boolean) {
    this.armed = !initiallyRestored;
  }

  get isArmed(): boolean {
    return this.armed;
  }

  observe(input: VictoryTriggerInput & { readonly restored: boolean }): boolean {
    if (!input.restored) {
      this.armed = true;
      return false;
    }
    if (!this.armed) return false;
    this.armed = false;
    return isVictoryTrigger(input);
  }
}

/** Beats of the 8-second choreography (seconds). */
export const VICTORY_TIMELINE = {
  highlightEnd: 1,
  cascadeEnd: 3,
  celebrateEnd: 5,
  revealEnd: 7,
  total: 8,
} as const;

/** One energy pulse along a real, delivering bridge, from the producer to the consumer. */
export type VictoryPulse = {
  readonly connectionId: string;
  readonly resource: ResourceType;
  readonly from: string;
  readonly to: string;
  /** Seconds after the cinematic starts. */
  readonly delay: number;
  /** True for the bridge(s) the final move created. */
  readonly final: boolean;
};

export type VictoryIslandBeat = {
  readonly islandId: string;
  readonly archetype: IslandArchetype;
  /** Null when the island did not change in this event (replays). */
  readonly from: RestorationState | null;
  readonly to: RestorationState;
  readonly delay: number;
};

export type VictoryPlan = {
  readonly replay: boolean;
  readonly pulses: readonly VictoryPulse[];
  readonly islands: readonly VictoryIslandBeat[];
  /** Islands whose people celebrate (working islands only). */
  readonly celebrate: readonly string[];
  /** Island ids in the order the camera visits them. */
  readonly order: readonly string[];
  readonly finalConnections: readonly string[];
  readonly duration: number;
};

export type VictoryPlanInput = {
  readonly connections: readonly ConnectionReport[];
  readonly flowsStarted: readonly ResourceFlow[];
  readonly stateChanges: readonly IslandStateChange[];
  readonly islands: readonly { readonly id: string; readonly archetype: IslandArchetype; readonly state: RestorationState; readonly stage: number | null }[];
  /** Connection ids that became geometrically matched in this commit (the final move's bridges). */
  readonly newlyMatched: readonly string[];
  /** True for Replay Celebration: every working bridge and island, nothing "changed". */
  readonly replay: boolean;
};

const FIRST_PULSE = 0.15;
const CASCADE_START = VICTORY_TIMELINE.highlightEnd;
const CASCADE_SPAN = VICTORY_TIMELINE.cascadeEnd - VICTORY_TIMELINE.highlightEnd - 0.4;

/** Spreads ordered ranks across the cascade window (1 s → 2.6 s), at most 0.5 s apart. */
function rankDelay(rank: number, ranks: number): number {
  if (ranks <= 1) return CASCADE_START;
  const step = Math.min(0.5, CASCADE_SPAN / (ranks - 1));
  return CASCADE_START + rank * step;
}

function working(state: RestorationState): boolean {
  return state === 'operational' || state === 'flourishing';
}

/** Builds the cinematic beats from the simulation's own reports. Invalid or idle bridges are never animated. */
export function planVictory(input: VictoryPlanInput): VictoryPlan {
  const stageOf = new Map(input.islands.map((island) => [island.id, island.stage]));
  const delivering = input.connections.filter((c): c is ConnectionReport & { from: string; to: string } => c.state === 'delivering' && c.from !== null && c.to !== null);
  const started = new Set(input.flowsStarted.map((flow) => flow.connectionId));
  const finals = new Set(input.replay ? [] : input.newlyMatched.filter((id) => delivering.some((c) => c.connectionId === id)));
  const chosen = delivering.filter((c) => input.replay || finals.has(c.connectionId) || started.has(c.connectionId));
  // Producers that activated earlier pulse earlier, so the energy visibly travels through the dependency network.
  const stageKey = (id: string): number => stageOf.get(id) ?? 99;
  const ranks = [...new Set(chosen.filter((c) => !finals.has(c.connectionId)).map((c) => stageKey(c.from)))].sort((a, b) => a - b);
  const pulses: VictoryPulse[] = chosen
    .map((c) => {
      const final = finals.has(c.connectionId);
      const rank = ranks.indexOf(stageKey(c.from));
      return { connectionId: c.connectionId, resource: c.resource, from: c.from, to: c.to, final, delay: final ? FIRST_PULSE : input.replay && rank === 0 ? FIRST_PULSE : rankDelay(Math.max(0, rank), ranks.length) };
    })
    .sort((a, b) => a.delay - b.delay || (a.connectionId < b.connectionId ? -1 : 1));

  const archetypeOf = new Map(input.islands.map((island) => [island.id, island.archetype]));
  const beatsSource: { islandId: string; from: RestorationState | null; to: RestorationState }[] = input.replay
    ? input.islands.filter((island) => working(island.state)).map((island) => ({ islandId: island.id, from: null, to: island.state }))
    : input.stateChanges.map((change) => ({ islandId: change.islandId, from: change.from, to: change.to }));
  const beatRanks = [...new Set(beatsSource.map((beat) => stageKey(beat.islandId)))].sort((a, b) => a - b);
  const islands: VictoryIslandBeat[] = beatsSource
    .map((beat) => ({ ...beat, archetype: archetypeOf.get(beat.islandId) ?? 'residential', delay: rankDelay(beatRanks.indexOf(stageKey(beat.islandId)), beatRanks.length) + 0.2 }))
    .sort((a, b) => a.delay - b.delay || (a.islandId < b.islandId ? -1 : 1));

  const celebrate = input.islands.filter((island) => working(island.state)).map((island) => island.id);
  const order = [...new Set([...pulses.filter((p) => p.final).flatMap((p) => [p.from, p.to]), ...islands.map((beat) => beat.islandId), ...celebrate])];
  return { replay: input.replay, pulses, islands, celebrate, order, finalConnections: [...finals], duration: VICTORY_TIMELINE.total };
}

/** Which beat of the choreography a time falls in (for the HUD and the 7F audio hooks). */
export type VictoryBeat = 'highlight' | 'cascade' | 'celebrate' | 'reveal' | 'settle' | 'done';

export function victoryBeatAt(time: number): VictoryBeat {
  if (time < VICTORY_TIMELINE.highlightEnd) return 'highlight';
  if (time < VICTORY_TIMELINE.cascadeEnd) return 'cascade';
  if (time < VICTORY_TIMELINE.celebrateEnd) return 'celebrate';
  if (time < VICTORY_TIMELINE.revealEnd) return 'reveal';
  if (time < VICTORY_TIMELINE.total) return 'settle';
  return 'done';
}
