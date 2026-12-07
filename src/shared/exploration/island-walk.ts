import { interiorsOf, interiorPoint, interiorFloor, type InteriorDoor } from './interiors.ts';
import type { IslandBlueprint, WalkSurface } from '../island-design/blueprint-types.ts';
import { createIslandShape, surfaceHeight, type IslandShape } from '../island-design/island-terrain.ts';
import { ROOF_THICKNESS, ROOM_HEIGHT, towerBoxes, watchtowerOf } from '../island-design/watchtower.ts';
import type { IslandArchetype } from '../world-types.ts';

/**
 * Phase 7E.1: lightweight collision for ground-level exploration, built once
 * per island from the Phase 7A blueprint (island-local space). Buildings and
 * machinery are oriented boxes from their footprints; water bodies, rocks and
 * tree trunks are circles; the walkable area is the island's own perimeter
 * with a safety margin. Movement is swept in short sub-steps with push-out
 * sliding, so the camera never tunnels through anything, never enters an
 * unmodelled interior and never leaves the island. No scene meshes are
 * ray-cast at runtime.
 */

/**
 * `top` is the absolute height of the obstacle (island-local y). A walker on the ground is blocked whatever the
 * height. `clearAbove` (Phase 7G.1.2) is for walkers standing on an elevated deck or stair: once their feet are at
 * or above it they are over the obstacle (a tree trunk below a bridge, the lobby of the watchtower under its deck).
 * `floor` is the opposite: an obstacle that only exists for walkers whose feet are at or above it (the watchtower's
 * observation room stands on the deck; someone on the ground below walks through the place where it is).
 */
export type CollisionCircle = { readonly id: string; readonly x: number; readonly z: number; readonly r: number; readonly top: number; readonly clearAbove?: number; readonly floor?: number };
/** Oriented box: centre, half extents and the structure's yaw (three.js rotation.y convention). */
export type CollisionBox = { disabled?: boolean; readonly id: string; readonly x: number; readonly z: number; readonly hw: number; readonly hd: number; readonly cos: number; readonly sin: number; readonly top: number; readonly clearAbove?: number; readonly floor?: number };

/**
 * Phase 7G.2: a person, animal or vehicle standing near the walker (island-local circle and the height of the ground
 * they stand on). Refreshed every frame by whoever runs the civilization; it only blocks a walker on the same level.
 */
export type CrowdCircle = { x: number; z: number; r: number; y: number };

export type TreeObstacle = { readonly x: number; readonly z: number; readonly radius: number; readonly top?: { readonly y: number } };

/** A walker's place: island-local x/z and, once known, the height of the surface under their feet. */
export type WalkPoint = { x: number; z: number; y?: number };

export type WalkWorld = {
  readonly interiorDoors: (InteriorDoor & { collider: CollisionBox })[];
  readonly archetype: IslandArchetype;
  readonly blueprint: IslandBlueprint;
  readonly shape: IslandShape;
  readonly circles: readonly CollisionCircle[];
  readonly boxes: readonly CollisionBox[];
  /**
   * Walkable surfaces that are not part of the blueprint: the pedestrian bridges that touch this island, in this
   * island's local space (Phase 7G.1.3). Replaced whenever the bridges change; empty when there are none.
   */
  extraSurfaces: readonly WalkSurface[];
  /** The moving people, animals and vehicles close to the walker (see `CrowdCircle`). Empty unless the civilization fills it. */
  crowd: CrowdCircle[];
  /** Where exploration starts and where "return to entrance" goes (always a safe point). */
  readonly entrance: { readonly x: number; readonly z: number; readonly heading: number };
};

/** Camera collision radius (island units; a person is 0.19 tall). */
export const WALK_RADIUS = 0.05;
/** Eye height above the ground. */
export const EYE_HEIGHT = 0.15;
/** Share of the perimeter radius that is walkable (keeps the camera off the cliff edge). */
export const WALK_BOUNDARY = 0.82;
/** Steepest climb allowed (rise over run); steeper ground acts as a wall. Stairs on Haven's hill stay walkable. */
export const MAX_SLOPE = 1.15;
/** Longest sub-step of a sweep. Smaller than any obstacle, so nothing can be skipped. */
export const SWEEP_STEP = 0.012;
/** Basin walls, curbs and banks around open water (beyond the water radius). */
export const WATER_MARGIN = 0.08;
/** Smallest trunk radius used for trees. */
const TRUNK_MIN = 0.045;

/** Preferred entrances (island-local), tried in order; the first safe one wins. */
const ENTRANCES: Readonly<Record<IslandArchetype, readonly { x: number; z: number; heading: number }[]>> = {
  residential: [{ x: 1.4, z: 0.14, heading: -Math.PI / 2 }, { x: 0.22, z: 0.8, heading: Math.PI }],
  power: [{ x: 0.39, z: 1.42, heading: Math.PI }, { x: 0.36, z: -0.2, heading: Math.PI }],
  water: [{ x: 0.1, z: 1.38, heading: Math.PI }, { x: 0.55, z: 0.1, heading: Math.PI }],
  farm: [{ x: 1.42, z: 0.12, heading: -Math.PI / 2 }, { x: 0, z: 0.75, heading: Math.PI }],
  factory: [{ x: 1.42, z: -0.05, heading: -Math.PI / 2 }, { x: -0.2, z: 0.32, heading: Math.PI }],
  forest: [{ x: -1.42, z: 0.12, heading: Math.PI / 2 }, { x: 0.2, z: 1.0, heading: Math.PI }],
};

export function groundHeight(world: Pick<WalkWorld, 'blueprint'>, x: number, z: number): number {
  return interiorFloor(world.blueprint, x, z, surfaceHeight(world.blueprint.terrain, x, z));
}

/** Highest step a walker climbs without a slope (a stair tread, the lip of a deck or a bridge platform). */
export const STEP_UP = 0.1;
/**
 * A walker follows a surface up only as far as one stride of a steep stair rises: a ramp segment that is higher than this above the
 * feet (the landing ahead of a flight, the flight above a lower one) is not the floor yet, so the height never jumps.
 */
export const SURFACE_STEP = 0.015;
/** Steepest drop (fall over run) allowed along a stair, deck or bridge: a drop beyond this is an edge, and the walker slides along it. */
export const MAX_DROP = 1.15;
/** A surface counts as "under the feet" when it is this close to the walker's feet or below. */
export const SURFACE_TOLERANCE = 0.12;

type FloorWorld = { readonly blueprint: IslandBlueprint; readonly shape?: IslandShape | undefined; readonly extraSurfaces?: readonly WalkSurface[] | undefined };

/** The floor under a walker: its height, and whether it is a deck, stair or bridge (`on`) rather than the terrain. */
export type Floor = { y: number; on: boolean };

/** Result of looking for the nearest point of a surface: the point kept inside it, its height, and how far away. */
type Nearest = { x: number; z: number; y: number; d: number };

const nearestScratch: Nearest = { x: 0, z: 0, y: 0, d: 0 };

/** Best levels found under one point: from segments whose own strip contains it (`inside`) and from the rounded ends of segments (`any`). */
type Levels = { inside: number; any: number };

/**
 * Adds the levels of a surface at (x, z) that are no higher than `limit` to `levels`. A ramp can pass over itself (a
 * stair that doubles back above its lower flight, at least a head's height apart, far more than SURFACE_STEP) and the
 * strips of neighbouring segments overlap at corners, so every segment is considered. The level of a segment past its
 * ends (its rounded cap) only counts when nothing better is there: that way the floor meets the next segment of a
 * stair exactly where it starts, with no early step up to a landing that is slightly higher.
 */
function collectLevels(surface: WalkSurface, x: number, z: number, limit: number, levels: Levels): void {
  if (surface.kind === 'disk') {
    if (Math.hypot(x - surface.x, z - surface.z) <= surface.radius && surface.y <= limit) {
      if (surface.y > levels.inside) levels.inside = surface.y;
      if (surface.y > levels.any) levels.any = surface.y;
    }
    return;
  }
  const points = surface.points;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    if (!a || !b) continue;
    const ex = b.x - a.x;
    const ez = b.z - a.z;
    const len2 = ex * ex + ez * ez;
    const raw = len2 > 1e-12 ? ((x - a.x) * ex + (z - a.z) * ez) / len2 : 0;
    const t = Math.max(0, Math.min(1, raw));
    if (Math.hypot(x - (a.x + ex * t), z - (a.z + ez * t)) > surface.halfWidth) continue;
    const level = a.y + (b.y - a.y) * t;
    if (level > limit) continue;
    if (level > levels.any) levels.any = level;
    if (raw >= 0 && raw <= 1 && level > levels.inside) levels.inside = level;
  }
}

const levelsScratch: Levels = { inside: -Infinity, any: -Infinity };

/**
 * Nearest point of a walkable surface to (x, z), clamped onto the surface (a disk's rim, a ramp's strip edge), only
 * among the parts of it within `SURFACE_TOLERANCE` of height `y`. Returns false when no part is that close in height.
 */
function nearestOnSurface(surface: WalkSurface, x: number, z: number, y: number, out: Nearest): boolean {
  if (surface.kind === 'disk') {
    if (Math.abs(surface.y - y) > SURFACE_TOLERANCE) return false;
    const dx = x - surface.x;
    const dz = z - surface.z;
    const d = Math.hypot(dx, dz);
    const k = d > surface.radius ? (surface.radius - 1e-6) / d : 1;
    out.x = surface.x + dx * k;
    out.z = surface.z + dz * k;
    out.y = surface.y;
    out.d = Math.max(0, d - surface.radius);
    return true;
  }
  let best = Infinity;
  let bx = x;
  let bz = z;
  let by = 0;
  const points = surface.points;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    if (!a || !b) continue;
    const ex = b.x - a.x;
    const ez = b.z - a.z;
    const len2 = ex * ex + ez * ez;
    const t = len2 > 1e-12 ? Math.max(0, Math.min(1, ((x - a.x) * ex + (z - a.z) * ez) / len2)) : 0;
    const level = a.y + (b.y - a.y) * t;
    if (Math.abs(level - y) > SURFACE_TOLERANCE) continue;
    const qx = a.x + ex * t;
    const qz = a.z + ez * t;
    const d = Math.hypot(x - qx, z - qz);
    if (d < best) {
      best = d;
      bx = qx;
      bz = qz;
      by = level;
    }
  }
  if (best === Infinity) return false;
  const k = best > surface.halfWidth ? (surface.halfWidth - 1e-6) / best : 1;
  out.x = bx + (x - bx) * k;
  out.z = bz + (z - bz) * k;
  out.y = by;
  out.d = Math.max(0, best - surface.halfWidth);
  return true;
}

function eachSurface(world: FloorWorld, visit: (surface: WalkSurface) => void): void {
  for (const surface of world.blueprint.navigation.surfaces) visit(surface);
  if (world.extraSurfaces) for (const surface of world.extraSurfaces) visit(surface);
}

function hasSurfaces(world: FloorWorld): boolean {
  return world.blueprint.navigation.surfaces.length > 0 || (world.extraSurfaces?.length ?? 0) > 0;
}

/** True outside the island's rim: there is no ground there, only a bridge can be stood on. */
function isVoid(world: FloorWorld, x: number, z: number): boolean {
  return world.shape !== undefined && Math.hypot(x, z) > world.shape.radiusAt(Math.atan2(z, x));
}

/**
 * Terrain height at (x, z), or -Infinity beyond the island's rim (open air: a bridge there is the only floor).
 */
export function groundOrVoid(world: FloorWorld, x: number, z: number): number {
  return isVoid(world, x, z) ? -Infinity : interiorFloor(world.blueprint, x, z, surfaceHeight(world.blueprint.terrain, x, z));
}

/**
 * The floor at (x, z) for a walker whose feet are at `ref` (default: the ground there). A deck, stair or bridge
 * counts only when it is within a step of the walker's feet, so a person under a deck stays on the ground and one
 * standing on it stays on it. Without elevated surfaces this is just the terrain height.
 */
export function floorAt(world: FloorWorld, x: number, z: number, ref?: number, out: Floor = { y: 0, on: false }): Floor {
  const ground = groundOrVoid(world, x, z);
  out.y = ground;
  out.on = false;
  if (!hasSurfaces(world)) return out;
  const feet = ref ?? ground;
  const limit = feet + SURFACE_STEP;
  levelsScratch.inside = -Infinity;
  levelsScratch.any = -Infinity;
  eachSurface(world, (surface) => collectLevels(surface, x, z, limit, levelsScratch));
  const best = levelsScratch.inside > -Infinity ? levelsScratch.inside : levelsScratch.any;
  if (best >= ground - 1e-9 && best > -Infinity) {
    out.y = best;
    out.on = true;
  }
  return out;
}

/** Height of the floor at (x, z) for a walker whose feet are at `ref`. */
export function walkHeight(world: FloorWorld, x: number, z: number, ref?: number): number {
  return floorAt(world, x, z, ref).y;
}

/** True when the walker is standing on a deck, stair or bridge (not the terrain). */
export function isElevated(world: FloorWorld, x: number, z: number, y: number | undefined): boolean {
  return y !== undefined && floorAt(world, x, z, y).on;
}

/**
 * Where the camera's feet are. On a deck, stair or bridge it is the surface itself (exact, so there is no bob or step
 * as the walker turns); on terrain it is the highest ground under the camera's footprint, so it never dips into a
 * slope. `ref` is the walker's feet.
 */
export function eyeGround(world: FloorWorld, x: number, z: number, ref?: number): number {
  const here = floorAt(world, x, z, ref);
  if (here.on && Number.isFinite(here.y) && here.y > surfaceHeight(world.blueprint.terrain, x, z) + 0.02) return here.y;
  if (!Number.isFinite(here.y)) return ref ?? 0;
  const r = WALK_RADIUS;
  return Math.max(here.y, walkHeight(world, x + r, z, ref), walkHeight(world, x - r, z, ref), walkHeight(world, x, z + r, ref), walkHeight(world, x, z - r, ref));
}

export function boundaryRadius(world: Pick<WalkWorld, 'shape'>, x: number, z: number): number {
  return world.shape.radiusAt(Math.atan2(z, x)) * WALK_BOUNDARY;
}

export function insideBoundary(world: Pick<WalkWorld, 'shape'>, x: number, z: number): boolean {
  return Math.hypot(x, z) <= boundaryRadius(world, x, z) + 1e-9;
}

/** Builds the collision world for one island. `trees` are the generated trees of the live island view. */
export type RockObstacle = { readonly x: number; readonly z: number; readonly radius: number; readonly top: number };

export function buildWalkWorld(blueprint: IslandBlueprint, seed: number, trees: readonly TreeObstacle[] = [], rocks: readonly RockObstacle[] = []): WalkWorld {
  const shape = createIslandShape(blueprint.terrain, seed);
  const boxes: CollisionBox[] = [];
  const circles: CollisionCircle[] = [];
  const interiorDoors: WalkWorld['interiorDoors'] = [];
  const rooms = interiorsOf(blueprint);
  for (const s of blueprint.structures) {
    const room = rooms.find(r => r.structure.id === s.id);
    if (room) {
      for (const part of room.parts) {
        const p = interiorPoint(s, part.x, part.y, part.z);
        boxes.push({id:s.id+':'+part.id,x:p.x,z:p.z,hw:part.w/2,hd:part.d/2,cos:Math.cos(s.rotation),sin:Math.sin(s.rotation),top:part.y+part.h});
      }
      const p=interiorPoint(s,room.doorX,room.floor,s.depth/2);
      const collider: CollisionBox={id:s.id+':door',x:p.x,z:p.z,hw:room.doorWidth/2,hd:0.007,cos:Math.cos(s.rotation),sin:Math.sin(s.rotation),top:room.floor+0.19};
      boxes.push(collider); interiorDoors.push({room,collider,open:0,target:0});
      continue;
    }
    // Every structure is open above its own top, so a walker on a deck passes over the lookout below it.
    // The watchtower is not a solid block: its lobby, elevator car and observation room are walls (`towerBoxes`).
    if (s.kind === 'watchtower') {
      const tower = watchtowerOf(blueprint);
      if (!tower) continue;
      const set = towerBoxes();
      // On the ground the lobby wall and the car are solid and a walker on the deck passes over them; on the deck the room wall and the car are solid.
      for (const b of set.ground) boxes.push({ ...b, top: tower.deckY, clearAbove: tower.deckY - STEP_UP });
      for (const b of set.deck) boxes.push({ ...b, top: tower.deckY + ROOM_HEIGHT + ROOF_THICKNESS, floor: tower.deckY - STEP_UP });
      continue;
    }
    boxes.push({ id: s.id, x: s.x, z: s.z, hw: s.width / 2, hd: s.depth / 2, cos: Math.cos(s.rotation), sin: Math.sin(s.rotation), top: s.y + s.height, clearAbove: s.y + s.height });
  }
  const structureIds = new Set(blueprint.structures.map((s) => s.id));
  // Open water on the island top collides at its visible edge (basin walls, curbs and banks included).
  for (const w of blueprint.water.bodies) if (!w.inCliff) circles.push({ id: w.id, x: w.x, z: w.z, r: w.radius + WATER_MARGIN, top: w.level + 0.03 });
  // Navigation obstacles that are not buildings or water (rocks, monuments…).
  for (const o of blueprint.navigation.obstacles) {
    if (structureIds.has(o.id) || circles.some((c) => c.id === o.id)) continue;
    circles.push({ id: o.id, x: o.x, z: o.z, r: o.radius, top: surfaceHeight(blueprint.terrain, o.x, o.z) + 0.35 });
  }
  trees.forEach((t, i) => {
    const top = t.top?.y ?? surfaceHeight(blueprint.terrain, t.x, t.z) + 0.8;
    circles.push({ id: `tree-${i}`, x: t.x, z: t.z, r: Math.max(TRUNK_MIN, t.radius * 0.4), top, clearAbove: top });
  });
  rocks.forEach((r, i) => circles.push({ id: `rock-${i}`, x: r.x, z: r.z, r: r.radius, top: r.top, clearAbove: r.top }));
  const partial: Omit<WalkWorld, 'entrance'> = { archetype: blueprint.archetype, blueprint, shape, circles, boxes, interiorDoors, extraSurfaces: [], crowd: [] };
  const entrance = findEntrance(partial);
  return { ...partial, entrance };
}

/** Distance from a point to the box surface (negative inside), and the outward push direction. */
function boxContact(box: CollisionBox, x: number, z: number, out: { d: number; nx: number; nz: number }): void {
  const dx = x - box.x;
  const dz = z - box.z;
  // World → box-local (inverse of three.js rotation.y).
  const lx = dx * box.cos - dz * box.sin;
  const lz = dx * box.sin + dz * box.cos;
  const qx = Math.abs(lx) - box.hw;
  const qz = Math.abs(lz) - box.hd;
  let nlx: number;
  let nlz: number;
  if (qx > 0 || qz > 0) {
    const ox = Math.max(qx, 0);
    const oz = Math.max(qz, 0);
    const len = Math.hypot(ox, oz);
    out.d = len;
    nlx = (ox / (len || 1)) * Math.sign(lx || 1);
    nlz = (oz / (len || 1)) * Math.sign(lz || 1);
  } else if (qx > qz) {
    out.d = qx;
    nlx = Math.sign(lx || 1);
    nlz = 0;
  } else {
    out.d = qz;
    nlx = 0;
    nlz = Math.sign(lz || 1);
  }
  // Box-local normal → world.
  out.nx = nlx * box.cos + nlz * box.sin;
  out.nz = -nlx * box.sin + nlz * box.cos;
}

const contact = { d: 0, nx: 0, nz: 0 };
/** A walker whose feet are within this of someone's ground is on their level. */
const CROWD_LEVEL = 0.12;

/** True when an obstacle stops a walker whose feet are at `y` (`elevated`: standing on a deck or a stair). */
function blocks(o: { readonly clearAbove?: number; readonly floor?: number }, y: number, elevated: boolean): boolean {
  if (o.floor !== undefined && y < o.floor) return false;
  return !(elevated && o.clearAbove !== undefined && y >= o.clearAbove);
}

/**
 * Smallest clearance between a camera at (x, z) and any obstacle (negative = overlapping). `y` is the walker's feet:
 * obstacles under a deck or a stair do not count for someone standing on it.
 */
export function clearance(world: Pick<WalkWorld, 'circles' | 'boxes'> & Partial<Pick<WalkWorld, 'blueprint' | 'shape' | 'extraSurfaces'>>, x: number, z: number, y?: number): number {
  const elevated = world.blueprint !== undefined && isElevated({ blueprint: world.blueprint, shape: world.shape, extraSurfaces: world.extraSurfaces }, x, z, y);
  const feet = y ?? 0;
  let best = Infinity;
  for (const c of world.circles) if (blocks(c, feet, elevated)) best = Math.min(best, Math.hypot(x - c.x, z - c.z) - c.r);
  for (const b of world.boxes) {
    if (b.disabled) continue;
    if (!blocks(b, feet, elevated)) continue;
    boxContact(b, x, z, contact);
    best = Math.min(best, contact.d);
  }
  return best - WALK_RADIUS;
}

/**
 * Clearance of a floating camera (tours, cinematics) at height `y`: obstacles
 * whose top is below the camera are ignored, so flying over a field or a pond
 * is fine while passing through a wall or a tank is not.
 */
export function clearanceAt(world: Pick<WalkWorld, 'circles' | 'boxes'>, x: number, y: number, z: number): number {
  let best = Infinity;
  for (const c of world.circles) if (c.top > y - 0.04 && (c.floor === undefined || y >= c.floor - 0.04)) best = Math.min(best, Math.hypot(x - c.x, z - c.z) - c.r);
  for (const b of world.boxes) {
    if (b.disabled) continue;
    if (b.top <= y - 0.04) continue;
    if (b.floor !== undefined && y < b.floor - 0.04) continue;
    boxContact(b, x, z, contact);
    best = Math.min(best, contact.d);
  }
  return best - WALK_RADIUS;
}

/** True when the camera can stand at (x, z): inside the walkable area and touching nothing. `y` = the walker's feet. */
export function isSafe(world: WalkWorld, x: number, z: number, y?: number): boolean {
  // On a deck or a stair the cliff boundary does not apply: the surface itself is the limit (and is validated to stay on the island).
  const elevated = isElevated(world, x, z, y);
  return (elevated || insideBoundary(world, x, z)) && clearance(world, x, z, y) >= -1e-6;
}

/** Pushes a point out of every obstacle and back inside the boundary (a few relaxation passes). */
function resolve(world: WalkWorld, p: WalkPoint, y: number): void {
  for (let pass = 0; pass < 4; pass += 1) {
    let moved = false;
    const elevated = isElevated(world, p.x, p.z, y);
    // Someone standing on the same level is a body to walk round, not through.
    for (const c of world.crowd) {
      if (Math.abs(c.y - y) > CROWD_LEVEL) continue;
      const dx = p.x - c.x;
      const dz = p.z - c.z;
      const d = Math.hypot(dx, dz);
      const min = c.r + WALK_RADIUS;
      if (d < min) {
        const nx = d > 1e-6 ? dx / d : 1;
        const nz = d > 1e-6 ? dz / d : 0;
        p.x = c.x + nx * (min + 1e-4);
        p.z = c.z + nz * (min + 1e-4);
        moved = true;
      }
    }
    for (const c of world.circles) {
      if (!blocks(c, y, elevated)) continue;
      const dx = p.x - c.x;
      const dz = p.z - c.z;
      const d = Math.hypot(dx, dz);
      const min = c.r + WALK_RADIUS;
      if (d < min) {
        const nx = d > 1e-6 ? dx / d : 1;
        const nz = d > 1e-6 ? dz / d : 0;
        p.x = c.x + nx * (min + 1e-4);
        p.z = c.z + nz * (min + 1e-4);
        moved = true;
      }
    }
    for (const b of world.boxes) {
    if (b.disabled) continue;
      if (!blocks(b, y, elevated)) continue;
      boxContact(b, p.x, p.z, contact);
      if (contact.d < WALK_RADIUS) {
        const push = WALK_RADIUS - contact.d + 1e-4;
        p.x += contact.nx * push;
        p.z += contact.nz * push;
        moved = true;
      }
    }
    if (!elevated) {
      const r = Math.hypot(p.x, p.z);
      const limit = boundaryRadius(world, p.x, p.z);
      if (r > limit) {
        const k = (limit - 1e-4) / r;
        p.x *= k;
        p.z *= k;
        moved = true;
      }
    }
    if (!moved) return;
  }
}

export type WalkResult = { readonly blocked: boolean; readonly moved: number };

type StepOutcome = 'moved' | 'blocked' | 'steep' | 'edge';

/**
 * Tries one short step from `p` (feet at `y`); fills `next` with the resolved position and its floor height.
 * 'edge' means the step leaves a deck, stair or bridge into a drop (or open air).
 */
const stepFloor: Floor = { y: 0, on: false };

function tryStep(world: WalkWorld, p: WalkPoint, y: number, sx: number, sz: number, next: WalkPoint & { y: number }): StepOutcome {
  const rawX = p.x + sx;
  const rawZ = p.z + sz;
  next.x = rawX;
  next.z = rawZ;
  const fromSurface = isElevated(world, p.x, p.z, y);
  resolve(world, next, y);
  const run = Math.hypot(next.x - p.x, next.z - p.z);
  if (run < 1e-7) return 'blocked';
  const floor = floorAt(world, next.x, next.z, y, stepFloor);
  // Stepping off the side of a bridge onto the rim of the island (outside the walkable boundary) is a wall, not a shove back inland.
  if (fromSurface && !floor.on && !insideBoundary(world, rawX, rawZ)) {
    next.x = rawX;
    next.z = rawZ;
    next.y = floor.y;
    return 'edge';
  }
  next.y = floor.y;
  const rise = next.y - y;
  // Open air under the step: only a surface could be stood on, and there is none.
  if (!Number.isFinite(next.y)) return 'edge';
  // Too steep (a cliff step or a rock face): treat as a wall. A surface never rises more than SURFACE_STEP at once.
  if (!floor.on && rise > MAX_SLOPE * run + 0.004) return 'steep';
  // The edge of a deck, stair or bridge: stepping off would be a fall, so it is a wall too.
  // Stepping down onto another part of a stair or deck (the landing's edge onto the next flight) is a step, not a fall.
  if (isElevated(world, p.x, p.z, y) && -rise > MAX_DROP * run + 0.02 && !(floor.on && -rise <= STEP_UP)) return 'edge';
  return 'moved';
}

/**
 * Where a step that ran off the edge of a surface ends instead: the nearest point of the surface the walker is
 * standing on. Walking along an edge therefore slides smoothly (like any wall), with no stopping and no jitter.
 */
function slideAlongSurface(world: WalkWorld, x: number, z: number, y: number, out: WalkPoint & { y: number }): boolean {
  let bestD = Infinity;
  const consider = (surface: WalkSurface): void => {
    if (!nearestOnSurface(surface, x, z, y, nearestScratch)) return;
    const near = nearestScratch;
    if (near.d >= bestD) return;
    bestD = near.d;
    out.x = near.x;
    out.z = near.z;
    out.y = near.y;
  };
  eachSurface(world, consider);
  return Number.isFinite(bestD);
}

/**
 * Moves `p` by (dx, dz) with swept collision: short sub-steps, push-out sliding
 * along walls, the island boundary and a slope limit. Mutates `p` (including
 * its floor height `y`, which follows decks, stairs and bridges).
 */
export function walk(world: WalkWorld, p: WalkPoint, dx: number, dz: number): WalkResult {
  const total = Math.hypot(dx, dz);
  if (!Number.isFinite(total) || total < 1e-7) return { blocked: false, moved: 0 };
  const steps = Math.max(1, Math.ceil(total / SWEEP_STEP));
  const sx = dx / steps;
  const sz = dz / steps;
  let blocked = false;
  let moved = 0;
  let y = p.y ?? walkHeight(world, p.x, p.z);
  const next: WalkPoint & { y: number } = { x: 0, z: 0, y: 0 };
  const slide: WalkPoint & { y: number } = { x: 0, z: 0, y: 0 };
  for (let i = 0; i < steps; i += 1) {
    const outcome = tryStep(world, p, y, sx, sz, next);
    let chosen = next;
    if (outcome === 'edge') {
      blocked = true;
      // Slide along the edge instead of stopping dead, so the walker follows a bend in a stair or the rim of a deck.
      if (!slideAlongSurface(world, next.x, next.z, y, slide)) continue;
      chosen = slide;
    } else if (outcome !== 'moved') {
      blocked = true;
      continue;
    }
    const run = Math.hypot(chosen.x - p.x, chosen.z - p.z);
    if (run < Math.hypot(sx, sz) * 0.98) blocked = true;
    moved += run;
    p.x = chosen.x;
    p.z = chosen.z;
    y = chosen.y;
    p.y = y;
  }
  return { blocked, moved };
}

/** First safe preferred entrance, else the nearest safe point on a spiral around the island centre. */
function findEntrance(world: Omit<WalkWorld, 'entrance'>): { x: number; z: number; heading: number } {
  const full: WalkWorld = { ...world, entrance: { x: 0, z: 0, heading: 0 } };
  for (const e of ENTRANCES[world.archetype]) if (isSafe(full, e.x, e.z)) return e;
  for (const g of world.blueprint.navigation.gatherings) if (isSafe(full, g.center.x, g.center.z)) return { x: g.center.x, z: g.center.z, heading: 0 };
  const found = spiralSearch(full, 0, 0);
  return { x: found.x, z: found.z, heading: 0 };
}

/** Nearest safe point to (x, z) found on an outward spiral (the stuck-camera recovery). */
export function spiralSearch(world: WalkWorld, x: number, z: number): WalkPoint {
  if (isSafe(world, x, z)) return { x, z };
  for (let ring = 1; ring <= 60; ring += 1) {
    const r = ring * 0.03;
    const samples = 8 + ring * 2;
    for (let i = 0; i < samples; i += 1) {
      const a = (i / samples) * Math.PI * 2;
      const px = x + Math.cos(a) * r;
      const pz = z + Math.sin(a) * r;
      if (isSafe(world, px, pz)) return { x: px, z: pz };
    }
  }
  return { x: world.entrance.x, z: world.entrance.z };
}

/** Makes a position valid again (after a resize, a restored session or anything unexpected). */
export function recover(world: WalkWorld, p: WalkPoint): boolean {
  if (Number.isFinite(p.x) && Number.isFinite(p.z) && isSafe(world, p.x, p.z, p.y)) return false;
  const base = Number.isFinite(p.x) && Number.isFinite(p.z) ? p : { x: world.entrance.x, z: world.entrance.z };
  const safe = spiralSearch(world, base.x, base.z);
  p.x = safe.x;
  p.z = safe.z;
  // A recovered position is on the ground: never carry a stale deck height to a new place.
  delete p.y;
  return true;
}
