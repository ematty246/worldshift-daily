import type { IslandArchetype } from '../world-types.ts';
import { activityLevel, CIVIL_STEP_SECONDS, type CivilClock } from './civil-schedule.ts';
import { buildCivilPlan, groundY, routePoint, type RoutePoint } from './civil-plan.ts';
import { rosterFor } from './civil-roster.ts';
import { DEER_RADIUS, flightBlocked, HUMAN_RADIUS, IslandCollision, MAX_OFFSET, vehicleSize, withScenery, type Avoidance, type BodyKind, type CrowdSlot, type Scenery } from './civil-collision.ts';
import { QUALITY_ORDER, type CivilEntity, type CivilPlan, type CivilRoute, type CivilSpot, type EntitySpec, type QualityTier } from './civil-types.ts';

/**
 * Lightweight finite-state machines over the Phase 7A navigation metadata.
 * There is no pathfinding: entities walk the blueprint's own routes, hop between
 * routes where they touch, and stop at attached activity spots, gatherings and
 * doors. Everything is island-local; the renderer applies the island transform.
 */

export type CivilIslandRef = { readonly id: string; readonly archetype: IslandArchetype; readonly seed: number };
export type CivilSimOptions = { quality: QualityTier; reducedMotion: boolean };

const FADE_SECONDS = 1.1;
const RETIRE_WALK_SECONDS = 16;
const RETIRE_DRIVE_SECONDS = 12;
const TURN_RATE = 7;
const VEHICLE_TURN_RATE = 3;
const SPUR_SPEED_FACTOR = 0.85;
const FOLLOW_GAP = 0.12;
/** Vehicles are 0.24 – 0.30 long: they start easing off at 0.62 centre to centre and stop at 0.36. */
const VEHICLE_GAP = 0.62;
const VEHICLE_STOP = 0.36;
/** Seconds something has held an entity up before it gives way (turns round) – a little different for each. */
const PATIENCE_WALK = 2.2;
const PATIENCE_DRIVE = 5;
const MAX_WORK_OFFSET = 0.09;
const OFFSET_RATE = 5;

function rnd(e: CivilEntity): number {
  e.rng = (e.rng + 0x6d2b79f5) >>> 0;
  let t = e.rng;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function range(e: CivilEntity, min: number, max: number): number {
  return min + (max - min) * rnd(e);
}

function turnToward(current: number, target: number, maxStep: number): number {
  let d = (target - current) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return current + Math.max(-maxStep, Math.min(maxStep, d));
}

function ease(current: number, target: number, rate: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-rate * dt));
}

function createEntity(spec: EntitySpec): CivilEntity {
  return {
    spec,
    x: 0,
    y: 0,
    z: 0,
    heading: 0,
    presence: 0,
    phase: (spec.seed % 628) / 100,
    walk: 0,
    work: 0,
    sit: 0,
    aux: 0,
    workStyle: 'stand',
    state: 'hidden',
    timer: 0,
    routeId: spec.routes[0] ?? '',
    s: 0,
    dir: 1,
    speedNow: 0,
    spotId: null,
    spurT: 0,
    spurFromX: 0,
    spurFromZ: 0,
    spurToX: 0,
    spurToZ: 0,
    spurReturn: false,
    retire: 0,
    wantActive: false,
    fly: null,
    perch: 0,
    rng: spec.seed >>> 0,
    offX: 0,
    offZ: 0,
    tgtX: 0,
    tgtZ: 0,
    slow: 1,
    blockedT: 0,
    blocker: false,
  };
}

const scratch: RoutePoint = { x: 0, y: 0, z: 0, heading: 0 };
const avoid: Avoidance = { slow: 1, sideX: 0, sideZ: 0, blocked: false, byPlayer: false, blocker: null };
const push = { x: 0, z: 0 };

export class CivilSimulation {
  readonly entities: CivilEntity[] = [];
  private readonly plans = new Map<string, CivilPlan>();
  private readonly byIsland = new Map<string, CivilEntity[]>();
  private readonly routeMaps = new Map<string, Map<string, CivilRoute>>();
  private readonly collisions = new Map<string, IslandCollision>();
  /** The island being stepped (its collision world), so the state machines can validate spawns without extra arguments. */
  private col: IslandCollision | null = null;
  /** Who held the entity just assessed up (read straight away by `settle`; never kept). */
  private blockedBy: CivilEntity | null = null;
  private quality: QualityTier;
  private reducedMotion: boolean;
  private accumulator = 0;
  /** Number of simulation steps taken (the renderer redraws only after one). */
  stepCount = 0;
  private time = 0;

  constructor(islands: readonly CivilIslandRef[], options: CivilSimOptions) {
    this.quality = options.quality;
    this.reducedMotion = options.reducedMotion;
    for (const island of islands) {
      const plan = buildCivilPlan(island.archetype);
      this.plans.set(island.id, plan);
      this.routeMaps.set(island.id, new Map(plan.routes.map((r) => [r.id, r])));
      this.collisions.set(island.id, new IslandCollision(plan.solids));
      const list = rosterFor(island.archetype, island.id, island.seed).map(createEntity);
      this.byIsland.set(island.id, list);
      this.entities.push(...list);
    }
  }

  getQuality(): QualityTier {
    return this.quality;
  }

  setQuality(quality: QualityTier): void {
    this.quality = quality;
  }

  setReducedMotion(reduced: boolean): void {
    if (reduced === this.reducedMotion) return;
    this.reducedMotion = reduced;
    // Start afresh: still figures become living routines again (and vice versa).
    for (const e of this.entities) {
      e.state = 'hidden';
      e.presence = 0;
      e.fly = null;
    }
  }

  /** The island's generated trees and rocks join its buildings as things people walk round (island-local). */
  setScenery(islandId: string, trees: readonly Scenery[], rocks: readonly Scenery[]): void {
    const plan = this.plans.get(islandId);
    const col = this.collisions.get(islandId);
    if (!plan || !col) return;
    col.setSolids(withScenery(plan.solids, trees, rocks));
  }

  /** Where the first-person explorer stands (island-local), or `null` when nobody is exploring. */
  setPlayer(islandId: string | null, x = 0, z = 0, y = 0): void {
    for (const [id, col] of this.collisions) {
      if (id === islandId) col.setPlayer(x, z, y);
      else if (col.hasPlayer()) col.clearPlayer();
    }
  }

  /** Fills `out` with circles for the people, animals and vehicles near a point of an island; returns the count. */
  crowdNear(islandId: string, x: number, z: number, reach: number, out: CrowdSlot[]): number {
    return this.collisions.get(islandId)?.crowd(x, z, reach, out) ?? 0;
  }

  collisionOf(islandId: string): IslandCollision | undefined {
    return this.collisions.get(islandId);
  }

  planOf(islandId: string): CivilPlan | undefined {
    return this.plans.get(islandId);
  }

  /** Number of entities wanted right now, by group (the quality budgets bound these). */
  population(): { humans: number; vehicles: number; wildlife: number } {
    const out = { humans: 0, vehicles: 0, wildlife: 0 };
    for (const e of this.entities) {
      if (!e.wantActive) continue;
      if (e.spec.kind === 'human') out.humans += 1;
      else if (e.spec.kind === 'vehicle') out.vehicles += 1;
      else out.wildlife += 1;
    }
    return out;
  }

  /** Entities currently drawn (presence above zero). */
  visibleCount(): number {
    let n = 0;
    for (const e of this.entities) if (e.presence > 0.001) n += 1;
    return n;
  }

  step(dtIn: number, clock: CivilClock, levelOf: (islandId: string) => number): void {
    const interval = CIVIL_STEP_SECONDS[this.quality];
    this.accumulator += dtIn;
    if (this.accumulator < interval) return;
    const dt = Math.min(0.25, this.accumulator);
    this.accumulator = 0;
    this.stepCount += 1;
    this.time += dt;
    const limit = QUALITY_ORDER.indexOf(this.quality);
    for (const [islandId, list] of this.byIsland) {
      const plan = this.plans.get(islandId);
      const routes = this.routeMaps.get(islandId);
      if (!plan || !routes) continue;
      const level = levelOf(islandId);
      const col = this.collisions.get(islandId) ?? null;
      this.col = col;
      // Away from the player the neighbour grid is rebuilt twenty times a second; with the player on the island, every step.
      const due = col ? col.due(dt) : false;
      if (col && due) col.rebuild(list);
      for (const e of list) {
        const allowed = QUALITY_ORDER.indexOf(e.spec.tier) <= limit;
        e.wantActive = allowed && e.spec.rank < activityLevel(e.spec.category, clock, level);
        if (e.wantActive) e.retire = 0;
        else e.retire += dt;
        if (this.reducedMotion) this.stillStep(e, plan, routes, dt);
        else this.stepEntity(e, plan, routes, list, dt, due);
      }
    }
  }

  // ---------------------------------------------------------------- reduced motion

  private stillStep(e: CivilEntity, plan: CivilPlan, routes: Map<string, CivilRoute>, dt: number): void {
    const want = e.wantActive;
    if (!want) {
      e.presence = Math.max(0, e.presence - dt / 0.05);
      if (e.presence <= 0) e.state = 'hidden';
      return;
    }
    if (e.state === 'hidden') this.placeStill(e, plan, routes);
    e.presence = 1;
    e.walk = 0;
    e.work = 0;
  }

  private placeStill(e: CivilEntity, plan: CivilPlan, routes: Map<string, CivilRoute>): void {
    e.state = 'still';
    const kind = e.spec.kind;
    if (kind === 'bird') {
      const p = plan.perches[e.spec.seed % Math.max(1, plan.perches.length)];
      if (p) this.setPos(e, p.x, p.y, p.z);
      e.heading = (e.spec.seed % 628) / 100;
      return;
    }
    if (kind === 'butterfly') {
      const zone = plan.insectZones[e.spec.zone % Math.max(1, plan.insectZones.length)];
      if (zone) this.setPos(e, zone.center.x, groundY(plan.archetype, zone.center.x, zone.center.z) + 0.1, zone.center.z);
      return;
    }
    const routeId = kind === 'human' ? (plan.walkRoutes[e.spec.seed % Math.max(1, plan.walkRoutes.length)] ?? '') : (e.spec.routes[0] ?? '');
    const route = routes.get(routeId);
    if (!route) return;
    // Still figures stand where there is room: not in a wall, a pond or each other.
    const size = vehicleSize(e.spec.vehicleKind);
    const r = kind === 'vehicle' ? size.halfWidth : kind === 'deer' ? DEER_RADIUS : HUMAN_RADIUS;
    const half = kind === 'vehicle' ? size.halfLength - size.halfWidth : 0;
    for (let k = 0; k < 14; k += 1) {
      routePoint(route, (route.total * ((e.spec.seed % 97) / 97) + k * 0.11) % route.total, scratch);
      if (this.roomFor(scratch.x, scratch.z, r, half, scratch.heading)) break;
    }
    this.setPos(e, scratch.x, scratch.y, scratch.z);
    e.heading = scratch.heading;
    this.registered(e);
  }

  // ---------------------------------------------------------------- shared helpers

  private setPos(e: CivilEntity, x: number, y: number, z: number): void {
    e.x = x;
    e.y = y;
    e.z = z;
  }

  private updatePresence(e: CivilEntity, target: number, dt: number): void {
    const step = dt / FADE_SECONDS;
    e.presence = target > e.presence ? Math.min(target, e.presence + step) : Math.max(target, e.presence - step);
  }

  private stepEntity(e: CivilEntity, plan: CivilPlan, routes: Map<string, CivilRoute>, mates: readonly CivilEntity[], dt: number, due: boolean): void {
    switch (e.spec.kind) {
      case 'bird':
        this.stepBird(e, plan, dt);
        return;
      case 'butterfly':
        this.stepButterfly(e, plan, dt);
        return;
      default:
        break;
    }
    const kind: BodyKind = e.spec.kind === 'vehicle' ? 'vehicle' : e.spec.kind === 'deer' ? 'deer' : 'human';
    const col = this.col;
    // Look at the neighbours (as they stand now), then take last step's sideways offset off, move along the route as
    // before and put a smoothed offset back, so route-following never has to know about avoidance.
    if (col && due && e.state !== 'hidden') this.assess(e, col, kind);
    e.x -= e.offX;
    e.z -= e.offZ;
    switch (kind) {
      case 'human':
        this.stepHuman(e, plan, routes, mates, dt);
        break;
      case 'vehicle':
        this.stepVehicle(e, plan, routes, mates, dt);
        break;
      default:
        this.stepDeer(e, plan, routes, dt);
        break;
    }
    this.settle(e, kind, dt);
  }

  /** What is near this entity: how much to slow down, which way to step aside. */
  private assess(e: CivilEntity, col: IslandCollision, kind: BodyKind): void {
    col.assess(e, avoid);
    e.slow = avoid.slow;
    e.blocker = avoid.blocked && !avoid.byPlayer;
    this.blockedBy = avoid.blocker;
    let tx = avoid.sideX;
    let tz = avoid.sideZ;
    const stays = e.state === 'sit' || e.state === 'inside' || e.state === 'enter' || e.state === 'leave';
    if (kind === 'vehicle' || stays) {
      tx = 0;
      tz = 0;
    } else {
      col.solidPush(e.x, e.z, kind === 'deer' ? DEER_RADIUS : HUMAN_RADIUS, push);
      tx += push.x;
      tz += push.z;
      const limit = e.state === 'work' ? MAX_WORK_OFFSET : MAX_OFFSET;
      const len = Math.hypot(tx, tz);
      if (len > limit) {
        tx = (tx / len) * limit;
        tz = (tz / len) * limit;
      }
    }
    e.tgtX = tx;
    e.tgtZ = tz;
  }

  private travelling(e: CivilEntity): boolean {
    switch (e.spec.kind) {
      case 'human':
        return e.state === 'walk' || e.state === 'spur';
      case 'vehicle':
        return e.state === 'drive';
      default:
        return e.state === 'walk';
    }
  }

  /** Eases the sideways offset towards its target, keeps it off every solid, and handles an entity that has waited too long. */
  private settle(e: CivilEntity, kind: BodyKind, dt: number): void {
    const col = this.col;
    if (kind === 'vehicle' || !col) {
      e.offX = 0;
      e.offZ = 0;
    } else {
      const k = 1 - Math.exp(-OFFSET_RATE * dt);
      e.offX += (e.tgtX - e.offX) * k;
      e.offZ += (e.tgtZ - e.offZ) * k;
      col.placeOffset(e, kind);
    }
    if (this.travelling(e) && e.slow < 0.2 && e.blocker) e.blockedT += dt;
    else e.blockedT = Math.max(0, e.blockedT - dt * 2);
    const patience = (kind === 'vehicle' ? PATIENCE_DRIVE : PATIENCE_WALK) * (0.8 + (e.spec.seed % 5) * 0.1);
    if (e.blockedT <= patience) return;
    // Blocked for a while (two people nose to nose in a lane, a vehicle behind a stopped one): one of them turns round
    // and goes the other way. When both are on the move the one with the higher id gives way and the other carries on;
    // when the one in the way is standing still, it is the waiting one that turns.
    const other = this.blockedBy;
    if (other && this.travelling(other) && e.spec.id < other.spec.id) {
      e.blockedT = patience;
      return;
    }
    e.blockedT = 0;
    e.blocker = false;
    e.slow = 1;
    if (kind === 'vehicle') {
      e.state = 'park';
      e.timer = 0.4;
    } else if (kind === 'human') {
      if (e.state !== 'walk') return;
      e.dir = e.dir === 1 ? -1 : 1;
      e.state = 'pause';
      e.timer = range(e, 0.3, 0.9);
    } else {
      e.dir = e.dir === 1 ? -1 : 1;
    }
  }

  // ---------------------------------------------------------------- humans

  /** Is the ground at (x, z) free of buildings, trees, water and other people for a body of radius `r`? */
  private roomFor(x: number, z: number, r: number, half = 0, heading = 0): boolean {
    return this.col ? this.col.free(x, z, r, half, heading) : true;
  }

  /** Puts a newly placed entity into the neighbour grid at once, so the next one placed this step sees it. */
  private registered(e: CivilEntity): void {
    this.col?.add(e);
  }

  /** Brings a hidden person onto the island: out of their door when it is clear, else somewhere free on a route. Returns false when there was no room (they wait). */
  private spawnHuman(e: CivilEntity, plan: CivilPlan, routes: Map<string, CivilRoute>): boolean {
    const door = plan.entrances.find((d) => d.structureId === e.spec.homeEntrance && d.routeId !== null);
    const doorRoute = door?.routeId ? routes.get(door.routeId) : undefined;
    if (door && doorRoute) {
      if (!this.roomFor(door.x, door.z, HUMAN_RADIUS)) return false;
      e.routeId = doorRoute.id;
      e.s = door.atStart ? 0 : doorRoute.total;
      e.dir = door.atStart ? 1 : -1;
      this.setPos(e, door.x, door.y, door.z);
      e.heading = door.heading;
      e.state = 'leave';
      e.presence = 0;
      this.registered(e);
      return true;
    }
    // No door: try a few places along the routes until one is clear.
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const id = plan.walkRoutes[Math.floor(rnd(e) * plan.walkRoutes.length)] ?? '';
      const route = routes.get(id);
      if (!route) return false;
      const s = rnd(e) * route.total;
      routePoint(route, s, scratch);
      if (!this.roomFor(scratch.x, scratch.z, HUMAN_RADIUS)) continue;
      e.routeId = id;
      e.s = s;
      e.dir = rnd(e) < 0.5 ? 1 : -1;
      this.setPos(e, scratch.x, scratch.y, scratch.z);
      e.heading = scratch.heading + (e.dir < 0 ? Math.PI : 0);
      e.state = 'walk';
      e.presence = 0;
      this.registered(e);
      return true;
    }
    return false;
  }

  private stepHuman(e: CivilEntity, plan: CivilPlan, routes: Map<string, CivilRoute>, mates: readonly CivilEntity[], dt: number): void {
    if (e.state === 'hidden') {
      if (!e.wantActive || !this.spawnHuman(e, plan, routes)) return;
    }
    const route = routes.get(e.routeId);
    const retiring = !e.wantActive;
    switch (e.state) {
      case 'inside': {
        e.presence = 0;
        e.timer -= dt;
        if (retiring) {
          e.state = 'hidden';
          return;
        }
        if (e.timer <= 0) e.state = 'leave';
        break;
      }
      case 'enter': {
        e.presence -= dt / 0.9;
        e.walk = ease(e.walk, 0.6, 6, dt);
        if (e.presence <= 0) {
          e.presence = 0;
          e.state = 'inside';
          e.timer = 5 + rnd(e) * 9;
        }
        break;
      }
      case 'leave': {
        e.presence += dt / 0.9;
        e.walk = ease(e.walk, 0.6, 6, dt);
        if (e.presence >= 1) {
          e.presence = 1;
          e.state = 'walk';
        }
        break;
      }
      case 'work':
      case 'sit': {
        e.timer -= dt;
        e.work = ease(e.work, e.state === 'work' ? 1 : 0, 5, dt);
        e.sit = ease(e.sit, e.state === 'sit' ? 1 : 0, 5, dt);
        e.walk = ease(e.walk, 0, 8, dt);
        if (retiring && e.retire > 2) e.timer = Math.min(e.timer, 0);
        if (e.timer <= 0) {
          if (e.spotId) {
            const spot = plan.spots.find((s) => s.id === e.spotId);
            e.spotId = null;
            if (spot && route) {
              routePoint(route, spot.s, scratch);
              e.spurFromX = e.x;
              e.spurFromZ = e.z;
              e.spurToX = scratch.x;
              e.spurToZ = scratch.z;
              e.spurT = 0;
              e.spurReturn = true;
              e.state = 'spur';
              e.sit = 0;
            } else e.state = 'walk';
          } else e.state = 'walk';
        }
        break;
      }
      case 'pause': {
        e.timer -= dt;
        e.walk = ease(e.walk, 0, 8, dt);
        e.work = ease(e.work, 0, 8, dt);
        if (e.timer <= 0) e.state = 'walk';
        break;
      }
      case 'spur': {
        this.moveSpur(e, plan, dt, e.spec.speed * SPUR_SPEED_FACTOR * e.slow);
        break;
      }
      default: {
        if (route) this.walkRoute(e, plan, route, routes, mates, dt);
      }
    }
    if (e.state !== 'inside' && e.state !== 'enter' && e.state !== 'leave') {
      const keep = !retiring || e.retire < RETIRE_WALK_SECONDS;
      this.updatePresence(e, keep ? 1 : 0, dt);
      if (e.presence <= 0 && !keep) e.state = 'hidden';
    }
    e.phase += dt * (1.6 + e.walk * 7.2 * (e.speedNow / 0.15 + 0.2));
  }

  private matchesRole(e: CivilEntity, spot: CivilSpot): boolean {
    if (spot.role === e.spec.role) return true;
    return e.spec.role === 'visitor' || spot.role === 'visitor' || (spot.role === 'resident' && e.spec.role === 'resident');
  }

  private walkRoute(e: CivilEntity, plan: CivilPlan, route: CivilRoute, routes: Map<string, CivilRoute>, mates: readonly CivilEntity[], dt: number): void {
    let speed = e.spec.speed * (route.steps ? 0.6 : 1);
    // Keep a polite distance behind anyone walking the same way ahead of us.
    for (const m of mates) {
      if (m === e || m.spec.kind !== 'human' || m.routeId !== e.routeId || m.dir !== e.dir || m.presence < 0.5) continue;
      const ahead = (m.s - e.s) * e.dir;
      if (ahead > 0 && ahead < FOLLOW_GAP + 0.1) speed *= Math.min(1, Math.max(0.25, (ahead - 0.05) / FOLLOW_GAP));
    }
    speed *= e.slow;
    e.speedNow = ease(e.speedNow, speed, e.slow < 1 ? 12 : 6, dt);
    // The walk cycle follows the real speed: someone held up stops stepping, and starts again as they move.
    e.walk = ease(e.walk, e.speedNow > 0.02 ? 1 : 0, 6, dt);
    e.work = ease(e.work, 0, 8, dt);
    e.sit = ease(e.sit, 0, 8, dt);
    const ds = e.speedNow * dt;
    const s0 = e.s;
    let s1 = s0 + ds * e.dir;
    const total = route.total;

    // Stops passed on the way (activity spots, gatherings).
    const stops = plan.stops[route.id];
    if (stops && stops.length > 0) {
      for (const stop of stops) {
        let hit: boolean;
        if (route.closed) {
          let d = e.dir * (stop.s - s0);
          d = ((d % total) + total) % total;
          hit = d > 1e-9 && d <= ds;
        } else {
          hit = e.dir > 0 ? stop.s > s0 && stop.s <= s1 : stop.s < s0 && stop.s >= s1;
        }
        if (!hit) continue;
        if (stop.kind === 'spot') {
          const spot = plan.spots.find((sp) => sp.id === stop.ref);
          if (spot && spot.spur && e.wantActive && this.matchesRole(e, spot) && rnd(e) < 0.6) {
            routePoint(route, stop.s, scratch);
            this.setPos(e, scratch.x, scratch.y, scratch.z);
            e.s = stop.s;
            e.spotId = spot.id;
            e.spurFromX = e.x;
            e.spurFromZ = e.z;
            e.spurToX = spot.x;
            e.spurToZ = spot.z;
            e.spurT = 0;
            e.spurReturn = false;
            e.state = 'spur';
            return;
          }
        } else if (e.wantActive && rnd(e) < 0.5) {
          const g = plan.gatherings.find((x) => x.id === stop.ref);
          routePoint(route, stop.s, scratch);
          this.setPos(e, scratch.x, scratch.y, scratch.z);
          e.s = stop.s;
          if (g) e.heading = Math.atan2(g.center.x - e.x, g.center.z - e.z);
          e.workStyle = 'chat';
          e.state = 'work';
          e.spotId = null;
          e.timer = range(e, 3, 8);
          return;
        }
      }
    }

    if (!route.closed && (s1 >= total || s1 <= 0)) {
      const atStart = s1 <= 0;
      e.s = atStart ? 0 : total;
      routePoint(route, e.s, scratch);
      this.setPos(e, scratch.x, scratch.y, scratch.z);
      this.arrive(e, plan, route, atStart, routes);
      return;
    }
    if (route.closed) s1 = ((s1 % total) + total) % total;
    e.s = s1;
    routePoint(route, s1, scratch);
    this.setPos(e, scratch.x, scratch.y, scratch.z);
    e.heading = turnToward(e.heading, scratch.heading + (e.dir < 0 ? Math.PI : 0), TURN_RATE * dt);
  }

  private arrive(e: CivilEntity, plan: CivilPlan, route: CivilRoute, atStart: boolean, routes: Map<string, CivilRoute>): void {
    const door = plan.entrances.find((d) => d.routeId === route.id && d.atStart === atStart);
    if (door && (e.retire > 0 || rnd(e) < 0.3)) {
      e.heading = door.heading + Math.PI;
      e.state = 'enter';
      return;
    }
    const linked = plan.links[route.id]?.[atStart ? 0 : 1] ?? [];
    const pick = linked.length > 0 && rnd(e) < 0.65 ? linked[Math.floor(rnd(e) * linked.length)] : undefined;
    if (pick) {
      const next = routes.get(pick.routeId);
      if (next) {
        e.routeId = next.id;
        e.s = pick.s;
        e.dir = pick.s >= next.total - 1e-6 ? -1 : pick.s <= 1e-6 ? 1 : rnd(e) < 0.5 ? 1 : -1;
        e.state = 'pause';
        e.timer = range(e, 0.5, 1.5);
        return;
      }
    }
    e.dir = e.dir === 1 ? -1 : 1;
    e.state = 'pause';
    e.timer = range(e, 1, 3);
  }

  private moveSpur(e: CivilEntity, plan: CivilPlan, dt: number, speed: number): void {
    const dx = e.spurToX - e.spurFromX;
    const dz = e.spurToZ - e.spurFromZ;
    const length = Math.hypot(dx, dz);
    e.spurT = length < 1e-6 ? 1 : Math.min(1, e.spurT + (speed * dt) / length);
    e.walk = ease(e.walk, speed > 0.02 ? 1 : 0, 6, dt);
    e.speedNow = ease(e.speedNow, speed, 6, dt);
    const x = e.spurFromX + dx * e.spurT;
    const z = e.spurFromZ + dz * e.spurT;
    this.setPos(e, x, groundY(plan.archetype, x, z), z);
    if (length > 1e-6) e.heading = turnToward(e.heading, Math.atan2(dx, dz), TURN_RATE * dt);
    if (e.spurT < 1) return;
    if (e.spurReturn) {
      e.state = 'walk';
      e.spurReturn = false;
      return;
    }
    const spot = plan.spots.find((s) => s.id === e.spotId);
    if (!spot) {
      e.state = 'walk';
      return;
    }
    e.heading = spot.heading;
    e.workStyle = spot.style === 'sit' ? 'sit' : spot.style;
    e.state = spot.style === 'sit' ? 'sit' : 'work';
    if (spot.style === 'sit') this.setPos(e, spot.x, spot.y, spot.z);
    e.timer = range(e, 7, 16);
  }

  // ---------------------------------------------------------------- vehicles

  private stepVehicle(e: CivilEntity, _plan: CivilPlan, routes: Map<string, CivilRoute>, mates: readonly CivilEntity[], dt: number): void {
    const route = routes.get(e.spec.routes[0] ?? '');
    if (!route) return;
    if (e.state === 'hidden') {
      if (!e.wantActive) return;
      const size = vehicleSize(e.spec.vehicleKind);
      const s = route.closed ? rnd(e) * route.total : 0;
      routePoint(route, s, scratch);
      // Wait at the depot until there is room for the whole vehicle.
      if (!this.roomFor(scratch.x, scratch.z, size.halfWidth, size.halfLength - size.halfWidth, scratch.heading)) return;
      e.routeId = route.id;
      e.dir = 1;
      e.s = s;
      this.setPos(e, scratch.x, scratch.y, scratch.z);
      e.heading = scratch.heading;
      e.state = 'drive';
      e.presence = 0;
      e.retire = 0;
      this.registered(e);
    }
    const retiring = !e.wantActive;
    if (e.state === 'park') {
      e.timer -= dt;
      e.speedNow = ease(e.speedNow, 0, 5, dt);
      if (e.timer <= 0) {
        if (retiring && e.retire > 1) {
          e.state = 'drive';
        } else {
          e.dir = e.dir === 1 ? -1 : 1;
          e.state = 'drive';
        }
      }
      routePoint(route, e.s, scratch);
      e.heading = turnToward(e.heading, scratch.heading + (e.dir < 0 ? Math.PI : 0), VEHICLE_TURN_RATE * dt);
    } else {
      let speed = e.spec.speed;
      for (const m of mates) {
        if (m === e || m.spec.kind !== 'vehicle' || m.routeId !== e.routeId || m.dir !== e.dir || m.presence < 0.5) continue;
        let ahead = (m.s - e.s) * e.dir;
        if (route.closed) ahead = ((ahead % route.total) + route.total) % route.total;
        if (ahead > 0 && ahead < VEHICLE_GAP) speed *= Math.max(0, (ahead - VEHICLE_STOP) / (VEHICLE_GAP - VEHICLE_STOP));
      }
      // Anything else in the way (a pedestrian, another vehicle at a crossing, the player) slows or stops it.
      speed *= e.slow;
      e.speedNow = ease(e.speedNow, speed, e.slow < 1 ? 5 : 3, dt);
      const ds = e.speedNow * dt * e.dir;
      let s1 = e.s + ds;
      if (route.closed) s1 = ((s1 % route.total) + route.total) % route.total;
      else if (s1 >= route.total || s1 <= 0) {
        s1 = s1 <= 0 ? 0 : route.total;
        e.state = 'park';
        e.timer = range(e, 3, 7);
      }
      e.s = s1;
      routePoint(route, s1, scratch);
      this.setPos(e, scratch.x, scratch.y, scratch.z);
      e.heading = turnToward(e.heading, scratch.heading + (e.dir < 0 ? Math.PI : 0), VEHICLE_TURN_RATE * dt);
      e.phase += (e.speedNow * dt) / 0.03;
    }
    e.walk = ease(e.walk, e.speedNow > 0.02 ? 1 : 0, 6, dt);
    const keep = !retiring || e.retire < RETIRE_DRIVE_SECONDS || (e.state === 'park' && e.retire < 1);
    this.updatePresence(e, keep ? 1 : 0, dt);
    if (e.presence <= 0 && !keep) e.state = 'hidden';
  }

  // ---------------------------------------------------------------- wildlife

  private stepDeer(e: CivilEntity, _plan: CivilPlan, routes: Map<string, CivilRoute>, dt: number): void {
    const route = routes.get(e.spec.routes[0] ?? '');
    if (!route) return;
    if (e.state === 'hidden') {
      if (!e.wantActive) return;
      const s = rnd(e) * route.total;
      routePoint(route, s, scratch);
      if (!this.roomFor(scratch.x, scratch.z, DEER_RADIUS)) return;
      e.routeId = route.id;
      e.s = s;
      e.dir = rnd(e) < 0.5 ? 1 : -1;
      this.setPos(e, scratch.x, scratch.y, scratch.z);
      e.heading = scratch.heading + (e.dir < 0 ? Math.PI : 0);
      e.state = 'walk';
      e.timer = range(e, 5, 12);
      e.presence = 0;
      this.registered(e);
    }
    if (e.state === 'graze') {
      e.timer -= dt;
      e.aux = ease(e.aux, 1, 3, dt);
      e.walk = ease(e.walk, 0, 5, dt);
      if (e.timer <= 0 || !e.wantActive) {
        e.state = 'walk';
        e.timer = range(e, 6, 14);
      }
    } else {
      e.aux = ease(e.aux, 0, 4, dt);
      e.speedNow = ease(e.speedNow, e.spec.speed * e.slow, 3, dt);
      e.walk = ease(e.walk, e.speedNow > 0.02 ? 1 : 0, 4, dt);
      let s1 = e.s + e.speedNow * dt * e.dir;
      if (route.closed) s1 = ((s1 % route.total) + route.total) % route.total;
      else if (s1 >= route.total || s1 <= 0) {
        s1 = s1 <= 0 ? 0 : route.total;
        e.dir = e.dir === 1 ? -1 : 1;
      }
      e.s = s1;
      routePoint(route, s1, scratch);
      this.setPos(e, scratch.x, scratch.y, scratch.z);
      e.heading = turnToward(e.heading, scratch.heading + (e.dir < 0 ? Math.PI : 0), 2.5 * dt);
      e.timer -= dt;
      if (e.timer <= 0 && e.wantActive) {
        e.state = 'graze';
        e.timer = range(e, 5, 12);
      }
    }
    e.phase += dt * (2 + e.walk * 5);
    this.updatePresence(e, e.wantActive ? 1 : 0, dt);
    if (e.presence <= 0 && !e.wantActive) e.state = 'hidden';
  }

  private stepBird(e: CivilEntity, plan: CivilPlan, dt: number): void {
    const perches = plan.perches;
    if (perches.length === 0) return;
    if (e.state === 'hidden') {
      if (!e.wantActive) return;
      e.perch = e.spec.seed % perches.length;
      const p = perches[e.perch];
      if (!p) return;
      this.setPos(e, p.x, p.y, p.z);
      e.heading = range(e, 0, Math.PI * 2);
      e.state = 'perch';
      e.timer = range(e, 2, 9);
      e.presence = 0;
    }
    if (e.state === 'perch') {
      e.aux = ease(e.aux, 0, 5, dt);
      e.walk = ease(e.walk, 0, 5, dt);
      e.timer -= dt;
      if (e.timer <= 0 && e.wantActive && perches.length > 1) {
        let next = Math.floor(rnd(e) * perches.length);
        if (next === e.perch) next = (next + 1) % perches.length;
        const a = perches[e.perch];
        const b = perches[next];
        if (a && b) {
          const dist = Math.hypot(b.x - a.x, b.z - a.z);
          let apex = Math.min(plan.flightCeiling - 0.2, Math.max(1.2, Math.max(a.y, b.y) + 0.9 + rnd(e) * 0.3));
          // The flight arches over buildings: climb a little higher while the line would clip one; if even the ceiling is not enough, stay perched.
          const solids = this.col?.solids ?? plan.solids;
          const top = plan.flightCeiling - 0.2;
          while (flightBlocked(solids, a, b, apex - Math.max(a.y, b.y)) && apex < top) apex = Math.min(top, apex + 0.2);
          if (flightBlocked(solids, a, b, apex - Math.max(a.y, b.y))) {
            e.timer = range(e, 2, 5);
            return;
          }
          e.fly = { ax: a.x, ay: a.y, az: a.z, bx: b.x, by: b.y, bz: b.z, apex: apex - Math.max(a.y, b.y), t: 0, dur: Math.max(2.5, dist / e.spec.speed + 1.5) };
          e.perch = next;
          e.state = 'fly';
        }
      } else if (e.timer <= 0 && !e.wantActive) {
        this.updatePresence(e, 0, dt * 0.8);
      }
      if (e.wantActive) this.updatePresence(e, 1, dt);
      else if (e.timer <= 0) this.updatePresence(e, 0, dt);
      if (e.presence <= 0 && !e.wantActive) e.state = 'hidden';
    } else if (e.state === 'fly' && e.fly) {
      const f = e.fly;
      f.t = Math.min(1, f.t + dt / f.dur);
      const hp = f.t * f.t * (3 - 2 * f.t);
      const x = f.ax + (f.bx - f.ax) * hp;
      const z = f.az + (f.bz - f.az) * hp;
      const side = Math.sin(f.t * Math.PI * 2) * 0.12;
      const dx = f.bx - f.ax;
      const dz = f.bz - f.az;
      const len = Math.hypot(dx, dz) || 1;
      const y = f.ay + (f.by - f.ay) * f.t + f.apex * Math.pow(Math.sin(f.t * Math.PI), 0.7);
      const nx = x - (dz / len) * side;
      const nz = z + (dx / len) * side;
      const heading = Math.atan2(nx - e.x, nz - e.z);
      e.heading = turnToward(e.heading, heading, 8 * dt);
      this.setPos(e, nx, y, nz);
      e.aux = ease(e.aux, f.t > 0.9 ? 0.5 : 1, 8, dt);
      e.walk = 1;
      e.phase += dt * (16 + 6 * e.aux);
      this.updatePresence(e, 1, dt);
      if (f.t >= 1) {
        e.state = 'perch';
        e.fly = null;
        e.timer = range(e, 5, 18);
        e.heading = range(e, 0, Math.PI * 2);
      }
    }
  }

  private stepButterfly(e: CivilEntity, plan: CivilPlan, dt: number): void {
    const zone = plan.insectZones[e.spec.zone % Math.max(1, plan.insectZones.length)];
    if (!zone) return;
    if (e.state === 'hidden') {
      if (!e.wantActive) return;
      e.state = 'flutter';
      e.presence = 0;
    }
    e.timer += dt;
    const a = e.timer * 0.55 + e.spec.seed * 0.013;
    const r = zone.radius * 0.8;
    const x = zone.center.x + r * Math.sin(a * 1.1 + 1.3) * Math.cos(a * 0.37);
    const z = zone.center.z + r * Math.cos(a * 0.9) * Math.sin(a * 0.29 + 0.6);
    const y = groundY(plan.archetype, x, z) + 0.1 + 0.05 * Math.sin(a * 3);
    // Butterflies drift round trees, rocks and walls rather than through them.
    const clear = this.col ? this.col.clearOfSolids(x, z, y, 0.03) : { x, z };
    if (Math.hypot(clear.x - e.x, clear.z - e.z) > 1e-4) e.heading = turnToward(e.heading, Math.atan2(clear.x - e.x, clear.z - e.z), 6 * dt);
    this.setPos(e, clear.x, y, clear.z);
    e.phase += dt * 22;
    e.aux = 1;
    this.updatePresence(e, e.wantActive ? 1 : 0, dt);
    if (e.presence <= 0 && !e.wantActive) e.state = 'hidden';
  }
}
