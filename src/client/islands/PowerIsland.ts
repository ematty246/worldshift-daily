import * as THREE from 'three';
import type { StructureSpec } from '../../shared/island-design/blueprint-types';
import { TURBINE_BLADE_LENGTH, TURBINE_HUB_HEIGHT } from '../../shared/island-design/blueprints/voltspire';
import { damp, smoothstep } from '../utils/math';
import { compose, type ArchetypeBuilder, type ArchetypeEnvironment, type IslandKit } from './IslandKit';
import { groundLine } from './props';
import { door, footprintDip, plinth, structureFrame, windowAt } from './props-architecture';
import { road, safetyFence, streetlight } from './props-infrastructure';
import { TreeBatch, bushes, dressIsland, forest } from './props-nature';
import { WEATHER_FIELD } from '../weather/WeatherUniforms';

/** Modern three-blade wind turbine: tapered mast, nacelle, animated rotor. */
export function windTurbine(kit: IslandKit, env: ArchetypeEnvironment, s: StructureSpec, hub = TURBINE_HUB_HEIGHT, blade = TURBINE_BLADE_LENGTH): void {
  const f = structureFrame(kit, s);
  f.part('concrete', 'cyl12', 0, footprintDip(kit, s) - 0.05, 0, 0.3, 0.09 - footprintDip(kit, s), 0.3);
  f.part('white', 'taperSmooth', 0, 0.04, 0, 0.1, hub - 0.04, 0.1);
  f.part('accent', 'cyl12', 0, 0.12, 0, 0.098, 0.02, 0.098);
  f.part('steelDark', 'boxBase', 0, 0.04, 0.05, 0.03, 0.06, 0.012);
  // Nacelle with rounded nose; the rotor faces local +Z.
  f.part('white', 'box', 0, hub, -0.03, 0.075, 0.075, 0.24);
  f.part('white', 'sphere', 0, hub, -0.15, 0.075, 0.075, 0.075);
  f.part('beacon', 'boxBase', 0, hub + 0.037, -0.11, 0.022, 0.016, 0.022);
  f.part('steelDark', 'boxBase', 0, hub + 0.037, -0.05, 0.05, 0.006, 0.06);
  const rotorGeometry = kit.subMerge((add) => {
    add('sphere', compose(0, 0, 0.02, 0.07, 0.07, 0.11, 0, 0, 0, new THREE.Matrix4()));
    add('cone8', compose(0, 0, 0.06, 0.06, 0.06, 0.06, 0, Math.PI / 2, 0, new THREE.Matrix4()));
    for (let i = 0; i < 3; i += 1) {
      const angle = (i / 3) * Math.PI * 2;
      add('blade', compose(0, 0, 0.03, 0.085, blade, 0.014, 0, 0, angle, new THREE.Matrix4()));
    }
  });
  env.disposables.push(rotorGeometry);
  const rotor = new THREE.Mesh(rotorGeometry, kit.materials.get('white'));
  rotor.castShadow = true;
  const head = new THREE.Group();
  const pos = f.toIsland(0, hub, 0.09);
  head.position.copy(pos);
  head.rotation.y = s.rotation;
  head.add(rotor);
  head.name = `${s.id}:rotor`;
  kit.object(head);
  kit.effects.machinery.push(head);

  let speed = 0;
  let angle = kit.rng.range(0, Math.PI * 2);
  const personality = kit.rng.range(0.85, 1.15);
  kit.animate({
    update(dt, _time, level) {
      // Restoration decides whether the turbine runs; the (cosmetic) wind field decides how fast it looks.
      const target = (0.06 + 3.6 * smoothstep(0.4, 3, level)) * personality * WEATHER_FIELD.turbine;
      speed = damp(speed, target, 0.9, dt);
      angle += speed * dt;
      rotor.rotation.z = angle;
    },
  });
}

/** Banded cylindrical storage tank with roof garden, catwalk and ladder. */
function storageTank(kit: IslandKit, s: StructureSpec): void {
  const f = structureFrame(kit, s);
  const r = s.width / 2;
  const h = s.height;
  plinth(f, r * 2.2, r * 2.2, 0.04, footprintDip(kit, s), 'concrete');
  f.part('concrete', 'cyl20', 0, 0.04, 0, r * 2, h - 0.1, r * 2);
  for (let i = 1; i <= 4; i += 1) f.part('steelDark', 'cyl20', 0, 0.04 + (h - 0.1) * (i / 5), 0, r * 2.03, 0.016, r * 2.03);
  for (let i = 0; i < 16; i += 1) {
    const a = (i / 16) * Math.PI * 2;
    f.part('steel', 'boxBase', Math.cos(a) * r, 0.04, Math.sin(a) * r, 0.014, h - 0.1, 0.014, -a);
  }
  // Catwalk ring and railing at the top.
  f.part('steelDark', 'cyl20', 0, h - 0.07, 0, r * 2.3, 0.018, r * 2.3);
  f.part('steel', 'torus', 0, h + 0.0, 0, r * 2.85, r * 2.85, 0.3, 0, Math.PI / 2);
  // Roof garden like the reference: turf disc, shrubs and a tiny palm.
  f.part('concrete', 'cyl20', 0, h - 0.06, 0, r * 2.02, 0.04, r * 2.02);
  f.part('hedge', 'cyl20', 0, h - 0.025, 0, r * 1.8, 0.02, r * 1.8);
  const shrubs = kit.instances('leafRound', 'blob', { kind: 'grow', min: 0.5 }, 1.2, 'detail', 'vegetation');
  for (let i = 0; i < 5; i += 1) {
    const a = (i / 5) * Math.PI * 2 + 0.3;
    const p = f.toIsland(Math.cos(a) * r * 0.55, h, Math.sin(a) * r * 0.55);
    shrubs.add(p.x, p.y + 0.02, p.z, 0.08, 0.06, 0.08);
  }
  f.part('steelDark', 'cyl8', r * 0.3, h - 0.02, -r * 0.3, 0.06, 0.18, 0.06);
  f.part('energy', 'cyl8', r * 0.3, h + 0.16, -r * 0.3, 0.065, 0.015, 0.065);
  // Ladder.
  f.part('steelDark', 'boxBase', -0.018, 0.04, r + 0.012, 0.006, h - 0.06, 0.006);
  f.part('steelDark', 'boxBase', 0.018, 0.04, r + 0.012, 0.006, h - 0.06, 0.006);
  for (let y = 0.1; y < h - 0.06; y += 0.05) f.part('steelDark', 'boxBase', 0, 0.04 + y, r + 0.012, 0.036, 0.005, 0.005);
  windowAt(f, 'z+', -r * 0.45, h * 0.4, r * 0.88, 0.05, 0.06, { glass: 'screen', frame: 'steelDark', sill: false });
}

/** Glass-and-concrete control hall glowing with blue monitoring screens. */
function controlHall(kit: IslandKit, s: StructureSpec): void {
  const f = structureFrame(kit, s);
  const { width: w, depth: d, height: h } = s;
  plinth(f, w + 0.04, d + 0.04, 0.04, footprintDip(kit, s), 'concrete');
  f.part('concrete', 'boxBase', 0, 0.04, 0, w, h * 0.55, d);
  f.part('steelDark', 'boxBase', 0.06, 0.04 + h * 0.55, -0.02, w * 0.78, h * 0.38, d * 0.86);
  f.part('concrete', 'boxBase', 0.06, 0.04 + h * 0.93, -0.02, w * 0.82, 0.03, d * 0.9);
  // Ribbon of glowing screens on every face of the upper storey.
  f.part('screen', 'boxBase', 0.06, 0.04 + h * 0.6, d * 0.43 + 0.004, w * 0.72, h * 0.24, 0.01);
  f.part('screen', 'boxBase', 0.06, 0.04 + h * 0.6, -d * 0.43 - 0.024, w * 0.72, h * 0.24, 0.01);
  f.part('screen', 'boxBase', 0.06 + w * 0.39 + 0.002, 0.04 + h * 0.6, -0.02, 0.01, h * 0.24, d * 0.78);
  for (let i = 0; i < 5; i += 1) {
    const u = -w * 0.36 + (i / 4) * w * 0.72;
    windowAt(f, 'z+', u, 0.04 + h * 0.18, d / 2, 0.07, h * 0.2, { glass: 'window', frame: 'steelDark', sill: false });
    f.part('steelDark', 'boxBase', u + 0.06 + w * 0.09, 0.04 + h * 0.55, d * 0.43 + 0.006, 0.008, h * 0.38, 0.008);
  }
  door(f, -w * 0.3, 0.04, d / 2, 0.08, 0.13, 'steelDark', 'steel');
  f.part('steel', 'boxBase', -w * 0.3, 0.2, d / 2 + 0.05, 0.18, 0.012, 0.1);
  // Rooftop plant: HVAC units, a vent stack and a small array.
  f.part('steel', 'boxBase', -w * 0.25, 0.04 + h * 0.96, -d * 0.15, 0.12, 0.06, 0.1);
  f.part('steelDark', 'cyl12', -w * 0.25, 0.04 + h * 0.96 + 0.06, -d * 0.15, 0.07, 0.006, 0.07);
  f.part('steel', 'cyl8', w * 0.3, 0.04 + h * 0.96, -d * 0.2, 0.05, 0.28, 0.05);
  f.part('solar', 'boxBase', w * 0.1, 0.04 + h * 0.97, d * 0.12, 0.2, 0.012, 0.12, 0, 0.35);
}

function workshop(kit: IslandKit, s: StructureSpec): void {
  const f = structureFrame(kit, s);
  const { width: w, depth: d, height: h } = s;
  plinth(f, w + 0.04, d + 0.04, 0.03, footprintDip(kit, s), 'concrete');
  f.part('wallAlt', 'boxBase', 0, 0.03, 0, w, h * 0.7, d);
  f.part('steelDark', 'gambrel', 0, 0.03 + h * 0.7, 0, d + 0.04, h * 0.3, w + 0.04, Math.PI / 2);
  f.part('steelDark', 'boxBase', -w * 0.15, 0.03, d / 2 + 0.004, w * 0.42, h * 0.55, 0.01);
  for (let i = 0; i < 5; i += 1) f.part('steel', 'boxBase', -w * 0.15, 0.06 + i * h * 0.1, d / 2 + 0.01, w * 0.4, 0.006, 0.004);
  f.part('safety', 'boxBase', -w * 0.15, 0.03 + h * 0.56, d / 2 + 0.006, w * 0.46, 0.02, 0.01);
  windowAt(f, 'z+', w * 0.28, h * 0.32, d / 2, 0.07, 0.06, { glass: 'window', frame: 'white' });
  door(f, w * 0.28, 0.03, d / 2, 0.05, 0.1, 'steelDark', 'steel');
}

/** Fenced substation: transformers with radiator fins, bushings and a busbar gantry. */
function substation(kit: IslandKit, s: StructureSpec): void {
  const f = structureFrame(kit, s);
  const { width: w, depth: d } = s;
  f.part('gravel', 'boxBase', 0, -0.03, 0, w, 0.05, d);
  for (const dx of [-w * 0.24, w * 0.24]) {
    f.part('concrete', 'boxBase', dx, 0.02, -d * 0.12, 0.22, 0.03, 0.18);
    f.part('steelDark', 'boxBase', dx, 0.05, -d * 0.12, 0.16, 0.14, 0.12);
    for (let k = 0; k < 6; k += 1) f.part('steel', 'boxBase', dx - 0.07 + k * 0.028, 0.06, -d * 0.12 + 0.07, 0.008, 0.12, 0.03);
    for (const ix of [-0.05, 0, 0.05]) {
      f.part('white', 'cyl8', dx + ix, 0.19, -d * 0.12, 0.026, 0.1, 0.026);
      for (let k = 0; k < 3; k += 1) f.part('white', 'cyl8', dx + ix, 0.21 + k * 0.025, -d * 0.12, 0.04, 0.008, 0.04);
      f.part('energy', 'ico0', dx + ix, 0.3, -d * 0.12, 0.024, 0.024, 0.024);
    }
    f.part('indicator', 'boxBase', dx, 0.12, -d * 0.12 + 0.061, 0.03, 0.02, 0.004);
  }
  // Gantry.
  for (const gx of [-w * 0.42, w * 0.42]) f.part('steel', 'boxBase', gx, 0.02, d * 0.22, 0.025, s.height, 0.025);
  f.part('steel', 'boxBase', 0, s.height, d * 0.22, w * 0.86, 0.025, 0.025);
  for (const ix of [-0.12, 0, 0.12]) {
    f.part('white', 'cyl8', ix, s.height - 0.05, d * 0.22, 0.02, 0.05, 0.02);
    f.part('energy', 'boxBase', ix, s.height - 0.07, d * 0.22, 0.014, 0.014, 0.18);
  }
  f.part('steelDark', 'boxBase', 0, 0.02, d * 0.3, 0.14, 0.12, 0.08);
  const c = [f.toIsland(-w / 2, 0, -d / 2), f.toIsland(w / 2, 0, -d / 2), f.toIsland(w / 2, 0, d / 2), f.toIsland(-w / 2, 0, d / 2)];
  const [a, b, cc, dd] = c;
  if (a && b && cc && dd) safetyFence(kit, [dd, a, b, cc]);
}

/** Field of tilted photovoltaic tables with framed cells. */
function solarField(kit: IslandKit, s: StructureSpec): void {
  const f = structureFrame(kit, s);
  const rows = Math.max(2, Math.round(s.depth / 0.24));
  const cols = Math.max(2, Math.round(s.width / 0.16));
  const tilt = 0.5;
  const tableD = 0.15;
  for (let r = 0; r < rows; r += 1) {
    const z = -s.depth / 2 + (r + 0.5) * (s.depth / rows);
    for (const lx of [-s.width / 2 + 0.03, s.width / 2 - 0.03, 0]) {
      f.part('steelDark', 'boxBase', lx, -0.02, z - 0.04, 0.016, 0.16, 0.016);
      f.part('steelDark', 'boxBase', lx, -0.02, z + 0.04, 0.016, 0.1, 0.016);
    }
    f.part('steel', 'box', 0, 0.12, z, s.width, 0.012, tableD + 0.012, 0, tilt);
    for (let c = 0; c < cols; c += 1) {
      const x = -s.width / 2 + (c + 0.5) * (s.width / cols);
      f.part('solar', 'box', x, 0.128, z - 0.004, s.width / cols - 0.012, 0.01, tableD - 0.01, 0, tilt);
      f.part('steel', 'box', x, 0.134, z - 0.007, s.width / cols - 0.012, 0.003, 0.004, 0, tilt);
    }
  }
  f.part('gravel', 'boxBase', 0, -0.035, 0, s.width + 0.06, 0.04, s.depth + 0.04);
}

function batteryYard(kit: IslandKit, s: StructureSpec): void {
  const f = structureFrame(kit, s);
  f.part('concrete', 'boxBase', 0, footprintDip(kit, s) - 0.03, 0, s.width, 0.06 - footprintDip(kit, s), s.depth);
  const units = 4;
  for (let i = 0; i < units; i += 1) {
    const x = -s.width / 2 + (i + 0.5) * (s.width / units);
    f.part('white', 'boxBase', x, 0.03, -0.04, s.width / units - 0.03, 0.17, s.depth * 0.6);
    f.part('accent', 'boxBase', x, 0.15, s.depth * 0.26 + 0.002, s.width / units - 0.03, 0.02, 0.006);
    for (let k = 0; k < 3; k += 1) f.part('indicator', 'boxBase', x - 0.03 + k * 0.03, 0.08, s.depth * 0.26 + 0.004, 0.018, 0.012, 0.004);
    f.part('steel', 'boxBase', x, 0.2, -0.04, 0.08, 0.04, 0.08);
    f.part('steelDark', 'cyl12', x, 0.24, -0.04, 0.06, 0.004, 0.06);
  }
  f.part('solar', 'box', 0, 0.3, 0.02, s.width, 0.012, s.depth * 0.8, 0, 0.12);
  for (const x of [-s.width / 2 + 0.02, s.width / 2 - 0.02]) for (const z of [-s.depth * 0.35, s.depth * 0.35]) f.part('steelDark', 'boxBase', x, 0.03, z, 0.016, 0.27, 0.016);
}

export const powerIsland: ArchetypeBuilder = {
  build(kit, env) {
    const bp = kit.blueprint;
    for (const spec of bp.roads) road(kit, spec);
    for (const s of bp.structures) {
      switch (s.kind) {
        case 'turbine':
          windTurbine(kit, env, s);
          break;
        case 'storage-tank':
          storageTank(kit, s);
          break;
        case 'control-hall':
          controlHall(kit, s);
          break;
        case 'substation':
          substation(kit, s);
          break;
        case 'solar-field':
          solarField(kit, s);
          break;
        case 'battery-yard':
          batteryYard(kit, s);
          break;
        case 'workshop':
          workshop(kit, s);
          break;
      }
    }
    for (const light of bp.lights) {
      if (light.kind === 'streetlight') streetlight(kit, light, 'modern');
      if (light.kind === 'floodlight') streetlight(kit, light, 'modern');
    }
    // Pipe bridge between the two tanks and the control hall.
    const tanks = bp.structures.filter((x) => x.kind === 'storage-tank');
    const hall = bp.structures.find((x) => x.kind === 'control-hall');
    if (tanks[0] && tanks[1] && hall) {
      const y = 0.42;
      const pts = [tanks[0], tanks[1], hall].map((t) => new THREE.Vector3(t.x, y, t.z));
      for (let i = 0; i < pts.length - 1; i += 1) {
        const a = pts[i];
        const b = pts[i + 1];
        if (!a || !b) continue;
        const dir = b.clone().sub(a);
        const len = dir.length();
        kit.part('steel', 'box', (a.x + b.x) / 2, y, (a.z + b.z) / 2, 0.06, 0.03, len, Math.atan2(dir.x, dir.z));
      }
    }
    // Buried cables glow amber as power flows: generators → substation → output bays.
    const sub = bp.structures.find((x) => x.kind === 'substation') ?? { x: 0, z: 0 };
    for (const t of bp.structures.filter((x) => x.kind === 'turbine' || x.kind === 'solar-field' || x.kind === 'battery-yard')) {
      groundLine(kit, 'energy', [{ x: t.x, z: t.z }, { x: (t.x + sub.x) / 2, z: (t.z + sub.z) / 2 + 0.05 }, { x: sub.x, z: sub.z }], 0.022);
    }
    groundLine(kit, 'energy', [{ x: sub.x - 0.3, z: sub.z }, { x: -1.2, z: 0.12 }, { x: -1.9, z: 0 }], 0.05);
    groundLine(kit, 'energy', [{ x: sub.x, z: sub.z + 0.3 }, { x: -0.06, z: 1.3 }, { x: 0, z: 1.9 }], 0.05);

    const trees = new TreeBatch(kit);
    forest(kit, trees, { count: 12, minSpacing: 0.3, margin: 0.92, pick: () => (kit.rng.chance(0.55) ? 'palm' : 'round'), scale: [0.6, 0.85] });
    bushes(kit, kit.scatter({ count: 18, minSpacing: 0.14, margin: 0.93, clearance: 0.03 }), 'leafRound', 0.1);
    dressIsland(kit, { tufts: 50, flowers: 24, debris: 18, boulders: 46, flowerMaterials: ['flowerAlt', 'white'] });
  },
};
