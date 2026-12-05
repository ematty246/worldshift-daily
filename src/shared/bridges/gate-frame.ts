import type { GateDirection, GateSpec, Vec2 } from '../island-design/blueprint-types.ts';

/**
 * Phase 7G.1.3: the geometry of a bridge gate in its island's own frame (x east, z south). Pure; shared by the gate
 * search, the blueprint's clearings, the bridge planner and the tests.
 */

export const GATE_DIRECTIONS: readonly GateDirection[] = ['north', 'east', 'south', 'west'];

/** Unit vector of a cardinal direction (north = −z). */
export function axisOf(direction: GateDirection): Vec2 {
  switch (direction) {
    case 'north':
      return { x: 0, z: -1 };
    case 'east':
      return { x: 1, z: 0 };
    case 'south':
      return { x: 0, z: 1 };
    case 'west':
      return { x: -1, z: 0 };
  }
}

/** The axis turned a quarter clockwise on the map (north → east, east → south): the direction of `side` = +1. */
export function lateralOf(direction: GateDirection): Vec2 {
  const u = axisOf(direction);
  return { x: -u.z, z: u.x };
}

export function oppositeGate(direction: GateDirection): GateDirection {
  return direction === 'north' ? 'south' : direction === 'south' ? 'north' : direction === 'east' ? 'west' : 'east';
}

/** The point of a gate's walkway at distance `r` along the axis. */
export function gatePoint(gate: Pick<GateSpec, 'direction' | 'side' | 'lateral'>, r: number): Vec2 {
  const u = axisOf(gate.direction);
  const v = lateralOf(gate.direction);
  return { x: u.x * r + v.x * gate.side * gate.lateral, z: u.z * r + v.z * gate.side * gate.lateral };
}

/** Where the straight walkway starts (the last point of the entry), as a distance along the axis. */
export function gateStartRadius(gate: Pick<GateSpec, 'direction' | 'entry'>): number {
  const u = axisOf(gate.direction);
  const start = gate.entry[gate.entry.length - 1];
  return start ? start.x * u.x + start.z * u.z : 0;
}

/**
 * Where the walkway ends for an island whose perimeter is `radiusAt`: the last point of the walkway that is still
 * inside the rim (with a small margin), as a distance along the axis.
 */
export function gateTipRadius(gate: Pick<GateSpec, 'direction' | 'side' | 'lateral' | 'entry' | 'tipRadius'>, radiusAt: (theta: number) => number): number {
  const start = gateStartRadius(gate);
  let tip = start;
  for (let r = start; r <= gate.tipRadius + 0.6; r += 0.01) {
    const p = gatePoint(gate, r);
    if (Math.hypot(p.x, p.z) <= radiusAt(Math.atan2(p.z, p.x)) * RIM_MARGIN) tip = r;
    else break;
  }
  return tip;
}

/** The platform stops this far inside the perimeter (a share of the radius). */
export const RIM_MARGIN = 0.97;
/** Visible half width of the platform and the walkway, and the narrower walkable strip. */
export const BRIDGE_HALF_WIDTH = 0.2;
export const BRIDGE_WALK_HALF_WIDTH = 0.13;
/** Distance from the port axis of the closest walkway: clears the port pad (radius 0.35) and its connector. */
export const MIN_LATERAL = 0.64;

/**
 * Ground the scatter of trees and rocks must leave empty for a gate: the boardwalk and the walkway beyond it. The way
 * from the entrance (`approach`) is checked against buildings and water by the tests, but trees are left where they are:
 * a walker simply goes round a trunk, so there is no need to clear eight roads through every forest.
 */
export function gateClearings(gates: readonly GateSpec[]): { readonly id: string; readonly x: number; readonly z: number; readonly radius: number }[] {
  const out: { id: string; x: number; z: number; radius: number }[] = [];
  for (const gate of gates) {
    const name = `gate-${gate.direction}${gate.side > 0 ? '+' : '-'}`;
    let n = 0;
    const add = (x: number, z: number, radius: number): void => {
      out.push({ id: `${name}-${n}`, x, z, radius });
      n += 1;
    };
    for (let i = 1; i < gate.entry.length; i += 1) {
      const a = gate.entry[i - 1];
      const b = gate.entry[i];
      if (!a || !b) continue;
      const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.25));
      for (let k = 0; k <= steps; k += 1) add(a.x + ((b.x - a.x) * k) / steps, a.z + ((b.z - a.z) * k) / steps, 0.36);
    }
    for (let r = gateStartRadius(gate) + 0.25; r <= gate.tipRadius + 0.25; r += 0.28) {
      const p = gatePoint(gate, r);
      add(p.x, p.z, 0.36);
    }
  }
  return out;
}
