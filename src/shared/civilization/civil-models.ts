import { hashString } from '../seeded-random.ts';
import type { CivilEntity, EntitySpec, QualityTier, VehicleKind } from './civil-types.ts';

/**
 * Phase 7C.1 – which downloaded model draws which simulated entity, which clip it plays and how
 * detailed it is. Pure data/logic; the renderer lives in `src/client/civilization/models/`.
 * All models are third-party CC0 assets (see docs/phase-7c1-asset-manifest.md).
 */

export type ModelId =
  | 'worker' | 'farmer' | 'woman1' | 'woman2' | 'adventurer1' | 'adventurer2' | 'man1' | 'man2' | 'woman4'
  | 'deer' | 'stag' | 'eagle'
  | 'sedan' | 'suv' | 'van' | 'delivery' | 'truck' | 'tractor' | 'tractor-shovel' | 'taxi';

export type ModelKind = 'human' | 'animal' | 'vehicle';
export type ClipName = 'Idle' | 'Walk' | 'Interact' | 'Wave' | 'Eating' | 'Flying' | 'SitIdle';

export type ModelDef = {
  readonly file: string;
  readonly kind: ModelKind;
  /** Target size in island units: figure height (humans/animals standing) or body length (vehicles). */
  readonly size: number;
  readonly clips: readonly ClipName[];
  /** Material-name patterns that carry clothing colour, and the palettes they take (hex). */
  readonly tints: readonly { readonly match: string; readonly palette: readonly number[] }[];
};

const HUMAN = 0.19;
export const MODELS: Readonly<Record<ModelId, ModelDef>> = {
  worker: { file: 'worker.glb', kind: 'human', size: HUMAN, clips: ['Idle', 'Walk', 'Interact', 'Wave'], tints: [{ match: 'Worker_Vest', palette: [0xe8651a, 0xf2c20a, 0x2f8fd0] }, { match: 'Worker_Yellow', palette: [0xf2c20a, 0xf2f2ec, 0xe8651a] }] },
  farmer: { file: 'farmer.glb', kind: 'human', size: HUMAN, clips: ['Idle', 'Walk', 'Interact', 'Wave'], tints: [{ match: 'LightBlue', palette: [0x3f6fb0, 0x4f8f4a, 0x8a5a3a] }, { match: 'Red', palette: [0xb03a2c, 0xd8b040, 0x6a3a8a] }] },
  woman1: { file: 'woman1.glb', kind: 'human', size: HUMAN * 0.96, clips: ['Idle', 'Walk', 'Interact', 'Wave'], tints: [{ match: 'Orange', palette: [0xd9772a, 0x3f7fbf, 0x4f8f4a] }, { match: 'White', palette: [0xe8e4dc, 0xf0c4c4, 0xc8d8f0] }] },
  woman2: { file: 'woman2.glb', kind: 'human', size: HUMAN * 0.96, clips: ['Idle', 'Walk', 'Interact', 'Wave'], tints: [] },
  adventurer1: { file: 'adventurer1.glb', kind: 'human', size: HUMAN, clips: ['Idle', 'Walk', 'Interact', 'Wave'], tints: [{ match: 'Green', palette: [0x4a6a38, 0x7a5a32, 0x3a5a7a] }, { match: 'LightGreen', palette: [0x6a8a48, 0x9a7a4a, 0x5a7a9a] }] },
  adventurer2: { file: 'adventurer2.glb', kind: 'human', size: HUMAN * 0.97, clips: ['Idle', 'Walk', 'Interact', 'Wave'], tints: [] },
  man1: { file: 'man1.glb', kind: 'human', size: HUMAN, clips: ['Idle', 'Walk'], tints: [{ match: 'Shirt', palette: [0x4a7ab0, 0xb8503a, 0x5a9a5a] }, { match: 'Pants', palette: [0x2f3b52, 0x4a3b2c, 0x3b4a3a] }] },
  man2: { file: 'man2.glb', kind: 'human', size: HUMAN, clips: ['Idle', 'Walk'], tints: [] },
  woman4: { file: 'woman4.glb', kind: 'human', size: HUMAN * 0.96, clips: ['Idle', 'Walk'], tints: [{ match: 'Jacket', palette: [0xb03a5a, 0x3f7fbf, 0x4f9a6a] }] },
  deer: { file: 'deer.glb', kind: 'animal', size: 0.21, clips: ['Idle', 'Walk', 'Eating'], tints: [] },
  stag: { file: 'stag.glb', kind: 'animal', size: 0.23, clips: ['Idle', 'Walk', 'Eating'], tints: [] },
  eagle: { file: 'eagle.glb', kind: 'animal', size: 0.12, clips: ['Idle', 'Flying'], tints: [{ match: 'Wings', palette: [0x6a5a48, 0x8a8a90, 0x4a4a52] }] },
  sedan: { file: 'sedan.glb', kind: 'vehicle', size: 0.24, clips: [], tints: [] },
  suv: { file: 'suv.glb', kind: 'vehicle', size: 0.25, clips: [], tints: [] },
  van: { file: 'van.glb', kind: 'vehicle', size: 0.26, clips: [], tints: [] },
  delivery: { file: 'delivery.glb', kind: 'vehicle', size: 0.3, clips: [], tints: [] },
  truck: { file: 'truck.glb', kind: 'vehicle', size: 0.27, clips: [], tints: [] },
  tractor: { file: 'tractor.glb', kind: 'vehicle', size: 0.22, clips: [], tints: [] },
  'tractor-shovel': { file: 'tractor-shovel.glb', kind: 'vehicle', size: 0.24, clips: [], tints: [] },
  taxi: { file: 'taxi.glb', kind: 'vehicle', size: 0.24, clips: [], tints: [] },
};
export const MODEL_IDS = Object.keys(MODELS) as ModelId[];
/** Kenney vehicles name their wheels like this. */
export const WHEEL_NODE = /^wheel-(front|back)-(left|right)$/;

const HUMAN_BY_ROLE: Readonly<Record<string, readonly ModelId[]>> = {
  resident: ['man1', 'woman1', 'man2', 'woman2', 'woman4'],
  farmer: ['farmer', 'woman1', 'farmer', 'woman4'],
  engineer: ['worker', 'man1', 'worker'],
  technician: ['worker', 'woman4', 'worker'],
  worker: ['worker', 'worker', 'man2'],
  caretaker: ['adventurer1', 'adventurer2', 'adventurer1'],
  visitor: ['adventurer2', 'woman2', 'adventurer1'],
};
const VEHICLE_MODEL: Readonly<Record<VehicleKind, readonly ModelId[]>> = {
  car: ['sedan', 'suv', 'taxi'],
  van: ['van'],
  tractor: ['tractor'],
  pickup: ['truck'],
  truck: ['delivery'],
  forklift: ['tractor-shovel'],
  cart: ['tractor-shovel'],
};

export type ModelChoice = { readonly model: ModelId; readonly variant: number };

export function modelFor(spec: Pick<EntitySpec, 'kind' | 'role' | 'vehicleKind' | 'seed' | 'look'>): ModelChoice {
  const pick = <T,>(list: readonly T[], salt: string): T => list[hashString(`${spec.seed}:${salt}`) % list.length] as T;
  const variant = spec.look.shirt % 3;
  switch (spec.kind) {
    case 'human':
      return { model: pick(HUMAN_BY_ROLE[spec.role] ?? HUMAN_BY_ROLE.resident ?? ['man1'], 'human'), variant };
    case 'vehicle':
      return { model: pick(VEHICLE_MODEL[spec.vehicleKind ?? 'car'], 'vehicle'), variant: 0 };
    case 'deer':
      return { model: spec.seed % 3 === 0 ? 'stag' : 'deer', variant: 0 };
    case 'bird':
      return { model: 'eagle', variant };
    default:
      // Butterflies have no downloaded model yet; the renderer keeps the procedural fallback for them.
      return { model: 'eagle', variant: 0 };
  }
}

export function hasModel(kind: CivilEntity['spec']['kind']): boolean {
  return kind !== 'butterfly';
}

// ------------------------------------------------------------------ level of detail
export type Lod = 0 | 1 | 2;
export type LodThresholds = { readonly lod0: number; readonly lod1: number; readonly hysteresis: number };
/** Camera distances in world units; the play camera sits ~30 away at the overview and 4–10 when focused on one island. */
export const LOD_THRESHOLDS: LodThresholds = { lod0: 8, lod1: 17, hysteresis: 0.18 };

/** Next level for an entity given its camera distance; switching away from the current level needs a margin (hysteresis). */
export function chooseLod(current: Lod, distance: number, t: LodThresholds = LOD_THRESHOLDS): Lod {
  const h = t.hysteresis;
  const enter0 = current === 0 ? t.lod0 * (1 + h) : t.lod0 * (1 - h);
  if (distance < enter0) return 0;
  const enter1 = current <= 1 ? t.lod1 * (1 + h) : t.lod1 * (1 - h);
  return distance < enter1 ? 1 : 2;
}

/** Skinned (LOD 0 + 1) characters allowed at once across the board, by graphics tier. */
export const SKINNED_BUDGET: Readonly<Record<QualityTier, number>> = { low: 4, medium: 8, high: 14 };
/** Close-up vehicle models allowed at once (no skeleton, so cheaper). */
export const VEHICLE_BUDGET: Readonly<Record<QualityTier, number>> = { low: 3, medium: 5, high: 8 };
/** Animation update interval in seconds per LOD (0 = every frame). */
export const LOD_ANIM_STEP: Readonly<Record<Lod, number>> = { 0: 0, 1: 1 / 15, 2: 1 / 15 };

// ------------------------------------------------------------------ animation
export type ClipWeights = Partial<Record<ClipName, number>>;

/** Target clip weights for the entity's current simulation state. Falls back to what the model actually has. */
export function clipTargets(e: Pick<CivilEntity, 'spec' | 'state' | 'walk' | 'work' | 'sit' | 'workStyle'>, clips: readonly ClipName[]): ClipWeights {
  const has = (c: ClipName): boolean => clips.includes(c);
  const out: ClipWeights = {};
  switch (e.spec.kind) {
    case 'bird':
      if (e.state === 'fly' && has('Flying')) out.Flying = 1;
      else if (has('Idle')) out.Idle = 1;
      return out;
    case 'deer':
      if (e.state === 'graze' && has('Eating')) out.Eating = 1;
      else if (e.walk > 0.35 && has('Walk')) out.Walk = 1;
      else if (has('Idle')) out.Idle = 1;
      return out;
    case 'human': {
      const moving = e.walk > 0.4 && e.state !== 'work' && e.state !== 'sit' && e.state !== 'pause';
      if (moving && has('Walk')) out.Walk = 1;
      else if (e.state === 'sit' && has('SitIdle')) out.SitIdle = 1;
      else if (e.state === 'work' && e.work > 0.5 && e.workStyle !== 'chat' && has('Interact')) out.Interact = 1;
      else if (e.state === 'work' && e.workStyle === 'chat' && has('Wave')) {
        out.Wave = 0.6;
        out.Idle = 0.4;
      }
      else if (has('Idle')) out.Idle = 1;
      return out;
    }
    default:
      return out;
  }
}

/** Walk-clip playback speed that keeps feet planted: ground speed over the speed the clip covers at timeScale 1. */
export function walkTimeScale(groundSpeed: number, clipGroundSpeed: number): number {
  if (clipGroundSpeed <= 1e-6) return 1;
  return Math.min(2.5, Math.max(0.2, groundSpeed / clipGroundSpeed));
}

/** Moves each weight toward its target at `rate` per second and returns the largest remaining difference. */
export function blendWeights(current: Record<string, number>, target: ClipWeights, dt: number, rate = 9): void {
  const k = 1 - Math.exp(-rate * dt);
  const names = new Set([...Object.keys(current), ...Object.keys(target)]);
  for (const n of names) {
    const goal = target[n as ClipName] ?? 0;
    const now = current[n] ?? 0;
    const next = now + (goal - now) * k;
    current[n] = Math.abs(next - goal) < 0.01 ? goal : next;
  }
}
