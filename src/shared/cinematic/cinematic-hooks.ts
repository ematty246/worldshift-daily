import type { FootSurface } from '../audio/footsteps.ts';
import type { ResourceType } from '../resource-types.ts';
import type { IslandArchetype } from '../world-types.ts';
import type { CameraMode } from './camera-modes.ts';
import type { VictoryBeat } from './victory.ts';

/**
 * Typed seams for later phases. Phase 7E/7E.1 emit these events but play no
 * audio and draw no new HUD: 7F (audio), 7G (premium HUD) and 7H (adaptive
 * quality) consume them.
 */

/** Phase 7F: everything a sound designer needs to follow the presentation. */
export type PresentationAudioEvent =
  | { readonly type: 'cinematic-start'; readonly replay: boolean }
  | { readonly type: 'cinematic-beat'; readonly beat: VictoryBeat }
  | { readonly type: 'resource-activation'; readonly connectionId: string; readonly resource: ResourceType; readonly final: boolean }
  | { readonly type: 'island-restored'; readonly islandId: string; readonly archetype: IslandArchetype }
  | { readonly type: 'celebration'; readonly islands: readonly string[] }
  | { readonly type: 'cinematic-end'; readonly skipped: boolean }
  | { readonly type: 'tour-start'; readonly islandId: string; readonly archetype: IslandArchetype }
  | { readonly type: 'tour-end'; readonly islandId: string; readonly completed: boolean }
  | { readonly type: 'landmark'; readonly islandId: string; readonly landmarkId: string; readonly title: string }
  | { readonly type: 'explore-start'; readonly islandId: string; readonly archetype: IslandArchetype }
  | { readonly type: 'explore-end'; readonly islandId: string }
  /** Phase 7G.1.3: the explorer crossed a rope bridge and is now on another island (`islandId`). */
  | { readonly type: 'explore-island'; readonly islandId: string; readonly fromIsland: string; readonly archetype: IslandArchetype }
  /** Phase 7F: one step of accepted exploration movement (never while blocked, stationary or blending). */
  | { readonly type: 'footstep'; readonly islandId: string; readonly surface: FootSurface; readonly wet: boolean; readonly running: boolean }
  /** Haven's tower elevator: the doors move, the car sets off, the car arrives (subtle sounds, see AudioDirector). */
  | { readonly type: 'elevator'; readonly islandId: string; readonly sound: 'doors' | 'start' | 'arrive' }
  | { readonly type: 'mode'; readonly from: CameraMode; readonly to: CameraMode };

/** Phase 7F: proximity to sound sources while exploring (0 far → 1 at the source), from the blueprint audio anchors. */
export type ProximitySnapshot = {
  readonly waterfall: number;
  readonly industrial: number;
  readonly forest: number;
  readonly water: number;
  readonly residential: number;
  readonly turbine: number;
  readonly farm: number;
};

export type PresentationAudioHooks = {
  onEvent(listener: (event: PresentationAudioEvent) => void): () => void;
  /** Live proximity while exploring or touring (null otherwise). */
  proximity(): ProximitySnapshot | null;
};

/** Phase 7G: what a premium tour / exploration HUD needs. */
export type ExplorationHudModel = {
  readonly mode: 'tour' | 'explore';
  readonly islandId: string;
  readonly islandName: string;
  readonly landmarkTitle: string | null;
  readonly landmarkDescription: string | null;
  /** 0‒1 tour progress (null while exploring freely). */
  readonly progress: number | null;
  readonly paused: boolean;
  readonly finished: boolean;
  /** The elevator control, shown while the explorer stands inside the car (null otherwise). */
  readonly elevator: ElevatorPrompt | null;
};

/** The "Go to observation deck" / "Return to ground floor" control: its label, and whether a ride is already running. */
export type ElevatorPrompt = { readonly label: string; readonly busy: boolean };

/** Phase 7H: diagnostics of the presentation systems. */
export type PresentationDiagnostics = {
  readonly mode: CameraMode;
  /** Mean milliseconds per frame spent in the camera director (camera, tour, walker). */
  readonly cameraMs: number;
  /** Mean milliseconds per frame spent in collision (walker sweeps). */
  readonly collisionMs: number;
  /** Celebration particles drawn now / allowed. */
  readonly particles: number;
  readonly particleBudget: number;
  /** Energy pulses travelling now. */
  readonly pulses: number;
};

/** Phase 7H: celebration particle budgets per quality tier. */
export const CELEBRATION_BUDGETS = { low: 40, medium: 110, high: 220 } as const;
