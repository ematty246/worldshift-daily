import * as THREE from 'three';
import type { LightAnchor, RoadSpec, Vec2 } from '../../shared/island-design/blueprint-types';
import type { MaterialKey } from '../utils/MaterialPool';
import type { IslandKit } from './IslandKit';
import { fence, frame, pipe } from './props';

const IDENTITY = new THREE.Matrix4();

type Sample = { x: number; z: number; tx: number; tz: number };

/** Evenly spaced samples along a smooth curve through the points. */
export function sampleCurve(points: readonly Vec2[], closed: boolean, step = 0.05): Sample[] {
  if (points.length < 2) return [];
  const curve = new THREE.CatmullRomCurve3(
    points.map((p) => new THREE.Vector3(p.x, 0, p.z)),
    closed,
    'centripetal',
  );
  const count = Math.max(2, Math.ceil(curve.getLength() / step));
  const out: Sample[] = [];
  for (let i = 0; i <= count; i += 1) {
    const t = i / count;
    const p = curve.getPointAt(t);
    const d = curve.getTangentAt(t);
    out.push({ x: p.x, z: p.z, tx: d.x, tz: d.z });
  }
  return out;
}

/**
 * Ground-hugging strip mesh merged into the island (roads, paths, curbs).
 * `offset` shifts the strip sideways; `wobble` roughens organic trails.
 */
export function ribbon(
  kit: IslandKit,
  material: MaterialKey,
  samples: readonly Sample[],
  width: number,
  lift: number,
  offset = 0,
  wobble = 0,
  thickness = 0,
): void {
  if (samples.length < 2) return;
  const positions: number[] = [];
  const left: THREE.Vector3[] = [];
  const right: THREE.Vector3[] = [];
  samples.forEach((s, i) => {
    const nx = -s.tz;
    const nz = s.tx;
    const w = width * (1 + (wobble ? Math.sin(i * 1.7) * 0.5 * wobble + Math.sin(i * 0.43) * wobble : 0)) * 0.5;
    const cx = s.x + nx * offset;
    const cz = s.z + nz * offset;
    const lx = cx + nx * w;
    const lz = cz + nz * w;
    const rx = cx - nx * w;
    const rz = cz - nz * w;
    left.push(new THREE.Vector3(lx, kit.ground(lx, lz) + lift, lz));
    right.push(new THREE.Vector3(rx, kit.ground(rx, rz) + lift, rz));
  });
  const quad = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3): void => {
    positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z, b.x, b.y, b.z, d.x, d.y, d.z, c.x, c.y, c.z);
  };
  for (let i = 0; i < samples.length - 1; i += 1) {
    const l0 = left[i];
    const l1 = left[i + 1];
    const r0 = right[i];
    const r1 = right[i + 1];
    if (!l0 || !l1 || !r0 || !r1) continue;
    // Top face: winding chosen so the normal points up.
    quad(r0, l0, r1, l1);
    if (thickness > 0) {
      const down = (v: THREE.Vector3): THREE.Vector3 => v.clone().setY(v.y - thickness);
      quad(l0, down(l0), l1, down(l1));
      quad(down(r0), r0, down(r1), r1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  kit.partMatrix(material, geometry, IDENTITY);
  geometry.dispose();
}

/** Renders one blueprint road in the style its kind calls for. */
export function road(kit: IslandKit, spec: RoadSpec): void {
  if (spec.kind === 'plaza') {
    const c = spec.points[0];
    if (c) plaza(kit, c.x, c.z, spec.width);
    return;
  }
  if (spec.kind === 'bridge') {
    const [a, b] = spec.points;
    if (a && b) footbridge(kit, a, b, spec.width);
    return;
  }
  const samples = sampleCurve(spec.points, spec.closed);
  switch (spec.kind) {
    case 'road':
      ribbon(kit, 'asphalt', samples, spec.width, 0.014, 0, 0, 0.03);
      ribbon(kit, 'curb', samples, 0.028, 0.028, spec.width / 2 + 0.008, 0, 0.04);
      ribbon(kit, 'curb', samples, 0.028, 0.028, -spec.width / 2 - 0.008, 0, 0.04);
      // Dashed centre line.
      for (let i = 0; i < samples.length - 1; i += 4) {
        const s = samples[i];
        if (s) kit.part('curb', 'boxBase', s.x, kit.ground(s.x, s.z) + 0.012, s.z, 0.012, 0.005, 0.07, Math.atan2(s.tx, s.tz));
      }
      break;
    case 'service':
      ribbon(kit, 'concrete', samples, spec.width, 0.014, 0, 0, 0.03);
      ribbon(kit, 'safety', samples, 0.014, 0.017, spec.width / 2 - 0.02);
      ribbon(kit, 'safety', samples, 0.014, 0.017, -spec.width / 2 + 0.02);
      break;
    case 'footpath':
      ribbon(kit, 'cobble', samples, spec.width, 0.012, 0, 0.12, 0.025);
      break;
    case 'trail':
      ribbon(kit, 'gravel', samples, spec.width, 0.01, 0, 0.3, 0.02);
      break;
    case 'dirt':
      ribbon(kit, 'dirt', samples, spec.width, 0.01, 0, 0.12, 0.025);
      ribbon(kit, 'soil', samples, 0.026, 0.013, spec.width * 0.22);
      ribbon(kit, 'soil', samples, 0.026, 0.013, -spec.width * 0.22);
      break;
  }
}

/** Cobbled round square with a curb ring and radial paving joints. */
export function plaza(kit: IslandKit, x: number, z: number, radius: number): void {
  const y = kit.ground(x, z);
  kit.part('cobble', 'cyl16', x, y - 0.03, z, radius * 2, 0.05, radius * 2);
  kit.part('curb', 'cyl16', x, y - 0.03, z, radius * 2 + 0.06, 0.045, radius * 2 + 0.06);
  for (let i = 0; i < 12; i += 1) {
    const a = (i / 12) * Math.PI * 2;
    kit.part('curb', 'boxBase', x + Math.cos(a) * radius * 0.6, y + 0.02, z + Math.sin(a) * radius * 0.6, 0.008, 0.004, radius * 0.8, Math.PI / 2 - a);
  }
  kit.part('curb', 'torus', x, y + 0.02, z, radius * 1.05, radius * 1.05, 0.2, 0, Math.PI / 2);
}

/** Timber footbridge with railings between two ground points. */
export function footbridge(kit: IslandKit, a: Vec2, b: Vec2, width: number): void {
  const ya = kit.ground(a.x, a.z);
  const yb = kit.ground(b.x, b.z);
  const length = Math.hypot(b.x - a.x, b.z - a.z);
  const yaw = Math.atan2(b.x - a.x, b.z - a.z);
  const mid = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
  const arch = 0.07;
  const f = frame(kit, mid.x, mid.z, yaw, 1, (ya + yb) / 2);
  const planks = Math.max(4, Math.round(length / 0.045));
  for (let i = 0; i < planks; i += 1) {
    const t = i / (planks - 1);
    const lz = (t - 0.5) * length;
    const y = 0.03 + arch * Math.sin(Math.PI * t) + (yb - ya) * (t - 0.5);
    f.part(i % 2 ? 'wood' : 'timber', 'boxBase', 0, y, lz, width, 0.018, length / planks - 0.006);
  }
  for (const side of [-1, 1]) {
    for (let i = 0; i <= 4; i += 1) {
      const t = i / 4;
      const lz = (t - 0.5) * length;
      const y = 0.03 + arch * Math.sin(Math.PI * t) + (yb - ya) * (t - 0.5);
      f.part('timber', 'boxBase', side * (width / 2 + 0.01), y - 0.04, lz, 0.02, 0.15, 0.02);
    }
    f.part('wood', 'box', side * (width / 2 + 0.01), 0.15 + arch * 0.8, 0, 0.018, 0.018, length * 0.98, 0, Math.atan2(-(yb - ya), length));
  }
}

/** Flight of steps between two points (stairways recorded as `steps` nav paths). */
export function stairs(kit: IslandKit, a: Vec2, b: Vec2, width: number, material: MaterialKey = 'stone', rails = true): void {
  const ya = kit.ground(a.x, a.z);
  const yb = kit.ground(b.x, b.z);
  const rise = yb - ya;
  const count = Math.max(3, Math.ceil(Math.abs(rise) / 0.045));
  const yaw = Math.atan2(b.x - a.x, b.z - a.z);
  const run = Math.hypot(b.x - a.x, b.z - a.z);
  for (let i = 0; i < count; i += 1) {
    const t = (i + 0.5) / count;
    const x = a.x + (b.x - a.x) * t;
    const z = a.z + (b.z - a.z) * t;
    const top = ya + rise * ((i + 1) / count);
    const base = Math.min(kit.ground(x, z), top) - 0.08;
    kit.part(material, 'boxBase', x, base, z, width, top - base, run / count + 0.01, yaw);
  }
  if (!rails) return;
  const side = { x: Math.cos(yaw), z: -Math.sin(yaw) };
  for (const s of [-1, 1]) {
    const pa = new THREE.Vector3(a.x + side.x * s * width * 0.55, ya + 0.16, a.z + side.z * s * width * 0.55);
    const pb = new THREE.Vector3(b.x + side.x * s * width * 0.55, yb + 0.16, b.z + side.z * s * width * 0.55);
    pipe(kit, 'timber', pa, pb, 0.01);
    for (const p of [pa, pb]) kit.part('timber', 'boxBase', p.x, p.y - 0.18, p.z, 0.022, 0.18, 0.022);
  }
}

/** Victorian-style streetlight: tapered pole, curled arm and lantern head. */
export function streetlight(kit: IslandKit, light: LightAnchor, style: 'classic' | 'modern' | 'lantern' = 'classic'): void {
  const { x, z } = light.position;
  const g = kit.ground(x, z);
  const h = light.position.y - g;
  if (style === 'lantern') {
    kit.part('timber', 'boxBase', x, g, z, 0.03, h, 0.03);
    kit.part('timber', 'boxBase', x, g + h - 0.01, z + 0.035, 0.02, 0.02, 0.08);
    kit.part('lamp', 'boxBase', x, g + h - 0.09, z + 0.07, 0.045, 0.06, 0.045);
    kit.part('roofShingle', 'pyramid', x, g + h - 0.03, z + 0.07, 0.07, 0.035, 0.07);
    return;
  }
  kit.part('steelDark', 'cyl8', x, g, z, 0.055, 0.05, 0.055);
  kit.part('steelDark', 'taper8', x, g + 0.05, z, 0.03, h - 0.05, 0.03);
  if (style === 'modern') {
    kit.part('steelDark', 'boxBase', x, g + h - 0.015, z + 0.05, 0.035, 0.02, 0.12);
    kit.part('lamp', 'boxBase', x, g + h - 0.025, z + 0.08, 0.03, 0.012, 0.06);
    return;
  }
  kit.part('steelDark', 'cyl6', x, g + h, z, 0.075, 0.015, 0.075);
  kit.part('lamp', 'cyl6', x, g + h + 0.015, z, 0.06, 0.06, 0.06);
  kit.part('steelDark', 'cone6', x, g + h + 0.075, z, 0.085, 0.045, 0.085);
  kit.part('steelDark', 'ico0', x, g + h + 0.125, z, 0.02, 0.02, 0.02);
}

/** Park bench facing +Z of its yaw. */
export function bench(kit: IslandKit, x: number, z: number, yaw: number): void {
  const f = frame(kit, x, z, yaw);
  f.part('wood', 'boxBase', 0, 0.05, 0, 0.18, 0.016, 0.06);
  f.part('wood', 'boxBase', 0, 0.075, -0.03, 0.18, 0.05, 0.012, 0, -0.2);
  for (const side of [-0.075, 0.075]) f.part('steelDark', 'boxBase', side, 0, 0, 0.014, 0.06, 0.06);
}

/** Low dry-stone retaining wall along a polyline. */
export function stoneWall(kit: IslandKit, points: readonly Vec2[], height: number, closed = false, material: MaterialKey = 'stone'): void {
  const samples = sampleCurve(points, closed, 0.07);
  for (let i = 0; i < samples.length - 1; i += 1) {
    const s = samples[i];
    const n = samples[i + 1];
    if (!s || !n) continue;
    const x = (s.x + n.x) / 2;
    const z = (s.z + n.z) / 2;
    const g = kit.ground(x, z);
    const h = height * (0.85 + 0.3 * kit.rng.next());
    kit.part(material, 'boxBase', x, g - 0.05, z, 0.07, h + 0.05, Math.hypot(n.x - s.x, n.z - s.z) + 0.012, Math.atan2(n.x - s.x, n.z - s.z));
  }
}

/** Fence following a polyline. */
export function fenceLine(kit: IslandKit, points: readonly Vec2[], material: MaterialKey = 'wood', height = 0.13): void {
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    if (a && b) fence(kit, a.x, a.z, b.x, b.z, material, height);
  }
}

/** Chain-link safety fence: steel posts with a translucent-looking mesh band. */
export function safetyFence(kit: IslandKit, points: readonly Vec2[], height = 0.16): void {
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    if (!a || !b) continue;
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    const yaw = Math.atan2(b.x - a.x, b.z - a.z);
    const posts = Math.max(2, Math.round(length / 0.18) + 1);
    for (let k = 0; k < posts; k += 1) {
      const t = k / (posts - 1);
      const x = a.x + (b.x - a.x) * t;
      const z = a.z + (b.z - a.z) * t;
      kit.part('steel', 'cyl6', x, kit.ground(x, z) - 0.02, z, 0.016, height + 0.02, 0.016);
    }
    const mx = (a.x + b.x) / 2;
    const mz = (a.z + b.z) / 2;
    const g = (kit.ground(a.x, a.z) + kit.ground(b.x, b.z)) / 2;
    kit.part('steelDark', 'box', mx, g + height * 0.55, mz, 0.004, height * 0.8, length, yaw);
    kit.part('steel', 'box', mx, g + height, mz, 0.01, 0.01, length, yaw);
  }
}
