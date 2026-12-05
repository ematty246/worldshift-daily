import { buildSolids, HUMAN_RADIUS, type SolidField } from './civil-collision.ts';
import { islandBlueprint } from '../island-design/island-blueprints.ts';
import { surfaceHeight } from '../island-design/island-terrain.ts';
import type { IslandBlueprint, Vec3 } from '../island-design/blueprint-types.ts';
import type { IslandArchetype } from '../world-types.ts';
import type { CivilEntrance, CivilPlan, CivilRoute, CivilSpot, RouteLink, RouteStop, WorkStyle } from './civil-types.ts';

/**
 * Turns the Phase 7A navigation metadata into walkable routes, stops and spots.
 * Nothing here invents geometry: routes are the blueprint's own paths (clipped
 * only where they would touch scenery baked into the island).
 */

const planCache = new Map<IslandArchetype, CivilPlan>();

export function pathLengths(points: readonly Vec3[], closed: boolean): { lengths: number[]; total: number } {
  const lengths: number[] = [0];
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    if (!a || !b) continue;
    total += Math.hypot(b.x - a.x, b.z - a.z);
    lengths.push(total);
  }
  const first = points[0];
  const last = points[points.length - 1];
  if (closed && first && last) total += Math.hypot(first.x - last.x, first.z - last.z);
  return { lengths, total };
}

function makeRoute(id: string, kind: CivilRoute['kind'], points: readonly Vec3[], closed: boolean, steps: boolean): CivilRoute {
  const { lengths, total } = pathLengths(points, closed);
  return { id, kind, points, closed, steps, lengths, total };
}

export type RoutePoint = { x: number; y: number; z: number; heading: number };

/** Position and travel heading (direction of increasing arc length) at arc length `s`. Closed routes wrap. */
export function routePoint(route: CivilRoute, sIn: number, out: RoutePoint): RoutePoint {
  const pts = route.points;
  const n = pts.length;
  let s = sIn;
  if (route.closed) s = ((s % route.total) + route.total) % route.total;
  else s = Math.min(route.total, Math.max(0, s));
  let i = 0;
  while (i < n - 1 && (route.lengths[i + 1] ?? route.total) < s) i += 1;
  let a = pts[i];
  let b = pts[i + 1];
  let start = route.lengths[i] ?? 0;
  let end = route.lengths[i + 1] ?? route.total;
  if (!b) {
    // Closed wrap segment (last → first).
    b = pts[0];
    start = route.lengths[n - 1] ?? 0;
    end = route.total;
    a = pts[n - 1];
  }
  if (!a || !b) return out;
  const t = end > start ? (s - start) / (end - start) : 0;
  out.x = a.x + (b.x - a.x) * t;
  out.y = a.y + (b.y - a.y) * t;
  out.z = a.z + (b.z - a.z) * t;
  out.heading = Math.atan2(b.x - a.x, b.z - a.z);
  return out;
}

export function nearestOnRoute(route: CivilRoute, x: number, z: number): { s: number; distance: number } {
  let best = { s: 0, distance: Infinity };
  const pts = route.points;
  const count = route.closed ? pts.length : pts.length - 1;
  for (let i = 0; i < count; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len2 = dx * dx + dz * dz;
    const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - a.x) * dx + (z - a.z) * dz) / len2)) : 0;
    const d = Math.hypot(a.x + dx * t - x, a.z + dz * t - z);
    if (d < best.distance) best = { s: (route.lengths[i] ?? 0) + Math.sqrt(len2) * t, distance: d };
  }
  return best;
}

/** True when (x, z, y) lies inside a keep-out obstacle or on open water. */
export function isBlocked(plan: Pick<CivilPlan, 'obstacles' | 'waterBodies'>, x: number, z: number, y: number, margin = 0, exempt: ReadonlySet<string> | null = null): boolean {
  for (const o of plan.obstacles) {
    if (exempt?.has(o.id)) continue;
    if (Math.hypot(x - o.x, z - o.z) < o.radius + margin) return true;
  }
  for (const w of plan.waterBodies) {
    if (w.inCliff || w.kind === 'fountain') {
      if (w.kind === 'fountain' && Math.hypot(x - w.x, z - w.z) < w.radius + margin) return true;
      continue;
    }
    if (y < w.level + 0.03 && Math.hypot(x - w.x, z - w.z) < w.radius + margin) return true;
  }
  return false;
}

const VEHICLE_CLIP_HALF = 0.085;
const VEHICLE_CLIP_RADIUS = 0.065;

/** Longest contiguous piece of an open route that keeps `clearance` from every point in `keepAway`. */
function clipAwayFrom(route: CivilRoute, keepAway: readonly { x: number; z: number }[], clearance: number, solids: SolidField): CivilRoute {
  if (route.closed) return route;
  const samples = Math.ceil(route.total / 0.04);
  const out: { s0: number; s1: number } = { s0: 0, s1: 0 };
  let best = { s0: 0, s1: 0 };
  let open = false;
  const p: RoutePoint = { x: 0, y: 0, z: 0, heading: 0 };
  for (let i = 0; i <= samples; i += 1) {
    const s = (i / samples) * route.total;
    routePoint(route, s, p);
    // A vehicle is a capsule 0.3 long and 0.13 wide: none of it may touch a building or a pond.
    const clear = keepAway.every((k) => Math.hypot(p.x - k.x, p.z - k.z) >= clearance) && !solids.capsuleBlocked(p.x, p.z, p.heading, VEHICLE_CLIP_HALF, VEHICLE_CLIP_RADIUS);
    if (clear) {
      if (!open) {
        out.s0 = s;
        open = true;
      }
      out.s1 = s;
      if (out.s1 - out.s0 > best.s1 - best.s0) best = { s0: out.s0, s1: out.s1 };
    } else open = false;
  }
  if (best.s1 - best.s0 >= route.total - 1e-6) return route;
  if (best.s1 - best.s0 < 0.3) return route;
  const pts: Vec3[] = [];
  const first = routePoint(route, best.s0, { x: 0, y: 0, z: 0, heading: 0 });
  pts.push({ x: first.x, y: first.y, z: first.z });
  route.points.forEach((pt, i) => {
    const at = route.lengths[i] ?? 0;
    if (at > best.s0 + 1e-6 && at < best.s1 - 1e-6) pts.push(pt);
  });
  const last = routePoint(route, best.s1, { x: 0, y: 0, z: 0, heading: 0 });
  pts.push({ x: last.x, y: last.y, z: last.z });
  return makeRoute(route.id, route.kind, pts, false, route.steps);
}

const STYLE_WORDS: readonly (readonly [RegExp, WorkStyle])[] = [
  [/sitting/, 'sit'],
  [/chop|clean|rak|weld|stack|repair|maintain|open/, 'swing'],
  [/harvest|pick|plant|weed|water|garden|sampl/, 'bend'],
  [/chat|sightsee|watch|view|bird/, 'chat'],
  [/inspect|monitor|read|check|operat|load|fish/, 'inspect'],
];

export function workStyleFor(action: string): WorkStyle {
  const a = action.toLowerCase();
  for (const [pattern, style] of STYLE_WORDS) if (pattern.test(a)) return style;
  return 'stand';
}

/** Parked, baked-in vehicles whose spots moving vehicles must not duplicate (Harvest's tractor by the shed). */
function parkedVehicles(blueprint: IslandBlueprint): { x: number; z: number }[] {
  const out: { x: number; z: number }[] = [];
  for (const s of blueprint.structures) {
    if (s.kind !== 'equipment-shed') continue;
    // The baked tractor stands in front of the shed door, 0.18 of its depth ahead of centre.
    const d = s.depth * 0.18;
    out.push({ x: s.x + Math.sin(s.rotation) * d, z: s.z + Math.cos(s.rotation) * d });
    // And the shed's own forecourt.
    out.push({ x: s.x + Math.sin(s.rotation) * (s.depth / 2 + 0.12), z: s.z + Math.cos(s.rotation) * (s.depth / 2 + 0.12) });
  }
  return out;
}

export function buildCivilPlan(archetype: IslandArchetype): CivilPlan {
  const cached = planCache.get(archetype);
  if (cached) return cached;
  const bp = islandBlueprint(archetype);
  const nav = bp.navigation;
  const parked = parkedVehicles(bp);
  const solids = buildSolids(bp);
  const routes: CivilRoute[] = nav.paths.map((p) => {
    const route = makeRoute(p.id, p.kind, p.points, p.closed, p.steps);
    return p.kind === 'vehicle' || p.kind === 'service' ? clipAwayFrom(route, parked, 0.3, solids) : route;
  });
  const byId = new Map(routes.map((r) => [r.id, r]));
  const walkRoutes = routes.filter((r) => r.kind === 'pedestrian').map((r) => r.id);
  const vehicleRoutes = routes.filter((r) => r.kind === 'vehicle' || r.kind === 'service').map((r) => r.id);
  const wildlifeRoutes = routes.filter((r) => r.kind === 'wildlife').map((r) => r.id);

  // Entrances: the walk route that ends at each door.
  const entrances: CivilEntrance[] = nav.entrances.map((e) => {
    let found: { routeId: string; atStart: boolean } | null = null;
    let bestD = 0.16;
    for (const id of walkRoutes) {
      const r = byId.get(id);
      if (!r || r.closed) continue;
      const first = r.points[0];
      const last = r.points[r.points.length - 1];
      if (first && Math.hypot(first.x - e.position.x, first.z - e.position.z) < bestD) {
        bestD = Math.hypot(first.x - e.position.x, first.z - e.position.z);
        found = { routeId: id, atStart: true };
      }
      if (last && Math.hypot(last.x - e.position.x, last.z - e.position.z) < bestD) {
        bestD = Math.hypot(last.x - e.position.x, last.z - e.position.z);
        found = { routeId: id, atStart: false };
      }
    }
    return { structureId: e.structureId, x: e.position.x, y: e.position.y, z: e.position.z, heading: e.heading, routeId: found?.routeId ?? null, atStart: found?.atStart ?? false };
  });

  // Where routes meet: an end of one route touching any vertex of another.
  const links: Record<string, [RouteLink[], RouteLink[]]> = {};
  for (const id of walkRoutes) {
    const r = byId.get(id);
    if (!r) continue;
    const ends: [RouteLink[], RouteLink[]] = [[], []];
    const endpoints = r.closed ? [] : [r.points[0], r.points[r.points.length - 1]];
    endpoints.forEach((pt, side) => {
      if (!pt) return;
      for (const otherId of walkRoutes) {
        if (otherId === id) continue;
        const other = byId.get(otherId);
        if (!other) continue;
        const near = nearestOnRoute(other, pt.x, pt.z);
        if (near.distance < 0.1) ends[side === 0 ? 0 : 1].push({ routeId: otherId, s: near.s });
      }
    });
    links[id] = ends;
  }

  // Activity spots: attach to the nearest walk route; a straight spur is used only when it clears every obstacle.
  const preliminary = { obstacles: nav.obstacles, waterBodies: bp.water.bodies };
  const entranceStructures = new Set(nav.entrances.map((e) => e.structureId));
  const spots: CivilSpot[] = nav.activities.map((a) => {
    let best: { routeId: string; s: number; distance: number } | null = null;
    for (const id of walkRoutes) {
      const r = byId.get(id);
      if (!r) continue;
      const near = nearestOnRoute(r, a.position.x, a.position.z);
      if (!best || near.distance < best.distance) best = { routeId: id, s: near.s, distance: near.distance };
    }
    let spur = false;
    if (best && best.distance < 0.75) {
      const r = byId.get(best.routeId);
      const from = r ? routePoint(r, best.s, { x: 0, y: 0, z: 0, heading: 0 }) : null;
      if (from) {
        spur = !solids.blocked(a.position.x, a.position.z, HUMAN_RADIUS - 0.005);
        for (let i = 1; i <= 8; i += 1) {
          const t = i / 8;
          const x = from.x + (a.position.x - from.x) * t;
          const z = from.z + (a.position.z - from.z) * t;
          if (isBlocked(preliminary, x, z, a.position.y, 0.02, entranceStructures) && t < 0.99) spur = false;
          // The person is a disc 0.06 across: the spot and the way to it must not touch a building, a machine or a pond.
          if (t < 0.99 && solids.blocked(x, z, HUMAN_RADIUS - 0.005)) spur = false;
        }
      }
    }
    return {
      id: a.id,
      role: a.role,
      action: a.action,
      style: workStyleFor(a.action),
      x: a.position.x,
      y: a.position.y,
      z: a.position.z,
      heading: a.heading,
      routeId: best && best.distance < 0.75 ? best.routeId : null,
      s: best?.s ?? 0,
      spur,
    };
  });

  // Stops along each walk route: attached activity spots and gathering areas.
  const stops: Record<string, RouteStop[]> = {};
  for (const id of [...walkRoutes, ...wildlifeRoutes]) stops[id] = [];
  for (const spot of spots) if (spot.routeId) stops[spot.routeId]?.push({ s: spot.s, kind: 'spot', ref: spot.id });
  for (const g of nav.gatherings) {
    for (const id of walkRoutes) {
      const r = byId.get(id);
      if (!r) continue;
      const near = nearestOnRoute(r, g.center.x, g.center.z);
      if (near.distance < g.radius + 0.2) stops[id]?.push({ s: near.s, kind: 'gather', ref: g.id });
    }
  }
  for (const list of Object.values(stops)) list.sort((a, b) => a.s - b.s);

  // Flight stays inside the island's effect bounds.
  const plan: CivilPlan = {
    archetype,
    routes,
    walkRoutes,
    vehicleRoutes,
    wildlifeRoutes,
    stops,
    links,
    spots,
    entrances,
    gatherings: nav.gatherings,
    insectZones: nav.insectZones,
    perches: nav.perches,
    obstacles: nav.obstacles,
    waterBodies: bp.water.bodies,
    parked,
    solids,
    flightCeiling: Math.min(bp.effectBounds.top, 2.6),
    flightRadius: bp.effectBounds.radius,
  };
  planCache.set(archetype, plan);
  return plan;
}

export function groundY(archetype: IslandArchetype, x: number, z: number): number {
  return surfaceHeight(islandBlueprint(archetype).terrain, x, z);
}
