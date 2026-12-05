import type { IslandArchetype } from '../world-types.ts';
import type {
  ActivitySpot,
  ActorRole,
  AudioAnchor,
  AudioKind,
  CinematicMetadata,
  EffectAnchor,
  EffectKind,
  EmissiveGroup,
  Entrance,
  GatheringArea,
  IslandBlueprint,
  LightAnchor,
  LightKind,
  NavKind,
  NavPath,
  Obstacle,
  WalkSurface,
  RoadKind,
  RoadSpec,
  SpawnPoint,
  StructureSpec,
  Vec2,
  Vec3,
  WaterBody,
  WaterBodyKind,
  WaterCourse,
  WaterCourseKind,
  WaterPipe,
} from './blueprint-types.ts';
import { BRIDGE_GATES_V1 } from '../bridges/bridge-gates.ts';
import { gateClearings } from '../bridges/gate-frame.ts';
import { surfaceHeight, type TerrainDesign } from './island-terrain.ts';

/** Rotates an island-local offset by a yaw (same convention as Three.js rotation.y). */
export function rotateOffset(x: number, z: number, yaw: number): Vec2 {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  return { x: x * c + z * s, z: -x * s + z * c };
}

/** Yaw that turns a structure's front (+Z) toward a target point. */
export function faceToward(x: number, z: number, tx: number, tz: number): number {
  return Math.atan2(tx - x, tz - z);
}

/** Converts a point into a structure's local frame. */
export function toStructureLocal(structure: Pick<StructureSpec, 'x' | 'z' | 'rotation'>, x: number, z: number): Vec2 {
  return rotateOffset(x - structure.x, z - structure.z, -structure.rotation);
}

/** True when (x, z) lies within the structure footprint grown by `margin`. */
export function insideFootprint(structure: StructureSpec, x: number, z: number, margin = 0): boolean {
  const local = toStructureLocal(structure, x, z);
  return Math.abs(local.x) <= structure.width / 2 + margin && Math.abs(local.z) <= structure.depth / 2 + margin;
}

/** Footprint corners in island space. */
export function footprintCorners(structure: StructureSpec): Vec2[] {
  const hw = structure.width / 2;
  const hd = structure.depth / 2;
  return [
    [-hw, -hd],
    [hw, -hd],
    [hw, hd],
    [-hw, hd],
  ].map(([lx = 0, lz = 0]) => {
    const r = rotateOffset(lx, lz, structure.rotation);
    return { x: structure.x + r.x, z: structure.z + r.z };
  });
}

/** Door step just outside the structure's front face. */
export function entrancePoint(structure: Pick<StructureSpec, 'x' | 'z' | 'rotation' | 'depth'>): Vec2 {
  const r = rotateOffset(0, structure.depth / 2 + 0.1, structure.rotation);
  return { x: structure.x + r.x, z: structure.z + r.z };
}

/** Point `distance` along the way from a to b. */
export function toward(a: Vec2, b: Vec2, distance: number): Vec2 {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const len = Math.hypot(dx, dz) || 1;
  return { x: a.x + (dx / len) * distance, z: a.z + (dz / len) * distance };
}

/** Points on an ellipse, clockwise seen from above, starting at `start` radians. */
export function ellipse(cx: number, cz: number, rx: number, rz: number, count: number, start = 0): Vec2[] {
  return Array.from({ length: count }, (_, i) => {
    const a = start + (i / count) * Math.PI * 2;
    return { x: cx + Math.cos(a) * rx, z: cz + Math.sin(a) * rz };
  });
}

export type StructureInput = {
  readonly id: string;
  readonly kind: string;
  readonly x: number;
  readonly z: number;
  readonly width: number;
  readonly depth: number;
  readonly height: number;
  /** Either an explicit yaw or a point the front should face. */
  readonly rotation?: number;
  readonly face?: Vec2;
  readonly entrance?: boolean;
  readonly landmark?: boolean;
  readonly emissive?: readonly EmissiveGroup[];
};

/**
 * Accumulates a blueprint. Every height is sampled from the island's terrain
 * design, so anchors always sit on (or a fixed distance above) the ground.
 */
export class BlueprintBuilder {
  readonly archetype: IslandArchetype;
  readonly terrain: TerrainDesign;
  private readonly structures: StructureSpec[] = [];
  private readonly roads: RoadSpec[] = [];
  private readonly bodies: WaterBody[] = [];
  private readonly courses: WaterCourse[] = [];
  private readonly pipes: WaterPipe[] = [];
  private readonly lights: LightAnchor[] = [];
  private readonly paths: NavPath[] = [];
  private readonly spawns: SpawnPoint[] = [];
  private readonly activities: ActivitySpot[] = [];
  private readonly gatherings: GatheringArea[] = [];
  private readonly obstacles: Obstacle[] = [];
  private readonly surfaces: WalkSurface[] = [];
  private readonly clearings: Obstacle[] = [];
  private readonly perches: Vec3[] = [];
  private readonly insectZones: GatheringArea[] = [];
  private readonly effects: EffectAnchor[] = [];
  private readonly audio: AudioAnchor[] = [];
  private cinematic: CinematicMetadata | null = null;

  constructor(archetype: IslandArchetype, terrain: TerrainDesign) {
    this.archetype = archetype;
    this.terrain = terrain;
  }

  ground(x: number, z: number): number {
    return surfaceHeight(this.terrain, x, z);
  }

  /** Point `height` above the ground at (x, z). */
  at(x: number, z: number, height = 0): Vec3 {
    return { x, y: this.ground(x, z) + height, z };
  }

  structure(input: StructureInput): StructureSpec {
    const rotation = input.rotation ?? (input.face ? faceToward(input.x, input.z, input.face.x, input.face.z) : 0);
    const spec: StructureSpec = {
      id: input.id,
      kind: input.kind,
      x: input.x,
      z: input.z,
      y: this.ground(input.x, input.z),
      rotation,
      width: input.width,
      depth: input.depth,
      height: input.height,
      entrance: input.entrance ?? false,
      landmark: input.landmark ?? false,
      emissive: input.emissive ?? [],
    };
    this.structures.push(spec);
    return spec;
  }

  road(id: string, kind: RoadKind, points: readonly Vec2[], width: number, closed = false): void {
    this.roads.push({ id, kind, points, width, closed });
  }

  body(id: string, kind: WaterBodyKind, x: number, z: number, radius: number, level: number, inCliff = false): WaterBody {
    const body: WaterBody = { id, kind, x, z, radius, level, inCliff };
    this.bodies.push(body);
    return body;
  }

  course(id: string, kind: WaterCourseKind, from: string, to: string, points: readonly Vec3[], width: number): void {
    this.courses.push({ id, kind, from, to, points, width });
  }

  pipe(id: string, from: string, to: string, points: readonly Vec3[], radius: number): void {
    this.pipes.push({ id, from, to, points, radius });
  }

  light(id: string, kind: LightKind, group: EmissiveGroup, x: number, z: number, height: number): void {
    this.lights.push({ id, kind, group, position: this.at(x, z, height) });
  }

  /** Light at an absolute island-local height (rooftops, masts). */
  lightAt(id: string, kind: LightKind, group: EmissiveGroup, position: Vec3): void {
    this.lights.push({ id, kind, group, position });
  }

  path(id: string, kind: NavKind, points: readonly Vec2[], closed = false, steps = false): void {
    this.paths.push({ id, kind, points: points.map((p) => this.at(p.x, p.z)), closed, steps });
  }

  spawn(id: string, kind: 'npc' | 'vehicle', x: number, z: number, heading: number): void {
    this.spawns.push({ id, kind, position: this.at(x, z), heading });
  }

  activity(id: string, role: ActorRole, action: string, x: number, z: number, heading = 0): void {
    this.activities.push({ id, role, action, position: this.at(x, z), heading });
  }

  gathering(id: string, x: number, z: number, radius: number): void {
    this.gatherings.push({ id, center: this.at(x, z), radius });
  }

  obstacle(id: string, x: number, z: number, radius: number): void {
    this.obstacles.push({ id, x, z, radius });
  }

  /** Registers an elevated walkable surface (deck, stair). */
  surface(surface: WalkSurface): void {
    this.surfaces.push(surface);
  }

  /** Keeps scattered decoration (trees, boulders) off a circle without making it an obstacle. */
  keepClear(id: string, x: number, z: number, radius: number): void {
    this.clearings.push({ id, x, z, radius });
  }

  perch(x: number, y: number, z: number): void {
    this.perches.push({ x, y, z });
  }

  insects(id: string, x: number, z: number, radius: number): void {
    this.insectZones.push({ id, center: this.at(x, z, 0.25), radius });
  }

  effect(id: string, kind: EffectKind, position: Vec3, direction: Vec3 = { x: 0, y: 1, z: 0 }): void {
    this.effects.push({ id, kind, position, direction });
  }

  sound(id: string, kind: AudioKind, position: Vec3, radius: number): void {
    this.audio.push({ id, kind, position, radius });
  }

  setCinematic(cinematic: CinematicMetadata): void {
    this.cinematic = cinematic;
  }

  build(): IslandBlueprint {
    const entrances: Entrance[] = this.structures
      .filter((s) => s.entrance)
      .map((s) => {
        const p = entrancePoint(s);
        return { structureId: s.id, position: this.at(p.x, p.z), heading: s.rotation };
      });
    const obstacles: Obstacle[] = [
      ...this.structures.map((s) => ({ id: s.id, x: s.x, z: s.z, radius: Math.hypot(s.width, s.depth) / 2 })),
      ...this.bodies.filter((b) => !b.inCliff).map((b) => ({ id: b.id, x: b.x, z: b.z, radius: b.radius })),
      ...this.obstacles,
    ];
    const tallest = Math.max(1.2, ...this.structures.map((s) => s.y + s.height));
    return {
      archetype: this.archetype,
      terrain: this.terrain,
      structures: this.structures,
      roads: this.roads,
      water: { bodies: this.bodies, courses: this.courses, pipes: this.pipes },
      lights: this.lights,
      navigation: {
        paths: this.paths,
        entrances,
        spawns: this.spawns,
        activities: this.activities,
        gatherings: this.gatherings,
        obstacles,
        surfaces: this.surfaces,
        keepClear: [...this.clearings, ...gateClearings(BRIDGE_GATES_V1[this.archetype])],
        gates: BRIDGE_GATES_V1[this.archetype],
        perches: this.perches,
        insectZones: this.insectZones,
      },
      effects: this.effects,
      effectBounds: { radius: 2.9, top: tallest + 1.2, bottom: -1.6 },
      cinematic: this.cinematic ?? {
        focal: this.at(0, 0, 0.3),
        reveal: [this.at(0, 0, 0.3)],
        landmarks: [],
        celebration: [this.at(0, 0, 0.6)],
        framing: { yawOffset: 0, pitch: 0.62, distance: 9.5 },
      },
      audio: this.audio,
    };
  }
}
