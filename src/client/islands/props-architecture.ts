import { furnishedFrame } from './InteriorRenderer';
import type { StructureSpec } from '../../shared/island-design/blueprint-types';
import type { MaterialKey } from '../utils/MaterialPool';
import type { IslandKit } from './IslandKit';
import { PropFrame, frame } from './props';

/**
 * Architectural vocabulary shared by every district: foundations that sink
 * into slopes, framed windows, doors with steps, pitched roofs with tile
 * courses and fascia, chimneys and dormers. All parts merge per material.
 */

/** Frame at a blueprint structure's origin and orientation. */
export function structureFrame(kit: IslandKit, s: StructureSpec): PropFrame {
  return furnishedFrame(kit, s) ?? frame(kit, s.x, s.z, s.rotation, 1, s.y);
}

/** Lowest ground under a footprint relative to its origin (≤ 0), so foundations reach the slope. */
export function footprintDip(kit: IslandKit, s: StructureSpec): number {
  let low = 0;
  for (const [lx, lz] of [
    [-0.5, -0.5],
    [0.5, -0.5],
    [0.5, 0.5],
    [-0.5, 0.5],
    [0, 0],
  ] as const) {
    const c = Math.cos(s.rotation);
    const n = Math.sin(s.rotation);
    const x = s.x + lx * s.width * c + lz * s.depth * n;
    const z = s.z - lx * s.width * n + lz * s.depth * c;
    low = Math.min(low, kit.ground(x, z) - s.y);
  }
  return low;
}

/** Stone foundation that extends below ground to the lowest point of the footprint. */
export function plinth(f: PropFrame, w: number, d: number, h: number, dip: number, material: MaterialKey = 'stone'): void {
  const bottom = Math.min(0, dip) - 0.06;
  f.part(material, 'boxBase', 0, bottom, 0, w, h - bottom, d);
}

export type WindowStyle = { glass: MaterialKey; frame: MaterialKey; shutters?: MaterialKey; sill?: boolean };

/** A framed window on a facade. `face` is the outward axis: 'z+', 'z-', 'x+', 'x-'. */
export function windowAt(f: PropFrame, face: 'z+' | 'z-' | 'x+' | 'x-', u: number, y: number, offset: number, w: number, h: number, style: WindowStyle): void {
  const t = 0.012;
  const out = offset + 0.004;
  const place = (material: MaterialKey, du: number, dy: number, sw: number, sh: number, depth: number): void => {
    switch (face) {
      case 'z+':
        f.part(material, 'boxBase', u + du, y + dy, out + depth / 2, sw, sh, depth);
        break;
      case 'z-':
        f.part(material, 'boxBase', u + du, y + dy, -out - depth / 2, sw, sh, depth);
        break;
      case 'x+':
        f.part(material, 'boxBase', out + depth / 2, y + dy, u + du, depth, sh, sw);
        break;
      case 'x-':
        f.part(material, 'boxBase', -out - depth / 2, y + dy, u + du, depth, sh, sw);
        break;
    }
  };
  place(style.frame, 0, -0.008, w + 0.024, h + 0.016, t * 0.6);
  place(style.glass, 0, 0, w, h, t);
  place(style.frame, 0, h * 0.45, w, 0.008, t * 1.4);
  place(style.frame, 0, 0, 0.008, h, t * 1.4);
  if (style.sill !== false) place(style.frame, 0, -0.016, w + 0.04, 0.014, t * 2.4);
  if (style.shutters) {
    place(style.shutters, -(w / 2 + 0.016), 0, 0.026, h, t);
    place(style.shutters, w / 2 + 0.016, 0, 0.026, h, t);
  }
}

/** Front door (on +Z) with frame, lintel and a stone step. */
export function door(f: PropFrame, x: number, y: number, z: number, w: number, h: number, material: MaterialKey = 'timber', trim: MaterialKey = 'white'): void {
  f.part(trim, 'boxBase', x, y, z + 0.004, w + 0.03, h + 0.02, 0.012);
  // Accessible buildings draw their moving leaf in InteriorRenderer; keep this static leaf
  // only for decorative doors, otherwise both leaves occupy the same doorway at rest.
  if (!f.animatedDoor) f.part(material, 'boxBase', x, y, z + 0.01, w, h, 0.012);
  f.part('lamp', 'boxBase', x + w * 0.3, y + h * 0.48, z + 0.018, 0.012, 0.012, 0.006);
  f.part('stone', 'boxBase', x, y - 0.03, z + 0.035, w + 0.06, 0.03, 0.06);
}

/** Gable roof (ridge along local Z) with tile courses, fascia boards and ridge cap. */
export function gableRoof(f: PropFrame, w: number, d: number, baseY: number, pitch: number, material: MaterialKey, trim: MaterialKey, overhang = 0.06, courses = 4): void {
  const W = w + overhang * 2;
  const D = d + overhang * 2;
  const roofH = W * pitch;
  f.part(material, 'prism', 0, baseY, 0, W, roofH, D);
  // Courses of tiles along each slope.
  const slope = Math.atan2(roofH, W / 2);
  const slopeLen = Math.hypot(roofH, W / 2);
  for (let i = 1; i <= courses; i += 1) {
    const t = i / (courses + 1);
    const x = (W / 2) * (1 - t);
    const y = baseY + roofH * t + 0.006;
    f.part(material, 'box', x, y, 0, slopeLen / (courses + 1) * 0.35, 0.012, D + 0.004, 0, 0, -slope);
    f.part(material, 'box', -x, y, 0, slopeLen / (courses + 1) * 0.35, 0.012, D + 0.004, 0, 0, slope);
  }
  f.part(trim, 'box', 0, baseY + roofH + 0.004, 0, 0.04, 0.03, D + 0.02, 0, 0, Math.PI / 4);
  // Fascia along the eaves and barge boards on the gables.
  for (const side of [-1, 1]) {
    f.part(trim, 'box', side * (W / 2 - 0.005), baseY - 0.006, 0, 0.014, 0.024, D);
    for (const end of [-1, 1]) {
      f.part(trim, 'box', side * W * 0.25, baseY + roofH / 2, end * (D / 2 + 0.006), slopeLen, 0.026, 0.012, 0, 0, -side * slope);
    }
  }
}

/** Hip roof with eave fascia. */
export function hipRoof(f: PropFrame, w: number, d: number, baseY: number, height: number, material: MaterialKey, trim: MaterialKey, overhang = 0.06): void {
  f.part(material, 'pyramid', 0, baseY, 0, w + overhang * 2, height, d + overhang * 2);
  f.part(material, 'pyramid', 0, baseY + 0.012, 0, (w + overhang * 2) * 0.72, height * 0.75, (d + overhang * 2) * 0.72);
  f.part(trim, 'boxBase', 0, baseY - 0.02, 0, w + overhang * 2 + 0.01, 0.022, d + overhang * 2 + 0.01);
}

export function chimney(f: PropFrame, x: number, baseY: number, z: number, h: number, material: MaterialKey = 'stone'): void {
  f.part(material, 'boxBase', x, baseY, z, 0.085, h, 0.085);
  f.part('slate', 'boxBase', x, baseY + h, z, 0.11, 0.022, 0.11);
  f.part('roofTile', 'cyl6', x, baseY + h + 0.022, z, 0.04, 0.035, 0.04);
}

/** Small dormer sticking out of a gable slope (slope faces local +X when side = 1). */
export function dormer(f: PropFrame, side: 1 | -1, z: number, baseY: number, roofW: number, roofH: number, wall: MaterialKey, roof: MaterialKey, trim: MaterialKey): void {
  const x = side * roofW * 0.2;
  const y = baseY + roofH * 0.35;
  f.part(wall, 'boxBase', x, y, z, 0.12, 0.1, 0.11);
  f.part(roof, 'prism', x + side * 0.01, y + 0.1, z, 0.15, 0.06, 0.14, Math.PI / 2);
  windowAt(f, side > 0 ? 'x+' : 'x-', z, y + 0.025, Math.abs(x) + 0.06, 0.06, 0.05, { glass: 'window', frame: trim, sill: false });
}

/** Tudor half-timbering on a wall face: posts, a mid rail and diagonal braces. */
export function halfTimber(f: PropFrame, face: 'z+' | 'z-' | 'x+' | 'x-', span: number, offset: number, y0: number, h: number): void {
  const t = 0.012;
  const put = (u: number, y: number, w: number, hh: number, rot = 0): void => {
    const o = offset + 0.004;
    if (face === 'z+') f.part('timber', 'box', u, y, o, w, hh, t, 0, 0, rot);
    else if (face === 'z-') f.part('timber', 'box', u, y, -o, w, hh, t, 0, 0, rot);
    else if (face === 'x+') f.part('timber', 'box', o, y, u, t, hh, w, rot, 0, 0);
    else f.part('timber', 'box', -o, y, u, t, hh, w, rot, 0, 0);
  };
  put(0, y0 + 0.008, span, 0.016);
  put(0, y0 + h - 0.008, span, 0.016);
  const posts = Math.max(2, Math.round(span / 0.14));
  for (let i = 0; i <= posts; i += 1) put(-span / 2 + (i / posts) * span, y0 + h / 2, 0.016, h);
  if (face === 'z+' || face === 'z-') {
    put(-span * 0.32, y0 + h / 2, 0.014, h * 1.05, 0.62);
    put(span * 0.32, y0 + h / 2, 0.014, h * 1.05, -0.62);
  }
}

/** Flower box under a window position on the front face. */
export function flowerBox(f: PropFrame, x: number, y: number, z: number, w: number): void {
  f.part('timber', 'boxBase', x, y, z + 0.02, w, 0.025, 0.03);
  f.part('flower', 'boxBase', x - w * 0.2, y + 0.025, z + 0.02, w * 0.4, 0.02, 0.024);
  f.part('flowerAlt', 'boxBase', x + w * 0.2, y + 0.025, z + 0.02, w * 0.4, 0.02, 0.024);
}
