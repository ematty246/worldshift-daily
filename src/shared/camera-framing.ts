import {
  CELL_SPACING,
  GRID_SIZE,
  ISLAND_RADIUS,
  PORT_RADIUS,
  cellToWorld,
} from './world-layout.ts';
import { watchtowerFramingPoints } from './island-design/watchtower.ts';

/**
 * Pure camera framing maths. It has no Three.js dependency so it can be unit
 * tested in Node and reused by the client camera rig.
 */

export type Vec3 = {
  readonly x: number;
  readonly y: number;
  readonly z: number;
};

/** Rectangle in viewport pixels (top-left origin). */
export type ScreenRect = {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
};

export type ScreenInsets = {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
};

/** Shared limits of the orbit rig. Cloud safety is derived from these too. */
export const CAMERA_LIMITS = {
  fovDeg: 40,
  pitchMin: 0.32,
  pitchMax: 1.3,
  defaultYaw: 0.32,
  defaultPitch: 0.68,
  minDistance: 6.5,
  /** Absolute zoom-out limit, whatever the viewport. */
  maxDistance: 90,
  panRadius: CELL_SPACING * 1.35,
  near: 0.5,
} as const;

/**
 * The Reset Camera view for a viewport: a lower, more angled look than a plan view, so the board sits closer and the
 * watchtower, bridges and connectors read in profile. Landscape and desktop keep the usual turn; a tall (portrait)
 * viewport is limited by width, so it looks along the board's axes a little more, which makes the board narrower.
 */
export function homeAngles(width: number, height: number): { readonly yaw: number; readonly pitch: number } {
  const pitch = CAMERA_LIMITS.defaultPitch;
  // Phone in portrait: limited by width, so look nearly along the board's axes (the narrowest it can appear) and tilt up a little to fill the height.
  if (width / Math.max(1, height) < 0.85) return { yaw: 0.1, pitch: 0.78 };
  // Phone on its side: limited by height, so a straighter and flatter view makes the islands noticeably larger.
  if (height <= 500) return { yaw: 0.15, pitch: 0.58 };
  return { yaw: CAMERA_LIMITS.defaultYaw, pitch };
}

/** Vertical extent of the important board geometry (rooftops, turbines, port bays, visible underside). */
export const BOARD_TOP_Y = 2.3;
export const BOARD_UNDERSIDE_Y = -1.7;
/** Lowest point of any island geometry during normal play (rock tips, shards, bobbing). */
export const BOARD_MIN_Y = -4.4;

const SAMPLES_PER_RING = 12;

/**
 * Sample points describing every logical cell (occupied or empty): the port
 * ring at pad height, the rooftop/turbine envelope and the upper underside.
 */
export function boardFramingPoints(gridSize = GRID_SIZE): Vec3[] {
  const points: Vec3[] = [];
  const rings: readonly { r: number; y: number }[] = [
    { r: PORT_RADIUS + 0.45, y: 0.35 },
    { r: ISLAND_RADIUS * 0.8, y: BOARD_TOP_Y },
    { r: ISLAND_RADIUS * 0.72, y: BOARD_UNDERSIDE_Y },
  ];
  for (let row = 0; row < gridSize; row += 1) {
    for (let col = 0; col < gridSize; col += 1) {
      const centre = cellToWorld({ row, col }, gridSize);
      for (const ring of rings) {
        for (let i = 0; i < SAMPLES_PER_RING; i += 1) {
          const a = (i / SAMPLES_PER_RING) * Math.PI * 2;
          points.push({
            x: centre.x + Math.cos(a) * ring.r,
            y: ring.y,
            z: centre.z + Math.sin(a) * ring.r,
          });
        }
      }
    }
  }
  // Haven's watchtower stands taller than the rooftop envelope: bound its tip and roof for every cell and island turn.
  const tower = watchtowerFramingPoints();
  for (let row = 0; row < gridSize; row += 1) {
    for (let col = 0; col < gridSize; col += 1) {
      const centre = cellToWorld({ row, col }, gridSize);
      for (const p of tower) {
        for (let turn = 0; turn < 4; turn += 1) {
          const c = Math.cos((turn * Math.PI) / 2);
          const s = Math.sin((turn * Math.PI) / 2);
          points.push({ x: centre.x + p.x * c + p.z * s, y: p.y, z: centre.z - p.x * s + p.z * c });
        }
      }
    }
  }
  return points;
}

export type ViewSpec = {
  readonly width: number;
  readonly height: number;
  readonly fovDeg: number;
  /** Optical centre in viewport pixels (where the target projects). */
  readonly centerX: number;
  readonly centerY: number;
};

export type OrbitPose = {
  readonly target: Vec3;
  readonly yaw: number;
  readonly pitch: number;
  readonly distance: number;
};

export type Basis = {
  readonly eye: Vec3;
  readonly forward: Vec3;
  readonly right: Vec3;
  readonly up: Vec3;
};

function normalize(v: Vec3): Vec3 {
  const length = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / length, y: v.y / length, z: v.z / length };
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

/** Camera position for an orbit pose; matches the client rig exactly. */
export function orbitEye(pose: OrbitPose): Vec3 {
  const { target, yaw, pitch, distance } = pose;
  return {
    x: target.x + Math.cos(pitch) * Math.sin(yaw) * distance,
    y: target.y + Math.sin(pitch) * distance,
    z: target.z + Math.cos(pitch) * Math.cos(yaw) * distance,
  };
}

export function basisFor(pose: OrbitPose): Basis {
  const eye = orbitEye(pose);
  const forward = normalize({
    x: pose.target.x - eye.x,
    y: pose.target.y - eye.y,
    z: pose.target.z - eye.z,
  });
  const right = normalize(cross(forward, { x: 0, y: 1, z: 0 }));
  const up = cross(right, forward);
  return { eye, forward, right, up };
}

export type ProjectedPoint = {
  readonly x: number;
  readonly y: number;
  readonly depth: number;
};

/** Projects a world point to viewport pixels for an orbit pose and an off-centre optical axis. */
export function projectPoint(
  point: Vec3,
  pose: OrbitPose,
  view: ViewSpec,
  basis = basisFor(pose)
): ProjectedPoint {
  const tanV = Math.tan((view.fovDeg * Math.PI) / 180 / 2);
  const tanH = tanV * (view.width / view.height);
  const rel = {
    x: point.x - basis.eye.x,
    y: point.y - basis.eye.y,
    z: point.z - basis.eye.z,
  };
  const depth = dot(rel, basis.forward);
  const safeDepth = Math.max(depth, 1e-6);
  return {
    x:
      view.centerX +
      (dot(rel, basis.right) / (safeDepth * tanH)) * (view.width / 2),
    y:
      view.centerY -
      (dot(rel, basis.up) / (safeDepth * tanV)) * (view.height / 2),
    depth,
  };
}

export type FramingInput = {
  readonly width: number;
  readonly height: number;
  readonly fovDeg: number;
  readonly yaw: number;
  readonly pitch: number;
  readonly points: readonly Vec3[];
  /** Screen regions covered by HUD panels; board points must stay outside them. */
  readonly obstacles: readonly ScreenRect[];
  /** Insets defining the free region whose centre becomes the optical centre. */
  readonly insets: ScreenInsets;
  /** Breathing room kept from the viewport edges and around obstacles, in pixels. */
  readonly margin: number;
  readonly minDistance: number;
  readonly maxDistance: number;
  readonly baseTarget: Vec3;
};

export type FramingResult = {
  readonly target: Vec3;
  readonly distance: number;
  /** Optical centre in viewport pixels. */
  readonly centerX: number;
  readonly centerY: number;
  /** Values for `PerspectiveCamera.setViewOffset(width, height, offsetX, offsetY, width, height)`. */
  readonly offsetX: number;
  readonly offsetY: number;
  /** False when even the maximum distance cannot avoid every obstacle. */
  readonly fits: boolean;
};

function inside(rect: ScreenRect, x: number, y: number, pad: number): boolean {
  return (
    x > rect.left - pad &&
    x < rect.right + pad &&
    y > rect.top - pad &&
    y < rect.bottom + pad
  );
}

/** True when every point is in front of the camera, inside the viewport margin and clear of the HUD. */
export function poseFits(
  input: FramingInput,
  pose: OrbitPose,
  view: ViewSpec
): boolean {
  const basis = basisFor(pose);
  const { width, height, margin } = input;
  for (const point of input.points) {
    const p = projectPoint(point, pose, view, basis);
    if (p.depth < CAMERA_LIMITS.near * 2) return false;
    if (
      p.x < margin ||
      p.x > width - margin ||
      p.y < margin ||
      p.y > height - margin
    )
      return false;
    for (const rect of input.obstacles)
      if (inside(rect, p.x, p.y, margin * 0.5)) return false;
  }
  return true;
}

/** Optical centre for a set of insets, clamped so a huge panel can never push it off screen. */
export function opticalCentre(
  width: number,
  height: number,
  insets: ScreenInsets
): { x: number; y: number } {
  const left = Math.min(insets.left, width * 0.45);
  const right = Math.min(insets.right, width * 0.45);
  const top = Math.min(insets.top, height * 0.45);
  const bottom = Math.min(insets.bottom, height * 0.45);
  return {
    x: left + (width - left - right) / 2,
    y: top + (height - top - bottom) / 2,
  };
}

/**
 * Finds the closest orbit distance (and a recentred target) at which the whole
 * board is visible and clear of every HUD panel. Deterministic and cheap: a
 * few binary searches over ~300 projected points.
 */
/** One framing for one optical-centre choice (the insets decide where the board is centred). */
export function frameWithInsets(
  input: FramingInput,
  insets: ScreenInsets
): FramingResult {
  const width = Math.max(1, input.width);
  const height = Math.max(1, input.height);
  const centre = opticalCentre(width, height, insets);
  const view: ViewSpec = {
    width,
    height,
    fovDeg: input.fovDeg,
    centerX: centre.x,
    centerY: centre.y,
  };
  const tanV = Math.tan((input.fovDeg * Math.PI) / 180 / 2);
  const tanH = tanV * (width / height);

  let target: Vec3 = input.baseTarget;

  const search = (t: Vec3): { distance: number; fits: boolean } => {
    const at = (d: number): OrbitPose => ({
      target: t,
      yaw: input.yaw,
      pitch: input.pitch,
      distance: d,
    });
    if (!poseFits(input, at(input.maxDistance), view))
      return { distance: input.maxDistance, fits: false };
    let lo = input.minDistance;
    let hi = input.maxDistance;
    for (let i = 0; i < 26; i += 1) {
      const mid = (lo + hi) / 2;
      if (poseFits(input, at(mid), view)) hi = mid;
      else lo = mid;
    }
    return { distance: hi, fits: true };
  };

  for (let iteration = 0; iteration < 4; iteration += 1) {
    const { distance } = search(target);
    // Recentre: move the target so the board's projected bounds are centred on the optical centre.
    const pose: OrbitPose = {
      target,
      yaw: input.yaw,
      pitch: input.pitch,
      distance,
    };
    const basis = basisFor(pose);
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const point of input.points) {
      const p = projectPoint(point, pose, view, basis);
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
    }
    const dxPx = (minX + maxX) / 2 - centre.x;
    const dyPx = (minY + maxY) / 2 - centre.y;
    if (Math.abs(dxPx) < 0.5 && Math.abs(dyPx) < 0.5) break;
    const sx = (dxPx / (width / 2)) * tanH * distance;
    const sy = (-dyPx / (height / 2)) * tanV * distance;
    target = {
      x: target.x + basis.right.x * sx + basis.up.x * sy,
      y: target.y + basis.right.y * sx + basis.up.y * sy,
      z: target.z + basis.right.z * sx + basis.up.z * sy,
    };
  }

  // Final verification pass after the last recentring.
  const final = search(target);
  return {
    target,
    distance: final.distance,
    centerX: centre.x,
    centerY: centre.y,
    offsetX: width / 2 - centre.x,
    offsetY: height / 2 - centre.y,
    fits: final.fits,
  };
}

/** How much of the HUD insets is used to place the optical centre, from the full insets down to a plain screen centre. */
const CENTRE_BLENDS = [1, 0.75, 0.5, 0.25, 0] as const;
/** A candidate must be this much closer to win: ties keep the more HUD-aware centre. */
const CENTRE_GAIN = 0.985;

function scaleInsets(insets: ScreenInsets, k: number): ScreenInsets {
  return {
    top: insets.top * k,
    right: insets.right * k,
    bottom: insets.bottom * k,
    left: insets.left * k,
  };
}

/**
 * Frames the board as large as the viewport allows without touching the HUD. The optical centre normally sits in
 * the middle of the free region between the HUD bars, but when the board is limited by height that wastes pixels on
 * one side (the bars are rarely the same height). So a few centres between "centred in the free region" and "centred
 * on the screen" are tried, and the closest fitting camera wins. Obstacles are enforced for every candidate, so a
 * tighter fit can never overlap the interface.
 */
export function computeFraming(input: FramingInput): FramingResult {
  let best = frameWithInsets(input, input.insets);
  for (const k of CENTRE_BLENDS) {
    if (k === 1) continue;
    const candidate = frameWithInsets(input, scaleInsets(input.insets, k));
    if (
      candidate.fits &&
      (!best.fits || candidate.distance < best.distance * CENTRE_GAIN)
    )
      best = candidate;
  }
  return best;
}
