import { detectGeometricConnections, type GeometricConnection, type PuzzleIsland, type PuzzleState } from '../puzzle-engine.ts';
import type { GateSpec, RampSurface, Vec2, Vec3, WalkSurface } from '../island-design/blueprint-types.ts';
import { islandBlueprint } from '../island-design/island-blueprints.ts';
import { surfaceHeight } from '../island-design/island-terrain.ts';
import type { PortDirection } from '../resource-types.ts';
import { BRIDGE_GATES_V1 } from './bridge-gates.ts';
import { BRIDGE_WALK_HALF_WIDTH, axisOf, gatePoint, gateStartRadius, lateralOf } from './gate-frame.ts';
import { boardToLocal, carryYaw, directionToBoard, localToBoard, type IslandPlacement } from './island-frame.ts';

/**
 * Phase 7G.1.3: where the walkable rope bridges run, derived purely from the restored board.
 *
 * A bridge exists for every *matched* resource connection, and only while the whole world is restored. It runs beside
 * the connector (never through it), from a gate of one island to a gate of the other, in board space. Each island
 * gets the half of the path that is nearest to it, in its own local frame, as a ramp surface for its walk world.
 */

/** The deck sits this far above the ground on the platform (planks lie a little proud of the grass). */
export const DECK_LIFT = 0.035;
/** At the entry the deck is almost flush with the ground (a walker steps on without a ledge), then rises to `DECK_LIFT` over this distance. */
export const ENTRY_FLUSH = 0.006;
export const ENTRY_RISE = 0.4;
/**
 * How far the span sags below the straight line between the gates (a gently curved profile). The sag grows with the
 * fourth power of a sine: level and flush with the deck over the rim of the island, deepest in the middle.
 */
export const SPAN_SAG = 0.15;
/** Spacing of the points the path is sampled at (the ramp and the planks follow them). */
export const PATH_STEP = 0.12;
/** Each island's ramp reaches this far past the midpoint, so the handoff has room to settle. */
export const HANDOFF_OVERLAP = 0.45;
/** The walker changes island once it is this far past the midpoint (hysteresis against flicker). */
export const HANDOFF_MARGIN = 0.06;

export type BridgeEnd = {
  readonly islandId: string;
  readonly archetype: PuzzleIsland['archetype'];
  readonly placement: IslandPlacement;
  readonly gate: GateSpec;
};

export type BridgePlan = {
  /** The connection's id (two port ids, sorted). */
  readonly id: string;
  readonly a: BridgeEnd;
  readonly b: BridgeEnd;
  /** Board-space centre line, island A's entry first. Heights are board-space y (bobbing excluded). */
  readonly points: readonly Vec3[];
  /** Cumulative distance along the path of every point. */
  readonly along: readonly number[];
  readonly length: number;
  /** Index of the first/last point of the open span (the rest is boardwalk and platform on the islands). */
  readonly spanFrom: number;
  readonly spanTo: number;
  /** Distance along the path where island A hands the walker to island B. */
  readonly midpoint: number;
};

function placementOf(island: PuzzleIsland): IslandPlacement {
  return { cell: island.cell, rotation: island.rotation };
}

function localDirectionFor(connection: GeometricConnection, side: 'a' | 'b', state: PuzzleState): PortDirection | null {
  const ref = side === 'a' ? connection.a : connection.b;
  const island = state.islands.find((i) => i.id === ref.islandId);
  const port = island?.ports.find((p) => p.id === ref.portId);
  return port ? port.localDirection : null;
}

function gatesFor(archetype: PuzzleIsland['archetype'], direction: PortDirection): readonly GateSpec[] {
  return BRIDGE_GATES_V1[archetype].filter((g) => g.direction === direction);
}

/** Lateral position of a gate's walkway in board space, across a connection that runs along `axis` (a unit board vector). */
function boardLateral(gate: GateSpec, placement: IslandPlacement, across: Vec2): number {
  const v = lateralOf(gate.direction);
  const local = { x: v.x * gate.side * gate.lateral, z: v.z * gate.side * gate.lateral };
  const board = directionToBoard(local, placement);
  return board.x * across.x + board.z * across.z;
}

function groundAt(archetype: PuzzleIsland['archetype'], p: Vec2): number {
  return surfaceHeight(islandBlueprint(archetype).terrain, p.x, p.z);
}

const smooth = (t: number): number => t * t * (3 - 2 * t);

/** The boardwalk and walkway of one end, in island-local points from the island's ground out to the tip. */
function endPath(end: BridgeEnd): Vec3[] {
  const gate = end.gate;
  const out: Vec3[] = [];
  let walked = 0;
  let last: Vec2 | null = null;
  const lift = (p: Vec2): Vec3 => {
    if (last) walked += Math.hypot(p.x - last.x, p.z - last.z);
    last = p;
    const lifted = ENTRY_FLUSH + (DECK_LIFT - ENTRY_FLUSH) * smooth(Math.min(1, walked / ENTRY_RISE));
    return { x: p.x, y: groundAt(end.archetype, p) + lifted, z: p.z };
  };
  gate.entry.forEach((p, i) => {
    out.push(lift(p));
    const next = gate.entry[i + 1];
    if (next) {
      const steps = Math.max(1, Math.ceil(Math.hypot(next.x - p.x, next.z - p.z) / PATH_STEP));
      for (let k = 1; k < steps; k += 1) out.push(lift({ x: p.x + ((next.x - p.x) * k) / steps, z: p.z + ((next.z - p.z) * k) / steps }));
    }
  });
  const start = gateStartRadius(gate);
  const steps = Math.max(1, Math.ceil((gate.tipRadius - start) / PATH_STEP));
  for (let k = 1; k <= steps; k += 1) out.push(lift(gatePoint(gate, start + ((gate.tipRadius - start) * k) / steps)));
  return out;
}

/**
 * The plan for one matched connection, or null when one of its islands has no gate in that direction (never the case
 * with `BRIDGE_GATES_V1`; the test asserts it for every restored board).
 */
export function planBridge(connection: GeometricConnection, state: PuzzleState): BridgePlan | null {
  const islandA = state.islands.find((i) => i.id === connection.a.islandId);
  const islandB = state.islands.find((i) => i.id === connection.b.islandId);
  if (!islandA || !islandB) return null;
  const dirA = localDirectionFor(connection, 'a', state);
  const dirB = localDirectionFor(connection, 'b', state);
  if (!dirA || !dirB) return null;
  const pa = placementOf(islandA);
  const pb = placementOf(islandB);
  // The connection runs from A towards B on the board; `across` is the board direction perpendicular to it.
  const along = directionToBoard(axisOf(dirA), pa);
  const across = { x: -along.z, z: along.x };
  let best: { a: GateSpec; b: GateSpec; cost: number } | null = null;
  for (const ga of gatesFor(islandA.archetype, dirA)) {
    for (const gb of gatesFor(islandB.archetype, dirB)) {
      const la = boardLateral(ga, pa, across);
      const lb = boardLateral(gb, pb, across);
      // Same side of the connector when possible (a bridge that crosses the connector's axis passes over its pipe).
      const cost = Math.abs(la - lb) + (la * lb < 0 ? 3 : 0) + 0.15 * (ga.entry.length + gb.entry.length);
      if (!best || cost < best.cost) best = { a: ga, b: gb, cost };
    }
  }
  if (!best) return null;
  const a: BridgeEnd = { islandId: islandA.id, archetype: islandA.archetype, placement: pa, gate: best.a };
  const b: BridgeEnd = { islandId: islandB.id, archetype: islandB.archetype, placement: pb, gate: best.b };
  const toBoard = (end: BridgeEnd, p: Vec3): Vec3 => {
    const q = localToBoard(p, end.placement);
    return { x: q.x, y: p.y, z: q.z };
  };
  const pathA = endPath(a).map((p) => toBoard(a, p));
  const pathB = endPath(b).map((p) => toBoard(b, p)).reverse();
  const tipA = pathA[pathA.length - 1];
  const tipB = pathB[0];
  if (!tipA || !tipB) return null;
  // The open span: lateral blend with a level approach at both ends, and a sag between.
  const chord = Math.hypot(tipB.x - tipA.x, tipB.z - tipA.z);
  const steps = Math.max(4, Math.ceil(chord / PATH_STEP));
  const reach = (tipB.x - tipA.x) * along.x + (tipB.z - tipA.z) * along.z;
  const shift = (tipB.x - tipA.x) * across.x + (tipB.z - tipA.z) * across.z;
  const span: Vec3[] = [];
  for (let k = 1; k < steps; k += 1) {
    const t = k / steps;
    const s = smooth(t) * shift;
    span.push({
      // Straight along the axis with the lateral difference blended in: it leaves each tip parallel to the connector.
      x: tipA.x + along.x * reach * t + across.x * s,
      y: tipA.y + (tipB.y - tipA.y) * t - SPAN_SAG * Math.sin(Math.PI * t) ** 4,
      z: tipA.z + along.z * reach * t + across.z * s,
    });
  }
  const spanFrom = pathA.length - 1;
  const points = [...pathA, ...span, ...pathB];
  const spanTo = pathA.length + span.length;
  const cumulative: number[] = [0];
  for (let i = 1; i < points.length; i += 1) {
    const p = points[i - 1];
    const q = points[i];
    if (!p || !q) continue;
    cumulative.push((cumulative[i - 1] ?? 0) + Math.hypot(q.x - p.x, q.z - p.z));
  }
  const length = cumulative[cumulative.length - 1] ?? 0;
  const first = cumulative[spanFrom] ?? 0;
  const last = cumulative[spanTo] ?? length;
  return { id: connection.id, a, b, points, along: cumulative, length, spanFrom, spanTo, midpoint: (first + last) / 2 };
}

/** The bridges of a restored board: one per matched connection. Empty unless `restored`. */
export function planBridges(state: PuzzleState, restored: boolean): BridgePlan[] {
  if (!restored) return [];
  const out: BridgePlan[] = [];
  for (const connection of detectGeometricConnections(state)) {
    if (connection.kind !== 'matched') continue;
    const plan = planBridge(connection, state);
    if (plan) out.push(plan);
  }
  return out;
}

/** Point of the path at distance `s` (clamped), and the direction of travel there (board space). */
export function sampleBridge(plan: BridgePlan, s: number, out: { x: number; y: number; z: number; dx: number; dz: number } = { x: 0, y: 0, z: 0, dx: 0, dz: 1 }): { x: number; y: number; z: number; dx: number; dz: number } {
  const target = Math.max(0, Math.min(plan.length, s));
  let lo = 0;
  let hi = plan.points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((plan.along[mid] ?? 0) <= target) lo = mid;
    else hi = mid;
  }
  const p = plan.points[lo];
  const q = plan.points[hi];
  if (!p || !q) return out;
  const span = (plan.along[hi] ?? 0) - (plan.along[lo] ?? 0);
  const t = span > 1e-9 ? (target - (plan.along[lo] ?? 0)) / span : 0;
  out.x = p.x + (q.x - p.x) * t;
  out.y = p.y + (q.y - p.y) * t;
  out.z = p.z + (q.z - p.z) * t;
  const len = Math.hypot(q.x - p.x, q.z - p.z) || 1;
  out.dx = (q.x - p.x) / len;
  out.dz = (q.z - p.z) / len;
  return out;
}

/**
 * The walkable ramp of one island's side of a bridge, in the island's local frame: from its entry to a little past
 * the midpoint. `null` when the island is not an end of the bridge.
 */
export function bridgeRamp(plan: BridgePlan, islandId: string): RampSurface | null {
  const isA = plan.a.islandId === islandId;
  const isB = plan.b.islandId === islandId;
  if (!isA && !isB) return null;
  const end = isA ? plan.a : plan.b;
  const points: Vec3[] = [];
  const count = plan.points.length;
  for (let i = 0; i < count; i += 1) {
    const index = isA ? i : count - 1 - i;
    const p = plan.points[index];
    if (!p) continue;
    const s = plan.along[index] ?? 0;
    const distanceFromMid = isA ? s - plan.midpoint : plan.midpoint - s;
    if (distanceFromMid > HANDOFF_OVERLAP) break;
    const local = boardToLocal(p, end.placement);
    points.push({ x: local.x, y: p.y, z: local.z });
  }
  return { kind: 'ramp', id: `bridge:${plan.id}`, halfWidth: BRIDGE_WALK_HALF_WIDTH, points };
}

/** Every island's ramps for a set of bridges. */
export function bridgeSurfaces(plans: readonly BridgePlan[]): Map<string, WalkSurface[]> {
  const out = new Map<string, WalkSurface[]>();
  for (const plan of plans) {
    for (const id of [plan.a.islandId, plan.b.islandId]) {
      const ramp = bridgeRamp(plan, id);
      if (!ramp) continue;
      const list = out.get(id) ?? [];
      list.push(ramp);
      out.set(id, list);
    }
  }
  return out;
}

export type Handoff = {
  readonly toIsland: string;
  readonly placement: IslandPlacement;
  readonly x: number;
  readonly z: number;
  readonly y: number;
  readonly yaw: number;
  readonly plan: BridgePlan;
};

/** Distance along the path of the point of it nearest to a board position. */
export function projectOnBridge(plan: BridgePlan, x: number, z: number): { s: number; distance: number } {
  let bestS = 0;
  let bestD = Infinity;
  for (let i = 1; i < plan.points.length; i += 1) {
    const p = plan.points[i - 1];
    const q = plan.points[i];
    if (!p || !q) continue;
    const ex = q.x - p.x;
    const ez = q.z - p.z;
    const len2 = ex * ex + ez * ez;
    const t = len2 > 1e-12 ? Math.max(0, Math.min(1, ((x - p.x) * ex + (z - p.z) * ez) / len2)) : 0;
    const d = Math.hypot(x - (p.x + ex * t), z - (p.z + ez * t));
    if (d < bestD) {
      bestD = d;
      bestS = (plan.along[i - 1] ?? 0) + Math.sqrt(len2) * t;
    }
  }
  return { s: bestS, distance: bestD };
}

/**
 * Whether a walker standing on `islandId` at local (x, z) has crossed the middle of one of that island's bridges and
 * should now be handed to the island at the other end. Returns the walker's pose in that island's frame.
 */
export function bridgeHandoff(plans: readonly BridgePlan[], islandId: string, local: Vec2, yaw: number, y: number): Handoff | null {
  for (const plan of plans) {
    const fromA = plan.a.islandId === islandId;
    const fromB = plan.b.islandId === islandId;
    if (!fromA && !fromB) continue;
    const from = fromA ? plan.a : plan.b;
    const to = fromA ? plan.b : plan.a;
    const board = localToBoard(local, from.placement);
    const { s, distance } = projectOnBridge(plan, board.x, board.z);
    if (distance > BRIDGE_WALK_HALF_WIDTH + 0.1) continue;
    const past = fromA ? s - plan.midpoint : plan.midpoint - s;
    if (past < HANDOFF_MARGIN) continue;
    const arrival = boardToLocal(board, to.placement);
    return { toIsland: to.islandId, placement: to.placement, x: arrival.x, z: arrival.z, y, yaw: carryYaw(yaw, from.placement, to.placement), plan };
  }
  return null;
}

/** The island-local point of a bridge's entry on `islandId`: where a walker on that island steps onto it. */
export function bridgeEntryOn(plan: BridgePlan, islandId: string): Vec2 | null {
  const end = plan.a.islandId === islandId ? plan.a : plan.b.islandId === islandId ? plan.b : null;
  const first = end?.gate.entry[0];
  return first ? { x: first.x, z: first.z } : null;
}

/** Islands that can reach each other on foot through these bridges (connected components of the pedestrian network). */
export function pedestrianComponents(islandIds: readonly string[], plans: readonly BridgePlan[]): string[][] {
  const parent = new Map(islandIds.map((id) => [id, id]));
  const find = (id: string): string => {
    const p = parent.get(id) ?? id;
    return p === id ? id : find(p);
  };
  for (const plan of plans) parent.set(find(plan.a.islandId), find(plan.b.islandId));
  const groups = new Map<string, string[]>();
  for (const id of islandIds) {
    const root = find(id);
    groups.set(root, [...(groups.get(root) ?? []), id]);
  }
  return [...groups.values()];
}

/**
 * Where to put a walker who is on one of `plans`' bridges (seen from `islandId`) when those bridges are about to go
 * away: the entry of the nearest bridge, on solid ground of the island they are in. `null` when they are not on one.
 */
export function evacuationPoint(plans: readonly BridgePlan[], islandId: string, local: Vec2): Vec2 | null {
  let best: { distance: number; plan: BridgePlan } | null = null;
  for (const plan of plans) {
    const end = plan.a.islandId === islandId ? plan.a : plan.b.islandId === islandId ? plan.b : null;
    if (!end) continue;
    const board = localToBoard(local, end.placement);
    const { distance } = projectOnBridge(plan, board.x, board.z);
    if (distance <= BRIDGE_WALK_HALF_WIDTH + 0.1 && (!best || distance < best.distance)) best = { distance, plan };
  }
  return best ? bridgeEntryOn(best.plan, islandId) : null;
}

/** True when a local position lies on the walkable strip of one of the island's bridge ramps. */
export function onBridge(plans: readonly BridgePlan[], islandId: string, local: Vec2): boolean {
  return evacuationPoint(plans, islandId, local) !== null;
}
