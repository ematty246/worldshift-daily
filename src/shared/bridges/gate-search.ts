import type { GateSpec, IslandBlueprint, Vec2 } from '../island-design/blueprint-types.ts';
import { createIslandShape, surfaceSlope, worstCaseRadius, type IslandShape } from '../island-design/island-terrain.ts';
import { buildWalkWorld, clearance, isSafe, type WalkWorld } from '../exploration/island-walk.ts';
import { GATE_DIRECTIONS, MIN_LATERAL, RIM_MARGIN, axisOf, gatePoint, lateralOf } from './gate-frame.ts';

/**
 * Phase 7G.1.3: finds, for one island, the closest bridge gate to each port axis on each side. Offline logic: its
 * result is committed as `BRIDGE_GATES_V1` (bridges/bridge-gates) and a unit test asserts the two agree, so a change
 * to a blueprint can never silently leave a gate inside a building.
 *
 * The search is seed independent: it uses the smallest perimeter any seed can have, so a gate that is clear and
 * reachable here is clear and reachable on every island of that archetype.
 */

const GRID = 0.05;
const REACH = 2.7;
/** Lateral offsets tried, closest to the axis first. */
export const GATE_LATERALS: readonly number[] = Array.from({ length: 21 }, (_, i) => Math.round((MIN_LATERAL + 0.04 * i) * 100) / 100);
/** Half width of the platform footprint that must be free of buildings and water. */
const FOOTPRINT_HALF = 0.22;
/** Footprint points may come this close to an obstacle (the walker radius is subtracted from `clearance`). */
const FOOTPRINT_CLEARANCE = -0.05;
const MAX_SLOPE = 0.9;
/** The platform is at least this long (the walker steps on at its inner end, inside the walkable boundary). */
const MIN_PLATFORM = 0.26;
const MAX_PLATFORM = 1.2;
/** The approach path keeps this much room to the buildings (the walker radius is 0.05). */
const APPROACH_SPACING = 0.3;
/** A bent boardwalk is at most this long. */
const MAX_BOARDWALK = 1.1;
/** ...and at least this long, so a bend is never a tiny dogleg that a rope cannot follow. */
const MIN_BOARDWALK = 0.22;

/** The blueprint as it was before gates were added, so the search never depends on its own previous result. */
export function withoutGates(blueprint: IslandBlueprint): IslandBlueprint {
  const navigation = { ...blueprint.navigation, gates: [], keepClear: blueprint.navigation.keepClear.filter((c) => !c.id.startsWith('gate-')) };
  return { ...blueprint, navigation };
}

function worstShape(blueprint: IslandBlueprint): IslandShape {
  const radiusAt = (theta: number): number => worstCaseRadius(blueprint.terrain, theta);
  return { radiusAt, isInside: (x, z, margin = 0.9) => Math.hypot(x, z) <= radiusAt(Math.atan2(z, x)) * margin };
}

/** The island's walk world on the smallest perimeter (what every seed can at least walk on). */
export function worstCaseWalkWorld(blueprint: IslandBlueprint): WalkWorld {
  const world = buildWalkWorld(withoutGates(blueprint), 1);
  return { ...world, shape: worstShape(blueprint) };
}

type Flood = { readonly reached: Map<number, number>; readonly cell: (x: number, z: number) => number };

function cellKey(i: number, j: number): number {
  const n = Math.ceil(REACH / GRID);
  return (i + n) * (2 * n + 1) + (j + n);
}

/** Flood fill over safe ground from the entrance. `reached` maps a cell to the cell it was reached from (the entrance maps to itself). */
function flood(world: WalkWorld): Flood {
  const n = Math.ceil(REACH / GRID);
  const reached = new Map<number, number>();
  const start = cellKey(Math.round(world.entrance.x / GRID), Math.round(world.entrance.z / GRID));
  reached.set(start, start);
  const queue: [number, number][] = [[Math.round(world.entrance.x / GRID), Math.round(world.entrance.z / GRID)]];
  while (queue.length > 0) {
    const next = queue.shift();
    if (!next) break;
    const [i, j] = next;
    const from = cellKey(i, j);
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const a = i + di;
      const b = j + dj;
      if (Math.abs(a) > n || Math.abs(b) > n) continue;
      const k = cellKey(a, b);
      if (reached.has(k)) continue;
      if (!isSafe(world, a * GRID, b * GRID)) continue;
      reached.set(k, from);
      queue.push([a, b]);
    }
  }
  return { reached, cell: (x, z) => cellKey(Math.round(x / GRID), Math.round(z / GRID)) };
}

function cellCentre(key: number): Vec2 {
  const n = Math.ceil(REACH / GRID);
  const width = 2 * n + 1;
  return { x: (Math.floor(key / width) - n) * GRID, z: ((key % width) - n) * GRID };
}

/** The way back to the entrance from a reached cell, as points about every `APPROACH_SPACING`. */
function approachFrom(flooded: Flood, key: number): Vec2[] {
  const cells: Vec2[] = [];
  let at = key;
  for (let guard = 0; guard < 100000; guard += 1) {
    cells.push(cellCentre(at));
    const from = flooded.reached.get(at);
    if (from === undefined || from === at) break;
    at = from;
  }
  const out: Vec2[] = [];
  let carried = APPROACH_SPACING;
  let last: Vec2 | null = null;
  for (const c of cells) {
    if (last) carried += Math.hypot(c.x - last.x, c.z - last.z);
    last = c;
    if (carried >= APPROACH_SPACING) {
      out.push({ x: Math.round(c.x * 100) / 100, z: Math.round(c.z * 100) / 100 });
      carried = 0;
    }
  }
  return out;
}

function footprintClear(world: WalkWorld, blueprint: IslandBlueprint, x: number, z: number, nx: number, nz: number): boolean {
  for (const offset of [-FOOTPRINT_HALF, 0, FOOTPRINT_HALF]) {
    const px = x + nx * offset;
    const pz = z + nz * offset;
    if (clearance(world, px, pz) < FOOTPRINT_CLEARANCE || surfaceSlope(blueprint.terrain, px, pz) > MAX_SLOPE) return false;
  }
  return true;
}

function segmentClear(world: WalkWorld, blueprint: IslandBlueprint, a: Vec2, b: Vec2): boolean {
  const length = Math.hypot(b.x - a.x, b.z - a.z);
  if (length < 1e-6) return true;
  const nx = -(b.z - a.z) / length;
  const nz = (b.x - a.x) / length;
  for (let t = 0; t <= length; t += 0.04) {
    if (!footprintClear(world, blueprint, a.x + ((b.x - a.x) * t) / length, a.z + ((b.z - a.z) * t) / length, nx, nz)) return false;
  }
  return true;
}

/** The boardwalk meets the walkway at no sharper than about a right angle, so the ropes can follow the bend. */
function turnIsGentle(from: Vec2, to: Vec2, direction: GateSpec['direction']): boolean {
  const u = axisOf(direction);
  const len = Math.hypot(to.x - from.x, to.z - from.z) || 1;
  return ((to.x - from.x) * u.x + (to.z - from.z) * u.z) / len >= -0.1;
}

const round2 = (v: number): number => Math.round(v * 100) / 100;

/**
 * Searches the gates of one island: for each direction and side the closest walkway to the port axis whose straight
 * part is free of buildings and water and which can be entered from the island's walkable ground, straight or over a
 * short bent boardwalk. Sides without a valid walkway are absent.
 */
export function searchGates(blueprint: IslandBlueprint): GateSpec[] {
  const world = worstCaseWalkWorld(blueprint);
  const flooded = flood(world);
  const reachable = [...flooded.reached.keys()].map(cellCentre);
  const gates: GateSpec[] = [];
  for (const direction of GATE_DIRECTIONS) {
    const v = lateralOf(direction);
    for (const side of [1, -1] as const) {
      for (const lateral of GATE_LATERALS) {
        const probe = { direction, side, lateral };
        let tip = 0;
        for (let r = 0.3; r < 3; r += 0.01) {
          const p = gatePoint(probe, r);
          if (Math.hypot(p.x, p.z) <= worstCaseRadius(blueprint.terrain, Math.atan2(p.z, p.x)) * RIM_MARGIN) tip = r;
        }
        if (tip < 1) continue;
        // Start of the straight walkway: the innermost point from which it is free all the way to the tip.
        let start = tip;
        for (let r = tip; r > tip - MAX_PLATFORM; r -= 0.04) {
          const c = gatePoint(probe, r);
          if (!footprintClear(world, blueprint, c.x, c.z, v.x, v.z)) break;
          start = r;
        }
        if (tip - start < MIN_PLATFORM) continue;
        let entry: Vec2[] | null = null;
        // Straight: the walkway's start is itself on connected, walkable ground.
        for (let r = tip - MIN_PLATFORM; r >= start && !entry; r -= 0.04) {
          const p = gatePoint(probe, r);
          if (isSafe(world, p.x, p.z) && flooded.reached.has(flooded.cell(p.x, p.z))) entry = [{ x: round2(p.x), z: round2(p.z) }];
        }
        // Bent: the shortest boardwalk from connected ground to any point of the clear walkway.
        if (!entry) {
          let best: [Vec2, Vec2] | null = null;
          let bestDistance = MAX_BOARDWALK;
          for (let r = tip - MIN_PLATFORM; r >= start; r -= 0.06) {
            const target = gatePoint(probe, r);
            for (const c of reachable) {
              const d = Math.hypot(c.x - target.x, c.z - target.z);
              if (d < bestDistance && d >= MIN_BOARDWALK && turnIsGentle(c, target, direction) && segmentClear(world, blueprint, c, target)) {
                best = [c, target];
                bestDistance = d;
              }
            }
          }
          if (best) entry = [{ x: round2(best[0].x), z: round2(best[0].z) }, { x: round2(best[1].x), z: round2(best[1].z) }];
        }
        if (!entry) continue;
        const first = entry[0];
        if (!first) continue;
        gates.push({
          direction,
          side,
          lateral,
          entry,
          tipRadius: round2(tip),
          approach: approachFrom(flooded, flooded.cell(first.x, first.z)),
        });
        break;
      }
    }
  }
  return gates;
}

/** Shape used by the tests to try other seeds. */
export function shapeFor(blueprint: IslandBlueprint, seed: number): IslandShape {
  return createIslandShape(blueprint.terrain, seed);
}
