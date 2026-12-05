import { ISLAND_RADIUS } from '../../shared/world-layout';
import type { MaterialKey } from '../utils/MaterialPool';
import type { IslandKit } from './IslandKit';

export type TreeSpecies = 'oak' | 'round' | 'pine' | 'spruce' | 'birch' | 'poplar' | 'blossom' | 'palm';

/**
 * Batches trees so canopies are instanced (and fill out with restoration)
 * while trunks merge into the static island mesh. Canopies use rounded blobs
 * with radial normals: soft, readable crowns like the reference art.
 */
export class TreeBatch {
  private readonly oakA;
  private readonly oakB;
  private readonly round;
  private readonly pine;
  private readonly birch;
  private readonly poplar;
  private readonly blossom;
  private readonly palm;

  constructor(private readonly kit: IslandKit) {
    const grow = { kind: 'grow', min: 0.62 } as const;
    this.oakA = kit.instances('leafRound', 'blob', grow, 1.2, 'core', 'vegetation');
    this.oakB = kit.instances('leafDeep', 'blob', grow, 1.2, 'core', 'vegetation');
    this.round = kit.instances('foliageAlt', 'blob', grow, 1.2, 'core', 'vegetation');
    this.pine = kit.instances('conifer', 'cone7', { kind: 'grow', min: 0.78 }, 1, 'core', 'vegetation');
    this.birch = kit.instances('foliageAlt', 'blob', grow, 1.2, 'core', 'vegetation');
    this.poplar = kit.instances('leafDeep', 'blob', { kind: 'grow', min: 0.7 }, 1, 'core', 'vegetation');
    this.blossom = kit.instances('blossom', 'blob', { kind: 'grow', min: 0.4 }, 1.6, 'core', 'vegetation');
    this.palm = kit.instances('leafRound', 'cone5', { kind: 'grow', min: 0.6 }, 1, 'core', 'vegetation');
  }

  add(species: TreeSpecies, x: number, z: number, scale: number): void {
    const kit = this.kit;
    const rng = kit.rng;
    const g = kit.ground(x, z);
    const rot = rng.range(0, Math.PI * 2);
    let height = 0.5 * scale;
    let radius = 0.14 * scale;
    switch (species) {
      case 'oak': {
        const trunkH = 0.3 * scale;
        kit.part('bark', 'taper8', x, g - 0.02, z, 0.075 * scale, trunkH + 0.02, 0.075 * scale, rot);
        kit.part('bark', 'taper8', x + 0.03 * scale, g + trunkH * 0.6, z, 0.03 * scale, 0.14 * scale, 0.03 * scale, rot, 0, -0.6);
        const set = rng.chance(0.5) ? this.oakA : this.oakB;
        const lobes: [number, number, number, number][] = [
          [0, 1.0, 0, 0.5],
          [0.13, 0.92, 0.06, 0.34],
          [-0.12, 0.95, -0.05, 0.36],
          [0.02, 1.22, -0.03, 0.32],
        ];
        for (const [dx, dy, dz, s] of lobes) set.add(x + dx * scale, g + trunkH * dy + 0.08 * scale, z + dz * scale, s * scale, s * 0.86 * scale, s * scale, rot);
        height = trunkH + 0.42 * scale;
        radius = 0.3 * scale;
        break;
      }
      case 'round': {
        const trunkH = 0.26 * scale;
        kit.part('bark', 'taper8', x, g - 0.02, z, 0.055 * scale, trunkH + 0.04, 0.055 * scale, rot);
        this.round.add(x, g + trunkH + 0.12 * scale, z, 0.42 * scale, 0.4 * scale, 0.42 * scale, rot);
        this.round.add(x + 0.07 * scale, g + trunkH + 0.2 * scale, z - 0.04 * scale, 0.26 * scale, 0.24 * scale, 0.26 * scale, rot);
        height = trunkH + 0.34 * scale;
        radius = 0.22 * scale;
        break;
      }
      case 'pine':
      case 'spruce': {
        const slim = species === 'spruce' ? 0.72 : 1;
        const trunkH = 0.12 * scale;
        kit.part('bark', 'cyl6', x, g - 0.02, z, 0.05 * scale, trunkH + 0.12, 0.05 * scale);
        const tiers = species === 'spruce' ? 4 : 3;
        for (let i = 0; i < tiers; i += 1) {
          const k = 1 - i / (tiers + 0.6);
          this.pine.add(x, g + trunkH + i * 0.17 * scale, z, 0.42 * k * slim * scale, 0.34 * scale, 0.42 * k * slim * scale, rot + i);
        }
        height = trunkH + tiers * 0.17 * scale + 0.2 * scale;
        radius = 0.2 * slim * scale;
        break;
      }
      case 'birch': {
        const trunkH = 0.46 * scale;
        kit.part('birch', 'cyl6', x, g - 0.02, z, 0.04 * scale, trunkH, 0.04 * scale);
        kit.part('slate', 'cyl6', x, g + trunkH * 0.3, z, 0.044 * scale, 0.018, 0.044 * scale);
        kit.part('slate', 'cyl6', x, g + trunkH * 0.55, z, 0.044 * scale, 0.014, 0.044 * scale);
        this.birch.add(x, g + trunkH * 0.82, z, 0.28 * scale, 0.4 * scale, 0.28 * scale, rot);
        this.birch.add(x + 0.05 * scale, g + trunkH * 1.02, z, 0.2 * scale, 0.26 * scale, 0.2 * scale, rot);
        height = trunkH + 0.25 * scale;
        radius = 0.15 * scale;
        break;
      }
      case 'poplar': {
        kit.part('bark', 'cyl6', x, g - 0.02, z, 0.045 * scale, 0.2 * scale, 0.045 * scale);
        this.poplar.add(x, g + 0.42 * scale, z, 0.24 * scale, 0.66 * scale, 0.24 * scale, rot);
        height = 0.78 * scale;
        radius = 0.13 * scale;
        break;
      }
      case 'blossom': {
        const trunkH = 0.24 * scale;
        kit.part('bark', 'taper8', x, g - 0.02, z, 0.065 * scale, trunkH + 0.02, 0.065 * scale, rot);
        this.blossom.add(x, g + trunkH + 0.08 * scale, z, 0.42 * scale, 0.32 * scale, 0.42 * scale, rot);
        this.blossom.add(x - 0.06 * scale, g + trunkH + 0.16 * scale, z + 0.05 * scale, 0.26 * scale, 0.22 * scale, 0.26 * scale, rot);
        height = trunkH + 0.28 * scale;
        radius = 0.22 * scale;
        break;
      }
      case 'palm': {
        const trunkH = 0.5 * scale;
        kit.part('bark', 'taper8', x, g - 0.02, z, 0.04 * scale, trunkH, 0.04 * scale, rot, 0, 0.12);
        const top = g + trunkH;
        for (let i = 0; i < 6; i += 1) {
          const a = rot + (i / 6) * Math.PI * 2;
          this.palm.add(x + Math.cos(a) * 0.1 * scale + 0.06 * scale, top - 0.02, z + Math.sin(a) * 0.1 * scale, 0.05 * scale, 0.24 * scale, 0.05 * scale, -a + Math.PI / 2, 0, 1.25);
        }
        height = trunkH + 0.05;
        radius = 0.16 * scale;
        break;
      }
    }
    kit.reserve(x, z, radius * 0.7);
    kit.recordTree(x, z, height, radius);
  }
}

/** A cluster of irregular boulders, optionally moss-capped. Merged (no extra draw calls). */
export function boulders(kit: IslandKit, x: number, z: number, size: number, count = 3, moss = false, material: MaterialKey = 'rock'): void {
  const rng = kit.rng;
  for (let i = 0; i < count; i += 1) {
    const a = rng.range(0, Math.PI * 2);
    const d = i === 0 ? 0 : rng.range(0.4, 0.9) * size;
    const bx = x + Math.cos(a) * d;
    const bz = z + Math.sin(a) * d;
    const s = size * (i === 0 ? 1 : rng.range(0.4, 0.7));
    const g = kit.ground(bx, bz);
    const rot = rng.range(0, Math.PI * 2);
    kit.part(material, 'boulder', bx, g + s * 0.18, bz, s * rng.range(1.0, 1.3), s * rng.range(0.6, 0.9), s, rot, rng.jitter(0.2), rng.jitter(0.2));
    if (moss && i === 0) kit.part('moss', 'blob', bx, g + s * 0.48, bz, s * 0.95, s * 0.28, s * 0.8, rot);
  }
  kit.reserve(x, z, size * 0.8);
  kit.occlude(x, z, size * 1.1, 0.5);
  kit.recordRock(x, z, size * 0.75, size * 0.7);
}

/** Bushes (instanced, grow with restoration). */
export function bushes(kit: IslandKit, points: readonly { x: number; z: number }[], material: MaterialKey = 'hedge', size = 0.14): void {
  const set = kit.instances(material, 'blob', { kind: 'grow', min: 0.5 }, 1.4, 'detail', 'vegetation');
  for (const p of points) {
    const s = size * kit.rng.range(0.75, 1.25);
    set.add(p.x, kit.ground(p.x, p.z) + s * 0.25, p.z, s, s * 0.78, s, kit.rng.range(0, 6));
  }
}

export type DressOptions = {
  readonly tufts: number;
  readonly flowers: number;
  readonly debris: number;
  readonly boulders: number;
  readonly rockMaterial?: MaterialKey;
  readonly flowerMaterials?: readonly MaterialKey[];
};

/**
 * Dresses an island: rim boulders that break the perimeter like the
 * reference shorelines, turf tufts and wildflowers (fine detail), and dormant
 * debris that clears as the island restores.
 */
export function dressIsland(kit: IslandKit, options: DressOptions): void {
  const rng = kit.rng;
  const rockMaterial = options.rockMaterial ?? 'rock';
  const inBay = (theta: number): boolean => {
    const cardinalDist = Math.abs(((theta + Math.PI / 4 + Math.PI * 8) % (Math.PI / 2)) - Math.PI / 4);
    return cardinalDist < 0.3;
  };
  // Rim boulders sit half over the turf lip, hiding the perfect edge.
  for (let i = 0; i < options.boulders; i += 1) {
    const theta = rng.range(0, Math.PI * 2);
    if (inBay(theta)) continue;
    const r = kit.shape.radiusAt(theta) * rng.range(0.95, 1.0);
    const x = Math.cos(theta) * r;
    const z = Math.sin(theta) * r;
    if (!kit.isFree(x, z, 0.04)) continue;
    const s = rng.range(0.1, 0.24);
    kit.part(rockMaterial, 'boulder', x, -0.06 - s * 0.1, z, s * rng.range(1, 1.4), s * rng.range(0.7, 1.1), s, rng.range(0, 6), rng.jitter(0.3), rng.jitter(0.3));
  }
  const tufts = kit.instances('tuft', 'cone5', { kind: 'grow', min: 0.55 }, 1.4, 'fine', 'vegetation');
  for (const p of kit.scatter({ count: options.tufts, minSpacing: 0.07, margin: 0.95, clearance: 0.02, maxSlope: 0.9 })) {
    const s = rng.range(0.04, 0.08);
    tufts.add(p.x, kit.ground(p.x, p.z), p.z, s, s * rng.range(1.4, 2.4), s, rng.range(0, 6));
  }
  const materials = options.flowerMaterials ?? ['flower', 'flowerAlt', 'flowerViolet'];
  const flowerSets = materials.map((m, i) => kit.instances(m, 'ico0', { kind: 'appear', from: 1.5 + i * 0.25, to: 2.5 + i * 0.2 }, 0.6, 'detail', 'vegetation'));
  for (const p of kit.scatter({ count: options.flowers, minSpacing: 0.06, margin: 0.93, clearance: 0.015, maxSlope: 0.6 })) {
    const set = flowerSets[Math.floor(rng.next() * flowerSets.length)];
    set?.add(p.x, kit.ground(p.x, p.z) + 0.03, p.z, rng.range(0.035, 0.05));
  }
  const debris = kit.instances('debris', 'dodeca', { kind: 'vanish', from: 0.4, to: 1.3 }, 0.5, 'detail', 'rock');
  for (let i = 0; i < options.debris; i += 1) {
    const theta = rng.range(0, Math.PI * 2);
    const r = Math.sqrt(rng.next()) * ISLAND_RADIUS * 0.85;
    const x = Math.cos(theta) * r;
    const z = Math.sin(theta) * r;
    if (!kit.shape.isInside(x, z, 0.85) || !kit.isFree(x, z, 0.02)) continue;
    const s = rng.range(0.04, 0.1);
    debris.add(x, kit.ground(x, z) + s * 0.15, z, s, s * 0.6, s * 1.3, rng.range(0, 6));
  }
}

/** Scatters a species mix with a density function; returns nothing (records trees on the kit). */
export function forest(
  kit: IslandKit,
  trees: TreeBatch,
  options: { count: number; minSpacing: number; margin?: number; density?: (x: number, z: number) => number; pick: (x: number, z: number) => TreeSpecies; scale: [number, number] },
): void {
  const points = kit.scatter({
    count: options.count,
    minSpacing: options.minSpacing,
    margin: options.margin ?? 0.9,
    clearance: 0.06,
    maxSlope: 1.4,
    ...(options.density ? { density: options.density } : {}),
  });
  for (const p of points) trees.add(options.pick(p.x, p.z), p.x, p.z, kit.rng.range(options.scale[0], options.scale[1]));
}
