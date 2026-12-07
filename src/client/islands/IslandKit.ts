import * as THREE from 'three';
import { SeededRandom } from '../../shared/seeded-random';
import { ISLAND_RADIUS } from '../../shared/world-layout';
import type { IslandBlueprint, Vec3 } from '../../shared/island-design/blueprint-types';
import type { DetailTier } from '../../shared/island-design/detail-levels';
import { surfaceHeight, surfaceSlope } from '../../shared/island-design/island-terrain';
import { GeometryPool, MergeBuffer, type GeometryKey } from '../utils/GeometryPool';
import { IslandMaterials, type MaterialKey } from '../utils/MaterialPool';
import { clamp, smoothstep } from '../utils/math';
import type { Occluder, TerrainShape } from '../world/FloatingTerrain';

/** Per-frame behaviour owned by an island (rotors, water, conveyors…). */
export type IslandAnimator = {
  update(dt: number, time: number, level: number): void;
};

/** How an instanced detail set responds to the restoration level (0 dormant → 3 flourishing). */
export type Growth =
  | { readonly kind: 'static' }
  | { readonly kind: 'appear'; readonly from: number; readonly to: number }
  | { readonly kind: 'vanish'; readonly from: number; readonly to: number }
  | { readonly kind: 'grow'; readonly min: number };

const tmpMatrix = new THREE.Matrix4();
const tmpScale = new THREE.Matrix4();
const tmpQuat = new THREE.Quaternion();
const tmpEuler = new THREE.Euler();
const tmpPos = new THREE.Vector3();
const tmpSize = new THREE.Vector3();

export function compose(
  x: number,
  y: number,
  z: number,
  sx: number,
  sy: number,
  sz: number,
  rotY = 0,
  rotX = 0,
  rotZ = 0,
  target = tmpMatrix,
): THREE.Matrix4 {
  tmpEuler.set(rotX, rotY, rotZ, 'YXZ');
  tmpQuat.setFromEuler(tmpEuler);
  return target.compose(tmpPos.set(x, y, z), tmpQuat, tmpSize.set(sx, sy, sz));
}

/** Instanced detail that grows, appears or withers with restoration without rebuilding geometry. */
export class InstanceSet {
  readonly mesh: THREE.InstancedMesh;
  /** Decoration tier: lower graphics quality hides `detail` and `fine` sets (Phase 7H). */
  readonly detail: DetailTier;
  /** Purpose tag for later systems (e.g. 'vegetation' sways in wind, 'crop' is harvested). */
  readonly role: InstanceRole;
  private readonly base: THREE.Matrix4[];
  private readonly offsets: number[];
  private readonly growth: Growth;
  private lastLevel = Number.NaN;
  private grownVisible = true;
  private qualityVisible = true;

  constructor(
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    base: THREE.Matrix4[],
    offsets: number[],
    growth: Growth,
    detail: DetailTier = 'core',
    role: InstanceRole = 'decor',
  ) {
    this.base = base;
    this.offsets = offsets;
    this.growth = growth;
    this.detail = detail;
    this.role = role;
    this.mesh = new THREE.InstancedMesh(geometry, material, base.length);
    base.forEach((matrix, i) => this.mesh.setMatrixAt(i, matrix));
    this.mesh.computeBoundingSphere();
    // Fine ground cover is too small to cast a readable shadow; skipping it halves its cost.
    this.mesh.castShadow = detail !== 'fine' && role !== 'water';
    this.mesh.receiveShadow = true;
    if (growth.kind === 'static') this.mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    else this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  }

  private scaleFor(level: number, offset: number): number {
    switch (this.growth.kind) {
      case 'static':
        return 1;
      case 'appear':
        return smoothstep(this.growth.from + offset, this.growth.to + offset, level);
      case 'vanish':
        return 1 - smoothstep(this.growth.from + offset, this.growth.to + offset, level);
      case 'grow':
        return this.growth.min + (1 - this.growth.min) * smoothstep(offset, 3, level);
    }
  }

  apply(level: number): void {
    if (this.growth.kind === 'static' || level === this.lastLevel) return;
    this.lastLevel = level;
    let anyVisible = false;
    for (let i = 0; i < this.base.length; i += 1) {
      const matrix = this.base[i];
      if (!matrix) continue;
      const s = clamp(this.scaleFor(level, this.offsets[i] ?? 0), 0, 1.2);
      if (s > 0.001) anyVisible = true;
      tmpScale.makeScale(Math.max(s, 1e-4), Math.max(s, 1e-4), Math.max(s, 1e-4));
      this.mesh.setMatrixAt(i, tmpMatrix.multiplyMatrices(matrix, tmpScale));
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.grownVisible = anyVisible;
    this.mesh.visible = this.grownVisible && this.qualityVisible;
  }

  /** Shows or hides the whole set for the active graphics quality. */
  setQualityVisible(visible: boolean): void {
    this.qualityVisible = visible;
    this.mesh.visible = this.grownVisible && this.qualityVisible;
  }

  get count(): number {
    return this.base.length;
  }
}

export type InstanceRole = 'decor' | 'vegetation' | 'crop' | 'rock' | 'water';

class InstanceSetBuilder {
  readonly matrices: THREE.Matrix4[] = [];
  readonly offsets: number[] = [];

  constructor(
    private readonly rng: SeededRandom,
    private readonly stagger: number,
  ) {}

  add(x: number, y: number, z: number, sx: number, sy = sx, sz = sx, rotY = 0, rotX = 0, rotZ = 0): this {
    this.matrices.push(compose(x, y, z, sx, sy, sz, rotY, rotX, rotZ, new THREE.Matrix4()));
    this.offsets.push(this.rng.range(0, this.stagger));
    return this;
  }
}

type PendingSet = {
  readonly geometry: GeometryKey;
  readonly material: MaterialKey;
  readonly growth: Growth;
  readonly builder: InstanceSetBuilder;
  readonly detail: DetailTier;
  readonly role: InstanceRole;
};

type Reservation = { x: number; z: number; r: number };

export type ScatterOptions = {
  readonly count: number;
  readonly minSpacing: number;
  /** Fraction of the island radius usable (0‒1). */
  readonly margin?: number;
  /** Clearance kept from reserved zones. */
  readonly clearance?: number;
  /** Optional density function returning 0‒1 acceptance probability. */
  readonly density?: (x: number, z: number) => number;
  /** Reserve the accepted points so later scatters avoid them. */
  readonly reserve?: number;
  /** Reject ground steeper than this rise-over-run (default: no limit). */
  readonly maxSlope?: number;
};

/** A tree as placed by the builder: perch for birds, occluder for contact shadows. */
export type GeneratedTree = { readonly x: number; readonly z: number; readonly top: Vec3; readonly radius: number };
/** Phase 7E.1: a boulder cluster, recorded so ground-level exploration can collide with it. */
export type GeneratedRock = { readonly x: number; readonly z: number; readonly radius: number; readonly top: number };

/** Live references later subphases attach behaviour to (water shaders, falls, landmarks). */
/**
 * Haven's tower elevator, as the renderer draws it: `set` places the car (the height of its floor) and opens or shuts its
 * doors (0 shut, 1 open). The camera director drives it from the ride (see exploration/elevator).
 */
export type ElevatorRig = { set(floorY: number, doorOpen: number): void };

export type IslandEffectRefs = {
  readonly interiorDoors: Map<string, { set(open: number): void }>;
  /** Objects with a restoration-driven water look (surfaces, channels, falls). */
  readonly water: { apply(level: number): void }[];
  /** Meshes of falling water (Phase 7D effect anchors read their bounds). */
  readonly waterfalls: THREE.Object3D[];
  /** Moving machinery roots (rotors, conveyors, cranes) for cinematic focus. */
  readonly machinery: THREE.Object3D[];
  /** Haven's tower elevator (null on every other island). */
  elevator: ElevatorRig | null;
};

export type IslandBuildResult = {
  readonly merged: Map<MaterialKey, THREE.BufferGeometry>;
  readonly interiors: Map<string, { readonly merged: Map<MaterialKey, THREE.BufferGeometry>; readonly objects: THREE.Object3D[] }>;
  readonly sets: InstanceSet[];
  readonly animators: IslandAnimator[];
  readonly objects: THREE.Object3D[];
  readonly trees: GeneratedTree[];
  readonly rocks: GeneratedRock[];
  readonly occluders: Occluder[];
  readonly effects: IslandEffectRefs;
};

/**
 * The toolkit every archetype uses to describe its contents. Static parts are
 * merged per material (one draw call each); restoration-reactive details are
 * instanced; moving machinery is registered as animators.
 */
export class IslandKit {
  readonly rng: SeededRandom;
  private readonly merge = new MergeBuffer<MaterialKey>();
  private readonly pendingSets: PendingSet[] = [];
  private readonly setsByKey = new Map<string, InstanceSetBuilder>();
  private readonly animators: IslandAnimator[] = [];
  private readonly objects: THREE.Object3D[] = [];
  private readonly interiorBuffers = new Map<string, MergeBuffer<MaterialKey>>();
  private readonly interiorObjects = new Map<string, THREE.Object3D[]>();
  private activeInterior: string | null = null;
  private readonly reservations: Reservation[] = [];
  private readonly trees: GeneratedTree[] = [];
  private readonly rocks: GeneratedRock[] = [];
  private readonly occluders: Occluder[] = [];
  readonly effects: IslandEffectRefs = { water: [], waterfalls: [], machinery: [], elevator: null, interiorDoors: new Map() };

  constructor(
    seed: number,
    readonly geometries: GeometryPool,
    readonly materials: IslandMaterials,
    readonly shape: TerrainShape,
    readonly blueprint: IslandBlueprint,
  ) {
    this.rng = new SeededRandom(seed).fork('content');
    // Keep the four port bays clear.
    for (const [x, z] of [
      [0, -1],
      [1, 0],
      [0, 1],
      [-1, 0],
    ] as const) {
      this.reservations.push({ x: x * ISLAND_RADIUS * 0.9, z: z * ISLAND_RADIUS * 0.9, r: 0.55 });
    }
    // Everything the blueprint places is reserved up front, so scattered decoration never collides with it.
    for (const s of blueprint.structures) {
      this.reservations.push({ x: s.x, z: s.z, r: Math.hypot(s.width, s.depth) * 0.5 + 0.03 });
      this.occluders.push({ x: s.x, z: s.z, radius: Math.hypot(s.width, s.depth) * 0.55 + 0.05, strength: s.kind.startsWith('field') ? 0.25 : 0.85 });
    }
    for (const clearing of blueprint.navigation.keepClear) this.reservations.push({ x: clearing.x, z: clearing.z, r: clearing.radius });
    for (const body of blueprint.water.bodies) if (!body.inCliff) this.reservations.push({ x: body.x, z: body.z, r: body.radius + 0.06 });
    for (const road of blueprint.roads) {
      if (road.kind === 'plaza') {
        const c = road.points[0];
        if (c) this.reservations.push({ x: c.x, z: c.z, r: road.width + 0.04 });
        continue;
      }
      this.reserveLine(road.points, road.width / 2 + 0.03, road.closed);
    }
    for (const course of blueprint.water.courses) this.reserveLine(course.points, course.width / 2 + 0.05, false);
  }

  /** Ground height at island-local (x, z) – shared with blueprints and navigation. */
  ground(x: number, z: number): number {
    return surfaceHeight(this.blueprint.terrain, x, z);
  }

  slope(x: number, z: number): number {
    return surfaceSlope(this.blueprint.terrain, x, z);
  }

  /** Reserves a corridor along a polyline (roads, channels). */
  reserveLine(points: readonly { x: number; z: number }[], radius: number, closed: boolean): void {
    const count = closed ? points.length : points.length - 1;
    for (let i = 0; i < count; i += 1) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      if (!a || !b) continue;
      const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / (radius * 1.2)));
      for (let k = 0; k <= n; k += 1) {
        const t = k / n;
        this.reservations.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, r: radius });
      }
    }
  }

  /** Records a tree for metadata (bird perches) and baked contact shadow. */
  recordTree(x: number, z: number, height: number, radius: number): void {
    this.trees.push({ x, z, top: { x, y: this.ground(x, z) + height, z }, radius });
    this.occluders.push({ x, z, radius: radius * 1.1, strength: 0.6 });
  }

  recordRock(x: number, z: number, radius: number, height: number): void {
    this.rocks.push({ x, z, radius, top: this.ground(x, z) + height });
  }

  occlude(x: number, z: number, radius: number, strength: number): void {
    this.occluders.push({ x, z, radius, strength });
  }

  /** Adds a static primitive merged into the island's per-material mesh. */
  part(
    material: MaterialKey,
    geometry: GeometryKey,
    x: number,
    y: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    rotY = 0,
    rotX = 0,
    rotZ = 0,
  ): void {
    this.merge.add(material, this.geometries.get(geometry), compose(x, y, z, sx, sy, sz, rotY, rotX, rotZ));
  }

  /** Adds a static primitive with an explicit matrix (e.g. nested transforms). */
  partMatrix(material: MaterialKey, geometry: GeometryKey | THREE.BufferGeometry, matrix: THREE.Matrix4): void {
    const geo = typeof geometry === 'string' ? this.geometries.get(geometry) : geometry;
    if (this.activeInterior) this.interiorBuffer(this.activeInterior).add(material, geo, matrix);
    else this.merge.add(material, geo, matrix);
  }

  /** Collects a building's cached render layer while its shell remains in the normal island batch. */
  captureInterior<T>(id: string, build: () => T): T {
    const previous = this.activeInterior;
    this.activeInterior = id;
    try { return build(); } finally { this.activeInterior = previous; }
  }

  private interiorBuffer(id: string): MergeBuffer<MaterialKey> {
    let buffer = this.interiorBuffers.get(id);
    if (!buffer) { buffer = new MergeBuffer<MaterialKey>(); this.interiorBuffers.set(id, buffer); }
    return buffer;
  }

  /**
   * Begins an instanced detail set. `stagger` spreads appearance thresholds
   * across instances; `detail` decides which graphics qualities draw it.
   */
  instances(
    material: MaterialKey,
    geometry: GeometryKey,
    growth: Growth,
    stagger = 0.4,
    detail: DetailTier = 'core',
    role: InstanceRole = 'decor',
  ): InstanceSetBuilder {
    // Identical sets share one InstancedMesh (one draw call) however many props add to them.
    const key = `${material}|${geometry}|${JSON.stringify(growth)}|${stagger}|${detail}|${role}`;
    const existing = this.setsByKey.get(key);
    if (existing) return existing;
    const builder = new InstanceSetBuilder(this.rng.fork(`set-${this.pendingSets.length}`), stagger);
    this.pendingSets.push({ geometry, material, growth, builder, detail, role });
    this.setsByKey.set(key, builder);
    return builder;
  }

  animate(animator: IslandAnimator): void {
    this.animators.push(animator);
  }

  /** Adds a standalone object (used for moving parts) to the island content. */
  object(object: THREE.Object3D): void {
    if (this.activeInterior) {
      const objects = this.interiorObjects.get(this.activeInterior) ?? [];
      objects.push(object);
      this.interiorObjects.set(this.activeInterior, objects);
    } else this.objects.push(object);
  }

  /** Keeps an interactive exterior fixture visible while its building's interior batch is hidden. */
  exteriorObject(object: THREE.Object3D): void {
    this.objects.push(object);
  }

  /** Builds a merged geometry from a sub-builder for use in a separate moving mesh. */
  subMerge(fill: (add: (geometry: GeometryKey, matrix: THREE.Matrix4) => void) => void): THREE.BufferGeometry {
    const buffer = new MergeBuffer<'part'>();
    fill((geometry, matrix) => buffer.add('part', this.geometries.get(geometry), matrix));
    const built = buffer.build().get('part');
    return built ?? new THREE.BufferGeometry();
  }

  reserve(x: number, z: number, r: number): void {
    this.reservations.push({ x, z, r });
  }

  isFree(x: number, z: number, r: number): boolean {
    return this.reservations.every((res) => Math.hypot(res.x - x, res.z - z) > res.r + r);
  }

  /** Deterministic rejection sampling of free points on the island surface. */
  scatter(options: ScatterOptions): { x: number; z: number }[] {
    const points: { x: number; z: number }[] = [];
    const margin = options.margin ?? 0.86;
    const clearance = options.clearance ?? 0.05;
    let attempts = 0;
    while (points.length < options.count && attempts < options.count * 40) {
      attempts += 1;
      const theta = this.rng.range(0, Math.PI * 2);
      const radius = Math.sqrt(this.rng.next()) * ISLAND_RADIUS * 1.15;
      const x = Math.cos(theta) * radius;
      const z = Math.sin(theta) * radius;
      if (!this.shape.isInside(x, z, margin)) continue;
      if (!this.isFree(x, z, clearance)) continue;
      if (options.maxSlope !== undefined && this.slope(x, z) > options.maxSlope) continue;
      if (points.some((p) => Math.hypot(p.x - x, p.z - z) < options.minSpacing)) continue;
      if (options.density && this.rng.next() > options.density(x, z)) continue;
      points.push({ x, z });
      if (options.reserve !== undefined) this.reserve(x, z, options.reserve);
    }
    return points;
  }

  finalize(): IslandBuildResult {
    const sets = this.pendingSets
      .filter((pending) => pending.builder.matrices.length > 0)
      .map(
        (pending) =>
          new InstanceSet(
            this.geometries.get(pending.geometry),
            this.materials.get(pending.material),
            pending.builder.matrices,
            pending.builder.offsets,
            pending.growth,
            pending.detail,
            pending.role,
          ),
      );
    return {
      merged: this.merge.build(),
      interiors: new Map([...this.interiorBuffers].map(([id, buffer]) => [id, { merged: buffer.build(), objects: this.interiorObjects.get(id) ?? [] }])),
      sets,
      animators: this.animators,
      objects: this.objects,
      trees: this.trees,
      rocks: this.rocks,
      occluders: this.occluders,
      effects: this.effects,
    };
  }
}

/** Contract implemented by every island archetype module. */
export type ArchetypeBuilder = {
  /** Populates the island surface from kit.blueprint. Must be deterministic given kit.rng. */
  build(kit: IslandKit, env: ArchetypeEnvironment): void;
};

/** Extra services an archetype may need beyond the kit (custom shaders, shared time). */
export type ArchetypeEnvironment = {
  readonly disposables: { dispose(): void }[];
};
