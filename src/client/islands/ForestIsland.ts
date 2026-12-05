import type { StructureSpec } from '../../shared/island-design/blueprint-types';
import { FOREST_POND, MEADOW, SPRING } from '../../shared/island-design/blueprints/verdantia';
import type { ArchetypeBuilder, IslandKit } from './IslandKit';
import { chimney, door, footprintDip, gableRoof, structureFrame, windowAt } from './props-architecture';
import { road, streetlight } from './props-infrastructure';
import { TreeBatch, boulders, bushes, dressIsland, forest, type TreeSpecies } from './props-nature';
import { buildWaterSystem } from './WaterSystemBuilder';

/** Log cabin: stacked round logs with crossed corners, stone chimney, shingle roof, porch. */
function logCabin(kit: IslandKit, s: StructureSpec): void {
  const f = structureFrame(kit, s);
  const { width: w, depth: d, height: h } = s;
  const dip = footprintDip(kit, s);
  f.part('stone', 'boxBase', 0, dip - 0.05, 0, w + 0.04, 0.08 - dip, d + 0.04);
  const logs = Math.round((h - 0.03) / 0.032);
  for (let i = 0; i < logs; i += 1) {
    const y = 0.03 + i * 0.032 + 0.016;
    const shift = i % 2 ? 0.012 : 0;
    f.part('trunk', 'cyl8', 0, y, d / 2 - 0.01, 0.034, w + 0.06 + shift, 0.034, 0, 0, Math.PI / 2);
    f.part('trunk', 'cyl8', 0, y, -d / 2 + 0.01, 0.034, w + 0.06 + shift, 0.034, 0, 0, Math.PI / 2);
    f.part('trunk', 'cyl8', w / 2 - 0.01, y, 0, 0.034, d + 0.06 - shift, 0.034, 0, Math.PI / 2, 0);
    f.part('trunk', 'cyl8', -w / 2 + 0.01, y, 0, 0.034, d + 0.06 - shift, 0.034, 0, Math.PI / 2, 0);
  }
  f.part('wood', 'boxBase', 0, 0.03, 0, w - 0.03, h - 0.03, d - 0.03);
  const style = { glass: 'window' as const, frame: 'timber' as const, shutters: 'roofGreen' as const };
  windowAt(f, 'z+', w * 0.26, h * 0.4, d / 2 + 0.008, 0.07, 0.07, style);
  windowAt(f, 'x+', 0, h * 0.4, w / 2 + 0.008, 0.07, 0.07, style);
  windowAt(f, 'x-', 0, h * 0.4, w / 2 + 0.008, 0.07, 0.07, style);
  door(f, -w * 0.18, 0.03, d / 2 + 0.008, 0.07, 0.15, 'timber', 'trunk');
  gableRoof(f, w, d + 0.1, h, 0.7, 'roofShingle', 'timber', 0.06, 3);
  chimney(f, -w / 2 - 0.02, 0, -d * 0.15, h + w * 0.55, 'stone');
  // Porch with firewood stack.
  f.part('wood', 'boxBase', 0, 0.02, d / 2 + 0.1, w, 0.02, 0.16);
  for (let i = 0; i < 4; i += 1) f.part('trunk', 'cyl6', w * 0.32, 0.045 + (i % 2) * 0.03, d / 2 + 0.06 + Math.floor(i / 2) * 0.03, 0.028, 0.12, 0.028, 0, 0, Math.PI / 2);
}

/** Lean-to shelter with a slanted roof and a bench. */
function leanTo(kit: IslandKit, s: StructureSpec): void {
  const f = structureFrame(kit, s);
  const { width: w, depth: d, height: h } = s;
  for (const x of [-w / 2, w / 2]) {
    f.part('trunk', 'cyl6', x, -0.02, d / 2, 0.03, h + 0.02, 0.03);
    f.part('trunk', 'cyl6', x, -0.02, -d / 2, 0.03, h * 0.55 + 0.02, 0.03);
  }
  f.part('roofShingle', 'box', 0, h * 0.78, 0, w + 0.08, 0.02, d + 0.12, 0, -Math.atan2(h * 0.45, d));
  f.part('wood', 'boxBase', 0, -0.02, -d / 2 + 0.01, w, h * 0.5, 0.02);
  f.part('wood', 'boxBase', 0, 0.06, -d * 0.2, w * 0.8, 0.015, 0.06);
  // Campfire ring in front.
  const fire = f.toIsland(0, 0, d / 2 + 0.16);
  for (let i = 0; i < 7; i += 1) {
    const a = (i / 7) * Math.PI * 2;
    kit.part('stone', 'boulder', fire.x + Math.cos(a) * 0.06, kit.ground(fire.x, fire.z) + 0.01, fire.z + Math.sin(a) * 0.06, 0.03, 0.025, 0.03, a);
  }
  kit.part('trunk', 'cone5', fire.x, kit.ground(fire.x, fire.z), fire.z, 0.06, 0.06, 0.06);
  kit.part('lamp', 'ico0', fire.x, kit.ground(fire.x, fire.z) + 0.025, fire.z, 0.03, 0.03, 0.03);
}

function fallenLog(kit: IslandKit, x: number, z: number, rotY: number, length: number): void {
  const g = kit.ground(x, z);
  kit.part('trunk', 'cyl8', x, g + 0.045, z, 0.09, length, 0.09, rotY, 0, Math.PI / 2);
  kit.part('moss', 'blob', x, g + 0.09, z, 0.11, 0.04, length * 0.45, rotY + Math.PI / 2);
  kit.part('wood', 'cyl8', x + Math.cos(rotY) * length * 0.5, g + 0.045, z - Math.sin(rotY) * length * 0.5, 0.075, 0.008, 0.075, rotY, 0, Math.PI / 2);
  const shrooms = kit.instances('mushroom', 'domeSmooth', { kind: 'appear', from: 1.6, to: 2.6 }, 0.8, 'fine', 'vegetation');
  for (let i = 0; i < 3; i += 1) shrooms.add(x + kit.rng.jitter(0.12), g + 0.02, z + kit.rng.jitter(0.12), 0.03, 0.02, 0.03);
  kit.reserve(x, z, length * 0.5);
  kit.occlude(x, z, length * 0.5, 0.35);
}

export const forestIsland: ArchetypeBuilder = {
  build(kit, env) {
    const bp = kit.blueprint;
    for (const spec of bp.roads) road(kit, spec);
    for (const s of bp.structures) {
      if (s.kind === 'log-cabin') logCabin(kit, s);
      else if (s.kind === 'lean-to') leanTo(kit, s);
    }
    buildWaterSystem(kit, env, { banks: 'rock', pipeMaterial: 'steelDark' });
    for (const light of bp.lights) if (light.kind === 'lantern') streetlight(kit, light, 'lantern');

    // Mossy boulders along the stream and on the spring ridge.
    for (const [x, z, s] of [
      [1.22, -0.98, 0.16],
      [0.72, -0.72, 0.13],
      [0.6, -0.3, 0.12],
      [0.12, -0.42, 0.11],
      [-0.6, 0.18, 0.12],
      [1.3, -0.55, 0.14],
    ] as const) {
      if (kit.isFree(x, z, 0.06)) boulders(kit, x, z, s, 3, true);
    }
    fallenLog(kit, -0.62, 0.62, 0.6, 0.42);
    fallenLog(kit, 0.85, 1.25, -0.4, 0.36);
    fallenLog(kit, -1.4, -0.25, 1.3, 0.3);

    // Dense old forest at the rim, opening into the meadow and pond clearing.
    const trees = new TreeBatch(kit);
    const clearing = (x: number, z: number): number => {
      const meadow = Math.hypot(x - MEADOW.x, z - MEADOW.z) / MEADOW.radius;
      const pond = Math.hypot(x - FOREST_POND.x, z - FOREST_POND.z) / (FOREST_POND.radius + 0.25);
      const spring = Math.hypot(x - SPRING.x, z - SPRING.z) / (SPRING.radius + 0.2);
      return Math.min(meadow, pond, spring);
    };
    const pick = (x: number, z: number): TreeSpecies => {
      const rim = Math.hypot(x, z) / 2.3;
      if (rim > 0.72) return kit.rng.pick(['pine', 'spruce', 'spruce', 'oak'] as const);
      return kit.rng.pick(['oak', 'oak', 'round', 'birch', 'pine', 'blossom'] as const);
    };
    forest(kit, trees, {
      count: 56,
      minSpacing: 0.22,
      margin: 0.93,
      density: (x, z) => {
        const c = clearing(x, z);
        return c < 1 ? 0.03 : Math.min(1, 0.35 + Math.hypot(x, z) / 2.6);
      },
      pick,
      scale: [0.62, 1.0],
    });
    bushes(kit, kit.scatter({ count: 34, minSpacing: 0.12, margin: 0.93, clearance: 0.02 }), 'fern', 0.11);
    bushes(kit, kit.scatter({ count: 16, minSpacing: 0.14, margin: 0.9, clearance: 0.03 }), 'leafRound', 0.1);
    dressIsland(kit, { tufts: 90, flowers: 64, debris: 18, boulders: 36, flowerMaterials: ['flower', 'flowerViolet', 'flowerAlt', 'white'] });
  },
};
