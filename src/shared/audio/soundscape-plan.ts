import type { CivilEntity } from '../civilization/civil-types.ts';
import type { AudioAnchor, IslandBlueprint, Vec3 } from '../island-design/blueprint-types.ts';
import type { IslandArchetype } from '../world-types.ts';
import { CLANK_CLIPS, INSECT_CLIPS, SPLASH_CLIPS, STEAM_CLIPS, type AudioClipId } from './audio-assets.ts';

/**
 * Phase 7F: where each island's sounds come from. Every source is placed in
 * island-local coordinates taken from the blueprint (audio anchors,
 * structures, water bodies) or from the live civilization entities; the
 * client converts them through the island's current transform each pass,
 * so sounds follow islands that were moved or rotated.
 */

/** What scales a source: restoration (machinery/civil/nature), weather, time or the water flow. */
export type SourceDriver = 'machinery' | 'civil' | 'water' | 'waterfall' | 'turbine' | 'rustle' | 'vehicle';

export type EmitterSpec = {
  readonly id: string;
  readonly islandId: string;
  readonly clip: AudioClipId;
  readonly driver: SourceDriver;
  /** Island-local position. */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Full loudness within this radius (island-local units). */
  readonly radius: number;
  readonly gain: number;
  readonly rate: number;
  /** Optional filter shaping (Hz, 0 = none). */
  readonly lowpass: number;
  readonly highpass: number;
};

const spec = (islandId: string, id: string, clip: AudioClipId, driver: SourceDriver, p: Vec3, radius: number, gain: number, extra: { rate?: number; lowpass?: number; highpass?: number } = {}): EmitterSpec => ({
  id: `${islandId}:${id}`,
  islandId,
  clip,
  driver,
  x: p.x,
  y: p.y,
  z: p.z,
  radius,
  gain,
  rate: extra.rate ?? 1,
  lowpass: extra.lowpass ?? 0,
  highpass: extra.highpass ?? 0,
});

function anchorEmitter(islandId: string, anchor: AudioAnchor): EmitterSpec | null {
  const r = Math.max(0.3, anchor.radius * 0.45);
  switch (anchor.kind) {
    case 'waterfall':
      return spec(islandId, anchor.id, 'water-rush', 'waterfall', anchor.position, r, 1, { rate: 0.8, lowpass: 5200 });
    case 'reservoir':
      return spec(islandId, anchor.id, 'water-stream', 'water', anchor.position, r, 0.5, { rate: 0.72, lowpass: 2600 });
    case 'stream':
      if (anchor.id === 'fountain') return spec(islandId, anchor.id, 'water-fountain', 'water', anchor.position, 0.28, 0.75, { highpass: 180 });
      return spec(islandId, anchor.id, 'water-stream', 'water', anchor.position, r, 0.6);
    case 'turbine':
      return spec(islandId, anchor.id, 'amb-gust', 'turbine', anchor.position, Math.max(0.35, r), 0.5, { rate: 0.7, lowpass: 2400 });
    case 'factory':
      if (anchor.id.includes('substation')) return spec(islandId, anchor.id, 'machine-hum', 'machinery', anchor.position, 0.3, 0.32, { lowpass: 900 });
      if (anchor.id.includes('tower')) return spec(islandId, anchor.id, 'machine-motor', 'machinery', anchor.position, r, 0.55);
      return spec(islandId, anchor.id, 'machine-works', 'machinery', anchor.position, r, 0.62);
    case 'farm':
      return spec(islandId, anchor.id, 'amb-wind', 'rustle', anchor.position, r, 0.5, { highpass: 1400, rate: 1.15 });
    case 'forest':
      return spec(islandId, anchor.id, 'amb-wind', 'rustle', anchor.position, r, 0.55, { highpass: 900, rate: 1.05 });
    case 'residential':
      return spec(islandId, anchor.id, 'amb-chatter', 'civil', anchor.position, r, 0.42, { lowpass: 1500 });
  }
}

/** Machinery that has no blueprint audio anchor of its own, by structure kind. */
const STRUCTURE_SOURCES: Readonly<Record<string, { clip: AudioClipId; gain: number; lowpass?: number; rate?: number }>> = {
  'pump-house': { clip: 'machine-pump', gain: 0.6 },
  clarifier: { clip: 'machine-hum', gain: 0.22, lowpass: 800 },
  'filter-beds': { clip: 'machine-hum', gain: 0.2, lowpass: 700, rate: 0.9 },
  chimney: { clip: 'machine-vent', gain: 0.38 },
  'loading-dock': { clip: 'machine-works', gain: 0.4, rate: 0.82 },
  transformer: { clip: 'machine-hum', gain: 0.18, lowpass: 900 },
  'control-hall': { clip: 'machine-hum', gain: 0.16, lowpass: 700, rate: 0.85 },
};

/** Every looping source of one island (static: recomputed only when the island is built). */
export function islandEmitters(islandId: string, blueprint: IslandBlueprint): EmitterSpec[] {
  const out: EmitterSpec[] = [];
  for (const anchor of blueprint.audio) {
    const e = anchorEmitter(islandId, anchor);
    if (e) out.push(e);
  }
  for (const s of blueprint.structures) {
    const source = STRUCTURE_SOURCES[s.kind];
    if (!source) continue;
    const extra: { rate?: number; lowpass?: number } = {};
    if (source.rate !== undefined) extra.rate = source.rate;
    if (source.lowpass !== undefined) extra.lowpass = source.lowpass;
    out.push(spec(islandId, s.id, source.clip, 'machinery', { x: s.x, y: s.y + Math.min(s.height, 0.6) * 0.6, z: s.z }, 0.25 + Math.max(s.width, s.depth) * 0.3, source.gain, extra));
  }
  // Open water without an anchor of its own (Harvest's irrigation pond, canals) laps quietly.
  for (const w of blueprint.water.bodies) {
    if (w.inCliff || w.kind === 'fountain') continue;
    if (out.some((e) => (e.driver === 'water' || e.driver === 'waterfall') && Math.hypot(e.x - w.x, e.z - w.z) < 0.5)) continue;
    out.push(spec(islandId, w.id, 'water-stream', 'water', { x: w.x, y: w.level, z: w.z }, Math.max(0.25, w.radius), 0.32, { rate: 0.8, lowpass: 2400 }));
  }
  return out;
}

// ------------------------------------------------------------ civilization
export type CivilSource = {
  readonly id: string;
  readonly islandId: string;
  readonly clip: AudioClipId;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** 0‒1 loudness before distance. */
  readonly gain: number;
  readonly rate: number;
};

const DIESEL: ReadonlySet<string> = new Set(['tractor', 'truck', 'pickup']);

/**
 * Sources from the live civilization: moving vehicles (engine pitch follows
 * their speed) and residents chatting. Hidden, parked or absent entities make
 * no sound; nothing is spawned for audio.
 */
export function civilSources(entities: readonly CivilEntity[]): CivilSource[] {
  const out: CivilSource[] = [];
  for (const e of entities) {
    if (e.presence < 0.4) continue;
    if (e.spec.kind === 'vehicle') {
      const top = Math.max(0.01, e.spec.speed);
      const motion = Math.min(1, Math.abs(e.speedNow) / top);
      if (motion < 0.05) continue;
      const diesel = DIESEL.has(e.spec.vehicleKind ?? '');
      out.push({ id: e.spec.id, islandId: e.spec.islandId, clip: diesel ? 'engine-diesel' : 'engine-car', x: e.x, y: e.y + 0.05, z: e.z, gain: (diesel ? 0.55 : 0.42) * e.presence * (0.35 + 0.65 * motion), rate: (diesel ? 0.78 : 0.82) + 0.35 * motion });
    } else if (e.spec.kind === 'human' && e.workStyle === 'chat' && e.walk < 0.3) {
      out.push({ id: e.spec.id, islandId: e.spec.islandId, clip: 'amb-chatter', x: e.x, y: e.y + 0.15, z: e.z, gain: 0.16 * e.presence, rate: 1.05 });
    }
  }
  return out;
}

/** A walking resident's foot touches the ground each half walk cycle (phase crossing a multiple of π). */
export function residentStepDue(previousPhase: number, phase: number): boolean {
  if (!Number.isFinite(previousPhase) || !Number.isFinite(phase) || phase <= previousPhase) return false;
  return Math.floor(phase / Math.PI) > Math.floor(previousPhase / Math.PI);
}

// ------------------------------------------------------------ occasional sounds
export type OccasionalKind = 'bird' | 'insect' | 'clank' | 'steam' | 'splash';

export type OccasionalSpec = {
  readonly kind: OccasionalKind;
  readonly islandId: string;
  readonly clips: readonly AudioClipId[];
  readonly points: readonly Vec3[];
  /** Mean / min / max seconds between plays at full activity. */
  readonly mean: number;
  readonly min: number;
  readonly max: number;
  readonly gain: number;
};

const OCCASIONAL_BY_ARCHETYPE: Readonly<Record<IslandArchetype, readonly { kind: OccasionalKind; mean: number; gain: number }[]>> = {
  residential: [{ kind: 'bird', mean: 9, gain: 0.35 }, { kind: 'splash', mean: 7, gain: 0.25 }],
  power: [{ kind: 'bird', mean: 16, gain: 0.25 }],
  water: [{ kind: 'splash', mean: 3.5, gain: 0.35 }, { kind: 'bird', mean: 14, gain: 0.25 }],
  farm: [{ kind: 'bird', mean: 8, gain: 0.35 }, { kind: 'insect', mean: 11, gain: 0.3 }],
  factory: [{ kind: 'clank', mean: 6, gain: 0.3 }, { kind: 'steam', mean: 9, gain: 0.32 }],
  forest: [{ kind: 'bird', mean: 4.5, gain: 0.42 }, { kind: 'insect', mean: 8, gain: 0.3 }],
};

const CLIPS: Readonly<Record<OccasionalKind, readonly AudioClipId[]>> = {
  bird: ['bird-call'],
  insect: INSECT_CLIPS,
  clank: CLANK_CLIPS,
  steam: STEAM_CLIPS,
  splash: SPLASH_CLIPS,
};

function occasionalPoints(kind: OccasionalKind, blueprint: IslandBlueprint, trees: readonly Vec3[]): Vec3[] {
  switch (kind) {
    case 'bird':
      return trees.length > 0 ? trees.slice(0, 24) : blueprint.audio.map((a) => a.position);
    case 'insect':
      return blueprint.audio.filter((a) => a.kind === 'farm' || a.kind === 'forest').map((a) => a.position);
    case 'clank':
      return blueprint.structures.filter((s) => s.kind === 'factory-hall' || s.kind === 'loading-dock' || s.kind === 'warehouse').map((s) => ({ x: s.x, y: s.y + 0.15, z: s.z }));
    case 'steam':
      return blueprint.structures.filter((s) => s.kind === 'chimney' || s.kind === 'process-tower').map((s) => ({ x: s.x, y: s.y + s.height, z: s.z }));
    case 'splash':
      return [...blueprint.audio.filter((a) => a.kind === 'waterfall').map((a) => a.position), ...blueprint.water.bodies.filter((w) => w.kind === 'fountain' || w.kind === 'basin').map((w) => ({ x: w.x, y: w.level + 0.05, z: w.z }))];
  }
}

/** The occasional, randomly timed sounds of one island (only kinds that have a real place to come from). */
export function islandOccasionals(islandId: string, blueprint: IslandBlueprint, trees: readonly Vec3[]): OccasionalSpec[] {
  const out: OccasionalSpec[] = [];
  for (const entry of OCCASIONAL_BY_ARCHETYPE[blueprint.archetype]) {
    const points = occasionalPoints(entry.kind, blueprint, trees);
    if (points.length === 0) continue;
    out.push({ kind: entry.kind, islandId, clips: CLIPS[entry.kind], points, mean: entry.mean, min: entry.mean * 0.35, max: entry.mean * 2.4, gain: entry.gain });
  }
  return out;
}

/**
 * Seconds until the next occasional sound: exponential (natural, irregular)
 * but bounded, and stretched as activity falls (silence when inactive).
 */
export function nextInterval(random: number, spec: Pick<OccasionalSpec, 'mean' | 'min' | 'max'>, activity: number): number {
  if (!(activity > 0.02)) return Infinity;
  const r = Math.min(0.999999, Math.max(1e-6, random));
  const raw = -Math.log(1 - r) * spec.mean;
  return Math.min(spec.max, Math.max(spec.min, raw)) / Math.min(1, activity);
}

/** Small deterministic generator (mulberry32) so a session's rhythm is varied but reproducible in tests. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
