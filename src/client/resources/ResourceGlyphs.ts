import * as THREE from 'three';
import type { ResourceType } from '../../shared/resource-types';

type Point = readonly [number, number];
type Glyph = { readonly polygons: readonly (readonly Point[])[]; readonly holes: readonly (readonly Point[])[] };

/** All glyphs are authored in a 24×24 box (y down) so they render identically in SVG and 3D. */
function circle(cx: number, cy: number, r: number, steps = 20, start = 0, end = Math.PI * 2): Point[] {
  const points: Point[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const a = start + ((end - start) * i) / steps;
    points.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return points;
}

function droplet(): Point[] {
  const points: Point[] = [[12, 2.2]];
  // Arc of the round bottom from the right tangent to the left tangent.
  points.push(...circle(12, 14.6, 6.6, 18, -0.38, Math.PI + 0.38));
  return points;
}

function gear(): { outer: Point[]; hole: Point[] } {
  const outer: Point[] = [];
  const teeth = 8;
  for (let i = 0; i < teeth; i += 1) {
    const a = (i / teeth) * Math.PI * 2;
    const w = Math.PI / teeth;
    for (const [offset, r] of [
      [-w * 0.95, 7.2],
      [-w * 0.45, 9.8],
      [w * 0.45, 9.8],
      [w * 0.95, 7.2],
    ] as const) {
      outer.push([12 + Math.cos(a + offset) * r, 12 + Math.sin(a + offset) * r]);
    }
  }
  return { outer, hole: circle(12, 12, 3.2, 14) };
}

function leaf(): Point[] {
  const points: Point[] = [];
  const steps = 14;
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    // Offsets are perpendicular to the leaf's diagonal midrib (direction (1, −1)).
    points.push([4 + 16 * t - Math.sin(t * Math.PI) * 4.2, 20 - 16 * t - Math.sin(t * Math.PI) * 4.2]);
  }
  for (let i = steps; i >= 0; i -= 1) {
    const t = i / steps;
    points.push([4 + 16 * t + Math.sin(t * Math.PI) * 3.4, 20 - 16 * t + Math.sin(t * Math.PI) * 3.4]);
  }
  return points;
}

function wheat(): Point[][] {
  const polygons: Point[][] = [
    [
      [11.2, 9],
      [12.8, 9],
      [12.8, 22.5],
      [11.2, 22.5],
    ],
  ];
  const grain = (cx: number, cy: number, angle: number): Point[] => {
    const pts: Point[] = [];
    for (let i = 0; i < 10; i += 1) {
      const a = (i / 10) * Math.PI * 2;
      const x = Math.cos(a) * 1.7;
      const y = Math.sin(a) * 3.1;
      pts.push([cx + x * Math.cos(angle) - y * Math.sin(angle), cy + x * Math.sin(angle) + y * Math.cos(angle)]);
    }
    return pts;
  };
  polygons.push(grain(12, 4.2, 0));
  for (const [dy, side] of [
    [8.5, -1],
    [8.5, 1],
    [13, -1],
    [13, 1],
    [17.5, -1],
    [17.5, 1],
  ] as const) {
    polygons.push(grain(12 + side * 3, dy, side * 0.6));
  }
  return polygons;
}

const gearShape = gear();

export const RESOURCE_GLYPHS: Readonly<Record<ResourceType, Glyph>> = {
  electricity: {
    polygons: [
      [
        [13.5, 1.5],
        [4.5, 13.5],
        [10.8, 13.5],
        [9, 22.5],
        [19.5, 9.5],
        [13.2, 9.5],
        [15.5, 1.5],
      ],
    ],
    holes: [],
  },
  water: { polygons: [droplet()], holes: [] },
  food: { polygons: wheat(), holes: [] },
  materials: { polygons: [gearShape.outer], holes: [gearShape.hole] },
  ecology: { polygons: [leaf()], holes: [] },
};

function pathOf(points: readonly Point[]): string {
  return points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(2)} ${y.toFixed(2)}`).join(' ') + ' Z';
}

/** SVG path data (24×24 viewBox, use fill-rule="evenodd"). */
export function glyphSvgPath(resource: ResourceType): string {
  const glyph = RESOURCE_GLYPHS[resource];
  return [...glyph.polygons, ...glyph.holes].map(pathOf).join(' ');
}

/** Centred, unit-sized THREE.Shapes (y up) for extrusion. */
export function glyphShapes(resource: ResourceType): THREE.Shape[] {
  const glyph = RESOURCE_GLYPHS[resource];
  const toVec = ([x, y]: Point): THREE.Vector2 => new THREE.Vector2((x - 12) / 24, (12 - y) / 24);
  return glyph.polygons.map((polygon, index) => {
    const shape = new THREE.Shape(polygon.map(toVec));
    if (index === 0) {
      for (const hole of glyph.holes) shape.holes.push(new THREE.Path(hole.map(toVec)));
    }
    return shape;
  });
}
