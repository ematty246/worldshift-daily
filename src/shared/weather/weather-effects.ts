import { BELOW_BOARD_CEILING } from '../atmosphere-layout.ts';
import { SeededRandom } from '../seeded-random.ts';
import type { EffectAnchor, IslandBlueprint, Vec3 } from '../island-design/blueprint-types.ts';
import { surfaceHeight } from '../island-design/island-terrain.ts';
import type { IslandArchetype } from '../world-types.ts';
import { WEATHER_BUDGETS, WEATHER_CAPACITY } from './weather-presets.ts';
import { clamp01, smoothstep } from './weather-types.ts';

/**
 * Island-local environmental effects (Phase 7D): what each island emits and
 * how strongly. Planning is pure and deterministic; the client turns the plan
 * into ONE GPU-animated mesh per island parented to the island, so every
 * effect moves, rotates and bobs with it for free.
 */

/** Effect kinds, in shader order. */
export const EFFECT_KINDS = ['smoke', 'steam', 'mist', 'dust', 'leaves', 'spray', 'sparks', 'fireflies', 'pollen', 'exhaust', 'puddle', 'splash', 'pole', 'flag'] as const;
export type EffectParticleKind = (typeof EFFECT_KINDS)[number];
export const EFFECT_KIND_COUNT = EFFECT_KINDS.length;

export function effectKindIndex(kind: EffectParticleKind): number {
  return EFFECT_KINDS.indexOf(kind);
}

/** 0 = drawn on every tier, 1 = medium and high, 2 = high only. */
export type EffectTier = 0 | 1 | 2;

export type EffectParticle = {
  readonly kind: EffectParticleKind;
  /** Island-local emitter origin. */
  readonly origin: Vec3;
  /** Four 0‒1 random numbers (phase, jitter…). */
  readonly seed: readonly [number, number, number, number];
  /** Horizontal spread around the origin. */
  readonly spread: number;
  /** Vertical travel over a lifetime (negative falls). */
  readonly rise: number;
  readonly size: number;
  /** Lifetimes per second. */
  readonly rate: number;
  readonly color: number;
  readonly tier: EffectTier;
};

export type IslandEffectPlan = {
  /** Sorted by tier, so each quality tier draws a prefix. */
  readonly particles: readonly EffectParticle[];
  /** Number of particles drawn at each tier (low, medium, high). */
  readonly tierCounts: readonly [number, number, number];
  /** Number drawn when the island is far from the camera (the low-tier prefix). */
  readonly farCount: number;
};

export type TreeRef = { readonly x: number; readonly z: number; readonly top: Vec3; readonly radius: number };

type Look = { size: number; rise: number; spread: number; rate: number; color: number };

/** Particles per emitter at low / medium / high (cumulative). */
const PER_ANCHOR: Readonly<Record<string, readonly [number, number, number]>> = {
  smoke: [3, 6, 9],
  exhaust: [4, 7, 10],
  steam: [3, 5, 8],
  mist: [2, 4, 6],
  dust: [3, 6, 10],
  leaves: [2, 4, 7],
  spray: [3, 6, 10],
  sparks: [2, 4, 7],
  fireflies: [0, 0, 5],
  pollen: [0, 0, 5],
};

function lookFor(kind: EffectParticleKind, archetype: IslandArchetype): Look {
  switch (kind) {
    case 'smoke':
      return { size: 0.11, rise: 0.95, spread: 0.05, rate: 0.16, color: 0xe4e2de };
    case 'exhaust':
      return { size: 0.2, rise: 1.5, spread: 0.07, rate: 0.13, color: 0x9a9894 };
    case 'steam':
      return { size: 0.14, rise: 0.7, spread: 0.07, rate: 0.3, color: 0xf6f8fa };
    case 'mist':
      return { size: 0.3, rise: 0.1, spread: archetype === 'water' ? 0.4 : 0.5, rate: 0.045, color: 0xe8eef2 };
    case 'dust':
      return { size: 0.13, rise: 0.18, spread: 0.7, rate: 0.12, color: 0xc9a979 };
    case 'leaves':
      return { size: 0.028, rise: -0.9, spread: 0.35, rate: 0.12, color: archetype === 'farm' ? 0xd8b85a : 0x8fb44e };
    case 'spray':
      return { size: 0.045, rise: 0.22, spread: 0.12, rate: 0.85, color: 0xf2fbff };
    case 'sparks':
      return { size: 0.02, rise: 0.25, spread: 0.08, rate: 0.9, color: 0xffc35a };
    case 'fireflies':
      return { size: 0.028, rise: 0.25, spread: 0.55, rate: 0.05, color: 0xd9ff7a };
    case 'pollen':
      return { size: 0.016, rise: 0.3, spread: 0.6, rate: 0.06, color: 0xfff2b0 };
    default:
      return { size: 0.1, rise: 0, spread: 0, rate: 0.5, color: 0xffffff };
  }
}

type Emitter = { kind: EffectParticleKind; origin: Vec3; counts: readonly [number, number, number] };

function anchorEmitters(blueprint: IslandBlueprint): Emitter[] {
  const out: Emitter[] = [];
  const industrial = blueprint.archetype === 'factory';
  for (const anchor of blueprint.effects) {
    const kind = anchorKind(anchor, industrial);
    if (!kind) continue;
    const counts = anchor.kind === 'waterfall' ? ([0, 2, 4] as const) : (PER_ANCHOR[kind] ?? [2, 4, 6]);
    out.push({ kind, origin: anchor.position, counts });
  }
  return out;
}

function anchorKind(anchor: EffectAnchor, industrial: boolean): EffectParticleKind | null {
  switch (anchor.kind) {
    case 'smoke':
      return industrial ? 'exhaust' : 'smoke';
    case 'steam':
      return 'steam';
    case 'mist':
      return 'mist';
    case 'dust':
      return 'dust';
    case 'leaves':
      return 'leaves';
    case 'splash':
    case 'waterfall':
      return 'spray';
    case 'sparks':
      return 'sparks';
  }
}

/** Extra emitters derived from the island's own trees, water and insect areas. */
function derivedEmitters(blueprint: IslandBlueprint, trees: readonly TreeRef[]): Emitter[] {
  const out: Emitter[] = [];
  const canopies = [...trees].sort((a, b) => b.top.y - a.top.y);
  const leafTrees = canopies.filter((_, i) => i % 3 === 0).slice(0, 3);
  for (const tree of leafTrees) out.push({ kind: 'leaves', origin: { x: tree.x, y: tree.top.y, z: tree.z }, counts: [1, 2, 4] });
  for (const body of blueprint.water.bodies) {
    if (body.inCliff || body.kind === 'fountain' || body.kind === 'canal') continue;
    out.push({ kind: 'mist', origin: { x: body.x, y: body.level + 0.06, z: body.z }, counts: [0, 2, 3] });
  }
  if (blueprint.archetype === 'forest') {
    const spots = [...blueprint.navigation.insectZones.map((z) => z.center), ...leafTrees.map((t) => ({ x: t.x, y: t.top.y * 0.45, z: t.z }))].slice(0, 5);
    for (const spot of spots) out.push({ kind: 'fireflies', origin: { x: spot.x, y: surfaceHeight(blueprint.terrain, spot.x, spot.z) + 0.25, z: spot.z }, counts: PER_ANCHOR.fireflies ?? [0, 0, 5] });
  }
  if (blueprint.archetype === 'forest' || blueprint.archetype === 'farm' || blueprint.archetype === 'residential') {
    for (const zone of blueprint.navigation.insectZones.slice(0, 3)) {
      out.push({ kind: 'pollen', origin: { x: zone.center.x, y: surfaceHeight(blueprint.terrain, zone.center.x, zone.center.z) + 0.15, z: zone.center.z }, counts: PER_ANCHOR.pollen ?? [0, 0, 5] });
    }
  }
  return out;
}

const TIERS: readonly EffectTier[] = [0, 1, 2];

/**
 * Deterministic emitter plan for one island, in island-local space, within
 * the strict per-island particle capacity. Particles are sorted by tier.
 */
export function planIslandParticles(blueprint: IslandBlueprint, trees: readonly TreeRef[], seed: number): IslandEffectPlan {
  const rng = new SeededRandom(seed).fork('weather-effects');
  const emitters = [...anchorEmitters(blueprint), ...derivedEmitters(blueprint, trees)];
  const byTier: EffectParticle[][] = [[], [], []];
  for (const emitter of emitters) {
    const look = lookFor(emitter.kind, blueprint.archetype);
    let made = 0;
    for (const tier of TIERS) {
      const upTo = emitter.counts[tier];
      for (; made < upTo; made += 1) {
        byTier[tier]?.push({
          kind: emitter.kind,
          origin: emitter.origin,
          seed: [rng.next(), rng.next(), rng.next(), rng.next()],
          spread: look.spread,
          rise: look.rise,
          size: look.size * rng.range(0.8, 1.2),
          rate: look.rate * rng.range(0.85, 1.15),
          color: look.color,
          tier,
        });
      }
    }
  }
  // Enforce the capacity per tier (lowest tiers keep priority).
  const caps = [WEATHER_BUDGETS.low.particlesPerIsland, WEATHER_BUDGETS.medium.particlesPerIsland, WEATHER_CAPACITY.particlesPerIsland];
  const particles: EffectParticle[] = [];
  const tierCounts: [number, number, number] = [0, 0, 0];
  TIERS.forEach((tier) => {
    for (const p of byTier[tier] ?? []) {
      if (particles.length >= (caps[tier] ?? 0)) break;
      particles.push(p);
    }
    tierCounts[tier] = particles.length;
  });
  // Far from the camera an island draws only its low-tier prefix (a few of every emitter).
  return { particles, tierCounts, farCount: tierCounts[0] };
}

/** Marks sit just above road ribbons (0.014) and plaza paving (0.02) so they are never buried. */
export const SURFACE_LIFT = 0.026;

export type SurfaceMark = { readonly kind: 'puddle' | 'splash'; readonly x: number; readonly y: number; readonly z: number; readonly size: number; readonly seed: number; readonly tier: EffectTier };

/** Puddles along the island's own roads and splash rings across open ground. */
export function planSurfaceMarks(blueprint: IslandBlueprint, seed: number): SurfaceMark[] {
  const rng = new SeededRandom(seed).fork('weather-surface');
  const marks: SurfaceMark[] = [];
  const roadPoints: Vec3[] = [];
  for (const road of blueprint.roads) {
    if (road.kind === 'bridge' || road.kind === 'trail') continue;
    for (const p of road.points) roadPoints.push({ x: p.x, y: 0, z: p.z });
  }
  const puddleCaps = [WEATHER_BUDGETS.low.puddlesPerIsland, WEATHER_BUDGETS.medium.puddlesPerIsland, WEATHER_CAPACITY.puddlesPerIsland];
  const used: Vec3[] = [];
  // Deterministic shuffle (Fisher–Yates) so puddles spread over every road, not just the first.
  const candidates = [...roadPoints];
  for (let i = candidates.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng.next() * (i + 1));
    const tmp = candidates[i];
    const other = candidates[j];
    if (tmp && other) {
      candidates[i] = other;
      candidates[j] = tmp;
    }
  }
  for (const p of candidates) {
    if (used.length >= (puddleCaps[2] ?? 0)) break;
    if (Math.hypot(p.x, p.z) > 2.05) continue;
    if (used.some((q) => Math.hypot(q.x - p.x, q.z - p.z) < 0.32)) continue;
    if (blueprint.water.bodies.some((b) => Math.hypot(b.x - p.x, b.z - p.z) < b.radius + 0.1)) continue;
    used.push(p);
  }
  used.forEach((p, i) => {
    const tier: EffectTier = i < (puddleCaps[0] ?? 0) ? 0 : i < (puddleCaps[1] ?? 0) ? 1 : 2;
    const x = p.x + rng.jitter(0.05);
    const z = p.z + rng.jitter(0.05);
    marks.push({ kind: 'puddle', x, y: surfaceHeight(blueprint.terrain, x, z) + SURFACE_LIFT, z, size: rng.range(0.1, 0.2), seed: rng.next(), tier });
  });
  const splashCaps = [WEATHER_BUDGETS.low.splashesPerIsland, WEATHER_BUDGETS.medium.splashesPerIsland, WEATHER_CAPACITY.splashesPerIsland];
  for (let i = 0; i < (splashCaps[2] ?? 0); i += 1) {
    const a = rng.range(0, Math.PI * 2);
    const r = Math.sqrt(rng.next()) * 1.95;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    const tier: EffectTier = i < (splashCaps[0] ?? 0) ? 0 : i < (splashCaps[1] ?? 0) ? 1 : 2;
    marks.push({ kind: 'splash', x, y: surfaceHeight(blueprint.terrain, x, z) + SURFACE_LIFT + 0.004, z, size: rng.range(0.05, 0.085), seed: rng.next(), tier });
  }
  return marks;
}

export type FlagSpec = { readonly x: number; readonly y: number; readonly z: number; readonly height: number; readonly color: number };

const FLAG_COLORS: Readonly<Record<IslandArchetype, number>> = {
  residential: 0xd9483b,
  power: 0xf0a52e,
  water: 0x2f9fd0,
  farm: 0x4f9d4a,
  factory: 0xe07a33,
  forest: 0x3d7a4f,
};

/** One flagpole beside the island's landmark (none on the forest island). */
export function planFlags(blueprint: IslandBlueprint): FlagSpec[] {
  if (blueprint.archetype === 'forest') return [];
  const id = blueprint.cinematic.landmarks[0];
  const s = blueprint.structures.find((st) => st.id === id) ?? blueprint.structures.find((st) => st.landmark);
  if (!s) return [];
  // Front-left corner, a little outside the footprint (local +Z is the front).
  const lx = -s.width / 2 - 0.1;
  const lz = s.depth / 2 + 0.1;
  const cos = Math.cos(s.rotation);
  const sin = Math.sin(s.rotation);
  const x = s.x + lx * cos + lz * sin;
  const z = s.z - lx * sin + lz * cos;
  if (Math.hypot(x, z) > 2.1) return [];
  return [{ x, y: surfaceHeight(blueprint.terrain, x, z), z, height: Math.min(0.5, Math.max(0.34, s.height * 0.6)), color: FLAG_COLORS[blueprint.archetype] }];
}

/** Inputs for the per-frame strength of each effect kind on one island. */
export type EffectConditions = {
  readonly archetype: IslandArchetype;
  /** Continuous restoration level, 0 dormant … 3 flourishing. */
  readonly level: number;
  readonly daylight: number;
  readonly night: number;
  readonly rain: number;
  readonly wind: number;
  readonly wetness: number;
  readonly fog: number;
  /** 0‒1 player effect intensity. */
  readonly intensity: number;
  readonly particles: boolean;
  readonly decorative: boolean;
  readonly reducedMotion: boolean;
};

/**
 * Strength (0‒~1.2) of every effect kind on one island. Restoration decides
 * whether a source is alive at all (a dormant factory never smokes as if
 * operational); time of day and weather shape it. Written into `out`.
 */
export function effectStrengths(c: EffectConditions, out: Float32Array): Float32Array {
  const alive = smoothstep(0.8, 2.2, c.level);
  const flow = smoothstep(0, 3, c.level);
  const working = smoothstep(0.6, 2.4, c.level);
  const p = c.particles ? clamp01(c.intensity) : 0;
  const dry = (1 - c.wetness) * (1 - c.wetness);
  const domestic = c.archetype === 'residential' || c.archetype === 'farm' || c.archetype === 'forest';
  out.fill(0);
  // Hearth smoke: more in the cool morning, evening and night.
  out[0] = domestic ? alive * (0.45 + 0.55 * (1 - 0.75 * c.daylight)) * p : 0;
  out[1] = (c.archetype === 'factory' ? working * (1 + 0.25 * c.rain) : c.archetype === 'power' ? alive * 0.8 : 0) * p;
  const mistBase = c.archetype === 'water' ? 0.55 * flow : c.archetype === 'forest' ? 0.2 + 0.3 * alive : 0.12;
  out[2] = clamp01(mistBase + 0.9 * c.fog + 0.25 * c.wetness * (1 - c.rain)) * p;
  out[3] = c.archetype === 'farm' ? dry * smoothstep(0.12, 0.6, c.wind) * Math.sqrt(c.daylight) * (1 - c.rain) * p : 0;
  out[4] = (0.25 + 0.75 * smoothstep(0.2, 0.9, c.wind)) * (0.4 + 0.6 * alive) * p * (c.reducedMotion ? 0.3 : 1);
  out[5] = clamp01((c.archetype === 'residential' ? alive : flow) + 0.2 * c.rain) * p;
  out[6] = c.reducedMotion ? 0 : (c.archetype === 'factory' ? 1 : c.archetype === 'power' ? 0.7 : 0) * smoothstep(1.6, 2.6, c.level) * (1 - 0.5 * c.rain) * p;
  out[7] = c.decorative ? smoothstep(0.4, 0.9, c.night) * alive * (1 - c.rain) * (1 - 0.6 * smoothstep(0.3, 0.8, c.wind)) * p : 0;
  out[8] = c.decorative ? c.daylight * dry * (1 - c.rain) * alive * 0.8 * p : 0;
  out[9] = c.archetype === 'factory' ? working * p : 0;
  out[10] = clamp01(c.wetness) * (0.5 + 0.5 * clamp01(c.intensity));
  out[11] = clamp01(c.rain) * p;
  out[12] = 1;
  out[13] = 1;
  return out;
}

export type MistBank = { readonly x: number; readonly y: number; readonly z: number; readonly radius: number };

/** Deterministic bank layout; every bank (it is flat) stays below the board ceiling. */
export function mistBankPlacements(count: number): MistBank[] {
  const rng = new SeededRandom('worldshift-mist-banks');
  const banks: MistBank[] = [];
  for (let i = 0; i < count; i += 1) {
    const a = rng.range(0, Math.PI * 2);
    const r = rng.range(2, 24);
    banks.push({ x: Math.cos(a) * r, y: rng.range(BELOW_BOARD_CEILING - 7, BELOW_BOARD_CEILING - 1.5), z: Math.sin(a) * r, radius: rng.range(7, 13) });
  }
  return banks;
}
