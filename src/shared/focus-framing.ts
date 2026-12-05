import { basisFor, opticalCentre, projectPoint, type ScreenInsets, type Vec3 } from './camera-framing.ts';

/**
 * Focus Camera framing: where the camera must be so ONE island fills the usable screen. It works from the island's
 * own 3D points (corners of its geometry's bounding volume) only. Nothing on screen (the radial ring, labels, panels,
 * HTML) is an input except the HUD insets that say how much of the viewport is usable.
 */

export type FocusFrameInput = {
  readonly width: number;
  readonly height: number;
  readonly fovDeg: number;
  readonly yaw: number;
  readonly pitch: number;
  /** The island's geometry bounds as world points (the corners of its bounding box are enough). */
  readonly points: readonly Vec3[];
  /** HUD bands at the screen edges; the usable viewport is what is left between them. */
  readonly insets: ScreenInsets;
  /** Share of the usable width and height the framed points may fill (close-up: about 0.98 of the width, 0.95 of the height). */
  readonly fractionX: number;
  readonly fractionY: number;
  readonly minDistance: number;
  readonly maxDistance: number;
};

export type FocusFrameResult = {
  readonly target: Vec3;
  readonly distance: number;
  /** Share of the usable width and height the island's projected bounds occupy. */
  readonly fillX: number;
  readonly fillY: number;
  /** False when even the nearest allowed distance leaves the island larger than the fraction (never clipped: the farthest fit is used). */
  readonly fits: boolean;
};

/** Close-up: the island's terrain fills (nearly) the whole width; neighbours and the ring's edge may be cut off. */
export const FOCUS_FILL_X = 0.98;
export const FOCUS_FILL_Y = 0.95;

type Bounds = { minX: number; maxX: number; minY: number; maxY: number; nearest: number };

function measure(input: FocusFrameInput, target: Vec3, distance: number, centreX: number, centreY: number): Bounds {
  const pose = { target, yaw: input.yaw, pitch: input.pitch, distance };
  const basis = basisFor(pose);
  const view = { width: input.width, height: input.height, fovDeg: input.fovDeg, centerX: centreX, centerY: centreY };
  const bounds: Bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, nearest: Infinity };
  for (const point of input.points) {
    const p = projectPoint(point, pose, view, basis);
    bounds.minX = Math.min(bounds.minX, p.x);
    bounds.maxX = Math.max(bounds.maxX, p.x);
    bounds.minY = Math.min(bounds.minY, p.y);
    bounds.maxY = Math.max(bounds.maxY, p.y);
    bounds.nearest = Math.min(bounds.nearest, p.depth);
  }
  return bounds;
}

function centreOf(points: readonly Vec3[]): Vec3 {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
    minZ = Math.min(minZ, p.z);
    maxZ = Math.max(maxZ, p.z);
  }
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 };
}

/**
 * The closest distance at which the points' projected bounds fill the allowed share of the usable viewport, with the target moved so the bounds sit exactly in the middle of the usable viewport. The camera's yaw and pitch
 * are kept (so a manual orbit is respected); only the target and distance change.
 */
export function frameFocus(input: FocusFrameInput): FocusFrameResult {
  const centre = opticalCentre(input.width, input.height, input.insets);
  const usableW = Math.max(1, input.width - Math.min(input.insets.left, input.width * 0.45) - Math.min(input.insets.right, input.width * 0.45));
  const usableH = Math.max(1, input.height - Math.min(input.insets.top, input.height * 0.45) - Math.min(input.insets.bottom, input.height * 0.45));
  const maxW = usableW * input.fractionX;
  const maxH = usableH * input.fractionY;
  let target = centreOf(input.points);
  let distance = Math.min(input.maxDistance, Math.max(input.minDistance, 20));
  let fits = true;

  for (let pass = 0; pass < 3; pass += 1) {
    // The smallest distance at which the island still fits inside the allowed share (extent only shrinks with distance).
    const fitsAt = (d: number): boolean => {
      const b = measure(input, target, d, centre.x, centre.y);
      return b.nearest > 0.2 && b.maxX - b.minX <= maxW && b.maxY - b.minY <= maxH;
    };
    let high = input.maxDistance;
    if (fitsAt(input.minDistance)) {
      high = input.minDistance;
    } else if (fitsAt(high)) {
      let low = input.minDistance;
      for (let i = 0; i < 40; i += 1) {
        const mid = (low + high) / 2;
        if (fitsAt(mid)) high = mid;
        else low = mid;
      }
    }
    distance = high;
    fits = fitsAt(distance);

    // Recentre: move the target so the projected bounds are centred on the optical centre of the usable viewport.
    const b = measure(input, target, distance, centre.x, centre.y);
    const dx = (b.minX + b.maxX) / 2 - centre.x;
    const dy = (b.minY + b.maxY) / 2 - centre.y;
    const basis = basisFor({ target, yaw: input.yaw, pitch: input.pitch, distance });
    const tanV = Math.tan((input.fovDeg * Math.PI) / 180 / 2);
    const tanH = tanV * (input.width / input.height);
    const depth = distance;
    const sx = (dx / (input.width / 2)) * tanH * depth;
    const sy = (-dy / (input.height / 2)) * tanV * depth;
    target = {
      x: target.x + basis.right.x * sx + basis.up.x * sy,
      y: target.y + basis.right.y * sx + basis.up.y * sy,
      z: target.z + basis.right.z * sx + basis.up.z * sy,
    };
  }
  const final = measure(input, target, distance, centre.x, centre.y);
  return { target, distance, fillX: (final.maxX - final.minX) / usableW, fillY: (final.maxY - final.minY) / usableH, fits };
}
