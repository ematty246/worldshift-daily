import { BOARD_MIN_Y, CAMERA_LIMITS } from './camera-framing.ts';
import { SeededRandom } from './seeded-random.ts';

/**
 * Deterministic placement of decorative clouds and distant rock formations,
 * with an explicit rule guaranteeing they never sit between the camera and the
 * playable board anywhere in the supported orbit range.
 *
 * Why the rule holds: the camera is always above the board's lowest point, so
 * every line of sight from the camera to a piece of board geometry stays above
 * BOARD_MIN_Y. Anything whose top is lower can only ever be *behind* the board.
 * Anything further out horizontally than the camera can ever be is also behind
 * (or beside) the board. Clouds orbit the world centre at a fixed radius, so the
 * rule holds at every moment of the animation, not just at time zero.
 */

/** Half extents of the normalised cloud mesh at scale 1 (the client normalises its geometry to these). */
export const CLOUD_HALF_EXTENTS = { x: 1.9, y: 0.7, z: 1.0 } as const;
/** Vertical bob amplitude applied while drifting. */
export const CLOUD_BOB = 0.3;
/** Top of anything below the board must stay under this height. It also clears the intro reveal, where islands rise from below. */
export const BELOW_BOARD_CEILING = BOARD_MIN_Y - 4.6;
/** Extra breathing room beyond the furthest possible camera position. */
const RADIUS_MARGIN = 4;

/** Largest horizontal distance the camera (or its intro path) can reach from the world centre. */
export function maxCameraHorizontalReach(): number {
  return CAMERA_LIMITS.maxDistance * Math.cos(CAMERA_LIMITS.pitchMin * 0.5) + CAMERA_LIMITS.panRadius;
}

/** Horizontal radius beyond which decorative objects at any height are safe. */
export function safeOuterRadius(): number {
  return maxCameraHorizontalReach() + RADIUS_MARGIN;
}

export type CloudLayer = 'sea' | 'horizon' | 'high';

export type CloudPlacement = {
  readonly layer: CloudLayer;
  /** Fixed orbit radius around the world centre. */
  readonly radius: number;
  readonly angle: number;
  readonly y: number;
  readonly scale: number;
  readonly stretchY: number;
  readonly stretchZ: number;
  readonly yaw: number;
  /** Radians per second around the world centre. */
  readonly angularSpeed: number;
  readonly phase: number;
};

export function cloudTop(cloud: CloudPlacement): number {
  return cloud.y + CLOUD_HALF_EXTENTS.y * cloud.scale * cloud.stretchY + CLOUD_BOB;
}

/** Conservative horizontal footprint radius of a cloud. */
export function cloudFootprint(cloud: CloudPlacement): number {
  return Math.hypot(CLOUD_HALF_EXTENTS.x, CLOUD_HALF_EXTENTS.z * cloud.stretchZ) * cloud.scale;
}

export function isCloudSafe(cloud: CloudPlacement): boolean {
  if (cloudTop(cloud) < BELOW_BOARD_CEILING) return true;
  return cloud.radius - cloudFootprint(cloud) > safeOuterRadius();
}

type LayerSpec = {
  readonly layer: CloudLayer;
  readonly count: number;
  readonly yMin: number;
  readonly yMax: number;
  readonly rMin: number;
  readonly rMax: number;
  readonly sMin: number;
  readonly sMax: number;
};

function layerSpecs(density: number): LayerSpec[] {
  const outer = safeOuterRadius();
  return [
    // A soft sea of small clouds well beneath the islands, kept outside the board's footprint
    // so the gaps between islands and the empty cells stay clean and readable.
    { layer: 'sea', count: Math.round(20 * density), yMin: -24, yMax: -19, rMin: 20, rMax: 70, sMin: 1.3, sMax: 2.4 },
    // Horizon banks: only visible at low orbit angles, always behind the board.
    { layer: 'horizon', count: Math.round(10 * density), yMin: -6, yMax: 5, rMin: outer + 16, rMax: outer + 60, sMin: 3, sMax: 5.5 },
    // High, slow cirrus-like clouds far out.
    { layer: 'high', count: Math.round(7 * density), yMin: 16, yMax: 30, rMin: outer + 20, rMax: outer + 75, sMin: 3.5, sMax: 6 },
  ];
}

/** Deterministic cloud layout. Every returned placement satisfies `isCloudSafe`. */
export function generateCloudPlacements(seed: string, density: number): CloudPlacement[] {
  const rng = new SeededRandom(`${seed}:clouds`);
  const clouds: CloudPlacement[] = [];
  for (const spec of layerSpecs(Math.max(0, density))) {
    for (let i = 0; i < spec.count; i += 1) {
      const scale = rng.range(spec.sMin, spec.sMax);
      const stretchZ = rng.range(0.8, 1.15);
      const footprint = Math.hypot(CLOUD_HALF_EXTENTS.x, CLOUD_HALF_EXTENTS.z * stretchZ) * scale;
      // Outer layers keep their whole footprint beyond the safe radius.
      const rMin = spec.layer === 'sea' ? spec.rMin : spec.rMin + footprint;
      const cloud: CloudPlacement = {
        layer: spec.layer,
        radius: rng.range(rMin, Math.max(rMin, spec.rMax)),
        angle: rng.range(0, Math.PI * 2),
        y: rng.range(spec.yMin, spec.yMax),
        scale,
        stretchY: rng.range(0.7, 1),
        stretchZ,
        yaw: rng.range(-0.4, 0.4),
        angularSpeed: (rng.next() < 0.5 ? -1 : 1) * rng.range(0.004, 0.011) * (spec.layer === 'high' ? 0.5 : 1),
        phase: rng.range(0, Math.PI * 2),
      };
      if (isCloudSafe(cloud)) clouds.push(cloud);
    }
  }
  return clouds;
}

export type RockPlacement = {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly scale: number;
  readonly stretchY: number;
  readonly yaw: number;
  readonly bob: number;
  readonly phase: number;
};

/** Height of a rock's top surface above its origin, per unit scale (floating terrain tops sit at ~0). */
export const ROCK_TOP_PER_SCALE = 0.25;
/** Horizontal half-width of a rock per unit scale. */
export const ROCK_RADIUS_PER_SCALE = 2.6;

export function isRockSafe(rock: RockPlacement): boolean {
  const top = rock.y + ROCK_TOP_PER_SCALE * rock.scale * rock.stretchY + rock.bob;
  if (top < BELOW_BOARD_CEILING) return true;
  return Math.hypot(rock.x, rock.z) - ROCK_RADIUS_PER_SCALE * rock.scale > safeOuterRadius();
}

/**
 * Distant silhouettes: a sparse ring of large, hazy formations on the horizon.
 * Nothing floats near the play area, and nothing below the board can be
 * mistaken for a playable island.
 */
export function generateRockPlacements(seed: string): RockPlacement[] {
  const rng = new SeededRandom(`${seed}:rocks`);
  const rocks: RockPlacement[] = [];
  const outer = safeOuterRadius();
  const horizon = 6;
  for (let i = 0; i < horizon; i += 1) {
    const theta = (i / horizon) * Math.PI * 2 + rng.jitter(0.4);
    const scale = rng.range(2.6, 4.2);
    const r = outer + ROCK_RADIUS_PER_SCALE * scale + rng.range(18, 60);
    rocks.push({
      x: Math.cos(theta) * r,
      // Tops sit near the horizon line: silhouettes when the camera is lowered, out of view from above.
      y: rng.range(-6, 4),
      z: Math.sin(theta) * r,
      scale,
      stretchY: rng.range(1, 1.5),
      yaw: rng.range(0, Math.PI * 2),
      bob: 0.6,
      phase: rng.range(0, Math.PI * 2),
    });
  }
  return rocks.filter(isRockSafe);
}

/** Position of a drifting cloud at a given time (constant radius, so safety is time-independent). */
export function cloudPositionAt(cloud: CloudPlacement, time: number): { x: number; y: number; z: number } {
  const angle = cloud.angle + cloud.angularSpeed * time;
  return {
    x: Math.cos(angle) * cloud.radius,
    y: cloud.y + Math.sin(time * 0.1 + cloud.phase) * CLOUD_BOB,
    z: Math.sin(angle) * cloud.radius,
  };
}
