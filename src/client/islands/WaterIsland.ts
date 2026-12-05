import * as THREE from 'three';
import type { StructureSpec } from '../../shared/island-design/blueprint-types';
import { damp, smoothstep } from '../utils/math';
import type { ArchetypeBuilder, IslandKit } from './IslandKit';
import { chimney, door, footprintDip, gableRoof, plinth, structureFrame, windowAt } from './props-architecture';
import { road, stairs, streetlight } from './props-infrastructure';
import { TreeBatch, boulders, bushes, dressIsland, forest } from './props-nature';
import { buildWaterSystem } from './WaterSystemBuilder';

/** Brown-shingled timber house on a stone base, like the reference water garden homes. */
function timberHouse(kit: IslandKit, s: StructureSpec): void {
  const f = structureFrame(kit, s);
  const { width: w, depth: d, height: h } = s;
  plinth(f, w + 0.05, d + 0.05, 0.07, footprintDip(kit, s));
  f.part('timber', 'boxBase', 0, 0.07, 0, w, h - 0.07, d);
  // Horizontal cladding boards.
  for (let y = 0.1; y < h - 0.02; y += 0.035) {
    f.part('wood', 'boxBase', 0, y, d / 2 + 0.002, w + 0.004, 0.006, 0.006);
    f.part('wood', 'boxBase', 0, y, -d / 2 - 0.002, w + 0.004, 0.006, 0.006);
  }
  const style = { glass: 'window' as const, frame: 'white' as const };
  for (const u of [-w * 0.28, w * 0.28]) {
    windowAt(f, 'z+', u, 0.07 + (h - 0.07) * 0.35, d / 2, 0.08, 0.09, style);
    windowAt(f, 'z-', u, 0.07 + (h - 0.07) * 0.35, d / 2, 0.08, 0.09, style);
  }
  windowAt(f, 'x+', 0, 0.07 + (h - 0.07) * 0.35, w / 2, 0.08, 0.09, style);
  door(f, 0, 0.07, d / 2, 0.075, 0.15, 'wood', 'white');
  gableRoof(f, w, d, h, 0.62, 'roofShingle', 'timber');
  chimney(f, w * 0.25, h, -d * 0.2, w * 0.4);
  // Veranda deck.
  f.part('wood', 'boxBase', 0, 0.03, d / 2 + 0.08, w * 0.9, 0.03, 0.14);
  for (const x of [-w * 0.43, w * 0.43]) f.part('timber', 'boxBase', x, 0.06, d / 2 + 0.14, 0.016, h * 0.55, 0.016);
  f.part('roofShingle', 'box', 0, 0.06 + h * 0.58, d / 2 + 0.09, w * 0.96, 0.016, 0.2, 0, 0.3);
}

/** Pump house with louvres and an exposed spinning impeller on the recirculation line. */
function pumpHouse(kit: IslandKit, s: StructureSpec): void {
  const f = structureFrame(kit, s);
  const { width: w, depth: d, height: h } = s;
  plinth(f, w + 0.06, d + 0.06, 0.05, footprintDip(kit, s));
  f.part('stone', 'boxBase', 0, 0.05, 0, w, h * 0.55, d);
  f.part('plaster', 'boxBase', 0, 0.05 + h * 0.55, 0, w, h * 0.4, d);
  for (let i = 0; i < 4; i += 1) f.part('steelDark', 'boxBase', w * 0.22, 0.12 + i * 0.03, d / 2 + 0.004, 0.12, 0.012, 0.01);
  windowAt(f, 'z+', -w * 0.2, h * 0.62, d / 2, 0.08, 0.08, { glass: 'window', frame: 'white' });
  windowAt(f, 'x-', 0, h * 0.62, w / 2, 0.08, 0.08, { glass: 'window', frame: 'white' });
  door(f, -w * 0.2, 0.05, d / 2, 0.08, 0.14, 'steelDark', 'stone');
  gableRoof(f, w, d, 0.05 + h * 0.95, 0.5, 'slate', 'white');
  f.part('accent', 'boxBase', 0, 0.05 + h * 0.92, d / 2 + 0.002, w, 0.025, 0.01);
  // Pump body outside the east wall.
  f.part('concrete', 'boxBase', w / 2 + 0.12, 0, 0, 0.2, 0.05, 0.22);
  f.part('steel', 'cyl12', w / 2 + 0.12, 0.05, 0, 0.14, 0.14, 0.14);
  f.part('accent', 'cyl12', w / 2 + 0.12, 0.19, 0, 0.1, 0.05, 0.1);
  const wheel = new THREE.Mesh(kit.geometries.get('torus'), kit.materials.get('channel'));
  wheel.position.copy(f.toIsland(w / 2 + 0.12, 0.13, 0.085));
  wheel.rotation.y = s.rotation;
  wheel.scale.setScalar(0.16);
  wheel.name = `${s.id}:impeller`;
  kit.object(wheel);
  kit.effects.machinery.push(wheel);
  let speed = 0;
  kit.animate({
    update(dt, _t, level) {
      speed = damp(speed, 6 * smoothstep(0.6, 2.4, level), 1.2, dt);
      wheel.rotation.z += speed * dt;
    },
  });
}

/** Sluice house controlling the reservoir overflow: gate frame, wheel and lantern. */
function sluiceHouse(kit: IslandKit, s: StructureSpec): void {
  const f = structureFrame(kit, s);
  const { width: w, depth: d, height: h } = s;
  plinth(f, w + 0.04, d + 0.04, 0.05, footprintDip(kit, s));
  f.part('stone', 'boxBase', 0, 0.05, 0, w, h - 0.05, d);
  windowAt(f, 'z+', w * 0.2, h * 0.45, d / 2, 0.06, 0.07, { glass: 'window', frame: 'timber' });
  door(f, -w * 0.18, 0.05, d / 2, 0.07, 0.13, 'timber', 'stone');
  gableRoof(f, w, d, h, 0.7, 'roofShingle', 'timber', 0.05, 3);
  // Gate wheel on the side.
  f.part('steelDark', 'cyl6', -w / 2 - 0.03, 0.05, 0, 0.03, 0.14, 0.03);
  f.part('steel', 'torus', -w / 2 - 0.03, 0.2, 0, 0.12, 0.12, 0.12, 0, Math.PI / 2);
}

/** Stepped filtration beds: concrete cells with gravel and clean water. */
function filterBeds(kit: IslandKit, s: StructureSpec): void {
  const f = structureFrame(kit, s);
  const { width: w, depth: d } = s;
  const dip = footprintDip(kit, s);
  f.part('concrete', 'boxBase', 0, dip - 0.06, 0, w, 0.12 - dip, d);
  const cells = 4;
  const beds = kit.instances('channel', 'boxBase', { kind: 'grow', min: 0.15 }, 0.8, 'core', 'water');
  for (let i = 0; i < cells; i += 1) {
    const x = -w / 2 + (i + 0.5) * (w / cells);
    f.part('gravel', 'boxBase', x, 0.04, 0, w / cells - 0.04, 0.03, d - 0.06);
    const p = f.toIsland(x, 0.072, 0);
    beds.add(p.x, p.y, p.z, w / cells - 0.05, 0.008, d - 0.08, s.rotation);
    f.part('curb', 'boxBase', x + w / cells / 2, 0.04, 0, 0.018, 0.05, d);
  }
  f.part('steel', 'boxBase', 0, 0.09, -d / 2 + 0.02, w, 0.012, 0.04);
  for (let i = 0; i <= 6; i += 1) f.part('steel', 'boxBase', -w / 2 + (i / 6) * w, 0.09, -d / 2 + 0.005, 0.008, 0.07, 0.008);
  f.part('indicator', 'boxBase', w / 2 - 0.04, 0.09, d / 2 - 0.02, 0.04, 0.03, 0.02);
}

/** Round clarifier with a slowly sweeping scraper bridge. */
function clarifier(kit: IslandKit, s: StructureSpec): void {
  const r = s.width / 2;
  const g = kit.ground(s.x, s.z);
  kit.part('concrete', 'cyl20', s.x, g - 0.06, s.z, r * 2, 0.16, r * 2);
  kit.part('curb', 'torus', s.x, g + 0.1, s.z, r * 2, r * 2, 0.25, 0, Math.PI / 2);
  const water = kit.instances('channel', 'cyl20', { kind: 'grow', min: 0.15 }, 0.8, 'core', 'water');
  water.add(s.x, g + 0.075, s.z, r * 1.86, 0.01, r * 1.86);
  kit.part('steel', 'cyl8', s.x, g + 0.05, s.z, 0.05, 0.1, 0.05);
  const bridge = new THREE.Group();
  bridge.position.set(s.x, g + 0.13, s.z);
  const beam = new THREE.Mesh(kit.geometries.get('box'), kit.materials.get('steel'));
  beam.scale.set(0.035, 0.02, r * 2);
  beam.position.z = r * 0.0;
  const rail = new THREE.Mesh(kit.geometries.get('box'), kit.materials.get('safety'));
  rail.scale.set(0.006, 0.04, r * 2);
  rail.position.set(0.02, 0.03, 0);
  bridge.add(beam, rail);
  bridge.name = `${s.id}:scraper`;
  kit.object(bridge);
  kit.effects.machinery.push(bridge);
  kit.animate({
    update(dt, _t, level) {
      bridge.rotation.y += dt * 0.25 * smoothstep(0.6, 2.4, level);
    },
  });
}

function waterTank(kit: IslandKit, s: StructureSpec): void {
  const f = structureFrame(kit, s);
  const r = s.width / 2;
  plinth(f, r * 2.1, r * 2.1, 0.04, footprintDip(kit, s), 'concrete');
  f.part('white', 'cyl20', 0, 0.04, 0, r * 2, s.height - 0.1, r * 2);
  for (let i = 1; i <= 3; i += 1) f.part('channel', 'cyl20', 0, 0.04 + (s.height - 0.1) * (i / 4), 0, r * 2.02, 0.014, r * 2.02);
  f.part('white', 'domeSmooth', 0, s.height - 0.06, 0, r * 2, 0.1, r * 2);
  f.part('steelDark', 'boxBase', 0, 0.04, r + 0.008, 0.035, s.height - 0.08, 0.006);
}

function transformer(kit: IslandKit, s: StructureSpec): void {
  const f = structureFrame(kit, s);
  f.part('concrete', 'boxBase', 0, footprintDip(kit, s) - 0.03, 0, s.width, 0.06 - footprintDip(kit, s), s.depth);
  f.part('steelDark', 'boxBase', 0, 0.03, 0, s.width * 0.7, s.height * 0.6, s.depth * 0.6);
  for (let k = 0; k < 5; k += 1) f.part('steel', 'boxBase', -s.width * 0.3 + k * s.width * 0.15, 0.04, s.depth * 0.31, 0.008, s.height * 0.5, 0.025);
  for (const ix of [-0.05, 0.05]) {
    f.part('white', 'cyl8', ix, 0.03 + s.height * 0.6, 0, 0.024, 0.08, 0.024);
    f.part('energy', 'ico0', ix, 0.03 + s.height * 0.6 + 0.09, 0, 0.022, 0.022, 0.022);
  }
  f.part('indicator', 'boxBase', 0, 0.1, s.depth * 0.31, 0.03, 0.02, 0.008);
}

export const waterIsland: ArchetypeBuilder = {
  build(kit, env) {
    const bp = kit.blueprint;
    for (const spec of bp.roads) {
      if (spec.id === 'plateau-stairs') {
        const [a, b] = spec.points;
        if (a && b) stairs(kit, a, b, spec.width, 'stone');
        continue;
      }
      road(kit, spec);
    }
    for (const s of bp.structures) {
      switch (s.kind) {
        case 'pump-house':
          pumpHouse(kit, s);
          break;
        case 'sluice-house':
          sluiceHouse(kit, s);
          break;
        case 'timber-house':
          timberHouse(kit, s);
          break;
        case 'filter-beds':
          filterBeds(kit, s);
          break;
        case 'clarifier':
          clarifier(kit, s);
          break;
        case 'water-tank':
          waterTank(kit, s);
          break;
        case 'transformer':
          transformer(kit, s);
          break;
      }
    }
    buildWaterSystem(kit, env, { banks: 'rock', pipeMaterial: 'steel' });
    for (const light of bp.lights) {
      if (light.kind === 'lantern') streetlight(kit, light, 'lantern');
      if (light.kind === 'floodlight') streetlight(kit, light, 'modern');
    }
    // Mossy rocks around the cascades, reeds and lush planting.
    for (const [x, z, s] of [
      [-1.35, -0.25, 0.16],
      [-0.25, 0.3, 0.13],
      [-1.5, 0.35, 0.14],
      [-0.4, -1.45, 0.15],
    ] as const) {
      if (kit.isFree(x, z, 0.08)) boulders(kit, x, z, s, 3, true);
    }
    bushes(kit, kit.scatter({ count: 22, minSpacing: 0.13, margin: 0.92, clearance: 0.03 }), 'fern', 0.1);
    const trees = new TreeBatch(kit);
    forest(kit, trees, { count: 16, minSpacing: 0.3, margin: 0.9, pick: () => kit.rng.pick(['round', 'birch', 'oak', 'pine'] as const), scale: [0.6, 0.85] });
    dressIsland(kit, { tufts: 70, flowers: 40, debris: 18, boulders: 34 });
  },
};
