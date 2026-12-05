import * as THREE from 'three';
import type { StructureSpec } from '../../shared/island-design/blueprint-types';
import { cropOf, type CropKind } from '../../shared/island-design/blueprints/harvest';
import type { MaterialKey } from '../utils/MaterialPool';
import type { GeometryKey } from '../utils/GeometryPool';
import type { ArchetypeBuilder, IslandKit } from './IslandKit';
import { fenceRect, frame } from './props';
import { chimney, door, footprintDip, gableRoof, plinth, structureFrame, windowAt } from './props-architecture';
import { road, streetlight } from './props-infrastructure';
import { TreeBatch, bushes, dressIsland } from './props-nature';
import { windTurbine } from './PowerIsland';
import { buildWaterSystem } from './WaterSystemBuilder';

type CropLook = {
  readonly material: MaterialKey;
  readonly geometry: GeometryKey;
  /** Spacing between rows and between plants in a row. */
  readonly row: number;
  readonly step: number;
  readonly size: [number, number, number];
  readonly accent?: { material: MaterialKey; geometry: GeometryKey; size: [number, number, number]; lift: number };
};

const CROPS: Readonly<Record<CropKind, CropLook>> = {
  wheat: { material: 'cropGold', geometry: 'boxBase', row: 0.07, step: 0, size: [0.05, 0.07, 1] },
  lettuce: { material: 'crop', geometry: 'blob', row: 0.08, step: 0.07, size: [0.05, 0.035, 0.05] },
  cabbage: { material: 'cabbage', geometry: 'blob', row: 0.09, step: 0.08, size: [0.065, 0.05, 0.065] },
  corn: { material: 'crop', geometry: 'cone5', row: 0.08, step: 0.07, size: [0.04, 0.18, 0.04], accent: { material: 'cropGold', geometry: 'ico0', size: [0.02, 0.035, 0.02], lift: 0.12 } },
  berries: { material: 'hedge', geometry: 'blob', row: 0.1, step: 0.08, size: [0.07, 0.06, 0.07], accent: { material: 'fruit', geometry: 'ico0', size: [0.016, 0.016, 0.016], lift: 0.045 } },
  sunflower: { material: 'crop', geometry: 'cyl6', row: 0.1, step: 0.08, size: [0.012, 0.18, 0.012], accent: { material: 'flowerAlt', geometry: 'disc', size: [0.05, 0.05, 0.05], lift: 0.18 } },
};

/** Ploughed field with crop rows that sprout and fill out as the island restores. */
function field(kit: IslandKit, s: StructureSpec, crop: CropKind): void {
  const f = structureFrame(kit, s);
  const look = CROPS[crop];
  f.part('soil', 'boxBase', 0, footprintDip(kit, s) - 0.04, 0, s.width, 0.065 - footprintDip(kit, s), s.depth);
  const set = kit.instances(look.material, look.geometry, { kind: 'grow', min: 0.12 }, 1.6, 'core', 'crop');
  const accent = look.accent ? kit.instances(look.accent.material, look.accent.geometry, { kind: 'appear', from: 1.4, to: 2.6 }, 0.8, 'detail', 'crop') : null;
  const rows = Math.max(2, Math.floor((s.depth - 0.06) / look.row));
  for (let r = 0; r < rows; r += 1) {
    const lz = -s.depth / 2 + 0.03 + (r + 0.5) * ((s.depth - 0.06) / rows);
    // Furrow ridge.
    f.part('dirt', 'box', 0, 0.03, lz, s.width - 0.04, 0.012, look.row * 0.45);
    if (look.step === 0) {
      // Continuous crop band (wheat).
      const p = f.toIsland(0, 0.025, lz);
      set.add(p.x, p.y, p.z, s.width - 0.06, look.size[1], look.size[0], s.rotation + Math.PI / 2);
      continue;
    }
    const cols = Math.max(2, Math.floor((s.width - 0.06) / look.step));
    for (let c = 0; c < cols; c += 1) {
      const lx = -s.width / 2 + 0.03 + (c + 0.5) * ((s.width - 0.06) / cols);
      const p = f.toIsland(lx + kit.rng.jitter(0.008), 0.03, lz + kit.rng.jitter(0.008));
      const k = kit.rng.range(0.85, 1.15);
      set.add(p.x, p.y, p.z, look.size[0] * k, look.size[1] * k, look.size[2] * k, kit.rng.range(0, 6));
      if (accent && look.accent) {
        const a = look.accent;
        accent.add(p.x + kit.rng.jitter(0.012), p.y + a.lift * k, p.z + kit.rng.jitter(0.012), a.size[0], a.size[1], a.size[2], 0, crop === 'sunflower' ? 1.2 : 0);
      }
    }
  }
}

/** Red gambrel barn with a solar roof, cupola, hay loft door and big sliding doors. */
function barn(kit: IslandKit, s: StructureSpec): void {
  const f = structureFrame(kit, s);
  const { width: w, depth: d, height: h } = s;
  plinth(f, w + 0.04, d + 0.04, 0.05, footprintDip(kit, s));
  f.part('barnRed', 'boxBase', 0, 0.05, 0, w, h * 0.55, d);
  f.part('barnRed', 'gambrel', 0, 0.05 + h * 0.55, 0, w + 0.06, h * 0.5, d + 0.06);
  // Vertical boards.
  for (let i = 0; i <= 10; i += 1) f.part('timber', 'boxBase', -w / 2 + (i / 10) * w, 0.05, d / 2 + 0.003, 0.006, h * 0.55, 0.006);
  // Solar panels on both roof faces.
  for (const side of [-1, 1]) {
    f.part('solar', 'box', side * w * 0.2, 0.05 + h * 0.85, 0, w * 0.22, 0.012, d * 0.82, 0, 0, side * -0.55);
    f.part('steel', 'box', side * w * 0.2, 0.05 + h * 0.85 - 0.004, 0, w * 0.24, 0.008, d * 0.85, 0, 0, side * -0.55);
  }
  // Sliding doors with white X bracing on the front gable.
  for (const x of [-0.09, 0.09]) {
    f.part('barnRed', 'boxBase', x, 0.05, d / 2 + 0.008, 0.16, 0.2, 0.012);
    f.part('white', 'boxBase', x, 0.05, d / 2 + 0.016, 0.16, 0.012, 0.004);
    f.part('white', 'boxBase', x, 0.24, d / 2 + 0.016, 0.16, 0.012, 0.004);
    f.part('white', 'box', x, 0.15, d / 2 + 0.018, 0.012, 0.22, 0.004, 0, 0, 0.66);
    f.part('white', 'box', x, 0.15, d / 2 + 0.018, 0.012, 0.22, 0.004, 0, 0, -0.66);
  }
  f.part('steelDark', 'boxBase', 0, 0.26, d / 2 + 0.01, 0.38, 0.01, 0.01);
  f.part('timber', 'boxBase', 0, 0.05 + h * 0.62, d / 2 + 0.034, 0.1, 0.1, 0.01);
  f.part('white', 'boxBase', 0, 0.05 + h * 0.62 - 0.01, d / 2 + 0.03, 0.12, 0.12, 0.004);
  windowAt(f, 'x+', -d * 0.2, 0.14, w / 2, 0.07, 0.07, { glass: 'window', frame: 'white' });
  windowAt(f, 'x+', d * 0.2, 0.14, w / 2, 0.07, 0.07, { glass: 'window', frame: 'white' });
  windowAt(f, 'x-', 0, 0.14, w / 2, 0.07, 0.07, { glass: 'window', frame: 'white' });
  // Cupola with weather vane.
  const top = 0.05 + h * 1.05;
  f.part('white', 'boxBase', 0, top - 0.04, 0, 0.1, 0.1, 0.1);
  f.part('timber', 'boxBase', 0, top, 0.051, 0.06, 0.04, 0.004);
  f.part('roofGreen', 'pyramid', 0, top + 0.06, 0, 0.15, 0.08, 0.15);
  f.part('steelDark', 'cyl6', 0, top + 0.13, 0, 0.008, 0.1, 0.008);
  f.part('steelDark', 'chevron', 0, top + 0.2, 0, 0.06, 0.02, 0.02);
  // Hay bales stacked by the door.
  const bales = kit.instances('cropGold', 'cyl12', { kind: 'appear', from: 1.2, to: 2.4 }, 0.8, 'detail', 'crop');
  for (const [lx, ly, lz] of [
    [w / 2 + 0.07, 0.04, d * 0.2],
    [w / 2 + 0.07, 0.04, d * 0.36],
    [w / 2 + 0.07, 0.12, d * 0.28],
  ] as const) {
    const p = f.toIsland(lx, ly, lz);
    bales.add(p.x, p.y, p.z, 0.08, 0.1, 0.08, s.rotation, 0, Math.PI / 2);
  }
}

function silo(kit: IslandKit, s: StructureSpec): void {
  const r = s.width / 2;
  const g = kit.ground(s.x, s.z);
  kit.part('concrete', 'cyl20', s.x, g - 0.08, s.z, r * 2.15, 0.12, r * 2.15);
  kit.part('steel', 'cyl20', s.x, g + 0.04, s.z, r * 2, s.height - r - 0.04, r * 2);
  for (let i = 1; i <= 6; i += 1) kit.part('steelDark', 'cyl20', s.x, g + 0.04 + (s.height - r) * (i / 7), s.z, r * 2.03, 0.01, r * 2.03);
  kit.part('steel', 'domeSmooth', s.x, g + s.height - r, s.z, r * 2, r * 0.9, r * 2);
  kit.part('steelDark', 'cyl8', s.x, g + s.height - r * 0.1, s.z, 0.05, 0.06, 0.05);
  kit.part('steelDark', 'boxBase', s.x + r + 0.01, g + 0.04, s.z, 0.008, s.height - r, 0.04);
}

/** Farmhouse: small red clapboard home with white trim, porch and cupola. */
function farmhouse(kit: IslandKit, s: StructureSpec): void {
  const f = structureFrame(kit, s);
  const { width: w, depth: d, height: h } = s;
  plinth(f, w + 0.04, d + 0.04, 0.05, footprintDip(kit, s));
  f.part('barnRed', 'boxBase', 0, 0.05, 0, w, h - 0.05, d);
  for (let y = 0.08; y < h - 0.02; y += 0.03) f.part('timber', 'boxBase', 0, y, d / 2 + 0.002, w + 0.004, 0.004, 0.004);
  const style = { glass: 'window' as const, frame: 'white' as const };
  for (const u of [-w * 0.3, w * 0.3]) {
    windowAt(f, 'z+', u, 0.05 + (h - 0.05) * 0.3, d / 2, 0.07, 0.09, style);
    windowAt(f, 'z-', u, 0.05 + (h - 0.05) * 0.3, d / 2, 0.07, 0.09, style);
  }
  windowAt(f, 'x+', 0, 0.05 + (h - 0.05) * 0.3, w / 2, 0.07, 0.09, style);
  windowAt(f, 'x-', 0, 0.05 + (h - 0.05) * 0.3, w / 2, 0.07, 0.09, style);
  door(f, 0, 0.05, d / 2, 0.07, 0.14, 'white', 'white');
  const rf = frame(kit, s.x, s.z, s.rotation + Math.PI / 2, 1, s.y);
  gableRoof(rf, d, w, h, 0.55, 'roofShingle', 'white');
  chimney(f, -w * 0.28, h, 0, d * 0.4, 'stone');
  f.part('white', 'boxBase', w * 0.12, h + d * 0.28, 0, 0.07, 0.07, 0.07);
  f.part('roofShingle', 'pyramid', w * 0.12, h + d * 0.28 + 0.07, 0, 0.1, 0.05, 0.1);
  // Porch.
  f.part('wood', 'boxBase', 0, 0.03, d / 2 + 0.07, w * 0.8, 0.025, 0.12);
  for (const x of [-w * 0.38, w * 0.38]) f.part('white', 'boxBase', x, 0.05, d / 2 + 0.12, 0.014, h * 0.5, 0.014);
  f.part('roofShingle', 'box', 0, 0.05 + h * 0.52, d / 2 + 0.08, w * 0.86, 0.014, 0.18, 0, 0.3);
}

/** Glass greenhouse with white frames, ridge vents and benches of seedlings. */
function greenhouse(kit: IslandKit, s: StructureSpec): void {
  const f = structureFrame(kit, s);
  const { width: w, depth: d, height: h } = s;
  plinth(f, w + 0.03, d + 0.03, 0.04, footprintDip(kit, s), 'concrete');
  const wall = h * 0.55;
  f.part('glass', 'boxBase', 0, 0.04, 0, w, wall, d);
  f.part('glass', 'prism', 0, 0.04 + wall, 0, d, h - wall, w, Math.PI / 2);
  const ribs = 7;
  for (let i = 0; i <= ribs; i += 1) {
    const x = -w / 2 + (i / ribs) * w;
    for (const side of [-1, 1]) f.part('white', 'boxBase', x, 0.04, side * d / 2, 0.01, wall, 0.012);
    for (const side of [-1, 1]) f.part('white', 'box', x, 0.04 + wall + (h - wall) / 2, side * d / 4, 0.01, 0.01, Math.hypot(d / 2, h - wall), 0, side * Math.atan2(h - wall, d / 2) * -1 + 0, 0);
  }
  f.part('white', 'boxBase', 0, 0.04 + wall, d / 2, w, 0.012, 0.014);
  f.part('white', 'boxBase', 0, 0.04 + wall, -d / 2, w, 0.012, 0.014);
  f.part('white', 'box', 0, 0.04 + h, 0, w + 0.02, 0.016, 0.02);
  door(f, 0, 0.04, d / 2, 0.08, 0.16, 'glass', 'white');
  const seedlings = kit.instances('crop', 'blob', { kind: 'grow', min: 0.2 }, 1.4, 'detail', 'crop');
  for (const lz of [-d * 0.25, d * 0.22]) {
    f.part('wood', 'boxBase', 0, 0.04, lz, w * 0.86, 0.08, 0.1);
    for (let i = 0; i < 7; i += 1) {
      const p = f.toIsland(-w * 0.38 + (i / 6) * w * 0.76, 0.13, lz);
      seedlings.add(p.x, p.y, p.z, 0.05, 0.05, 0.05);
    }
  }
}

function equipmentShed(kit: IslandKit, s: StructureSpec): void {
  const f = structureFrame(kit, s);
  const { width: w, depth: d, height: h } = s;
  plinth(f, w + 0.03, d + 0.03, 0.03, footprintDip(kit, s), 'concrete');
  f.part('timber', 'boxBase', 0, 0.03, -d * 0.1, w, h * 0.7, d * 0.8);
  f.part('roofGreen', 'box', 0, 0.03 + h * 0.75, 0, w + 0.08, 0.018, d + 0.12, 0, -0.18);
  for (const x of [-w / 2, w / 2]) f.part('timber', 'boxBase', x, 0.03, d / 2, 0.018, h * 0.66, 0.018);
  tractor(kit, ...xz(f.toIsland(0, 0, d * 0.18)), s.rotation);
}

function xz(v: THREE.Vector3): [number, number] {
  return [v.x, v.z];
}

function tractor(kit: IslandKit, x: number, z: number, rotY: number): void {
  const f = frame(kit, x, z, rotY);
  f.part('roofGreen', 'boxBase', 0, 0.06, 0.04, 0.12, 0.07, 0.2);
  f.part('glass', 'boxBase', 0, 0.13, -0.04, 0.11, 0.08, 0.09);
  f.part('roofGreen', 'boxBase', 0, 0.21, -0.04, 0.13, 0.014, 0.11);
  for (const [lx, lz, r] of [
    [-0.075, -0.05, 0.15],
    [0.075, -0.05, 0.15],
    [-0.07, 0.1, 0.09],
    [0.07, 0.1, 0.09],
  ] as const) {
    f.part('slate', 'cyl12', lx, r / 2, lz, r, 0.035, r, 0, 0, Math.PI / 2);
    f.part('cropGold', 'cyl12', lx, r / 2, lz, r * 0.5, 0.04, r * 0.5, 0, 0, Math.PI / 2);
  }
  f.part('steelDark', 'cyl6', 0.03, 0.13, 0.11, 0.018, 0.1, 0.018);
}

function orchard(kit: IslandKit, trees: TreeBatch, s: StructureSpec): void {
  const f = structureFrame(kit, s);
  const fruit = kit.instances('fruit', 'ico0', { kind: 'appear', from: 1.8, to: 2.8 }, 0.8, 'detail', 'crop');
  for (let i = 0; i < 3; i += 1) {
    for (let j = 0; j < 3; j += 1) {
      const p = f.toIsland(-s.width * 0.33 + i * s.width * 0.33, 0, -s.depth * 0.33 + j * s.depth * 0.33);
      trees.add('round', p.x, p.z, 0.52);
      for (let k = 0; k < 4; k += 1) {
        const a = kit.rng.range(0, Math.PI * 2);
        fruit.add(p.x + Math.cos(a) * 0.08, kit.ground(p.x, p.z) + kit.rng.range(0.17, 0.27), p.z + Math.sin(a) * 0.08, 0.022);
      }
    }
  }
}

export const farmIsland: ArchetypeBuilder = {
  build(kit, env) {
    const bp = kit.blueprint;
    for (const spec of bp.roads) road(kit, spec);
    const trees = new TreeBatch(kit);
    for (const s of bp.structures) {
      const crop = cropOf(s.kind);
      if (crop) {
        field(kit, s, crop);
        continue;
      }
      switch (s.kind) {
        case 'barn':
          barn(kit, s);
          break;
        case 'silo':
          silo(kit, s);
          break;
        case 'farmhouse':
          farmhouse(kit, s);
          break;
        case 'turbine':
          windTurbine(kit, env, s, s.height * 0.8, 0.42);
          break;
        case 'greenhouse':
          greenhouse(kit, s);
          break;
        case 'equipment-shed':
          equipmentShed(kit, s);
          break;
        case 'orchard':
          orchard(kit, trees, s);
          break;
      }
    }
    buildWaterSystem(kit, env, { banks: 'rock', pipeMaterial: 'steelDark' });
    for (const light of bp.lights) if (light.kind === 'lantern') streetlight(kit, light, 'lantern');
    // Fenced paddock around the farmhouse garden and hedgerows between fields.
    const house = bp.structures.find((x) => x.id === 'farmhouse');
    if (house) fenceRect(kit, frame(kit, house.x, house.z, house.rotation), house.width + 0.3, house.depth + 0.36, 'white', true, 0.1);
    const hedges: { x: number; z: number }[] = [];
    for (const s of bp.structures.filter((x) => cropOf(x.kind))) {
      const corners = [
        [-0.5, -0.5],
        [0.5, -0.5],
        [0.5, 0.5],
        [-0.5, 0.5],
      ] as const;
      for (const [cx, cz] of corners) {
        const x = s.x + cx * (s.width + 0.08);
        const z = s.z + cz * (s.depth + 0.08);
        if (kit.shape.isInside(x, z, 0.9) && kit.isFree(x, z, 0.04)) hedges.push({ x, z });
      }
    }
    bushes(kit, hedges, 'hedge', 0.09);
    const rim = kit.scatter({ count: 14, minSpacing: 0.3, margin: 0.93, clearance: 0.05, density: (x, z) => (Math.hypot(x, z) > 1.5 ? 1 : 0.05) });
    for (const p of rim) trees.add(kit.rng.chance(0.7) ? 'round' : 'oak', p.x, p.z, kit.rng.range(0.55, 0.8));
    dressIsland(kit, { tufts: 50, flowers: 30, debris: 16, boulders: 26, flowerMaterials: ['flowerAlt', 'flower', 'white'] });
  },
};
