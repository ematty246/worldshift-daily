import type { Vec3 } from '../island-design/blueprint-types.ts';
import { BRIDGE_HALF_WIDTH } from './gate-frame.ts';
import { projectOnBridge, sampleBridge, type BridgePlan } from './bridge-plan.ts';

/**
 * Phase 7G.1.3: the drawn pieces of a rope bridge as plain primitives, described once for the renderer and the tests.
 * None of this is collision: the walkable surface is the smooth ramp from `bridgeRamp`. Every rope and post sits at the
 * edge of the deck, outside the walkable strip, so nothing here can obstruct the way across.
 *
 * Coordinates are board space. `u` runs 0 at the ends of a bridge to 1 in the middle: the reveal grows from both ends.
 */

/** One plank every `PLANK_PITCH` along the path, each a little shorter, so the boards read as individual planks. */
export const PLANK_PITCH = 0.1;
export const PLANK_LENGTH = 0.082;
export const PLANK_THICKNESS = 0.018;
export const PLANK_WIDTH = BRIDGE_HALF_WIDTH * 2 + 0.02;
export const ROPE_RADIUS = 0.0065;
/** Lateral position of the ropes and posts: just outside the deck's walkable strip (±0.13). */
export const ROPE_OFFSET = BRIDGE_HALF_WIDTH;
export const POST_RADIUS = 0.016;
export const RAIL_HEIGHT = 0.1;
export const POST_HEIGHT = 0.34;
/** The main cable hangs this much lower in the middle of the span than at the posts. */
export const CABLE_DIP = 0.15;
export const HANGER_PITCH = 0.24;
/** Posts that carry the low rope along the platform and the boardwalk. */
export const RAIL_POST_PITCH = 0.42;

export type PlankPiece = { readonly x: number; readonly y: number; readonly z: number; readonly yaw: number; readonly pitch: number; readonly u: number };
export type RopeKind = 'rail' | 'cable' | 'hanger';
export type RopePiece = { readonly kind: RopeKind; readonly from: Vec3; readonly to: Vec3; readonly radius: number; readonly u: number };
export type BridgePost = { readonly x: number; readonly z: number; readonly bottom: number; readonly top: number; readonly radius: number; readonly u: number };

export type BridgeModel = {
  readonly planks: readonly PlankPiece[];
  /** Handrails, main cables and vertical hangers. */
  readonly ropes: readonly RopePiece[];
  /** Entrance posts and the small posts of the low rope. */
  readonly posts: readonly BridgePost[];
};

type Frame = { x: number; y: number; z: number; dx: number; dz: number };

function frameAt(plan: BridgePlan, s: number): Frame {
  return sampleBridge(plan, s, { x: 0, y: 0, z: 0, dx: 0, dz: 1 });
}

const reveal = (plan: BridgePlan, s: number): number => Math.min(1, (2 * Math.min(s, plan.length - s)) / Math.max(1e-6, plan.length));

function side(f: Frame, offset: number, lift: number): Vec3 {
  // Left of the direction of travel on the board.
  return { x: f.x - f.dz * offset, y: f.y + lift, z: f.z + f.dx * offset };
}

type RailPoint = { s: number; x: number; y: number; z: number };

/** The path offset sideways by `offset` (left positive) with mitred corners, as points tagged with their distance along the path. */
function railLine(plan: BridgePlan, offset: number): RailPoint[] {
  const out: RailPoint[] = [];
  const points = plan.points;
  const dirs: { x: number; z: number }[] = [];
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    if (!a || !b) continue;
    const len = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    dirs.push({ x: (b.x - a.x) / len, z: (b.z - a.z) / len });
  }
  points.forEach((p, i) => {
    const before = dirs[i - 1] ?? dirs[i];
    const after = dirs[i] ?? dirs[i - 1];
    if (!before || !after) return;
    // Left normal of a direction (x, z) is (−z, x).
    const mx = -before.z - after.z;
    const mz = before.x + after.x;
    const sum = Math.hypot(mx, mz) || 1;
    const length = offset / Math.max(0.35, sum / 2);
    const x = p.x + (mx / sum) * length;
    const z = p.z + (mz / sum) * length;
    // On the inside of a sharp bend the offset line folds back and comes closer than the offset to the walkway:
    // those points are dropped, so the rope cuts the corner instead of looping through the corridor.
    if (i > 0 && i < points.length - 1 && projectOnBridge(plan, x, z).distance < Math.abs(offset) - 0.02) return;
    out.push({ s: plan.along[i] ?? 0, x, y: p.y, z });
  });
  return out;
}

function railAt(rail: readonly RailPoint[], s: number): RailPoint {
  for (let i = 1; i < rail.length; i += 1) {
    const a = rail[i - 1];
    const b = rail[i];
    if (!a || !b || b.s < s) continue;
    const t = b.s > a.s ? (s - a.s) / (b.s - a.s) : 0;
    return { s, x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t };
  }
  const last = rail[rail.length - 1];
  return last ?? { s, x: 0, y: 0, z: 0 };
}

export function bridgeModel(plan: BridgePlan): BridgeModel {
  const planks: PlankPiece[] = [];
  const ropes: RopePiece[] = [];
  const posts: BridgePost[] = [];

  // Planks: individual boards across the walkway, following the deck's slope.
  for (let s = PLANK_PITCH / 2; s < plan.length; s += PLANK_PITCH) {
    const a = frameAt(plan, s - 0.03);
    const b = frameAt(plan, s + 0.03);
    const mid = frameAt(plan, s);
    const run = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    planks.push({ x: mid.x, y: mid.y - PLANK_THICKNESS / 2, z: mid.z, yaw: Math.atan2(mid.dx, mid.dz), pitch: Math.atan2(b.y - a.y, run), u: reveal(plan, s) });
  }

  const spanStart = plan.along[plan.spanFrom] ?? 0;
  const spanEnd = plan.along[plan.spanTo] ?? plan.length;

  for (const sign of [1, -1]) {
    // Low rope handrail along the whole walkway, hugging the deck; corners are mitred so the rope never cuts into the walkway.
    const rail = railLine(plan, sign * ROPE_OFFSET);
    for (let i = 1; i < rail.length; i += 1) {
      const p = rail[i - 1];
      const q = rail[i];
      if (!p || !q) continue;
      ropes.push({ kind: 'rail', from: { x: p.x, y: p.y + RAIL_HEIGHT, z: p.z }, to: { x: q.x, y: q.y + RAIL_HEIGHT, z: q.z }, radius: ROPE_RADIUS, u: reveal(plan, (p.s + q.s) / 2) });
    }

    // Main suspension cable over the open span, hanging from the entrance posts.
    const cable = (s: number): Vec3 => {
      const t = (s - spanStart) / Math.max(1e-6, spanEnd - spanStart);
      const f = frameAt(plan, s);
      const a = plan.points[plan.spanFrom];
      const b = plan.points[plan.spanTo];
      const level = a && b ? a.y + (b.y - a.y) * t : f.y;
      const p = side(f, sign * ROPE_OFFSET, 0);
      return { x: p.x, y: level + POST_HEIGHT - CABLE_DIP * Math.sin(Math.PI * t) ** 2, z: p.z };
    };
    const cableSteps = Math.max(4, Math.ceil((spanEnd - spanStart) / 0.12));
    let last: Vec3 | null = null;
    for (let k = 0; k <= cableSteps; k += 1) {
      const s = spanStart + ((spanEnd - spanStart) * k) / cableSteps;
      const here = cable(s);
      if (last) ropes.push({ kind: 'cable', from: last, to: here, radius: ROPE_RADIUS * 1.25, u: reveal(plan, s) });
      last = here;
    }
    // Vertical rope supports from the cable down to the deck edge.
    for (let s = spanStart + HANGER_PITCH / 2; s < spanEnd; s += HANGER_PITCH) {
      const top = cable(s);
      const f = frameAt(plan, s);
      const bottom = side(f, sign * ROPE_OFFSET, 0);
      ropes.push({ kind: 'hanger', from: { x: bottom.x, y: bottom.y, z: bottom.z }, to: top, radius: ROPE_RADIUS * 0.8, u: reveal(plan, s) });
    }

    // Wooden entrance posts at both tips of the span.
    for (const s of [spanStart, spanEnd]) {
      const f = frameAt(plan, s);
      const base = side(f, sign * ROPE_OFFSET, 0);
      posts.push({ x: base.x, z: base.z, bottom: base.y - 0.05, top: base.y + POST_HEIGHT + 0.015, radius: POST_RADIUS, u: 0 });
    }
    // Small posts that carry the low rope over the platforms and the boardwalk.
    for (let s = RAIL_POST_PITCH / 2; s < plan.length; s += RAIL_POST_PITCH) {
      if (s > spanStart - 0.05 && s < spanEnd + 0.05) continue;
      const base = railAt(rail, s);
      posts.push({ x: base.x, z: base.z, bottom: base.y - 0.03, top: base.y + RAIL_HEIGHT + 0.01, radius: POST_RADIUS * 0.8, u: reveal(plan, s) });
    }
  }
  return { planks, ropes, posts };
}
