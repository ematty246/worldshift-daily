import { SeededRandom } from '../seeded-random.ts';
import { ISLAND_RADIUS } from '../world-layout.ts';
import type { IslandArchetype } from '../world-types.ts';

/**
 * Pure island terrain description (Phase 7A). The client turns it into meshes;
 * tests, navigation and every anchor use the same functions, so a building,
 * a footpath and a future NPC all agree on where the ground is.
 */

/** Cliff construction style, chosen per archetype from the reference art. */
export type CliffStyle = 'columnar' | 'strata' | 'blocky' | 'shore';

export type TerrainFeature =
  /** Raised flat-topped terrace with a rocky slope of width `edge`. */
  | { readonly kind: 'plateau'; readonly x: number; readonly z: number; readonly radius: number; readonly height: number; readonly edge: number }
  /** Low rounded hill. */
  | { readonly kind: 'mound'; readonly x: number; readonly z: number; readonly radius: number; readonly height: number };

export type TerrainDesign = {
  /** Depth of the rocky underside below the surface. */
  readonly depth: number;
  /** Perimeter irregularity (0 – smooth, 0.14 – rugged). */
  readonly roughness: number;
  /** Superellipse exponent: 2 = round, 4 = squarer. */
  readonly squareness: number;
  readonly cliff: CliffStyle;
  /** Grass tints (healthy) multiplied with the biome material colour. */
  readonly grass: readonly [number, number, number];
  /** Exposed soil and strata bands from top to bottom. */
  readonly strata: readonly number[];
  /** Cliff rock: light, dark. */
  readonly rock: readonly [number, number];
  /** Number of hanging rock spurs beneath the island. */
  readonly spurs: number;
  /** Gentle undulation amplitude of the walkable surface. */
  readonly undulation: number;
  readonly features: readonly TerrainFeature[];
  /** Angles (radians) where the perimeter keeps its exact nominal radius, e.g. a waterfall lip. */
  readonly calmAngles: readonly number[];
};

/** Largest possible sum of perimeter wave amplitudes (see createIslandShape). */
const MAX_WAVE = 1 + 0.7 + 0.35;

function angularDistance(a: number, b: number): number {
  return Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
}

/** 0 at a calm angle, 1 away from all of them. */
function calmMask(theta: number, calmAngles: readonly number[]): number {
  let mask = 1;
  for (const angle of calmAngles) mask = Math.min(mask, smooth(0.12, 0.45, angularDistance(theta, angle)));
  return mask;
}

/** Where the Aquafall overflow leaves the island rim (between the south and west bays). */
export const AQUAFALL_SPILL_ANGLE = Math.PI * 0.7;

/** Port bays sit on the cardinal edges at this distance from the island centre. */
export const PORT_BAY_RADIUS = ISLAND_RADIUS * 0.9;
/** Ground within this distance of a bay centre stays flat and free of scenery. */
export const PORT_BAY_CLEARANCE = 0.62;

export const PORT_BAY_CENTERS: readonly { readonly direction: 'north' | 'east' | 'south' | 'west'; readonly x: number; readonly z: number }[] = [
  { direction: 'north', x: 0, z: -PORT_BAY_RADIUS },
  { direction: 'east', x: PORT_BAY_RADIUS, z: 0 },
  { direction: 'south', x: 0, z: PORT_BAY_RADIUS },
  { direction: 'west', x: -PORT_BAY_RADIUS, z: 0 },
];

function smooth(edge0: number, edge1: number, value: number): number {
  const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function superellipse(theta: number, n: number): number {
  const c = Math.abs(Math.cos(theta));
  const s = Math.abs(Math.sin(theta));
  return 1 / Math.pow(Math.pow(c, n) + Math.pow(s, n), 1 / n);
}

export type IslandShape = {
  /** Exact perimeter radius at angle θ (x = cos θ, z = sin θ). */
  radiusAt(theta: number): number;
  /** True when (x, z) lies inside the walkable top surface with the given margin (0‒1). */
  isInside(x: number, z: number, margin?: number): boolean;
};

/** Perimeter radius before seeded irregularity. */
export function nominalRadius(design: Pick<TerrainDesign, 'squareness'>, theta: number): number {
  return ISLAND_RADIUS * superellipse(theta, design.squareness);
}

/** Smallest perimeter radius any seed can produce at θ – layouts are validated against this. */
export function worstCaseRadius(design: Pick<TerrainDesign, 'roughness' | 'squareness' | 'calmAngles'>, theta: number): number {
  const mask = Math.pow(Math.sin(theta * 2), 2) * calmMask(theta, design.calmAngles);
  return nominalRadius(design, theta) * (1 - MAX_WAVE * design.roughness * 0.5 * mask);
}

/** Deterministic perimeter that is exact at the four cardinal port anchors and at calm angles. */
export function createIslandShape(design: Pick<TerrainDesign, 'roughness' | 'squareness' | 'calmAngles'>, seed: number): IslandShape {
  const rng = new SeededRandom(seed).fork('perimeter');
  const waves = [
    { freq: 3, amp: rng.range(0.5, 1), phase: rng.range(0, Math.PI * 2) },
    { freq: 5, amp: rng.range(0.3, 0.7), phase: rng.range(0, Math.PI * 2) },
    { freq: 9, amp: rng.range(0.15, 0.35), phase: rng.range(0, Math.PI * 2) },
  ];
  const radiusAt = (theta: number): number => {
    let noise = 0;
    for (const wave of waves) noise += Math.sin(theta * wave.freq + wave.phase) * wave.amp;
    // Irregularity fades to zero at cardinal edges so ports always sit on a standard anchor.
    const mask = Math.pow(Math.sin(theta * 2), 2) * calmMask(theta, design.calmAngles);
    return ISLAND_RADIUS * superellipse(theta, design.squareness) * (1 + noise * design.roughness * 0.5 * mask);
  };
  return {
    radiusAt,
    isInside(x, z, margin = 0.9) {
      return Math.hypot(x, z) <= radiusAt(Math.atan2(z, x)) * margin;
    },
  };
}

/** 0 inside a port bay (kept flat), 1 away from it. */
export function portBayMask(x: number, z: number): number {
  let mask = 1;
  for (const bay of PORT_BAY_CENTERS) {
    const d = Math.hypot(x - bay.x, z - bay.z);
    mask = Math.min(mask, smooth(PORT_BAY_CLEARANCE * 0.8, PORT_BAY_CLEARANCE * 1.5, d));
  }
  return mask;
}

/** Deterministic low-frequency ripple, independent of seed so blueprints stay exact. */
function ripple(x: number, z: number): number {
  return Math.sin(x * 1.9 + 0.7) * Math.cos(z * 1.6 - 0.4) * 0.6 + Math.sin((x - z) * 2.7 + 1.3) * 0.4;
}

/** Height of the walkable surface at island-local (x, z). */
export function surfaceHeight(design: Pick<TerrainDesign, 'features' | 'undulation'>, x: number, z: number): number {
  let raised = 0;
  for (const feature of design.features) {
    const d = Math.hypot(x - feature.x, z - feature.z);
    if (feature.kind === 'plateau') {
      raised = Math.max(raised, feature.height * (1 - smooth(feature.radius - feature.edge, feature.radius, d)));
    } else {
      const t = Math.max(0, 1 - d / feature.radius);
      raised = Math.max(raised, feature.height * t * t * (3 - 2 * t));
    }
  }
  const rim = Math.hypot(x, z);
  const fade = 1 - smooth(ISLAND_RADIUS * 0.82, ISLAND_RADIUS * 1.05, rim);
  return (raised + ripple(x, z) * design.undulation * fade) * portBayMask(x, z);
}

/** Approximate slope magnitude (rise over run) — rock shows where it is steep. */
export function surfaceSlope(design: Pick<TerrainDesign, 'features' | 'undulation'>, x: number, z: number): number {
  const e = 0.02;
  const dx = surfaceHeight(design, x + e, z) - surfaceHeight(design, x - e, z);
  const dz = surfaceHeight(design, x, z + e) - surfaceHeight(design, x, z - e);
  return Math.hypot(dx, dz) / (2 * e);
}

/** Terrain personality per archetype, harmonised from the six reference images. */
export const TERRAIN_DESIGNS: Readonly<Record<IslandArchetype, TerrainDesign>> = {
  residential: {
    depth: 3.3,
    roughness: 0.12,
    squareness: 2.5,
    cliff: 'columnar',
    grass: [0x9fc76a, 0x7fae55, 0xb3cf78],
    strata: [0x5c4a3a, 0x7a6a5a],
    rock: [0x8f8c88, 0x5f5d5c],
    spurs: 3,
    undulation: 0.025,
    features: [{ kind: 'plateau', x: -1.02, z: -1.0, radius: 0.82, height: 0.5, edge: 0.32 }],
    calmAngles: [],
  },
  power: {
    depth: 3.5,
    roughness: 0.1,
    squareness: 3.1,
    cliff: 'shore',
    grass: [0x8fbf62, 0x74a654, 0xa7c873],
    strata: [0xc9b892, 0x9c8a6c],
    rock: [0xb8b2a6, 0x7f7a72],
    spurs: 4,
    undulation: 0.015,
    features: [],
    calmAngles: [],
  },
  water: {
    depth: 3.4,
    roughness: 0.12,
    squareness: 2.4,
    cliff: 'columnar',
    grass: [0x95c264, 0x78a957, 0xaed07a],
    strata: [0x5b4c40, 0x6f6458],
    rock: [0x8a8986, 0x5c5b5a],
    spurs: 3,
    undulation: 0.02,
    features: [{ kind: 'plateau', x: -0.78, z: -0.8, radius: 1.02, height: 0.4, edge: 0.2 }],
    calmAngles: [AQUAFALL_SPILL_ANGLE],
  },
  farm: {
    depth: 3.1,
    roughness: 0.08,
    squareness: 3.3,
    cliff: 'strata',
    grass: [0x8cbd57, 0x6fa246, 0xa6cb6a],
    strata: [0x7a4a2c, 0xb06f3f, 0xc98d59, 0x8f5a37],
    rock: [0xa0704a, 0x6e4a33],
    spurs: 2,
    undulation: 0.02,
    features: [],
    calmAngles: [],
  },
  factory: {
    depth: 3.6,
    roughness: 0.06,
    squareness: 3.8,
    cliff: 'blocky',
    grass: [0xa3c25a, 0x8db24b, 0xb7cf6c],
    strata: [0x6b4f38, 0x584334],
    rock: [0x6e5a48, 0x4c3e33],
    spurs: 4,
    undulation: 0.01,
    features: [],
    calmAngles: [],
  },
  forest: {
    depth: 3.7,
    roughness: 0.14,
    squareness: 2.3,
    cliff: 'columnar',
    grass: [0x86b85a, 0x6a9e48, 0xa1c76a],
    strata: [0x4f3d2e, 0x6a5a48],
    rock: [0x8b8d86, 0x5b5e58],
    spurs: 5,
    undulation: 0.03,
    features: [{ kind: 'plateau', x: 0.88, z: -0.92, radius: 0.8, height: 0.3, edge: 0.22 }],
    calmAngles: [],
  },
};
