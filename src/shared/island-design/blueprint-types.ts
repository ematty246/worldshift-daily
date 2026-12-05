import type { IslandArchetype } from '../world-types.ts';
import type { TerrainDesign } from './island-terrain.ts';

/**
 * Phase 7A island blueprints: the single source of truth for where every
 * building, road, water body and metadata anchor sits on an island.
 * Coordinates are island-local (x east, z south, y up, origin at the island
 * centre on the nominal ground plane). They rotate and move with the island.
 */

export type Vec2 = { readonly x: number; readonly z: number };
export type Vec3 = { readonly x: number; readonly y: number; readonly z: number };

/** Emissive material groups a future day/night cycle (Phase 7B) can drive independently. */
export const EMISSIVE_GROUPS = ['windows', 'streetlights', 'signals', 'screens', 'industrial'] as const;
export type EmissiveGroup = (typeof EMISSIVE_GROUPS)[number];

export type StructureSpec = {
  readonly id: string;
  /** Descriptive architectural kind (house, watchtower, barn, turbine…). */
  readonly kind: string;
  readonly x: number;
  readonly z: number;
  /** Ground height at the structure origin. */
  readonly y: number;
  /** Yaw in radians; local +Z is the front (door side). */
  readonly rotation: number;
  readonly width: number;
  readonly depth: number;
  readonly height: number;
  /** True when the building has a usable door on its front face. */
  readonly entrance: boolean;
  readonly landmark: boolean;
  readonly emissive: readonly EmissiveGroup[];
};

export type RoadKind = 'road' | 'service' | 'footpath' | 'trail' | 'dirt' | 'plaza' | 'bridge';

export type RoadSpec = {
  readonly id: string;
  readonly kind: RoadKind;
  readonly points: readonly Vec2[];
  readonly width: number;
  readonly closed: boolean;
};

export type WaterBodyKind = 'reservoir' | 'pool' | 'basin' | 'pond' | 'canal' | 'fountain';

export type WaterBody = {
  readonly id: string;
  readonly kind: WaterBodyKind;
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  /** Water surface height. */
  readonly level: number;
  /** True when the body is built into the cliff below the rim. */
  readonly inCliff: boolean;
};

export type WaterCourseKind = 'channel' | 'cascade';

/** Visible flowing water. Points run downstream and never climb. */
export type WaterCourse = {
  readonly id: string;
  readonly kind: WaterCourseKind;
  readonly from: string;
  readonly to: string;
  readonly points: readonly Vec3[];
  readonly width: number;
};

/** Closed pipework returning water uphill (pumped, so it may climb). */
export type WaterPipe = {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly points: readonly Vec3[];
  readonly radius: number;
};

export type WaterSystem = {
  readonly bodies: readonly WaterBody[];
  readonly courses: readonly WaterCourse[];
  readonly pipes: readonly WaterPipe[];
};

export type NavKind = 'pedestrian' | 'vehicle' | 'service' | 'wildlife';

export type NavPath = {
  readonly id: string;
  readonly kind: NavKind;
  readonly points: readonly Vec3[];
  readonly closed: boolean;
  /** True for stairways, where steep climbs are expected (rendered as steps). */
  readonly steps: boolean;
};

export type ActorRole = 'resident' | 'engineer' | 'technician' | 'farmer' | 'worker' | 'caretaker' | 'visitor';

export type SpawnPoint = { readonly id: string; readonly kind: 'npc' | 'vehicle'; readonly position: Vec3; readonly heading: number };

export type ActivitySpot = { readonly id: string; readonly role: ActorRole; readonly action: string; readonly position: Vec3; readonly heading: number };

export type GatheringArea = { readonly id: string; readonly center: Vec3; readonly radius: number };

export type Entrance = { readonly structureId: string; readonly position: Vec3; readonly heading: number };

/** Circular keep-out area for navigation and scattered decoration. */
export type Obstacle = { readonly id: string; readonly x: number; readonly z: number; readonly radius: number };

/** A flat elevated platform (a deck, a landing). Walkable while the walker's feet are within a step of `y`. */
export type DiskSurface = {
  readonly kind: 'disk';
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  readonly y: number;
};

/** A climbing strip (a stair): the centre line with the surface height at each point, and its half width. */
export type RampSurface = { readonly kind: 'ramp'; readonly id: string; readonly halfWidth: number; readonly points: readonly Vec3[] };

/** Elevated walkable surfaces, island-local: they move and turn with the island like every other metadata. */
export type WalkSurface = DiskSurface | RampSurface;

/** A cardinal direction of an island in its own frame (ports and bridge gates face one of these). */
export type GateDirection = 'north' | 'east' | 'south' | 'west';

/**
 * Phase 7G.1.3: a place where a rope bridge leaves the island. The walkway runs parallel to the island's `direction`
 * axis, `lateral` to the `side` of it (clear of the port pad and its connector), out to the rim. A short wooden
 * boardwalk (`entry`) leads from walkable ground to the walkway's start, going round whatever stands in the way.
 * Chosen once per archetype by `searchGates` (see bridges/gate-search) and checked by a unit test, so buildings,
 * water and trees stay out of the way.
 */
export type GateSpec = {
  readonly direction: GateDirection;
  /** +1: the walkway lies on the clockwise side of the axis (`lateralOf`), -1: on the other side. */
  readonly side: 1 | -1;
  /** Distance of the walkway from the port axis. */
  readonly lateral: number;
  /** The boardwalk: island-local points from walkable ground (first) to where the straight walkway starts (last, on the gate line). */
  readonly entry: readonly Vec2[];
  /** Distance along the axis of the walkway's outer end on the smallest possible rim (every seed reaches at least this far). */
  readonly tipRadius: number;
  /** The way from the island's entrance to the first entry point (island-local points, a few every 0.3), kept free of trees and rocks. */
  readonly approach: readonly Vec2[];
};

export type NavigationMetadata = {
  readonly paths: readonly NavPath[];
  readonly entrances: readonly Entrance[];
  readonly spawns: readonly SpawnPoint[];
  readonly activities: readonly ActivitySpot[];
  readonly gatherings: readonly GatheringArea[];
  readonly obstacles: readonly Obstacle[];
  /** Elevated walkable surfaces (Haven's watchtower deck, bridges). */
  readonly surfaces: readonly WalkSurface[];
  /** Ground the scatter of trees, rocks and props must leave empty (not a collision: the walker may stand here). */
  readonly keepClear: readonly Obstacle[];
  /** Bridge gates (Phase 7G.1.3): where rope bridges meet the island. */
  readonly gates: readonly GateSpec[];
  /** Bird perches (tree tops, roofs, masts). */
  readonly perches: readonly Vec3[];
  /** Butterfly / insect areas (meadows, gardens). */
  readonly insectZones: readonly GatheringArea[];
};

export type LightKind = 'streetlight' | 'building' | 'floodlight' | 'beacon' | 'lantern';

export type LightAnchor = { readonly id: string; readonly kind: LightKind; readonly group: EmissiveGroup; readonly position: Vec3 };

export type EffectKind = 'smoke' | 'steam' | 'waterfall' | 'splash' | 'mist' | 'sparks' | 'dust' | 'leaves';

export type EffectAnchor = { readonly id: string; readonly kind: EffectKind; readonly position: Vec3; readonly direction: Vec3 };

export type CinematicMetadata = {
  /** The point a restoration reveal should look at. */
  readonly focal: Vec3;
  /** Ordered points of interest for a reveal sweep. */
  readonly reveal: readonly Vec3[];
  /** Structure ids that define the island's silhouette. */
  readonly landmarks: readonly string[];
  readonly celebration: readonly Vec3[];
  /** Safe framing relative to the island: yaw offset from the board camera, pitch and distance. */
  readonly framing: { readonly yawOffset: number; readonly pitch: number; readonly distance: number };
};

export type AudioKind = 'waterfall' | 'reservoir' | 'stream' | 'turbine' | 'factory' | 'farm' | 'forest' | 'residential';

export type AudioAnchor = { readonly id: string; readonly kind: AudioKind; readonly position: Vec3; readonly radius: number };

/** Island-local volume that environmental effects must stay inside. */
export type EffectBounds = { readonly radius: number; readonly top: number; readonly bottom: number };

export type IslandBlueprint = {
  readonly archetype: IslandArchetype;
  readonly terrain: TerrainDesign;
  readonly structures: readonly StructureSpec[];
  readonly roads: readonly RoadSpec[];
  readonly water: WaterSystem;
  readonly lights: readonly LightAnchor[];
  readonly navigation: NavigationMetadata;
  readonly effects: readonly EffectAnchor[];
  readonly effectBounds: EffectBounds;
  readonly cinematic: CinematicMetadata;
  readonly audio: readonly AudioAnchor[];
};
