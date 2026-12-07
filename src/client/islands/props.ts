import * as THREE from 'three';
import type { GeometryKey } from '../utils/GeometryPool';
import type { MaterialKey } from '../utils/MaterialPool';
import { compose, type IslandKit } from './IslandKit';

/**
 * Core prop helpers shared by every archetype and the port bays. Everything
 * that stands on the ground samples the island height field through the kit,
 * so nothing floats above or sinks into terraces and slopes.
 */

const frameMatrix = new THREE.Matrix4();
const localMatrix = new THREE.Matrix4();
const UP = new THREE.Vector3(0, 1, 0);

/** A local coordinate frame for composing multi-part props. */
export class PropFrame {
  /** True when a hinged leaf is supplied by the exploration door rig. */
  animatedDoor = false;
  private readonly frame = new THREE.Matrix4();

  constructor(
    private readonly kit: IslandKit,
    x: number,
    y: number,
    z: number,
    rotY = 0,
    scale = 1,
  ) {
    compose(x, y, z, scale, scale, scale, rotY, 0, 0, this.frame);
  }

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
  ): this {
    compose(x, y, z, sx, sy, sz, rotY, rotX, rotZ, localMatrix);
    this.kit.partMatrix(material, geometry, frameMatrix.multiplyMatrices(this.frame, localMatrix));
    return this;
  }

  /** Converts a local point to island space. */
  toIsland(x: number, y: number, z: number): THREE.Vector3 {
    return new THREE.Vector3(x, y, z).applyMatrix4(this.frame);
  }

  /** The frame's island-space matrix (for animated sub-objects). */
  matrix(): THREE.Matrix4 {
    return this.frame.clone();
  }
}

/** Frame at (x, z) resting on the ground unless an explicit height is given. */
export function frame(kit: IslandKit, x: number, z: number, rotY = 0, scale = 1, y?: number): PropFrame {
  return new PropFrame(kit, x, y ?? kit.ground(x, z), z, rotY, scale);
}

/** Cylinder between two points – pipes, conduits, rails, cables. */
export function pipe(
  kit: IslandKit,
  material: MaterialKey,
  a: THREE.Vector3,
  b: THREE.Vector3,
  radius: number,
  geometry: GeometryKey = 'cyl8',
): void {
  const dir = new THREE.Vector3().subVectors(b, a);
  const length = dir.length();
  if (length < 1e-4) return;
  const quat = new THREE.Quaternion().setFromUnitVectors(UP, dir.normalize());
  const matrix = new THREE.Matrix4().compose(a, quat, new THREE.Vector3(radius * 2, length, radius * 2));
  kit.partMatrix(material, geometry, matrix);
}

/** Pipe following a polyline with joint collars and ground supports. */
export function pipeRun(kit: IslandKit, material: MaterialKey, points: readonly THREE.Vector3[], radius: number, supports = true): void {
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    if (!a || !b) continue;
    pipe(kit, material, a, b, radius);
    if (i > 0) kit.part('steelDark', 'cyl8', a.x, a.y - radius * 1.4, a.z, radius * 2.9, radius * 2.8, radius * 2.9);
    if (supports) {
      const length = a.distanceTo(b);
      const n = Math.floor(length / 0.32);
      for (let k = 1; k <= n; k += 1) {
        const p = a.clone().lerp(b, k / (n + 1));
        const g = kit.ground(p.x, p.z);
        if (p.y - g > 0.03 && p.y - g < 0.6) kit.part('steelDark', 'boxBase', p.x, g, p.z, 0.025, p.y - g, 0.025);
      }
    }
  }
}

/** Post-and-rail fence that follows the ground. */
export function fence(kit: IslandKit, x1: number, z1: number, x2: number, z2: number, material: MaterialKey = 'wood', height = 0.13): void {
  const length = Math.hypot(x2 - x1, z2 - z1);
  const posts = Math.max(2, Math.round(length / 0.16) + 1);
  const angle = Math.atan2(x2 - x1, z2 - z1);
  for (let i = 0; i < posts; i += 1) {
    const t = i / (posts - 1);
    const x = x1 + (x2 - x1) * t;
    const z = z1 + (z2 - z1) * t;
    kit.part(material, 'boxBase', x, kit.ground(x, z) - 0.02, z, 0.024, height + 0.02, 0.024);
  }
  const g1 = kit.ground(x1, z1);
  const g2 = kit.ground(x2, z2);
  const tilt = Math.atan2(g2 - g1, length);
  const mx = (x1 + x2) / 2;
  const mz = (z1 + z2) / 2;
  const my = (g1 + g2) / 2;
  kit.part(material, 'box', mx, my + height * 0.42, mz, 0.014, 0.016, length, angle, -tilt);
  kit.part(material, 'box', mx, my + height * 0.82, mz, 0.014, 0.016, length, angle, -tilt);
}

/** Fence around a rectangle in a frame, with an optional gap on the front (+Z) side. */
export function fenceRect(kit: IslandKit, f: PropFrame, w: number, d: number, material: MaterialKey = 'wood', gate = true, height = 0.13): void {
  const c = [f.toIsland(-w / 2, 0, -d / 2), f.toIsland(w / 2, 0, -d / 2), f.toIsland(w / 2, 0, d / 2), f.toIsland(-w / 2, 0, d / 2)];
  const [a, b, cc, dd] = c;
  if (!a || !b || !cc || !dd) return;
  fence(kit, a.x, a.z, b.x, b.z, material, height);
  fence(kit, b.x, b.z, cc.x, cc.z, material, height);
  fence(kit, dd.x, dd.z, a.x, a.z, material, height);
  if (gate) {
    const g1 = f.toIsland(-w * 0.15, 0, d / 2);
    const g2 = f.toIsland(w * 0.15, 0, d / 2);
    fence(kit, dd.x, dd.z, g1.x, g1.z, material, height);
    fence(kit, g2.x, g2.z, cc.x, cc.z, material, height);
  } else {
    fence(kit, cc.x, cc.z, dd.x, dd.z, material, height);
  }
}

/** Flat strips on the ground (glowing conduits, irrigation ditches). */
export function groundLine(kit: IslandKit, material: MaterialKey, points: readonly { x: number; z: number }[], width = 0.05, lift = 0.012): void {
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    if (!a || !b) continue;
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    const angle = Math.atan2(b.x - a.x, b.z - a.z);
    const steps = Math.max(1, Math.ceil(length / 0.18));
    for (let k = 0; k < steps; k += 1) {
      const t0 = k / steps;
      const t1 = (k + 1) / steps;
      const x = a.x + (b.x - a.x) * (t0 + t1) * 0.5;
      const z = a.z + (b.z - a.z) * (t0 + t1) * 0.5;
      kit.part(material, 'boxBase', x, kit.ground(x, z) + lift - 0.012, z, width, 0.02, length / steps + width * 0.5, angle);
    }
  }
}

export function portVector(direction: 'north' | 'east' | 'south' | 'west', radius: number): { x: number; z: number } {
  switch (direction) {
    case 'north':
      return { x: 0, z: -radius };
    case 'east':
      return { x: radius, z: 0 };
    case 'south':
      return { x: 0, z: radius };
    case 'west':
      return { x: -radius, z: 0 };
  }
}
