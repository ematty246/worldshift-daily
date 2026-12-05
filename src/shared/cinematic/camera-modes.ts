/**
 * Phase 7E: one state machine decides who drives the camera. The orbit rig
 * (puzzle overview and island inspection) and the camera director
 * (restoration cinematic, guided tour, free exploration) never move the
 * camera at the same time: a mode either belongs to the orbit rig or to the
 * director, and only listed transitions are allowed.
 */

export const CAMERA_MODES = ['overview', 'inspect', 'cinematic', 'tour', 'explore'] as const;
export type CameraMode = (typeof CAMERA_MODES)[number];

/** The orbit rig owns the puzzle views; the director owns the presentation modes. */
export type CameraOwner = 'orbit' | 'director';

export function ownerOf(mode: CameraMode): CameraOwner {
  return mode === 'overview' || mode === 'inspect' ? 'orbit' : 'director';
}

/** Puzzle actions (move, turn, undo, reset, selection) are only accepted while the orbit rig owns the camera. */
export function puzzleInputAllowed(mode: CameraMode): boolean {
  return ownerOf(mode) === 'orbit';
}

const TRANSITIONS: Readonly<Record<CameraMode, readonly CameraMode[]>> = {
  overview: ['inspect', 'cinematic', 'tour', 'explore'],
  inspect: ['overview', 'cinematic', 'tour', 'explore'],
  // A cinematic ends (or is skipped) into the overview; nothing else may take the camera from it.
  cinematic: ['overview'],
  tour: ['overview', 'inspect', 'tour', 'explore'],
  explore: ['overview', 'inspect', 'tour', 'explore'],
};

export function canTransition(from: CameraMode, to: CameraMode): boolean {
  return TRANSITIONS[from].includes(to);
}

export type CameraModeChange = { readonly from: CameraMode; readonly to: CameraMode; readonly islandId: string | null; readonly reason: string };

/** Tracks the active camera mode and the island it concerns. Pure (no three.js). */
export class CameraModeMachine {
  private current: CameraMode = 'overview';
  private island: string | null = null;
  private readonly listeners = new Set<(change: CameraModeChange) => void>();

  get mode(): CameraMode {
    return this.current;
  }

  get islandId(): string | null {
    return this.island;
  }

  get owner(): CameraOwner {
    return ownerOf(this.current);
  }

  get puzzleInputAllowed(): boolean {
    return puzzleInputAllowed(this.current);
  }

  /** Moves to `to` when the transition is allowed. Returns false (and changes nothing) otherwise. */
  request(to: CameraMode, islandId: string | null = null, reason = 'request'): boolean {
    if (!canTransition(this.current, to)) return false;
    this.set(to, islandId, reason);
    return true;
  }

  /** Always succeeds: used when an interruption (reset, mode switch, disposal) must return to a valid view. */
  forceOverview(reason = 'interrupted'): void {
    if (this.current === 'overview' && this.island === null) return;
    this.set('overview', null, reason);
  }

  subscribe(listener: (change: CameraModeChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private set(to: CameraMode, islandId: string | null, reason: string): void {
    const change: CameraModeChange = { from: this.current, to, islandId, reason };
    this.current = to;
    this.island = to === 'overview' ? null : islandId;
    for (const listener of this.listeners) listener(change);
  }
}
