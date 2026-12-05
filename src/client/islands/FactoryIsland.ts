import * as THREE from 'three';
import type { StructureSpec } from '../../shared/island-design/blueprint-types';
import { damp, smoothstep } from '../utils/math';
import type { MaterialKey } from '../utils/MaterialPool';
import type { ArchetypeBuilder, IslandKit } from './IslandKit';
import { pipeRun } from './props';
import { door, footprintDip, plinth, structureFrame, windowAt } from './props-architecture';
import { road, safetyFence, streetlight } from './props-infrastructure';
import { TreeBatch, bushes, dressIsland, forest } from './props-nature';
import { buildWaterSystem } from './WaterSystemBuilder';

/** Main works hall: concrete plinth, ribbon glazing, sawtooth north-light roof, roller doors, rooftop fans. */
function factoryHall(kit: IslandKit, s: StructureSpec, fans: THREE.Object3D[]): void {
  const f = structureFrame(kit, s);
  const { width: w, depth: d, height: h } = s;
  plinth(f, w + 0.06, d + 0.06, 0.05, footprintDip(kit, s), 'concrete');
  f.part('concrete', 'boxBase', 0, 0.05, 0, w, h * 0.3, d);
  f.part('steel', 'boxBase', 0, 0.05 + h * 0.3, 0, w, h * 0.62, d);
  // Vertical cladding ribs.
  for (let i = 0; i <= 18; i += 1) {
    const x = -w / 2 + (i / 18) * w;
    f.part('steelDark', 'boxBase', x, 0.05 + h * 0.3, d / 2 + 0.003, 0.008, h * 0.62, 0.006);
    f.part('steelDark', 'boxBase', x, 0.05 + h * 0.3, -d / 2 - 0.003, 0.008, h * 0.62, 0.006);
  }
  f.part('screen', 'boxBase', 0, 0.05 + h * 0.62, d / 2 + 0.006, w * 0.9, h * 0.12, 0.008);
  f.part('screen', 'boxBase', 0, 0.05 + h * 0.62, -d / 2 - 0.006, w * 0.9, h * 0.12, 0.008);
  f.part('orangePaint', 'boxBase', 0, 0.05 + h * 0.86, d / 2 + 0.008, w, 0.03, 0.008);
  // Sawtooth roof.
  const teeth = 5;
  for (let i = 0; i < teeth; i += 1) {
    const lx = -w / 2 + (i + 0.5) * (w / teeth);
    f.part('slate', 'prism', lx, 0.05 + h * 0.92, 0, w / teeth, 0.16, d, 0, 0, 0);
    f.part('glass', 'box', lx + w / teeth / 4, 0.05 + h * 0.92 + 0.08, 0, 0.01, 0.15, d - 0.02, 0, 0, -0.56);
  }
  // Roller doors with safety striping and a canopy.
  for (const x of [-w * 0.25, w * 0.15]) {
    f.part('steelDark', 'boxBase', x, 0.05, d / 2 + 0.008, 0.2, 0.22, 0.01);
    for (let k = 0; k < 7; k += 1) f.part('steel', 'boxBase', x, 0.07 + k * 0.028, d / 2 + 0.014, 0.19, 0.005, 0.004);
    f.part('safety', 'boxBase', x, 0.27, d / 2 + 0.012, 0.22, 0.018, 0.01);
  }
  door(f, w * 0.38, 0.05, d / 2, 0.07, 0.13, 'steelDark', 'steel');
  f.part('steelDark', 'box', 0, 0.05 + h * 0.62 - 0.02, d / 2 + 0.06, w * 0.86, 0.012, 0.12);
  // Rooftop fans.
  for (const lx of [-w * 0.3, w * 0.3]) {
    const p = f.toIsland(lx, 0.05 + h * 0.92 + 0.02, -d * 0.3);
    kit.part('steel', 'cyl12', p.x, p.y, p.z, 0.16, 0.06, 0.16);
    const fan = new THREE.Mesh(kit.geometries.get('box'), kit.materials.get('steelDark'));
    fan.position.set(p.x, p.y + 0.065, p.z);
    fan.scale.set(0.13, 0.01, 0.03);
    fan.name = `${s.id}:fan`;
    kit.object(fan);
    fans.push(fan);
  }
  // Pipe rack along the west wall.
  pipeRun(kit, 'orangePaint', [f.toIsland(-w / 2 - 0.05, 0.3, d / 2), f.toIsland(-w / 2 - 0.05, 0.3, -d / 2)], 0.025);
}

/** Banded silver process tower with a dome cap, catwalk rings and side piping. */
function processTower(kit: IslandKit, s: StructureSpec): void {
  const f = structureFrame(kit, s);
  const r = s.width / 2;
  const h = s.height;
  plinth(f, r * 2.3, r * 2.3, 0.05, footprintDip(kit, s), 'concrete');
  f.part('steel', 'cyl20', 0, 0.05, 0, r * 1.8, h - r * 0.6, r * 1.8);
  const bands = Math.round(h / 0.14);
  for (let i = 1; i < bands; i += 1) f.part('steelDark', 'cyl20', 0, 0.05 + (h - r * 0.6) * (i / bands), 0, r * 1.84, 0.012, r * 1.84);
  f.part('steel', 'domeSmooth', 0, 0.05 + h - r * 0.6, 0, r * 1.8, r * 0.5, r * 1.8);
  f.part('steelDark', 'cyl8', 0, 0.05 + h - r * 0.12, 0, 0.05, 0.08, 0.05);
  for (const y of [h * 0.4, h * 0.75]) {
    f.part('steelDark', 'cyl20', 0, y, 0, r * 2.3, 0.014, r * 2.3);
    f.part('safety', 'torus', 0, y + 0.06, 0, r * 2.9, r * 2.9, 0.25, 0, Math.PI / 2);
  }
  f.part('orangePaint', 'cyl20', 0, 0.05 + h * 0.15, 0, r * 1.86, 0.04, r * 1.86);
  f.part('indicator', 'boxBase', r * 0.91, h * 0.3, 0, 0.012, 0.03, 0.04);
  // Riser pipe and ladder.
  f.part('orangePaint', 'cyl8', r + 0.05, 0.05, 0, 0.04, h * 0.85, 0.04);
  f.part('steelDark', 'boxBase', -r - 0.02, 0.05, 0, 0.004, h * 0.85, 0.04);
}

/** Slim smokestack: concrete base, tapered shaft with red-white aviation bands and a beacon. */
function smokestack(kit: IslandKit, s: StructureSpec): void {
  const f = structureFrame(kit, s);
  const r = s.width / 2;
  plinth(f, r * 3, r * 3, 0.1, footprintDip(kit, s), 'concrete');
  f.part('concrete', 'taperSmooth', 0, 0.1, 0, r * 2, s.height - 0.1, r * 2);
  for (const t of [0.82, 0.9]) f.part('barnRed', 'cyl20', 0, 0.1 + (s.height - 0.1) * t, 0, r * 1.45, 0.05, r * 1.45);
  f.part('steelDark', 'cyl12', 0, s.height - 0.02, 0, r * 1.4, 0.04, r * 1.4);
  f.part('beacon', 'ico0', 0, s.height + 0.03, 0, 0.03, 0.03, 0.03);
}

function warehouse(kit: IslandKit, s: StructureSpec): void {
  const f = structureFrame(kit, s);
  const { width: w, depth: d, height: h } = s;
  plinth(f, w + 0.05, d + 0.05, 0.04, footprintDip(kit, s), 'concrete');
  f.part('wallAlt', 'boxBase', 0, 0.04, 0, w, h * 0.55, d);
  f.part('roofAlt', 'halfCyl', 0, 0.04 + h * 0.55, 0, w, h * 0.9, d, Math.PI / 2);
  for (let i = 0; i < 3; i += 1) {
    const x = -w * 0.3 + i * w * 0.3;
    f.part('steelDark', 'boxBase', x, 0.04, d / 2 + 0.006, 0.14, h * 0.45, 0.01);
    f.part('safety', 'boxBase', x, 0.04 + h * 0.46, d / 2 + 0.008, 0.16, 0.012, 0.01);
    f.part('lamp', 'boxBase', x, 0.04 + h * 0.5, d / 2 + 0.012, 0.03, 0.012, 0.012);
  }
  windowAt(f, 'x+', 0, h * 0.25, w / 2, 0.08, 0.05, { glass: 'window', frame: 'steelDark', sill: false });
}

function sphereTank(kit: IslandKit, s: StructureSpec): void {
  const r = s.width / 2;
  const g = kit.ground(s.x, s.z);
  kit.part('concrete', 'cyl20', s.x, g - 0.06, s.z, r * 2.2, 0.1, r * 2.2);
  for (let i = 0; i < 6; i += 1) {
    const a = (i / 6) * Math.PI * 2;
    kit.part('steelDark', 'cyl8', s.x + Math.cos(a) * r * 0.78, g, s.z + Math.sin(a) * r * 0.78, 0.03, s.height * 0.5, 0.03);
  }
  kit.part('orangePaint', 'sphere', s.x, g + s.height - r * 0.95, s.z, r * 1.9, r * 1.9, r * 1.9);
  kit.part('steelDark', 'torus', s.x, g + s.height - r * 0.95, s.z, r * 2.0, r * 2.0, 0.08, 0, Math.PI / 2);
  kit.part('steel', 'cyl8', s.x, g + s.height - 0.02, s.z, 0.06, 0.05, 0.06);
}

function cylinderTank(kit: IslandKit, x: number, z: number, r: number, h: number, material: MaterialKey): void {
  const g = kit.ground(x, z);
  kit.part('concrete', 'cyl20', x, g - 0.05, z, r * 2.2, 0.09, r * 2.2);
  kit.part(material, 'cyl20', x, g + 0.04, z, r * 2, h - 0.08, r * 2);
  kit.part('steel', 'domeSmooth', x, g + h - 0.04, z, r * 2, r * 0.45, r * 2);
  for (let i = 1; i <= 3; i += 1) kit.part('steelDark', 'cyl20', x, g + 0.04 + (h - 0.08) * (i / 4), z, r * 2.03, 0.01, r * 2.03);
}

function loadingDock(kit: IslandKit, s: StructureSpec): THREE.Vector3 {
  const f = structureFrame(kit, s);
  const { width: w, depth: d } = s;
  plinth(f, w, d, 0.1, footprintDip(kit, s), 'concrete');
  f.part('safety', 'boxBase', 0, 0.1, d / 2 - 0.006, w, 0.012, 0.012);
  for (const x of [-w * 0.3, w * 0.3]) f.part('slate', 'boxBase', x, 0.03, d / 2 + 0.01, 0.06, 0.05, 0.02);
  const crates = kit.instances('wood', 'boxBase', { kind: 'appear', from: 1, to: 2.4 }, 0.8, 'detail', 'decor');
  for (const [lx, ly, lz] of [
    [-0.16, 0.1, -0.12],
    [-0.04, 0.1, -0.14],
    [-0.1, 0.19, -0.13],
    [0.14, 0.1, -0.1],
  ] as const) {
    const p = f.toIsland(lx, ly, lz);
    crates.add(p.x, p.y, p.z, 0.085, 0.085, 0.085, s.rotation + kit.rng.jitter(0.25));
  }
  return f.toIsland(0, 0.1, 0.08);
}

function containerStack(kit: IslandKit, s: StructureSpec): void {
  const f = structureFrame(kit, s);
  const colours: MaterialKey[] = ['orangePaint', 'accent', 'barnRed', 'roofGreen'];
  const len = s.width / 2 - 0.01;
  [[-len / 2 - 0.005, 0, 0], [len / 2 + 0.005, 0, 1], [-len / 2 - 0.005, 1, 2]].forEach(([x = 0, level = 0, c = 0]) => {
    const material = colours[c] ?? 'orangePaint';
    f.part(material, 'boxBase', x, -0.01 + level * 0.11, 0, len, 0.11, s.depth * 0.9);
    for (let k = 0; k <= 6; k += 1) f.part(material, 'boxBase', x - len / 2 + (k / 6) * len, -0.01 + level * 0.11, s.depth * 0.45 + 0.003, 0.006, 0.11, 0.004);
  });
}

function office(kit: IslandKit, s: StructureSpec): void {
  const f = structureFrame(kit, s);
  const { width: w, depth: d, height: h } = s;
  plinth(f, w + 0.03, d + 0.03, 0.04, footprintDip(kit, s), 'concrete');
  f.part('plaster', 'boxBase', 0, 0.04, 0, w, h - 0.06, d);
  for (const y of [0.08, 0.04 + (h - 0.06) * 0.55]) {
    f.part('window', 'boxBase', 0, y, d / 2 + 0.004, w * 0.86, 0.07, 0.008);
    f.part('window', 'boxBase', w / 2 + 0.004, y, 0, 0.008, 0.07, d * 0.8);
  }
  f.part('steelDark', 'boxBase', 0, h - 0.02, 0, w + 0.03, 0.03, d + 0.03);
  door(f, w * 0.3, 0.04, d / 2, 0.06, 0.11, 'glass', 'steelDark');
  f.part('accent', 'boxBase', -w * 0.2, h + 0.01, 0, 0.18, 0.06, 0.012);
}

function conveyor(kit: IslandKit, from: THREE.Vector3, to: THREE.Vector3): void {
  const dir = new THREE.Vector3().subVectors(to, from);
  const length = dir.length();
  const yaw = Math.atan2(dir.x, dir.z);
  const mid = from.clone().lerp(to, 0.5);
  const beltY = Math.max(from.y, to.y) + 0.06;
  kit.part('steelDark', 'box', mid.x, beltY - 0.015, mid.z, 0.14, 0.03, length, yaw);
  kit.part('slate', 'box', mid.x, beltY + 0.002, mid.z, 0.11, 0.006, length, yaw);
  const legs = Math.max(2, Math.round(length / 0.25));
  for (let i = 0; i <= legs; i += 1) {
    const p = from.clone().lerp(to, i / legs);
    const g = kit.ground(p.x, p.z);
    kit.part('steelDark', 'boxBase', p.x, g, p.z, 0.025, beltY - g - 0.03, 0.025, yaw);
  }
  const count = Math.max(3, Math.round(length / 0.2));
  const boxes = new THREE.InstancedMesh(kit.geometries.get('boxBase'), kit.materials.get('wood'), count);
  boxes.castShadow = true;
  boxes.frustumCulled = false;
  boxes.name = 'conveyor-crates';
  kit.object(boxes);
  kit.effects.machinery.push(boxes);
  const matrix = new THREE.Matrix4();
  const quat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
  const scale = new THREE.Vector3(0.065, 0.055, 0.065);
  const pos = new THREE.Vector3();
  let travel = 0;
  let speed = 0;
  kit.animate({
    update(dt, _t, level) {
      speed = damp(speed, 0.35 * smoothstep(1, 2.4, level), 1.5, dt);
      travel = (travel + (speed * dt) / length) % 1;
      for (let i = 0; i < count; i += 1) {
        const t = (travel + i / count) % 1;
        pos.lerpVectors(from, to, t).setY(beltY + 0.006);
        boxes.setMatrixAt(i, matrix.compose(pos, quat, scale));
      }
      boxes.instanceMatrix.needsUpdate = true;
    },
  });
}

function crane(kit: IslandKit, x: number, z: number): THREE.Group {
  const g = kit.ground(x, z);
  kit.part('concrete', 'cyl8', x, g - 0.03, z, 0.14, 0.1, 0.14);
  kit.part('orangePaint', 'cyl8', x, g + 0.07, z, 0.05, 0.44, 0.05);
  const arm = new THREE.Group();
  arm.position.set(x, g + 0.5, z);
  const boom = new THREE.Mesh(kit.geometries.get('boxBase'), kit.materials.get('safety'));
  boom.scale.set(0.045, 0.04, 0.5);
  boom.position.set(0, 0, -0.16);
  const counter = new THREE.Mesh(kit.geometries.get('boxBase'), kit.materials.get('concrete'));
  counter.scale.set(0.08, 0.06, 0.08);
  counter.position.set(0, -0.01, 0.12);
  const hook = new THREE.Mesh(kit.geometries.get('boxBase'), kit.materials.get('steelDark'));
  hook.scale.set(0.012, 0.18, 0.012);
  hook.position.set(0, -0.18, -0.36);
  boom.castShadow = true;
  arm.add(boom, counter, hook);
  arm.name = 'dock-crane';
  kit.object(arm);
  kit.reserve(x, z, 0.1);
  return arm;
}

export const factoryIsland: ArchetypeBuilder = {
  build(kit, env) {
    const bp = kit.blueprint;
    for (const spec of bp.roads) road(kit, spec);
    const fans: THREE.Object3D[] = [];
    let dockTop: THREE.Vector3 | null = null;
    for (const s of bp.structures) {
      switch (s.kind) {
        case 'factory-hall':
          factoryHall(kit, s, fans);
          break;
        case 'process-tower':
          processTower(kit, s);
          break;
        case 'chimney':
          smokestack(kit, s);
          break;
        case 'warehouse':
          warehouse(kit, s);
          break;
        case 'sphere-tank':
          sphereTank(kit, s);
          break;
        case 'tank-pair':
          cylinderTank(kit, s.x - s.width * 0.25, s.z, s.depth * 0.48, s.height, 'white');
          cylinderTank(kit, s.x + s.width * 0.25, s.z, s.depth * 0.42, s.height * 0.85, 'orangePaint');
          break;
        case 'process-tank':
          cylinderTank(kit, s.x, s.z, s.width / 2, s.height, 'steel');
          break;
        case 'loading-dock':
          dockTop = loadingDock(kit, s);
          break;
        case 'container-stack':
          containerStack(kit, s);
          break;
        case 'office':
          office(kit, s);
          break;
      }
    }
    buildWaterSystem(kit, env, { banks: 'stone', pipeMaterial: 'steel' });
    for (const light of bp.lights) {
      if (light.kind === 'streetlight' || light.kind === 'floodlight') streetlight(kit, light, 'modern');
    }
    // Overhead pipe rack linking the towers to the hall, and the tank farm to the dock.
    const towerA = bp.structures.find((x) => x.id === 'tower-a');
    const towerB = bp.structures.find((x) => x.id === 'tower-b');
    const hall = bp.structures.find((x) => x.id === 'main-hall');
    if (towerA && towerB && hall) {
      const y = 0.55;
      const route = [new THREE.Vector3(towerB.x - 0.2, y, towerB.z), new THREE.Vector3(towerA.x, y, towerA.z + 0.3), new THREE.Vector3(hall.x + hall.width / 2 + 0.05, y, hall.z + 0.1)];
      pipeRun(kit, 'orangePaint', route, 0.028, true);
      pipeRun(kit, 'steel', route.map((p) => p.clone().add(new THREE.Vector3(0, 0.07, 0))), 0.02, false);
    }
    const sphere = bp.structures.find((x) => x.id === 'sphere-tank');
    const dock = bp.structures.find((x) => x.id === 'loading-dock');
    if (sphere && dock) pipeRun(kit, 'steel', [new THREE.Vector3(sphere.x + 0.1, 0.3, sphere.z - 0.28), new THREE.Vector3(sphere.x + 0.1, 0.3, dock.z + 0.32), new THREE.Vector3(dock.x, 0.3, dock.z + 0.32)], 0.025, true);
    // Conveyor from the warehouse lane to the dock, and a slewing crane.
    if (dockTop) conveyor(kit, new THREE.Vector3(0.62, kit.ground(0.62, 0.36), 0.36), dockTop);
    const arm = crane(kit, 1.58, 0.72);
    kit.effects.machinery.push(arm, ...fans);
    let fanSpeed = 0;
    let craneT = 0;
    kit.animate({
      update(dt, _t, level) {
        const activity = smoothstep(0.8, 2.4, level);
        fanSpeed = damp(fanSpeed, 9 * activity, 1.4, dt);
        for (const fan of fans) fan.rotation.y += fanSpeed * dt;
        craneT += dt * activity * 0.6;
        arm.rotation.y = -0.6 + Math.sin(craneT) * 0.9;
      },
    });
    // Security fencing on the tank farm edge.
    safetyFence(kit, [
      { x: 0.52, z: 1.62 },
      { x: 1.2, z: 1.66 },
      { x: 1.74, z: 1.5 },
    ]);
    const trees = new TreeBatch(kit);
    forest(kit, trees, { count: 14, minSpacing: 0.26, margin: 0.92, pick: () => (kit.rng.chance(0.75) ? 'spruce' : 'pine'), scale: [0.6, 0.85] });
    bushes(kit, kit.scatter({ count: 12, minSpacing: 0.14, margin: 0.93, clearance: 0.03 }), 'hedge', 0.09);
    dressIsland(kit, { tufts: 36, flowers: 14, debris: 26, boulders: 38, rockMaterial: 'rock' });
  },
};
