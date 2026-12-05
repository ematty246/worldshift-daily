import { BOARD_TOP_Y, BOARD_UNDERSIDE_Y } from '../camera-framing.ts';
import { WATCHTOWER_TOP_LIMIT } from './watchtower.ts';
import { ARCHETYPE_DEFINITIONS } from '../world-layout.ts';
import type { IslandArchetype } from '../world-types.ts';
import { entrancePoint, footprintCorners, insideFootprint, toStructureLocal } from './blueprint-kit.ts';
import type { IslandBlueprint, StructureSpec, Vec2, Vec3, WaterBody } from './blueprint-types.ts';
import { PORT_BAY_CENTERS, PORT_BAY_CLEARANCE, surfaceHeight, worstCaseRadius } from './island-terrain.ts';

/** Fraction of the worst-case rim radius that navigation may use (keeps actors off cliff edges). */
export const NAV_SAFE_MARGIN = 0.86;
/** Fraction of the worst-case rim radius that buildings may reach. */
export const BUILD_MARGIN = 0.95;
/** Fraction of the worst-case rim radius a deck or stair (with its rail) may reach: it may overhang the grass edge, never the cliff. */
export const SURFACE_MARGIN = 0.98;
/** Steepest walkable rise-over-run outside stairways. */
export const MAX_WALK_SLOPE = 0.7;

export function radialFraction(blueprint: IslandBlueprint, x: number, z: number): number {
  return Math.hypot(x, z) / worstCaseRadius(blueprint.terrain, Math.atan2(z, x));
}

/** Bays that host a resource port on this archetype (they must stay clear; unused edges may be built on). */
export function activeBays(archetype: IslandArchetype): typeof PORT_BAY_CENTERS {
  const used = new Set(ARCHETYPE_DEFINITIONS[archetype].ports.map((port) => port.direction));
  return PORT_BAY_CENTERS.filter((bay) => used.has(bay.direction));
}

export function distanceToNearestBay(x: number, z: number, bays: typeof PORT_BAY_CENTERS = PORT_BAY_CENTERS): number {
  return Math.min(Infinity, ...bays.map((bay) => Math.hypot(x - bay.x, z - bay.z)));
}

/** Distance from a point to a structure footprint (0 when inside). */
export function distanceToFootprint(structure: StructureSpec, x: number, z: number): number {
  const local = toStructureLocal(structure, x, z);
  const dx = Math.max(0, Math.abs(local.x) - structure.width / 2);
  const dz = Math.max(0, Math.abs(local.z) - structure.depth / 2);
  return Math.hypot(dx, dz);
}

function footprintSamples(structure: StructureSpec, steps = 5): Vec2[] {
  const points: Vec2[] = [];
  for (let i = 0; i <= steps; i += 1) {
    for (let j = 0; j <= steps; j += 1) {
      const lx = (i / steps - 0.5) * structure.width;
      const lz = (j / steps - 0.5) * structure.depth;
      const c = Math.cos(structure.rotation);
      const s = Math.sin(structure.rotation);
      points.push({ x: structure.x + lx * c + lz * s, z: structure.z - lx * s + lz * c });
    }
  }
  return points;
}

function samplePolyline(points: readonly Vec3[], closed: boolean, step = 0.05): Vec3[] {
  const out: Vec3[] = [];
  const count = closed ? points.length : points.length - 1;
  for (let i = 0; i < count; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    if (!a || !b) continue;
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / step));
    for (let k = 0; k <= n; k += 1) {
      const t = k / n;
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t });
    }
  }
  return out;
}

function inWater(bodies: readonly WaterBody[], x: number, z: number, margin = 0): boolean {
  return bodies.some((body) => !body.inCliff && Math.hypot(x - body.x, z - body.z) < body.radius - margin);
}

/**
 * Returns human-readable problems with a blueprint. An empty list means every
 * building fits the island, keeps the port bays clear, and every navigation
 * anchor is on safe, walkable ground.
 */
export function validateBlueprint(blueprint: IslandBlueprint): string[] {
  const problems: string[] = [];
  const { structures, water, navigation } = blueprint;
  const ground = (x: number, z: number): number => surfaceHeight(blueprint.terrain, x, z);
  const ids = new Set<string>();
  const bays = activeBays(blueprint.archetype);

  for (const s of structures) {
    if (ids.has(s.id)) problems.push(`duplicate structure ${s.id}`);
    ids.add(s.id);
    for (const c of footprintCorners(s)) {
      if (radialFraction(blueprint, c.x, c.z) > BUILD_MARGIN) problems.push(`${s.id} overhangs the cliff`);
    }
    for (const p of footprintSamples(s)) {
      if (distanceToNearestBay(p.x, p.z, bays) < PORT_BAY_CLEARANCE) {
        problems.push(`${s.id} intrudes on a port bay`);
        break;
      }
    }
    const ceiling = s.kind === 'watchtower' ? WATCHTOWER_TOP_LIMIT : BOARD_TOP_Y - 0.1;
    if (s.y + s.height > ceiling) problems.push(`${s.id} is taller than the framing envelope`);
    for (const other of structures) {
      if (other === s || other.id < s.id) continue;
      if (footprintSamples(s).some((p) => insideFootprint(other, p.x, p.z, -0.01))) problems.push(`${s.id} overlaps ${other.id}`);
    }
    for (const body of water.bodies) {
      if (body.inCliff) continue;
      if (footprintSamples(s).some((p) => Math.hypot(p.x - body.x, p.z - body.z) < body.radius - 0.01)) problems.push(`${s.id} stands in ${body.id}`);
    }
  }

  // ---- Water ----
  const bodyById = new Map(water.bodies.map((body) => [body.id, body]));
  for (const body of water.bodies) {
    const rim = worstCaseRadius(blueprint.terrain, Math.atan2(body.z, body.x));
    const r = Math.hypot(body.x, body.z);
    if (body.inCliff) {
      if (r < rim * 0.85 || r > rim + 0.5) problems.push(`${body.id} is not attached to the cliff`);
      if (body.level >= 0 || body.level < BOARD_UNDERSIDE_Y) problems.push(`${body.id} level is outside the cliff band`);
      const angle = Math.atan2(body.z, body.x);
      for (const bay of bays) {
        if (Math.abs(Math.atan2(Math.sin(angle - Math.atan2(bay.z, bay.x)), Math.cos(angle - Math.atan2(bay.z, bay.x)))) < 0.45) problems.push(`${body.id} blocks the ${bay.direction} bridge corridor`);
      }
    } else {
      if ((r + body.radius) / rim > BUILD_MARGIN) problems.push(`${body.id} spills over the rim`);
      if (distanceToNearestBay(body.x, body.z, bays) < PORT_BAY_CLEARANCE + body.radius) problems.push(`${body.id} floods a port bay`);
    }
  }
  const knownEndpoint = (id: string): boolean => bodyById.has(id) || /^port:(north|east|south|west)$/.test(id);
  for (const course of water.courses) {
    const from = bodyById.get(course.from);
    const to = bodyById.get(course.to);
    const first = course.points[0];
    const last = course.points[course.points.length - 1];
    if (!from || !to || !first || !last) {
      problems.push(`${course.id} has unknown endpoints`);
      continue;
    }
    if (Math.hypot(first.x - from.x, first.z - from.z) > from.radius + 0.16) problems.push(`${course.id} does not leave ${from.id}`);
    if (Math.abs(first.y - from.level) > 0.08) problems.push(`${course.id} starts off the ${from.id} surface`);
    if (Math.hypot(last.x - to.x, last.z - to.z) > to.radius) problems.push(`${course.id} does not land inside ${to.id}`);
    if (Math.abs(last.y - to.level) > 0.08) problems.push(`${course.id} ends off the ${to.id} surface`);
    for (let i = 1; i < course.points.length; i += 1) {
      const a = course.points[i - 1];
      const b = course.points[i];
      if (a && b && b.y > a.y + 1e-6) problems.push(`${course.id} flows uphill`);
    }
  }
  for (const pipe of water.pipes) {
    if (!knownEndpoint(pipe.from) || !knownEndpoint(pipe.to)) problems.push(`${pipe.id} has unknown endpoints`);
    if (pipe.points.length < 2) problems.push(`${pipe.id} is too short`);
  }

  // ---- Elevated walkable surfaces (decks and stairs) ----
  const surfaceIds = new Set<string>();
  for (const surface of navigation.surfaces) {
    if (surfaceIds.has(surface.id)) problems.push(`duplicate surface ${surface.id}`);
    surfaceIds.add(surface.id);
    const reach = surface.kind === 'disk' ? surface.radius : surface.halfWidth;
    const anchors: readonly Vec3[] = surface.kind === 'disk' ? [{ x: surface.x, y: surface.y, z: surface.z }] : surface.points;
    for (const p of anchors) {
      // The farthest edge of the surface, plus the rail, must stay on the island for every possible rim.
      const farthest = Math.hypot(p.x, p.z) + reach + 0.05;
      if (farthest / worstCaseRadius(blueprint.terrain, Math.atan2(p.z, p.x)) > SURFACE_MARGIN) {
        problems.push(`${surface.id} overhangs the cliff`);
        break;
      }
    }
    if (surface.kind === 'ramp') {
      const first = surface.points[0];
      if (first && Math.abs(first.y - ground(first.x, first.z)) > 0.05) problems.push(`${surface.id} does not start on the ground`);
      for (let i = 1; i < surface.points.length; i += 1) {
        const a = surface.points[i - 1];
        const b = surface.points[i];
        if (a && b && b.y < a.y - 1e-9) problems.push(`${surface.id} descends along its length`);
      }
    }
  }

  // ---- Navigation ----
  const entranceNear = (x: number, z: number): boolean =>
    structures.some((s) => s.entrance && Math.hypot(entrancePoint(s).x - x, entrancePoint(s).z - z) < 0.16);
  for (const path of navigation.paths) {
    for (const p of path.points) {
      if (Math.abs(p.y - ground(p.x, p.z)) > 1e-6) problems.push(`${path.id} floats above the ground`);
    }
    for (const p of samplePolyline(path.points, path.closed)) {
      if (radialFraction(blueprint, p.x, p.z) > NAV_SAFE_MARGIN) {
        problems.push(`${path.id} runs too close to the cliff`);
        break;
      }
      if (distanceToNearestBay(p.x, p.z, bays) < PORT_BAY_CLEARANCE) {
        problems.push(`${path.id} enters a port bay`);
        break;
      }
      const blocked = structures.find((s) => insideFootprint(s, p.x, p.z, -0.02));
      if (blocked && !entranceNear(p.x, p.z)) {
        problems.push(`${path.id} passes through ${blocked.id}`);
        break;
      }
      if (path.kind !== 'wildlife' && inWater(water.bodies, p.x, p.z, 0.02)) {
        problems.push(`${path.id} runs through water`);
        break;
      }
    }
    if (!path.steps) {
      const fine = samplePolyline(path.points, path.closed, 0.04);
      for (let i = 1; i < fine.length; i += 1) {
        const a = fine[i - 1];
        const b = fine[i];
        if (!a || !b) continue;
        const run = Math.hypot(b.x - a.x, b.z - a.z);
        if (run > 1e-4 && Math.abs(ground(b.x, b.z) - ground(a.x, a.z)) / run > MAX_WALK_SLOPE) {
          problems.push(`${path.id} is too steep to walk`);
          break;
        }
      }
    }
  }
  const points: { id: string; p: Vec3 }[] = [
    ...navigation.spawns.map((s) => ({ id: s.id, p: s.position })),
    ...navigation.activities.map((a) => ({ id: a.id, p: a.position })),
    ...navigation.gatherings.map((g) => ({ id: `gather:${g.id}`, p: g.center })),
    ...navigation.entrances.map((e) => ({ id: `entrance:${e.structureId}`, p: e.position })),
  ];
  for (const { id, p } of points) {
    if (radialFraction(blueprint, p.x, p.z) > NAV_SAFE_MARGIN) problems.push(`${id} is too close to the cliff`);
    if (distanceToNearestBay(p.x, p.z, bays) < PORT_BAY_CLEARANCE) problems.push(`${id} sits in a port bay`);
    if (Math.abs(p.y - ground(p.x, p.z)) > 1e-6) problems.push(`${id} is not on the ground`);
    const blocked = structures.find((s) => insideFootprint(s, p.x, p.z, -0.03));
    if (blocked && !id.startsWith('tend-')) problems.push(`${id} is inside ${blocked.id}`);
    // A gathering may ring a fountain; only its edge has to be dry.
    if (!id.startsWith('gather:') && inWater(water.bodies, p.x, p.z, 0.02)) problems.push(`${id} is under water`);
  }

  // ---- Anchors ----
  const bounds = blueprint.effectBounds;
  for (const effect of blueprint.effects) {
    const p = effect.position;
    if (Math.hypot(p.x, p.z) > bounds.radius || p.y > bounds.top || p.y < bounds.bottom) problems.push(`${effect.id} is outside the effect bounds`);
  }
  for (const light of blueprint.lights) {
    if (radialFraction(blueprint, light.position.x, light.position.z) > BUILD_MARGIN) problems.push(`${light.id} hangs over the cliff`);
  }
  if (blueprint.audio.length === 0) problems.push('no audio anchors');
  for (const id of blueprint.cinematic.landmarks) if (!ids.has(id)) problems.push(`landmark ${id} does not exist`);
  return problems;
}
