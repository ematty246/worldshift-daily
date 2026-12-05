import type { PuzzleAction } from '../puzzle-engine.ts';
import type { ResourceType } from '../resource-types.ts';

/**
 * Phase 7F: which short sounds accepted gameplay events make. Cues come only
 * from accepted actions and committed puzzle changes, never from rendering,
 * and whole-state swaps (loading a save, a mode switch, the daily rollover)
 * make no sound, so restored progress never replays its effects.
 */

export const GAMEPLAY_CUES = [
  'select',
  'move',
  'rotate-cw',
  'rotate-ccw',
  'place',
  'connect',
  'disconnect',
  'invalid',
  'undo',
  'reset',
  'progress',
  'achievement',
  'medal',
  'milestone',
  'victory',
  'exhausted',
] as const;
export type GameplayCueId = (typeof GAMEPLAY_CUES)[number];

export type GameplayCue = {
  readonly id: GameplayCueId;
  /** The resource of a connection cue (each resource has its own voice). */
  readonly resource: ResourceType | null;
  /** Seconds after now, aligned with the visual it accompanies. */
  readonly delay: number;
  /** 0‒1 loudness within the cue's own level. */
  readonly strength: number;
};

const cue = (id: GameplayCueId, delay = 0, strength = 1, resource: ResourceType | null = null): GameplayCue => ({ id, resource, delay, strength });

/** Immediate feedback for an action the puzzle accepted. */
export function cuesForAction(action: PuzzleAction): GameplayCue[] {
  switch (action.type) {
    case 'MOVE_ISLAND':
      return [cue('move')];
    case 'ROTATE_ISLAND':
      return [cue(action.direction === 'clockwise' ? 'rotate-cw' : 'rotate-ccw')];
    case 'UNDO':
      return [cue('undo')];
    case 'RESET':
      return [cue('reset')];
  }
}

/** A committed puzzle change, as the world store reports it. */
export type CommitInput = {
  readonly source: 'action' | 'replace';
  readonly action: PuzzleAction['type'] | null;
  /** Resources of bridges this commit created. */
  readonly newlyMatched: readonly ResourceType[];
  /** Islands that stopped working, and flows that stopped. */
  readonly deactivated: number;
  readonly flowsStopped: number;
  readonly percentDelta: number;
  readonly victory: boolean;
  readonly movesExhausted: boolean;
  /** Seconds until the moved island settles (the store's base delay). */
  readonly settleDelay: number;
};

/** At most this many connection cues per commit (one per resource). */
export const MAX_CONNECT_CUES = 3;

export function cuesForCommit(input: CommitInput): GameplayCue[] {
  if (input.source !== 'action') return [];
  // Undo and reset already have their own sound; a rebuilt board needs no fanfare.
  if (input.action !== 'MOVE_ISLAND' && input.action !== 'ROTATE_ISLAND') return [];
  const at = Math.max(0, input.settleDelay);
  const out: GameplayCue[] = [cue('place', at, 0.8)];
  const seen = new Set<ResourceType>();
  for (const resource of input.newlyMatched) {
    if (seen.has(resource) || seen.size >= MAX_CONNECT_CUES) continue;
    seen.add(resource);
    out.push(cue('connect', at + 0.05 + 0.14 * (seen.size - 1), 1, resource));
  }
  // The victory itself is voiced by the cinematic (or the result), not here.
  if (input.victory) return out;
  if (input.deactivated > 0 || input.flowsStopped > 0) out.push(cue('disconnect', at + 0.1, input.deactivated > 0 ? 1 : 0.6));
  else if (input.percentDelta > 0) out.push(cue('progress', at + 0.35 + 0.14 * seen.size, Math.min(1, 0.5 + input.percentDelta / 40)));
  if (input.movesExhausted) out.push(cue('exhausted', at + 0.6));
  return out;
}

/** Minimum seconds between two plays of the same cue (per resource for connections). */
export const CUE_COOLDOWNS: Readonly<Record<GameplayCueId, number>> = {
  select: 0.07,
  move: 0.1,
  'rotate-cw': 0.1,
  'rotate-ccw': 0.1,
  place: 0.12,
  connect: 0.08,
  disconnect: 0.25,
  invalid: 0.45,
  undo: 0.12,
  reset: 0.5,
  progress: 0.3,
  achievement: 0.8,
  medal: 1,
  milestone: 1.5,
  victory: 2,
  exhausted: 1,
};

/**
 * Rate limiting for rapid interaction: per-cue cooldowns plus a cap on how
 * many cues may start within a short window.
 */
export class CueLimiter {
  private readonly last = new Map<string, number>();
  private readonly recent: number[] = [];
  private readonly windowSeconds: number;
  private readonly maxInWindow: number;

  constructor(windowSeconds = 0.5, maxInWindow = 6) {
    this.windowSeconds = windowSeconds;
    this.maxInWindow = maxInWindow;
  }

  allow(id: GameplayCueId, now: number, resource: ResourceType | null = null): boolean {
    const key = resource ? `${id}:${resource}` : id;
    const previous = this.last.get(key);
    if (previous !== undefined && now - previous < CUE_COOLDOWNS[id]) return false;
    while (this.recent.length > 0 && now - (this.recent[0] ?? now) > this.windowSeconds) this.recent.shift();
    if (this.recent.length >= this.maxInWindow) return false;
    this.last.set(key, now);
    this.recent.push(now);
    return true;
  }

  clear(): void {
    this.last.clear();
    this.recent.length = 0;
  }
}
