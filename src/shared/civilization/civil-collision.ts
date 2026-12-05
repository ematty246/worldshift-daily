import { surfaceHeight } from '../island-design/island-terrain.ts';
import type { IslandBlueprint } from '../island-design/blueprint-types.ts';
import { FOOT_RADIUS } from '../island-design/watchtower.ts';
import type { CivilEntity } from './civil-types.ts';

/**
 * Phase 7G.2 – character, vehicle and wildlife collision. Pure and island-local (the renderer applies the island's
 * transform, so everything here keeps working however the island is turned or moved).
 *
 * There is no physics engine and no new navigation framework. Entities still follow the blueprint's own routes; this
 * module only adds
 *   - a static field of solid footprints (circles and oriented boxes) built from the blueprint, plus the island's
 *     generated trees and rocks, held in a spatial hash;
 *   - a hash grid of the moving bodies (circles for people and deer, capsules for vehicles, one circle for the
 *     player) so a character only ever looks at its neighbours, never at every other character;
 *   - a small local steering step: a slow-down factor for whatever is ahead, and a smoothed sideways offset that moves
 *     a character round obstacles, aside for a passer-by and away from the player.
 * Grass, flowers, particles and flying animals are never obstacles.
 */

export const HUMAN_RADIUS = 0.03;
export const DEER_RADIUS = 0.05;
/** The first-person camera's radius (`WALK_RADIUS` in island-walk). */
export const PLAYER_RADIUS = 0.05;
/** Largest sideways displacement of a character from its route (island units). */
export const MAX_OFFSET = 0.12;
/** Cell width of both hash grids. */
export const CELL = 0.3;

/** Half length and half width of every vehicle kind (the models are 0.24 - 0.30 long). */
export const VEHICLE_SIZE: Readonly<Record<string, { readonly halfLength: number; readonly halfWidth: number }>> = {
  car: { halfLength: 0.12, halfWidth: 0.055 },
  van: { halfLength: 0.13, halfWidth: 0.06 },
  pickup: { halfLength: 0.135, halfWidth: 0.06 },
  truck: { halfLength: 0.15, halfWidth: 0.065 },
  tractor: { halfLength: 0.11, halfWidth: 0.07 },
  forklift: { halfLength: 0.12, halfWidth: 0.05 },
  cart: { halfLength: 0.12, halfWidth: 0.05 },
};
const FALLBACK_VEHICLE = { halfLength: 0.13, halfWidth: 0.06 };

export function vehicleSize(kind: string | null): { readonly halfLength: number; readonly halfWidth: number } {
  return (kind ? VEHICLE_SIZE[kind] : undefined) ?? FALLBACK_VEHICLE;
}

// ------------------------------------------------------------------ static solids

export type Solid =
  | { readonly kind: 'circle'; readonly id: string; readonly x: number; readonly z: number; readonly r: number; readonly top: number; /** Open water: only where the ground is under this level. */ readonly wetLevel?: number; /** A generated tree or rock (unknown until the island is built, so checked ahead of a walker). */ readonly scenery?: true }
  | { readonly kind: 'box'; readonly id: string; readonly x: number; readonly z: number; readonly hw: number; readonly hd: number; readonly cos: number; readonly sin: number; readonly top: number };

export type Contact = { d: number; nx: number; nz: number; top: number; id: string };

function cellKey(ix: number, iz: number): number {
  return (ix + 2048) * 4096 + (iz + 2048);
}

/** Signed distance from the surface of a solid to a point (negative inside) and the outward direction. */
export function solidContact(s: Solid, x: number, z: number, out: Contact): void {
  out.top = s.top;
  out.id = s.id;
  if (s.kind === 'circle') {
    const dx = x - s.x;
    const dz = z - s.z;
    const len = Math.hypot(dx, dz);
    out.d = len - s.r;
    out.nx = len > 1e-9 ? dx / len : 1;
    out.nz = len > 1e-9 ? dz / len : 0;
    return;
  }
  const dx = x - s.x;
  const dz = z - s.z;
  const lx = dx * s.cos - dz * s.sin;
  const lz = dx * s.sin + dz * s.cos;
  const qx = Math.abs(lx) - s.hw;
  const qz = Math.abs(lz) - s.hd;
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
  out.nx = nlx * s.cos + nlz * s.sin;
  out.nz = -nlx * s.sin + nlz * s.cos;
}

/** Structures that are laid on the ground (gardens, fields, orchards, low basins and docks) are walked on, not round. */
export function isWalkableStructure(kind: string, height: number): boolean {
  return kind === 'garden' || kind.startsWith('field') || kind === 'orchard' || height <= 0.12;
}

/** A spatial hash of solids. Cheap to query: only the cells a point's reach covers are visited. */
export class SolidField {
  readonly solids: Solid[] = [];
  private readonly cells = new Map<number, number[]>();
  private readonly seen: number[] = [];
  private stamp = 0;
  private readonly scratch: Contact = { d: 0, nx: 0, nz: 0, top: 0, id: '' };

  /** Ground height, so water only counts where the ground is below its surface (a bank or a rim is walked on). */
  private readonly ground: ((x: number, z: number) => number) | null;

  constructor(ground: ((x: number, z: number) => number) | null = null) {
    this.ground = ground;
  }

  add(solid: Solid): void {
    const index = this.solids.length;
    this.solids.push(solid);
    this.seen.push(0);
    const reach = solid.kind === 'circle' ? solid.r : Math.hypot(solid.hw, solid.hd);
    const x0 = Math.floor((solid.x - reach) / CELL);
    const x1 = Math.floor((solid.x + reach) / CELL);
    const z0 = Math.floor((solid.z - reach) / CELL);
    const z1 = Math.floor((solid.z + reach) / CELL);
    for (let ix = x0; ix <= x1; ix += 1) {
      for (let iz = z0; iz <= z1; iz += 1) {
        const key = cellKey(ix, iz);
        const list = this.cells.get(key);
        if (list) list.push(index);
        else this.cells.set(key, [index]);
      }
    }
  }

  /** A copy that can take extra solids (the island's generated trees and rocks) without touching the shared plan. */
  clone(): SolidField {
    const copy = new SolidField(this.ground);
    for (const s of this.solids) copy.add(s);
    return copy;
  }

  /**
   * The solid closest to (x, z) within `reach` of its surface, ignoring solids lower than `y - 0.02` (flying things
   * pass over a low wall). Returns false when nothing is that close.
   */
  nearest(x: number, z: number, reach: number, out: Contact, y = -Infinity, sceneryOnly = false): boolean {
    this.stamp += 1;
    const x0 = Math.floor((x - reach - 0.4) / CELL);
    const x1 = Math.floor((x + reach + 0.4) / CELL);
    const z0 = Math.floor((z - reach - 0.4) / CELL);
    const z1 = Math.floor((z + reach + 0.4) / CELL);
    let found = false;
    let best = reach;
    for (let ix = x0; ix <= x1; ix += 1) {
      for (let iz = z0; iz <= z1; iz += 1) {
        const list = this.cells.get(cellKey(ix, iz));
        if (!list) continue;
        for (const index of list) {
          if (this.seen[index] === this.stamp) continue;
          this.seen[index] = this.stamp;
          const solid = this.solids[index];
          if (!solid || solid.top < y - 0.02) continue;
          if (sceneryOnly && !(solid.kind === 'circle' && solid.scenery)) continue;
          if (solid.kind === 'circle' && solid.wetLevel !== undefined && this.ground && this.ground(x, z) >= solid.wetLevel) continue;
          solidContact(solid, x, z, this.scratch);
          if (this.scratch.d < best) {
            best = this.scratch.d;
            out.d = this.scratch.d;
            out.nx = this.scratch.nx;
            out.nz = this.scratch.nz;
            out.top = this.scratch.top;
            out.id = this.scratch.id;
            found = true;
          }
        }
      }
    }
    return found;
  }

  /** Clearance from the nearest solid surface to a point (Infinity when nothing is within `reach`). */
  clearance(x: number, z: number, reach = 0.5, y = -Infinity): number {
    return this.nearest(x, z, reach, this.scratch2, y) ? this.scratch2.d : Infinity;
  }

  private readonly scratch2: Contact = { d: 0, nx: 0, nz: 0, top: 0, id: '' };

  /** True when a disc of radius `r` at (x, z) overlaps a generated tree or rock. */
  sceneryBlocked(x: number, z: number, r: number): boolean {
    return this.nearest(x, z, r + 0.01, this.scratch2, -Infinity, true) && this.scratch2.d < r;
  }

  /** True when a disc of radius `r` at (x, z) overlaps a solid. */
  blocked(x: number, z: number, r: number, y = -Infinity): boolean {
    return this.clearance(x, z, r + 0.01, y) < r;
  }

  /**
   * True when a capsule (a segment of half length `half` along `heading`, swept by `r`) touches a solid. Vehicles use
   * it: the two ends and the middle decide.
   */
  capsuleBlocked(x: number, z: number, heading: number, half: number, r: number): boolean {
    const fx = Math.sin(heading) * half;
    const fz = Math.cos(heading) * half;
    return this.blocked(x, z, r) || this.blocked(x + fx, z + fz, r) || this.blocked(x - fx, z - fz, r);
  }

  /** Pushes (x, z) out of any solid taller than `y` and writes the result into `out`; false when it did not move. */
  pushOut(x: number, z: number, y: number, margin: number, out: { x: number; z: number }): boolean {
    out.x = x;
    out.z = z;
    let moved = false;
    for (let pass = 0; pass < 3; pass += 1) {
      if (!this.nearest(out.x, out.z, margin, this.scratch3, y)) return moved;
      const push = margin - this.scratch3.d;
      out.x += this.scratch3.nx * push;
      out.z += this.scratch3.nz * push;
      moved = true;
    }
    return moved;
  }

  private readonly scratch3: Contact = { d: 0, nx: 0, nz: 0, top: 0, id: '' };
}

export type Scenery = { readonly x: number; readonly z: number; readonly radius: number; readonly top?: { readonly y: number } };

const TRUNK_MIN = 0.045;
/** Open water blocks a little inside its nominal edge: a person may stand on the rim. */
const WATER_MARGIN = -0.015;

/**
 * Every solid footprint the blueprint's own metadata declares: buildings and machinery (oriented boxes), the round
 * watchtower, open water (people do not wade in), and any further navigation obstacle.
 */
export function buildSolids(blueprint: IslandBlueprint): SolidField {
  const field = new SolidField((x, z) => surfaceHeight(blueprint.terrain, x, z));
  const known = new Set<string>();
  for (const s of blueprint.structures) {
    known.add(s.id);
    if (isWalkableStructure(s.kind, s.height)) continue;
    const top = s.y + s.height;
    // The tower's whole footing (its plinth), not just the shaft, so no one or nothing brushes the white wall or the door.
    if (s.kind === 'watchtower') field.add({ kind: 'circle', id: s.id, x: s.x, z: s.z, r: Math.max(s.width / 2, FOOT_RADIUS + 0.02), top });
    else field.add({ kind: 'box', id: s.id, x: s.x, z: s.z, hw: s.width / 2, hd: s.depth / 2, cos: Math.cos(s.rotation), sin: Math.sin(s.rotation), top });
  }
  for (const w of blueprint.water.bodies) {
    known.add(w.id);
    if (w.inCliff) continue;
    field.add({ kind: 'circle', id: w.id, x: w.x, z: w.z, r: w.radius + (w.kind === 'fountain' ? 0 : WATER_MARGIN), top: w.level + 0.03, ...(w.kind === 'fountain' ? {} : { wetLevel: w.level + 0.03 }) });
  }
  for (const o of blueprint.navigation.obstacles) {
    if (known.has(o.id)) continue;
    field.add({ kind: 'circle', id: o.id, x: o.x, z: o.z, r: o.radius, top: 0.35 });
  }
  return field;
}

/** The island's solids with its generated trees (trunks) and rocks added. */
export function withScenery(base: SolidField, trees: readonly Scenery[], rocks: readonly Scenery[]): SolidField {
  const field = base.clone();
  trees.forEach((t, i) => field.add({ kind: 'circle', id: `tree-${i}`, x: t.x, z: t.z, r: Math.max(TRUNK_MIN, t.radius * 0.4), top: t.top?.y ?? 0.8, scenery: true }));
  rocks.forEach((r, i) => field.add({ kind: 'circle', id: `rock-${i}`, x: r.x, z: r.z, r: r.radius, top: r.top?.y ?? 0.3, scenery: true }));
  return field;
}

// ------------------------------------------------------------------ moving bodies

export type BodyKind = 'human' | 'deer' | 'vehicle' | 'player';

/** A circle (`half` = 0) or a capsule: the segment centre ± (forward · half), swept by `r`. */
export type Body = {
  kind: BodyKind;
  x: number;
  z: number;
  y: number;
  r: number;
  /** Half length of the capsule's segment. */
  half: number;
  fx: number;
  fz: number;
  entity: CivilEntity | null;
};

/** The point of a body nearest to (px, pz), written to `out`. */
export function nearestOnBody(b: Body, px: number, pz: number, out: { x: number; z: number }): void {
  if (b.half <= 0) {
    out.x = b.x;
    out.z = b.z;
    return;
  }
  const t = Math.max(-b.half, Math.min(b.half, (px - b.x) * b.fx + (pz - b.z) * b.fz));
  out.x = b.x + b.fx * t;
  out.z = b.z + b.fz * t;
}

/** A hash grid of bodies, rebuilt in O(n) and queried by position. Arrays are reused, so a frame allocates nothing. */
export class BodyGrid {
  private readonly cells = new Map<number, Body[]>();
  private readonly used: Body[][] = [];
  /** Number of bodies examined by queries since the last reset (for the performance test). */
  examined = 0;

  clear(): void {
    for (const list of this.used) list.length = 0;
    this.used.length = 0;
  }

  insert(body: Body): void {
    const key = cellKey(Math.floor(body.x / CELL), Math.floor(body.z / CELL));
    let list = this.cells.get(key);
    if (!list) {
      list = [];
      this.cells.set(key, list);
    }
    if (list.length === 0) this.used.push(list);
    list.push(body);
  }

  /** Every body whose centre is within `reach` (plus one cell of slack for capsules) of (x, z), appended to `out`. */
  collect(x: number, z: number, reach: number, out: Body[]): void {
    const x0 = Math.floor((x - reach) / CELL);
    const x1 = Math.floor((x + reach) / CELL);
    const z0 = Math.floor((z - reach) / CELL);
    const z1 = Math.floor((z + reach) / CELL);
    for (let ix = x0; ix <= x1; ix += 1) {
      for (let iz = z0; iz <= z1; iz += 1) {
        const list = this.cells.get(cellKey(ix, iz));
        if (!list) continue;
        for (const b of list) {
          this.examined += 1;
          out.push(b);
        }
      }
    }
  }
}

// ------------------------------------------------------------------ steering

export type Avoidance = {
  /** 0 (stopped) – 1 (free): multiplies the entity's travel speed. */
  slow: number;
  /** Sideways target, island units, to be eased towards. */
  sideX: number;
  sideZ: number;
  /** Something other than the player is holding the entity up. */
  blocked: boolean;
  byPlayer: boolean;
  /** The entity doing the holding up (null when it is the player, a solid or nobody). */
  blocker: CivilEntity | null;
};

const COMFORT = 0.05;
const PLAYER_COMFORT = 0.075;

type Tuning = { readonly stop: number; readonly look: number; readonly reach: number; readonly sceneryNear: number; readonly sceneryFar: number };
const HUMAN_TUNING: Tuning = { stop: 0.025, look: 0.14, reach: 0.34, sceneryNear: 0.1, sceneryFar: 0.18 };
const DEER_TUNING: Tuning = { stop: 0.02, look: 0.16, reach: 0.4, sceneryNear: 0.12, sceneryFar: 0.2 };
const VEHICLE_TUNING: Tuning = { stop: 0.035, look: 0.42, reach: 0.75, sceneryNear: 0.18, sceneryFar: 0.32 };

const SPAWN_GAP = 0.015;

/** Seconds between neighbour checks on an island the player is not on (the offset and speed are eased in between). */
export const AWAY_INTERVAL = 0.05;

const nearScratch = { x: 0, z: 0 };

/** A slot the walker's crowd list is written into (island-walk's `CrowdCircle`). */
export type CrowdSlot = { x: number; z: number; r: number; y: number };

/**
 * One island's moving bodies and static solids. The simulation calls `rebuild` (cheaply, and less often away from the
 * player), then `assess` per entity before it moves and `placeOffset` after.
 */
export class IslandCollision {
  solids: SolidField;
  private readonly grid = new BodyGrid();
  private readonly bodies = new Map<CivilEntity, Body>();
  private readonly player: Body = { kind: 'player', x: 0, z: 0, y: 0, r: PLAYER_RADIUS, half: 0, fx: 0, fz: 1, entity: null };
  private playerHere = false;
  private readonly found: Body[] = [];
  private since = Infinity;
  private readonly contact: Contact = { d: 0, nx: 0, nz: 0, top: 0, id: '' };
  private readonly pushed = { x: 0, z: 0 };
  /** Entities queried and neighbours examined since the last `resetStats` (performance test and tuning). */
  assessed = 0;

  constructor(solids: SolidField) {
    this.solids = solids;
  }

  setSolids(solids: SolidField): void {
    this.solids = solids;
  }

  setPlayer(x: number, z: number, y: number): void {
    this.player.x = x;
    this.player.z = z;
    this.player.y = y;
    this.playerHere = true;
  }

  clearPlayer(): void {
    this.playerHere = false;
  }

  hasPlayer(): boolean {
    return this.playerHere;
  }

  get examined(): number {
    return this.grid.examined;
  }

  resetStats(): void {
    this.grid.examined = 0;
    this.assessed = 0;
  }

  /** True when this island's avoidance is due: every step with the player present, twenty times a second otherwise. */
  due(dt: number): boolean {
    this.since += dt;
    const interval = this.playerHere ? 0 : AWAY_INTERVAL;
    if (this.since < interval) return false;
    this.since = 0;
    return true;
  }

  private bodyOf(e: CivilEntity): Body {
    let b = this.bodies.get(e);
    if (!b) {
      const kind: BodyKind = e.spec.kind === 'vehicle' ? 'vehicle' : e.spec.kind === 'deer' ? 'deer' : 'human';
      const v = vehicleSize(e.spec.vehicleKind);
      const r = kind === 'vehicle' ? v.halfWidth : kind === 'deer' ? DEER_RADIUS : HUMAN_RADIUS * (0.9 + 0.2 * e.spec.look.size);
      b = { kind, x: 0, z: 0, y: 0, r, half: kind === 'vehicle' ? v.halfLength - v.halfWidth : kind === 'deer' ? 0.03 : 0, fx: 0, fz: 1, entity: e };
      this.bodies.set(e, b);
    }
    return b;
  }

  /** Entities that take part in ground collision, as they stand now. */
  private takesPart(e: CivilEntity): boolean {
    const kind = e.spec.kind;
    if (kind !== 'human' && kind !== 'vehicle' && kind !== 'deer') return false;
    if (e.state === 'hidden' || e.state === 'inside') return false;
    // Someone stepping out of a door is there from the first frame, before they are visible.
    return e.state === 'leave' || e.presence > 0.3;
  }

  private refresh(e: CivilEntity, b: Body): void {
    b.x = e.x;
    b.z = e.z;
    b.y = e.y;
    b.fx = Math.sin(e.heading);
    b.fz = Math.cos(e.heading);
  }

  /** Puts one entity into the grid now (used when it spawns, so the next spawn sees it). */
  add(e: CivilEntity): void {
    const kind = e.spec.kind;
    if (kind !== 'human' && kind !== 'vehicle' && kind !== 'deer') return;
    const b = this.bodyOf(e);
    this.refresh(e, b);
    this.grid.insert(b);
  }

  /** Rebuilds the grid from where everyone stands. */
  rebuild(entities: readonly CivilEntity[]): void {
    this.grid.clear();
    for (const e of entities) {
      if (!this.takesPart(e)) continue;
      const b = this.bodyOf(e);
      this.refresh(e, b);
      this.grid.insert(b);
    }
    if (this.playerHere) this.grid.insert(this.player);
  }

  /** The bodies near (x, z), for the first-person walker (people and vehicles block the player's camera). */
  nearby(x: number, z: number, reach: number, out: Body[]): void {
    out.length = 0;
    this.grid.collect(x, z, reach + 0.2, out);
  }

  /**
   * The people, animals and vehicles near (x, z) as circles for the first-person walker to collide with (a vehicle is
   * three circles along its length). Returns how many were written into `out`.
   */
  crowd(x: number, z: number, reach: number, out: CrowdSlot[]): number {
    this.found.length = 0;
    this.grid.collect(x, z, reach + 0.2, this.found);
    let n = 0;
    for (const b of this.found) {
      if (b.kind === 'player') continue;
      const parts = b.half > 0 ? 3 : 1;
      for (let i = 0; i < parts; i += 1) {
        const slot = out[n];
        if (!slot) return n;
        const along = parts === 1 ? 0 : (i - 1) * b.half;
        slot.x = b.x + b.fx * along;
        slot.z = b.z + b.fz * along;
        slot.r = b.r;
        slot.y = b.y;
        n += 1;
      }
    }
    return n;
  }

  /** Is there room for a body of radius `r` (and capsule `half`) at (x, z)? */
  free(x: number, z: number, r: number, half = 0, heading = 0): boolean {
    if (half > 0 ? this.solids.capsuleBlocked(x, z, heading, half, r) : this.solids.blocked(x, z, r)) return false;
    this.found.length = 0;
    this.grid.collect(x, z, r + 0.35, this.found);
    const fx = Math.sin(heading);
    const fz = Math.cos(heading);
    for (const b of this.found) {
      if (b.kind === 'player' && !this.playerHere) continue;
      nearestOnBody(b, x, z, nearScratch);
      let d = Math.hypot(nearScratch.x - x, nearScratch.z - z);
      if (half > 0) {
        // Compare the other body with the nearer end of this capsule.
        for (const end of [-half, 0, half]) {
          const dd = Math.hypot(nearScratch.x - (x + fx * end), nearScratch.z - (z + fz * end));
          if (dd < d) d = dd;
        }
      }
      if (d < r + b.r + SPAWN_GAP) return false;
    }
    return true;
  }

  /**
   * What an entity must do about whatever is near it: slow down for anything ahead, and which way to step aside.
   * People and deer step aside; vehicles only slow or stop (they stay on their road).
   */
  assess(e: CivilEntity, out: Avoidance): void {
    const self = this.bodyOf(e);
    this.refresh(e, self);
    this.assessed += 1;
    out.slow = 1;
    out.sideX = 0;
    out.sideZ = 0;
    out.blocked = false;
    out.byPlayer = false;
    out.blocker = null;
    const tuning = self.kind === 'vehicle' ? VEHICLE_TUNING : self.kind === 'deer' ? DEER_TUNING : HUMAN_TUNING;
    const fx = self.fx;
    const fz = self.fz;
    const rx = -fz;
    const rz = fx;
    const frontX = self.x + fx * self.half;
    const frontZ = self.z + fz * self.half;
    this.found.length = 0;
    this.grid.collect(self.x, self.z, tuning.reach, this.found);
    let sideX = 0;
    let sideZ = 0;
    for (const b of this.found) {
      if (b === self) continue;
      if (b.kind === 'player' && !this.playerHere) continue;
      // Someone on another level (a deck above the ground, a stair) is not in the way.
      if (Math.abs(b.y - self.y) > 0.2) continue;
      nearestOnBody(b, frontX, frontZ, nearScratch);
      const dx = nearScratch.x - frontX;
      const dz = nearScratch.z - frontZ;
      const dist = Math.hypot(dx, dz);
      const gap = dist - b.r - self.r;
      const isPlayer = b.kind === 'player';
      const comfort = isPlayer ? PLAYER_COMFORT : COMFORT;
      const ahead = dx * fx + dz * fz;
      const lateral = dx * rx + dz * rz;
      if (self.kind !== 'vehicle' && gap < comfort) {
        // Step away from them, and bias to the right-hand side so two people meeting head-on pass each other.
        const strength = Math.min(1.6, (comfort - gap) / comfort);
        const inv = dist > 1e-6 ? 1 / dist : 0;
        sideX -= dx * inv * strength * MAX_OFFSET;
        sideZ -= dz * inv * strength * MAX_OFFSET;
        if (ahead > -0.01) {
          sideX += rx * strength * MAX_OFFSET * 0.6;
          sideZ += rz * strength * MAX_OFFSET * 0.6;
        }
        if (dist <= 1e-6) {
          sideX += rx * MAX_OFFSET;
          sideZ += rz * MAX_OFFSET;
        }
      }
      if (ahead < -0.005) continue;
      // Approaching someone (or something standing in the way): start stepping round them early, away from their side,
      // or to the right when they are dead ahead, so two people meeting head-on each take their own right-hand side.
      if (self.kind !== 'vehicle' && ahead > 0 && Math.abs(lateral) < b.r + self.r + 0.1 && gap < tuning.look + 0.06) {
        const t = Math.min(1, Math.max(0, 1.5 * (1 - gap / (tuning.look + 0.06))));
        const turn = Math.abs(lateral) > 0.006 ? (lateral > 0 ? -1 : 1) : 1;
        sideX += rx * turn * t * MAX_OFFSET * 0.9;
        sideZ += rz * turn * t * MAX_OFFSET * 0.9;
      }
      // A person can step clear of a vehicle's lane with a smaller offset than its full width asks for.
      const band = (b.kind === 'vehicle' && self.kind !== 'vehicle' ? b.r * 0.75 : b.r) + self.r + (self.kind === 'vehicle' ? 0.02 : 0.015) + (isPlayer && self.kind === 'vehicle' ? 0.02 : 0);
      if (Math.abs(lateral) > band) continue;
      // Two vehicles that would stop for each other: the one with the lower id goes first.
      if (self.kind === 'vehicle' && b.kind === 'vehicle' && b.entity && this.seesMe(b, self) && e.spec.id < b.entity.spec.id) continue;
      const stop = tuning.stop + (isPlayer ? 0.03 : 0);
      const s = Math.min(1, Math.max(0, (gap - stop) / tuning.look));
      if (s < out.slow) {
        out.slow = s;
        if (isPlayer) out.byPlayer = true;
        else if (s < 0.35) {
          out.blocked = true;
          out.blocker = b.entity;
        }
      }
    }
    // A tree or rock dead ahead that a sidestep cannot clear: slow down and stop short of it (then, if it stays, turn round).
    const near = tuning.sceneryNear;
    const far = tuning.sceneryFar;
    const probes: readonly (readonly [number, number])[] = [[far, 0.5], [near, 0]];
    for (const [look, scale] of probes) {
      const px = frontX + fx * look;
      const pz = frontZ + fz * look;
      if (!this.solids.sceneryBlocked(px, pz, self.r)) continue;
      const room = self.kind === 'vehicle' ? 0 : MAX_OFFSET;
      const rightClear = room > 0 && !this.solids.sceneryBlocked(px + rx * room, pz + rz * room, self.r);
      const leftClear = room > 0 && !this.solids.sceneryBlocked(px - rx * room, pz - rz * room, self.r);
      if (rightClear || leftClear) {
        // Room to go round: lean towards the side with room (the right-hand one when both have).
        const turn = rightClear ? 1 : -1;
        sideX += rx * turn * MAX_OFFSET;
        sideZ += rz * turn * MAX_OFFSET;
        continue;
      }
      if (scale < out.slow) out.slow = scale;
      out.blocked = true;
      out.blocker = null;
    }
    if (self.kind !== 'vehicle') {
      const len = Math.hypot(sideX, sideZ);
      const k = len > MAX_OFFSET ? MAX_OFFSET / len : 1;
      out.sideX = sideX * k;
      out.sideZ = sideZ * k;
    }
  }

  /** Does body `a` have `b` in its path (so both would wait for each other)? */
  private seesMe(a: Body, b: Body): boolean {
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const ahead = dx * a.fx + dz * a.fz;
    if (ahead <= 0) return false;
    const lateral = dx * -a.fz + dz * a.fx;
    return Math.abs(lateral) < a.r + b.r + 0.04;
  }

  /**
   * Applies a character's sideways offset to its position, keeping it off every solid: an offset that would carry the
   * body into one is shortened. A body pressed against a solid is slid along it, never through.
   */
  placeOffset(e: CivilEntity, kind: BodyKind): void {
    if (e.offX === 0 && e.offZ === 0) return;
    const r = kind === 'deer' ? DEER_RADIUS : HUMAN_RADIUS;
    const baseClear = this.solids.clearance(e.x, e.z, r + 0.2);
    const floor = Math.min(baseClear, r);
    let k = 1;
    for (let i = 0; i < 4; i += 1) {
      const clear = this.solids.clearance(e.x + e.offX * k, e.z + e.offZ * k, r + 0.2);
      if (clear >= floor - 1e-4) break;
      k *= 0.5;
      if (i === 3) k = 0;
    }
    e.offX *= k;
    e.offZ *= k;
    e.x += e.offX;
    e.z += e.offZ;
  }

  /** Sideways push that carries a body clear of the solids round it (trees, rocks, walls on the route). */
  solidPush(x: number, z: number, r: number, out: { x: number; z: number }): void {
    out.x = 0;
    out.z = 0;
    if (!this.solids.nearest(x, z, r + 0.04, this.contact)) return;
    const strength = Math.min(1.5, (r + 0.04 - this.contact.d) / 0.04);
    out.x = this.contact.nx * strength * MAX_OFFSET;
    out.z = this.contact.nz * strength * MAX_OFFSET;
  }

  /** A position taken by a flying animal, moved clear of solid footprints it is below the top of. */
  clearOfSolids(x: number, z: number, y: number, margin: number): { x: number; z: number } {
    this.solids.pushOut(x, z, y, margin, this.pushed);
    return this.pushed;
  }
}

// ------------------------------------------------------------------ flight

/** True when a straight flight from a to b, arching by `apex`, passes through a solid. */
export function flightBlocked(solids: SolidField, a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }, apex: number): boolean {
  const contact: Contact = { d: 0, nx: 0, nz: 0, top: 0, id: '' };
  for (let i = 1; i < 16; i += 1) {
    const t = i / 16;
    const hp = t * t * (3 - 2 * t);
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz) || 1;
    const side = Math.sin(t * Math.PI * 2) * 0.12;
    const x = a.x + dx * hp - (dz / len) * side;
    const z = a.z + dz * hp + (dx / len) * side;
    const y = a.y + (b.y - a.y) * t + apex * Math.pow(Math.sin(t * Math.PI), 0.7);
    if (solids.nearest(x, z, 0.03, contact, y - 0.01)) return true;
  }
  return false;
}
