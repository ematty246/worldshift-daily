import * as THREE from 'three';
import { SeededRandom } from '../../shared/seeded-random';
import {
  createIslandShape,
  surfaceHeight,
  surfaceSlope,
  type IslandShape,
  type TerrainDesign,
} from '../../shared/island-design/island-terrain';
import { clamp, smoothstep } from '../utils/math';
import type { InteriorTerrainCutout } from '../../shared/exploration/interiors';
import { subtractTerrainCutout, type TerrainVertex } from '../../shared/exploration/terrain-cutouts';

/** Kept for archetype modules: the perimeter/inside test of an island. */
export type TerrainShape = IslandShape;

/** Soft darkening around anything standing on the ground (baked contact shadow). */
export type Occluder = { readonly x: number; readonly z: number; readonly radius: number; readonly strength: number };

/** Lowered ground under ponds and channels so water never fights the turf. */
export type Depression =
  | { readonly kind: 'disc'; readonly x: number; readonly z: number; readonly radius: number; readonly level: number }
  | { readonly kind: 'line'; readonly points: readonly { x: number; y: number; z: number }[]; readonly width: number };

export type TerrainInput = {
  readonly design: TerrainDesign;
  readonly seed: number;
  readonly occluders: readonly Occluder[];
  readonly depressions: readonly Depression[];
  readonly cutouts?: readonly InteriorTerrainCutout[];
};

export type TerrainGeometry = {
  readonly top: THREE.BufferGeometry;
  readonly body: THREE.BufferGeometry;
  readonly shape: TerrainShape;
};

const TOP_SEGMENTS = 80;
const TOP_RINGS = 26;
const BODY_SEGMENTS = 72;
const LIP_DROP = 0.17;

/** Removes exact rotated rectangles from a terrain surface, preserving interpolated edge height and colour. */
export function cutTerrainSurface(geometry: THREE.BufferGeometry, cutouts: readonly InteriorTerrainCutout[]): THREE.BufferGeometry {
  if(cutouts.length===0)return geometry;
  const position=geometry.getAttribute('position'),color=geometry.getAttribute('color'),index=geometry.getIndex();
  if(!position||!color)return geometry;
  const output: TerrainVertex[]=[];
  const bounds=cutouts.map(cut=>{const c=Math.cos(cut.rotation),s=Math.sin(cut.rotation),ex=Math.abs(c)*cut.width/2+Math.abs(s)*cut.depth/2,ez=Math.abs(s)*cut.width/2+Math.abs(c)*cut.depth/2;return{cut,minX:cut.x-ex,maxX:cut.x+ex,minZ:cut.z-ez,maxZ:cut.z+ez};});
  const count=index?.count??position.count;
  const vertex=(i:number):TerrainVertex=>[position.getX(i),position.getY(i),position.getZ(i),color.getX(i),color.getY(i),color.getZ(i)];
  for(let i=0;i+2<count;i+=3){
    const tri=index?[vertex(index.getX(i)),vertex(index.getX(i+1)),vertex(index.getX(i+2))]:[vertex(i),vertex(i+1),vertex(i+2)];
    let polygons=[tri];
    const minX=Math.min(tri[0]?.[0]??0,tri[1]?.[0]??0,tri[2]?.[0]??0),maxX=Math.max(tri[0]?.[0]??0,tri[1]?.[0]??0,tri[2]?.[0]??0),minZ=Math.min(tri[0]?.[2]??0,tri[1]?.[2]??0,tri[2]?.[2]??0),maxZ=Math.max(tri[0]?.[2]??0,tri[1]?.[2]??0,tri[2]?.[2]??0);
    for(const boundsForCut of bounds){
      const {cut}=boundsForCut;
      if(maxX<boundsForCut.minX||minX>boundsForCut.maxX||maxZ<boundsForCut.minZ||minZ>boundsForCut.maxZ)continue;
      polygons=polygons.flatMap(poly=>subtractTerrainCutout(poly,cut));
      if(polygons.length===0)break;
    }
    for(const poly of polygons)for(let j=1;j<poly.length-1;j++){
      const a=poly[0],b=poly[j],c=poly[j+1];if(!a||!b||!c)continue;
      output.push(a,b,c);
    }
  }
  const result=new THREE.BufferGeometry();
  result.setAttribute('position',new THREE.Float32BufferAttribute(output.flatMap(p=>p.slice(0,3)),3));
  result.setAttribute('color',new THREE.Float32BufferAttribute(output.flatMap(p=>p.slice(3,6)),3));
  result.computeVertexNormals();result.computeBoundingSphere();
  return result;
}

function hash2(x: number, z: number, seed: number): number {
  const s = Math.sin(x * 127.1 + z * 311.7 + seed * 0.013) * 43758.5453;
  return s - Math.floor(s);
}

/** Smooth value noise (bilinear over a hashed lattice). */
function valueNoise(x: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz, seed);
  const b = hash2(ix + 1, iz, seed);
  const c = hash2(ix, iz + 1, seed);
  const d = hash2(ix + 1, iz + 1, seed);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

function fbm(x: number, z: number, seed: number): number {
  return valueNoise(x, z, seed) * 0.6 + valueNoise(x * 2.3, z * 2.3, seed + 7) * 0.3 + valueNoise(x * 5.1, z * 5.1, seed + 13) * 0.1;
}

function distanceToSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): { d: number; t: number } {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz || 1;
  const t = clamp(((px - ax) * dx + (pz - az) * dz) / len2, 0, 1);
  return { d: Math.hypot(px - (ax + dx * t), pz - (az + dz * t)), t };
}

/** Applies water beds to a ground height. */
function carve(y: number, x: number, z: number, depressions: readonly Depression[]): number {
  let out = y;
  for (const dep of depressions) {
    if (dep.kind === 'disc') {
      const d = Math.hypot(x - dep.x, z - dep.z);
      if (d > dep.radius + 0.1) continue;
      const bed = dep.level - 0.07 * (1 - Math.min(1, (d / dep.radius) ** 2)) - 0.012;
      const shore = smoothstep(dep.radius - 0.02, dep.radius + 0.1, d);
      out = Math.min(out, bed + (Math.max(out, bed) - bed) * shore);
    } else {
      for (let i = 0; i < dep.points.length - 1; i += 1) {
        const a = dep.points[i];
        const b = dep.points[i + 1];
        if (!a || !b) continue;
        const { d, t } = distanceToSegment(x, z, a.x, a.z, b.x, b.z);
        if (d > dep.width) continue;
        const level = a.y + (b.y - a.y) * t - 0.035;
        const k = smoothstep(dep.width * 0.45, dep.width, d);
        out = Math.min(out, level + (Math.max(out, level) - level) * k);
      }
    }
  }
  return out;
}

class FlatWriter {
  readonly positions: number[] = [];
  readonly colors: number[] = [];

  tri(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, color: THREE.Color): void {
    this.positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    for (let i = 0; i < 3; i += 1) this.colors.push(color.r, color.g, color.b);
  }

  /** a→b along the upper ring, c→d back along the lower ring; outward facing. */
  quad(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, color: THREE.Color): void {
    this.tri(a, b, d, color);
    this.tri(b, c, d, color);
  }

  build(): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    return geometry;
  }
}

function shade(base: THREE.Color, rng: SeededRandom, amount: number): THREE.Color {
  const factor = 1 + rng.jitter(amount);
  return new THREE.Color(base.r * factor, base.g * factor, base.b * factor);
}

/**
 * Builds the walkable surface as one smooth indexed mesh: height field with
 * terraces, slope-revealed rock, carved water beds, baked contact shadows and
 * a hanging turf lip whose shared rim vertices give a soft rounded edge.
 */
function buildTop(input: TerrainInput, shape: TerrainShape): THREE.BufferGeometry {
  const { design, seed, occluders, depressions } = input;
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const grassA = new THREE.Color(design.grass[0]);
  const grassB = new THREE.Color(design.grass[1]);
  const grassC = new THREE.Color(design.grass[2]);
  const rockLight = new THREE.Color(design.rock[0]);
  const soil = new THREE.Color(design.strata[0] ?? 0x5c4a3a);
  const color = new THREE.Color();
  const tmp = new THREE.Color();

  const push = (x: number, y: number, z: number, c: THREE.Color): number => {
    positions.push(x, y, z);
    colors.push(c.r, c.g, c.b);
    return positions.length / 3 - 1;
  };

  const surfaceColor = (x: number, z: number, rimT: number): THREE.Color => {
    const n = fbm(x * 1.3 + 3, z * 1.3 - 2, seed % 997);
    color.copy(grassA).lerp(grassB, smoothstep(0.35, 0.7, n));
    const fine = valueNoise(x * 7, z * 7, (seed % 991) + 31);
    color.lerp(grassC, smoothstep(0.65, 0.95, fine) * 0.55);
    // Steep ground shows rock, with a little soil where turf breaks.
    const slope = surfaceSlope(design, x, z);
    const rock = smoothstep(0.6, 1.25, slope);
    if (rock > 0) {
      tmp.copy(rockLight).multiplyScalar(0.85 + 0.3 * fine);
      color.lerp(soil, smoothstep(0.35, 0.7, slope) * 0.35).lerp(tmp, rock);
    }
    // Turf lightens slightly toward the rim where it catches the light.
    color.multiplyScalar(1 + 0.05 * rimT);
    let occlusion = 0;
    for (const o of occluders) {
      const d = Math.hypot(x - o.x, z - o.z);
      if (d < o.radius * 1.5) occlusion = Math.max(occlusion, o.strength * (1 - smoothstep(o.radius * 0.55, o.radius * 1.5, d)));
    }
    return color.multiplyScalar(1 - 0.34 * occlusion);
  };

  const centre = push(0, carve(surfaceHeight(design, 0, 0), 0, 0, depressions), 0, surfaceColor(0, 0, 0));
  const ringStart: number[] = [];
  const angles = Array.from({ length: TOP_SEGMENTS }, (_, i) => (i / TOP_SEGMENTS) * Math.PI * 2);
  for (let ring = 1; ring <= TOP_RINGS; ring += 1) {
    // Denser rings toward the rim where the bevel and lip need resolution.
    const f = Math.pow(ring / TOP_RINGS, 0.82);
    ringStart.push(positions.length / 3);
    for (const theta of angles) {
      const r = shape.radiusAt(theta) * f;
      const x = Math.cos(theta) * r;
      const z = Math.sin(theta) * r;
      let y = carve(surfaceHeight(design, x, z), x, z, depressions);
      if (f > 0.975) y -= ((f - 0.975) / 0.025) * 0.04;
      push(x, y, z, surfaceColor(x, z, f));
    }
  }
  // Hanging turf lip: two rows below the rim, darker, slightly irregular.
  const lipColor = grassB.clone().multiplyScalar(0.62);
  const lipRows = [
    { inset: 0.998, drop: LIP_DROP * 0.55, shade: 0.82 },
    { inset: 0.99, drop: LIP_DROP, shade: 0.7 },
  ];
  for (const row of lipRows) {
    ringStart.push(positions.length / 3);
    angles.forEach((theta, i) => {
      const r = shape.radiusAt(theta) * row.inset;
      const wobble = 0.5 + 0.5 * Math.sin(theta * 13 + seed * 0.001) * Math.cos(theta * 5 + 1.3);
      const y = -0.04 - row.drop * (0.75 + 0.5 * wobble);
      push(Math.cos(theta) * r, y, Math.sin(theta) * r, tmp.copy(lipColor).multiplyScalar(row.shade / 0.7 + 0.08 * hash2(i, row.inset, seed)));
    });
  }

  const first = ringStart[0] ?? 1;
  for (let s = 0; s < TOP_SEGMENTS; s += 1) indices.push(centre, first + ((s + 1) % TOP_SEGMENTS), first + s);
  for (let ring = 0; ring < ringStart.length - 1; ring += 1) {
    const a0 = ringStart[ring] ?? 0;
    const b0 = ringStart[ring + 1] ?? 0;
    for (let s = 0; s < TOP_SEGMENTS; s += 1) {
      const s1 = (s + 1) % TOP_SEGMENTS;
      indices.push(a0 + s, a0 + s1, b0 + s, a0 + s1, b0 + s1, b0 + s);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return input.cutouts?.length ? cutTerrainSurface(geometry,input.cutouts) : geometry;
}

type Band = { y: number; scale: number; jitter: number; yJitter: number; columnar: number; color: THREE.Color };

/**
 * Rocky body below the turf. Cliff styles follow the references: columnar grey
 * basalt (Haven, Aquafall, Verdantia), eroded earthy strata (Harvest), chunky
 * brown blocks (Forge) and a pale weathered shore (Voltspire).
 */
function buildBody(input: TerrainInput, shape: TerrainShape): THREE.BufferGeometry {
  const { design } = input;
  const rng = new SeededRandom(input.seed).fork('terrain');
  const angles = Array.from({ length: BODY_SEGMENTS }, (_, i) => (i / BODY_SEGMENTS) * Math.PI * 2);
  const radii = angles.map((theta) => shape.radiusAt(theta));
  const rockA = new THREE.Color(design.rock[0]);
  const rockB = new THREE.Color(design.rock[1]);
  const strata = design.strata.map((hex) => new THREE.Color(hex));
  const bands: Band[] = [];
  let y = -0.12;
  bands.push({ y, scale: 0.985, jitter: 0, yJitter: 0, columnar: 0, color: strata[0] ?? rockA });

  switch (design.cliff) {
    case 'columnar':
    case 'blocky': {
      // A thin soil cap, then a tall wall of vertical columns / blocks.
      y -= 0.1;
      bands.push({ y, scale: 0.975, jitter: 0.01, yJitter: 0.02, columnar: 0, color: strata[0] ?? rockA });
      const wall = design.cliff === 'columnar' ? [0.32, 0.3, 0.26] : [0.36, 0.34];
      wall.forEach((h, i) => {
        y -= h;
        bands.push({ y, scale: 0.985 - i * 0.025, jitter: 0.012, yJitter: 0.05, columnar: design.cliff === 'columnar' ? 0.07 : 0.05, color: rockA.clone().lerp(rockB, i * 0.25) });
      });
      break;
    }
    case 'strata': {
      // Many eroded horizontal layers with small overhanging ledges.
      strata.forEach((c, i) => {
        y -= rng.range(0.14, 0.22);
        bands.push({ y, scale: 0.975 - i * 0.03, jitter: 0.03, yJitter: 0.04, columnar: 0.015, color: c });
        y -= 0.04;
        bands.push({ y, scale: 0.99 - i * 0.03, jitter: 0.035, yJitter: 0.02, columnar: 0.01, color: c.clone().multiplyScalar(0.82) });
      });
      break;
    }
    case 'shore': {
      // Sandy soil over pale weathered rock.
      strata.forEach((c, i) => {
        y -= 0.16;
        bands.push({ y, scale: 0.975 - i * 0.03, jitter: 0.02, yJitter: 0.03, columnar: 0.02, color: c });
      });
      y -= 0.3;
      bands.push({ y, scale: 0.9, jitter: 0.04, yJitter: 0.06, columnar: 0.04, color: rockA });
      break;
    }
  }
  const rockStart = y;
  const depth = design.depth;
  for (const step of [
    { f: 0.18, scale: 0.8 },
    { f: 0.38, scale: 0.62 },
    { f: 0.58, scale: 0.44 },
    { f: 0.78, scale: 0.26 },
    { f: 0.92, scale: 0.11 },
  ]) {
    bands.push({ y: rockStart - (depth + rockStart) * step.f, scale: step.scale, jitter: 0.1, yJitter: 0.16, columnar: 0.03, color: rockA.clone().lerp(rockB, 0.4 + step.f * 0.6) });
  }

  // Column offsets are constant down a column, so faces read as vertical prisms.
  const columns = angles.map((_, i) => {
    const blockyPair = design.cliff === 'blocky' ? Math.floor(i / 2) : i;
    return new SeededRandom(input.seed + blockyPair * 7919).jitter(1);
  });
  const ringCache = bands.map((band) =>
    angles.map((theta, i) => {
      const column = (columns[i] ?? 0) * band.columnar;
      const r = (radii[i] ?? 2.35) * band.scale * (1 + rng.jitter(band.jitter) + column);
      return new THREE.Vector3(Math.cos(theta) * r, band.y + rng.jitter(band.yJitter), Math.sin(theta) * r);
    }),
  );

  const body = new FlatWriter();
  for (let b = 0; b < ringCache.length - 1; b += 1) {
    const upper = ringCache[b];
    const lower = ringCache[b + 1];
    const band = bands[b + 1];
    if (!upper || !lower || !band) continue;
    for (let seg = 0; seg < BODY_SEGMENTS; seg += 1) {
      const a = upper[seg];
      const bb = upper[(seg + 1) % BODY_SEGMENTS];
      const c = lower[(seg + 1) % BODY_SEGMENTS];
      const d = lower[seg];
      if (!a || !bb || !c || !d) continue;
      // Columns alternate light and dark faces like weathered stone.
      const columnShade = 1 + (columns[seg] ?? 0) * 0.08;
      body.quad(a, bb, c, d, shade(band.color.clone().multiplyScalar(columnShade), rng, 0.06));
    }
  }
  const lastRing = ringCache[ringCache.length - 1];
  const tip = new THREE.Vector3(rng.jitter(0.2), -depth, rng.jitter(0.2));
  if (lastRing) {
    for (let seg = 0; seg < BODY_SEGMENTS; seg += 1) {
      const a = lastRing[seg];
      const b = lastRing[(seg + 1) % BODY_SEGMENTS];
      if (a && b) body.tri(a, b, tip, shade(rockB, rng, 0.08));
    }
  }

  // Hanging rock spurs.
  for (let s = 0; s < design.spurs; s += 1) {
    const theta = rng.range(0, Math.PI * 2);
    const dist = rng.range(0.6, 1.1);
    const spurTop = rng.range(rockStart - 0.2, rockStart - (depth + rockStart) * 0.35);
    const len = rng.range(0.7, 1.4);
    const cx = Math.cos(theta) * dist;
    const cz = Math.sin(theta) * dist;
    const sides = 5;
    const ring: THREE.Vector3[] = [];
    for (let k = 0; k < sides; k += 1) {
      const a = (k / sides) * Math.PI * 2 + rng.jitter(0.2);
      const rr = rng.range(0.22, 0.34);
      ring.push(new THREE.Vector3(cx + Math.cos(a) * rr, spurTop + rng.jitter(0.05), cz + Math.sin(a) * rr));
    }
    const spurTip = new THREE.Vector3(cx + rng.jitter(0.1), spurTop - len, cz + rng.jitter(0.1));
    for (let k = 0; k < sides; k += 1) {
      const a = ring[k];
      const b = ring[(k + 1) % sides];
      if (a && b) body.tri(a, b, spurTip, shade(rockA, rng, 0.1));
    }
  }
  return body.build();
}

/** Generates a sculpted floating landmass from a Phase 7A terrain design. */
export function generateFloatingTerrain(input: TerrainInput): TerrainGeometry {
  const shape = createIslandShape(input.design, input.seed);
  return { top: buildTop(input, shape), body: buildBody(input, shape), shape };
}

/** Small faceted rock shards that drift beneath islands; generated per island. */
export function generateShardOffsets(seed: number, count: number): { x: number; y: number; z: number; s: number }[] {
  const rng = new SeededRandom(seed).fork('shards');
  return Array.from({ length: count }, () => {
    const theta = rng.range(0, Math.PI * 2);
    const r = rng.range(1.4, 2.6);
    return { x: Math.cos(theta) * r, y: rng.range(-3.4, -1.2), z: Math.sin(theta) * r, s: rng.range(0.12, 0.32) };
  });
}
