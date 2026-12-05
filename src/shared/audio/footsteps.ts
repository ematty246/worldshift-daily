import type { IslandBlueprint, RoadKind, RoadSpec } from '../island-design/blueprint-types.ts';

/**
 * Phase 7F: footsteps from actual accepted exploration movement. The walker
 * reports how far collision let the camera move this frame; steps are
 * counted along that distance, so walking into a wall, standing still or
 * being carried by a camera blend never makes a sound.
 */

export type FootSurface = 'grass' | 'stone' | 'dirt' | 'gravel' | 'wood';

export type FootstepStep = { readonly surface: FootSurface; readonly wet: boolean; readonly running: boolean };

/** World of the walker (island-local units: a person is about 0.19 tall). */
export const WALK_STRIDE = 0.15;
export const RUN_STRIDE = 0.21;
/** Below this speed (units per second) movement is a shuffle or a collision slide: no steps. */
export const MIN_STEP_SPEED = 0.06;
/** Above this speed the walker is running (between WALK_SPEED 0.32 and SPRINT_SPEED 0.62). */
export const RUN_SPEED = 0.47;

const ROAD_SURFACES: Readonly<Record<RoadKind, FootSurface>> = {
  road: 'stone',
  plaza: 'stone',
  footpath: 'stone',
  service: 'gravel',
  trail: 'dirt',
  dirt: 'dirt',
  bridge: 'wood',
};

function distanceToRoad(road: RoadSpec, x: number, z: number): number {
  const pts = road.points;
  let best = Infinity;
  const count = road.closed ? pts.length : pts.length - 1;
  for (let i = 0; i < count; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len2 = dx * dx + dz * dz;
    const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - a.x) * dx + (z - a.z) * dz) / len2)) : 0;
    best = Math.min(best, Math.hypot(x - (a.x + dx * t), z - (a.z + dz * t)));
  }
  if (pts.length === 1 && pts[0]) best = Math.hypot(x - pts[0].x, z - pts[0].z);
  return best;
}

/** The surface under a point, from the blueprint's road metadata (grass elsewhere). Bridges win over the road beneath. */
export function surfaceAt(blueprint: Pick<IslandBlueprint, 'roads'>, x: number, z: number): FootSurface {
  let surface: FootSurface = 'grass';
  let bestRank = -1;
  for (const road of blueprint.roads) {
    if (distanceToRoad(road, x, z) > road.width / 2 + 0.02) continue;
    const candidate = ROAD_SURFACES[road.kind];
    const rank = candidate === 'wood' ? 3 : candidate === 'stone' ? 2 : 1;
    if (rank > bestRank) {
      bestRank = rank;
      surface = candidate;
    }
  }
  return surface;
}

/** Counts strides along the distance the walker really moved. */
export class FootstepTracker {
  private travelled = 0;
  private lastFoot = 0;

  /**
   * `moved` is the accepted displacement this frame (after collision). Returns
   * a step when a full stride has been covered; `active` false (paused, frozen
   * entry, any camera blend) resets the stride so nothing fires on resume.
   */
  update(dt: number, moved: number, active: boolean): { readonly running: boolean } | null {
    if (!active) {
      this.travelled = 0;
      return null;
    }
    if (!(dt > 0) || !(moved > 0)) return null;
    const speed = moved / dt;
    if (speed < MIN_STEP_SPEED) return null;
    const running = speed > RUN_SPEED;
    this.travelled += moved;
    if (this.travelled < this.stride(running)) return null;
    this.travelled = 0;
    this.lastFoot = 1 - this.lastFoot;
    return { running };
  }

  /** 0 = left, 1 = right (for a slight stereo offset and alternating variation). */
  get foot(): number {
    return this.lastFoot;
  }

  reset(): void {
    this.travelled = 0;
  }

  private stride(running: boolean): number {
    return running ? RUN_STRIDE : WALK_STRIDE;
  }
}

/** Steps on soaked ground sound wet once the surfaces are visibly wet. */
export function isWetGround(wetness: number): boolean {
  return wetness > 0.4;
}

/** A deterministic, non-repeating pick from a small variation pool (never the same sample twice in a row). */
export function pickVariation(count: number, previous: number, random: number): number {
  if (count <= 1) return 0;
  const next = Math.floor(Math.min(0.999999, Math.max(0, random)) * (count - 1));
  return next >= previous ? next + 1 : next;
}
