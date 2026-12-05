/**
 * Frame-rate independent camera path maths shared by the restoration
 * cinematic and the guided tours: easing, centripetal Catmull-Rom splines with
 * arc-length lookup, and a smooth "shot" blend between two camera framings.
 * Pure functions on plain vectors so they are unit tested without three.js.
 */

export type Vec3 = { readonly x: number; readonly y: number; readonly z: number };
export type MutableVec3 = { x: number; y: number; z: number };

export function vec(x: number, y: number, z: number): MutableVec3 {
  return { x, y, z };
}

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function easeInOutSine(t: number): number {
  return -(Math.cos(Math.PI * clamp(t, 0, 1)) - 1) / 2;
}

export function easeInOutCubic(t: number): number {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

export function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - clamp(t, 0, 1), 3);
}

export function lerpVec(a: Vec3, b: Vec3, t: number, out: MutableVec3 = vec(0, 0, 0)): MutableVec3 {
  out.x = a.x + (b.x - a.x) * t;
  out.y = a.y + (b.y - a.y) * t;
  out.z = a.z + (b.z - a.z) * t;
  return out;
}

export function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/** Exponential approach that behaves the same at 30 or 144 frames per second. */
export function dampFactor(lambda: number, dt: number): number {
  return 1 - Math.exp(-lambda * Math.max(0, dt));
}

/** Caps a frame's delta so a stalled tab never teleports the camera. */
export const MAX_FRAME_DT = 0.1;

export function boundedDt(dt: number): number {
  return Number.isFinite(dt) ? clamp(dt, 0, MAX_FRAME_DT) : 0;
}

function knot(t: number, a: Vec3, b: Vec3): number {
  // Centripetal parameterisation (alpha 0.5): no cusps or overshoot loops on uneven spacing.
  return t + Math.max(1e-4, Math.sqrt(distance(a, b)));
}

/** Centripetal Catmull-Rom point between p1 and p2 at u ∈ [0, 1]. */
export function catmullRom(p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3, u: number, out: MutableVec3 = vec(0, 0, 0)): MutableVec3 {
  const t0 = 0;
  const t1 = knot(t0, p0, p1);
  const t2 = knot(t1, p1, p2);
  const t3 = knot(t2, p2, p3);
  const t = t1 + (t2 - t1) * clamp(u, 0, 1);
  const axis = (k: 'x' | 'y' | 'z'): number => {
    const a1 = ((t1 - t) / (t1 - t0)) * p0[k] + ((t - t0) / (t1 - t0)) * p1[k];
    const a2 = ((t2 - t) / (t2 - t1)) * p1[k] + ((t - t1) / (t2 - t1)) * p2[k];
    const a3 = ((t3 - t) / (t3 - t2)) * p2[k] + ((t - t2) / (t3 - t2)) * p3[k];
    const b1 = ((t2 - t) / (t2 - t0)) * a1 + ((t - t0) / (t2 - t0)) * a2;
    const b2 = ((t3 - t) / (t3 - t1)) * a2 + ((t - t1) / (t3 - t1)) * a3;
    return ((t2 - t) / (t2 - t1)) * b1 + ((t - t1) / (t2 - t1)) * b2;
  };
  out.x = axis('x');
  out.y = axis('y');
  out.z = axis('z');
  return out;
}

/** A spline through every point (it passes exactly through each one), sampled by segment and local parameter. */
export class CameraSpline {
  private readonly points: readonly Vec3[];

  constructor(points: readonly Vec3[]) {
    if (points.length === 0) throw new Error('CameraSpline needs at least one point');
    this.points = points;
  }

  get segments(): number {
    return Math.max(0, this.points.length - 1);
  }

  point(index: number): Vec3 {
    const p = this.points[clamp(index, 0, this.points.length - 1)];
    if (!p) throw new Error('missing point');
    return p;
  }

  /** Position on segment `index` (from point index to index + 1) at local u. */
  sample(index: number, u: number, out: MutableVec3 = vec(0, 0, 0)): MutableVec3 {
    const n = this.points.length;
    if (n === 1) {
      const only = this.point(0);
      out.x = only.x;
      out.y = only.y;
      out.z = only.z;
      return out;
    }
    const i = clamp(Math.floor(index), 0, n - 2);
    const p1 = this.point(i);
    const p2 = this.point(i + 1);
    // Phantom end points continue the first and last segments straight on.
    const p0 = i > 0 ? this.point(i - 1) : vec(2 * p1.x - p2.x, 2 * p1.y - p2.y, 2 * p1.z - p2.z);
    const p3 = i + 2 < n ? this.point(i + 2) : vec(2 * p2.x - p1.x, 2 * p2.y - p1.y, 2 * p2.z - p1.z);
    return catmullRom(p0, p1, p2, p3, u, out);
  }

  /** Approximate length of one segment. */
  segmentLength(index: number, steps = 16): number {
    let length = 0;
    const a = vec(0, 0, 0);
    const b = vec(0, 0, 0);
    this.sample(index, 0, a);
    for (let s = 1; s <= steps; s += 1) {
      this.sample(index, s / steps, b);
      length += distance(a, b);
      a.x = b.x;
      a.y = b.y;
      a.z = b.z;
    }
    return length;
  }
}

/** One framing: where the eye is, what it looks at and the vertical field of view. */
export type CameraShot = { readonly eye: Vec3; readonly look: Vec3; readonly fov: number };
export type MutableShot = { eye: MutableVec3; look: MutableVec3; fov: number };

export function createShot(): MutableShot {
  return { eye: vec(0, 0, 0), look: vec(0, 0, 0), fov: 40 };
}

/** Eased blend between two framings (used to enter and leave every director mode without a jump). */
export function blendShots(a: CameraShot, b: CameraShot, t: number, out: MutableShot = createShot()): MutableShot {
  const k = easeInOutCubic(t);
  lerpVec(a.eye, b.eye, k, out.eye);
  lerpVec(a.look, b.look, k, out.look);
  out.fov = a.fov + (b.fov - a.fov) * k;
  return out;
}

/** Pitch of a framing (radians, negative looks down). Used to keep shots away from extreme angles. */
export function shotPitch(shot: CameraShot): number {
  const dx = shot.look.x - shot.eye.x;
  const dy = shot.look.y - shot.eye.y;
  const dz = shot.look.z - shot.eye.z;
  return Math.atan2(dy, Math.hypot(dx, dz));
}
