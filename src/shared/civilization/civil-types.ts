import type { IslandArchetype } from '../world-types.ts';
import type { SolidField } from './civil-collision.ts';
import type { GatheringArea, NavKind, Obstacle, Vec3, WaterBody } from '../island-design/blueprint-types.ts';

/**
 * Phase 7C – living civilization. Everything in this folder is pure: it
 * simulates island-local positions and animation values and never touches
 * Three.js. Rendering lives in `src/client/civilization`. Nothing here is part
 * of puzzle state, is saved, or is sent to the server.
 */

export type EntityKind = 'human' | 'vehicle' | 'bird' | 'deer' | 'butterfly';
export type QualityTier = 'low' | 'medium' | 'high';
export const QUALITY_ORDER: readonly QualityTier[] = ['low', 'medium', 'high'];

export type VehicleKind = 'car' | 'van' | 'tractor' | 'pickup' | 'truck' | 'forklift' | 'cart';
export type WorkStyle = 'swing' | 'bend' | 'inspect' | 'chat' | 'sit' | 'stand';

/** Which daily routine and restoration rule an entity follows. */
export type ScheduleCategory =
  | 'resident'
  | 'farm'
  | 'industry'
  | 'maintenance'
  | 'caretaker'
  | 'traffic'
  | 'farm-vehicle'
  | 'industrial-vehicle'
  | 'maintenance-vehicle'
  | 'bird'
  | 'deer'
  | 'butterfly';

export type Look = {
  /** Indices into the shared clothing palettes. */
  readonly shirt: number;
  readonly pants: number;
  /** 0 none, 1 hard hat, 2 straw hat, 3 cap. */
  readonly hat: number;
  /** 0 (light) → 1 (dark). */
  readonly skin: number;
  /** 0‒3 hair colour. */
  readonly hair: number;
  /** Height variation (about ±8 %). */
  readonly size: number;
};

export type EntitySpec = {
  readonly id: string;
  readonly islandId: string;
  readonly archetype: IslandArchetype;
  readonly kind: EntityKind;
  readonly category: ScheduleCategory;
  readonly role: string;
  readonly vehicleKind: VehicleKind | null;
  /** Smallest graphics tier that shows this entity. Low ⊂ medium ⊂ high. */
  readonly tier: QualityTier;
  /** 0‒1; the entity is present while its rank is below the current activity level, so low ranks are the "essential" staff. */
  readonly rank: number;
  readonly seed: number;
  readonly look: Look;
  readonly speed: number;
  /** Routes it may use (ids from the island plan). */
  readonly routes: readonly string[];
  readonly homeEntrance: string | null;
  /** Insect zone index for butterflies. */
  readonly zone: number;
};

export type CivilRoute = {
  readonly id: string;
  readonly kind: NavKind;
  readonly points: readonly Vec3[];
  readonly closed: boolean;
  readonly steps: boolean;
  /** Cumulative arc length at each point (same length as `points`; closed routes add one wrap segment at the end). */
  readonly lengths: readonly number[];
  readonly total: number;
};

export type StopKind = 'spot' | 'gather';
export type RouteStop = { readonly s: number; readonly kind: StopKind; readonly ref: string };

export type CivilSpot = {
  readonly id: string;
  readonly role: string;
  readonly action: string;
  readonly style: WorkStyle;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly heading: number;
  /** Walkable attachment: the route and arc length it is reached from, and whether a straight spur is safe. */
  readonly routeId: string | null;
  readonly s: number;
  readonly spur: boolean;
};

export type CivilEntrance = {
  readonly structureId: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly heading: number;
  /** A walk route that ends at this door, and which end. */
  readonly routeId: string | null;
  readonly atStart: boolean;
};

export type RouteLink = { readonly routeId: string; readonly s: number };

export type CivilPlan = {
  readonly archetype: IslandArchetype;
  readonly routes: readonly CivilRoute[];
  readonly walkRoutes: readonly string[];
  readonly vehicleRoutes: readonly string[];
  readonly wildlifeRoutes: readonly string[];
  readonly stops: Readonly<Record<string, readonly RouteStop[]>>;
  /** Where a route's start (index 0) and end (index 1) meet another walk route. */
  readonly links: Readonly<Record<string, readonly [readonly RouteLink[], readonly RouteLink[]]>>;
  readonly spots: readonly CivilSpot[];
  readonly entrances: readonly CivilEntrance[];
  readonly gatherings: readonly GatheringArea[];
  readonly insectZones: readonly GatheringArea[];
  readonly perches: readonly Vec3[];
  readonly obstacles: readonly Obstacle[];
  readonly waterBodies: readonly WaterBody[];
  /** Vehicles and structures parked in the baked scenery (moving vehicles keep clear of them). */
  readonly parked: readonly { readonly x: number; readonly z: number }[];
  /** Footprints of the buildings, machinery, water and further obstacles (people and vehicles keep out of them). */
  readonly solids: SolidField;
  readonly flightCeiling: number;
  readonly flightRadius: number;
};

/** Per-frame animation values consumed by the renderer. */
export type CivilEntity = {
  readonly spec: EntitySpec;
  x: number;
  y: number;
  z: number;
  heading: number;
  /** 0‒1 visibility/scale (grows out of doors, shrinks into them). */
  presence: number;
  /** Walking cycle phase (radians) – also wheel rotation for vehicles and wing beat for birds. */
  phase: number;
  walk: number;
  work: number;
  sit: number;
  /** Vehicle headlights, bird flap or deer graze depending on the kind. */
  aux: number;
  workStyle: WorkStyle;
  state: string;
  // --- simulation internals ---
  timer: number;
  routeId: string;
  s: number;
  dir: 1 | -1;
  speedNow: number;
  spotId: string | null;
  spurT: number;
  spurFromX: number;
  spurFromZ: number;
  spurToX: number;
  spurToZ: number;
  spurReturn: boolean;
  retire: number;
  wantActive: boolean;
  fly: { ax: number; ay: number; az: number; bx: number; by: number; bz: number; apex: number; t: number; dur: number } | null;
  perch: number;
  rng: number;
  /** Phase 7G.2 avoidance: sideways offset currently applied to x/z, the offset it eases towards, the speed factor, and how long something has held the entity up. */
  offX: number;
  offZ: number;
  tgtX: number;
  tgtZ: number;
  slow: number;
  blockedT: number;
  /** True while something other than the player is what holds it up. */
  blocker: boolean;
};
