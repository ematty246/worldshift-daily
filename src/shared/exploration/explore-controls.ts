import { boundedDt, clamp } from '../cinematic/camera-path.ts';
import { EYE_HEIGHT, eyeGround, recover, walk, type WalkPoint, type WalkWorld } from './island-walk.ts';

/**
 * Phase 7E.1: device-independent exploration input and the ground-level
 * walker. Keyboard (WASD / arrows / Shift), mouse drag or pointer-lock look,
 * and a touch joystick plus touch-drag look all feed the same state; the
 * walker turns it into frame-rate independent, collision-checked movement in
 * island-local space.
 */

export type MoveKey = 'forward' | 'back' | 'left' | 'right' | 'sprint';

const KEY_MAP: Readonly<Record<string, MoveKey>> = {
  KeyW: 'forward',
  ArrowUp: 'forward',
  KeyS: 'back',
  ArrowDown: 'back',
  KeyA: 'left',
  ArrowLeft: 'left',
  KeyD: 'right',
  ArrowRight: 'right',
  ShiftLeft: 'sprint',
  ShiftRight: 'sprint',
};

/** The movement a keyboard `code` controls, or null (the key is then left to the page). */
export function moveKeyFor(code: string): MoveKey | null {
  return KEY_MAP[code] ?? null;
}

/** Joystick deflection from a drag: unit-clamped, with a small dead zone. `y` is forward-positive. */
export function joystickVector(startX: number, startY: number, x: number, y: number, radius: number, out: { x: number; y: number } = { x: 0, y: 0 }): { x: number; y: number } {
  const r = Math.max(1, radius);
  const dx = (x - startX) / r;
  const dy = (startY - y) / r;
  const len = Math.hypot(dx, dy);
  const dead = 0.12;
  if (!Number.isFinite(len) || len < dead) {
    out.x = 0;
    out.y = 0;
    return out;
  }
  // Unit direction scaled so the response starts at zero just outside the dead zone and tops out at the rim.
  const scaled = (Math.min(1, len) - dead) / (1 - dead);
  out.x = (dx / len) * scaled;
  out.y = (dy / len) * scaled;
  return out;
}

/** Radians of look per pixel of drag (mouse or touch) and per pointer-lock count. */
export const LOOK_SENSITIVITY = { drag: 0.0055, touch: 0.0075, locked: 0.0026 } as const;
export const PITCH_LIMIT = 1.05;

/** Every input source, merged. Touch, keyboard and mouse may all be active at once. */
export class ExploreInput {
  private readonly keys = new Set<MoveKey>();
  readonly joystick = { active: false, x: 0, y: 0 };
  private yawDelta = 0;
  private pitchDelta = 0;

  press(key: MoveKey): void {
    this.keys.add(key);
  }

  release(key: MoveKey): void {
    this.keys.delete(key);
  }

  isPressed(key: MoveKey): boolean {
    return this.keys.has(key);
  }

  setJoystick(active: boolean, x = 0, y = 0): void {
    this.joystick.active = active;
    this.joystick.x = active ? clamp(x, -1, 1) : 0;
    this.joystick.y = active ? clamp(y, -1, 1) : 0;
  }

  /** Adds a look gesture in pixels (drag) or counts (pointer lock). */
  look(dx: number, dy: number, sensitivity: number): void {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    this.yawDelta -= dx * sensitivity;
    this.pitchDelta -= dy * sensitivity;
  }

  /** Movement wanted this frame: forward and strafe in −1…1 plus sprint. */
  intent(): { forward: number; strafe: number; sprint: boolean } {
    let forward = (this.keys.has('forward') ? 1 : 0) - (this.keys.has('back') ? 1 : 0);
    let strafe = (this.keys.has('right') ? 1 : 0) - (this.keys.has('left') ? 1 : 0);
    if (this.joystick.active) {
      forward += this.joystick.y;
      strafe += this.joystick.x;
    }
    const len = Math.hypot(forward, strafe);
    if (len > 1) {
      forward /= len;
      strafe /= len;
    }
    return { forward, strafe, sprint: this.keys.has('sprint') };
  }

  /** Look change accumulated since the last call (then cleared). */
  takeLook(): { yaw: number; pitch: number } {
    const out = { yaw: this.yawDelta, pitch: this.pitchDelta };
    this.yawDelta = 0;
    this.pitchDelta = 0;
    return out;
  }

  /** Lost focus, hidden page, cancelled touch, mode exit: nothing keeps moving on its own. */
  clear(): void {
    this.keys.clear();
    this.setJoystick(false);
    this.yawDelta = 0;
    this.pitchDelta = 0;
  }
}

export const WALK_SPEED = 0.32;
export const SPRINT_SPEED = 0.62;

export type WalkerFrame = {
  /** Island-local eye and look target. */
  readonly eye: { x: number; y: number; z: number };
  readonly look: { x: number; y: number; z: number };
  readonly moving: boolean;
  readonly blocked: boolean;
  /** Distance walked this frame (footstep hook). */
  readonly stride: number;
};

/** First-person walker on one island. */
export class Walker {
  readonly position: WalkPoint;
  yaw: number;
  pitch = -0.08;
  private groundY: number;
  private bobPhase = 0;
  /** While set the walker rides the elevator car: held at its middle, feet on the car's floor, looking around but not walking. */
  private ride: { x: number; z: number; y: number } | null = null;
  private readonly frameOut = { eye: { x: 0, y: 0, z: 0 }, look: { x: 0, y: 0, z: 0 }, moving: false, blocked: false, stride: 0 };

  /** The island being walked. Replaced when the walker crosses a bridge (`transfer`). */
  world: WalkWorld;

  constructor(world: WalkWorld, start?: { x: number; z: number; yaw: number }) {
    this.world = world;
    const s = start ?? { x: world.entrance.x, z: world.entrance.z, yaw: world.entrance.heading };
    this.position = { x: s.x, z: s.z };
    this.yaw = s.yaw;
    recover(world, this.position);
    this.groundY = eyeGround(world, this.position.x, this.position.z, this.position.y);
  }

  /**
   * Phase 7G.1.3: carries the walker onto another island's walk world, at the same place (given in that island's
   * frame) and the same height, without touching the smoothed eye height: the camera never jumps.
   */
  transfer(world: WalkWorld, pose: { x: number; z: number; y: number; yaw: number }): void {
    this.world = world;
    this.position.x = pose.x;
    this.position.z = pose.z;
    this.position.y = pose.y;
    this.yaw = pose.yaw;
    recover(world, this.position);
    // The smoothed eye height is kept: both sides of a bridge share the same deck, so the camera does not move.
  }

  /** Puts the walker on the ground at a place (island-local), forgetting any deck, stair or bridge they were on. Keeps their heading. */
  placeOnGround(x: number, z: number): void {
    this.ride = null;
    this.position.x = x;
    this.position.z = z;
    delete this.position.y;
    recover(this.world, this.position);
    this.groundY = eyeGround(this.world, this.position.x, this.position.z, this.position.y);
  }

  /** True while held in the elevator car. */
  get riding(): boolean {
    return this.ride !== null;
  }

  /**
   * Holds the walker in the elevator car for this frame (call every frame of a ride): the walker slides to the middle of the
   * car and stands on its floor at height `y`, however the player moves the controls.
   */
  holdInCar(x: number, z: number, y: number): void {
    this.ride = { x, z, y };
  }

  /** The ride is over: the walker stands where the car stopped, on the deck (`deckY`) or on the ground (`null`), free to walk again. */
  leaveCar(deckY: number | null): void {
    if (!this.ride) return;
    this.position.x = this.ride.x;
    this.position.z = this.ride.z;
    this.ride = null;
    if (deckY === null) delete this.position.y;
    else this.position.y = deckY;
    recover(this.world, this.position);
    this.groundY = eyeGround(this.world, this.position.x, this.position.z, this.position.y);
  }

  /** Back to the island's entrance (also the stuck-camera recovery). */
  returnToEntrance(): void {
    this.ride = null;
    this.position.x = this.world.entrance.x;
    this.position.z = this.world.entrance.z;
    // The entrance is on the ground: forget any deck or stair the walker was standing on.
    delete this.position.y;
    this.yaw = this.world.entrance.heading;
    this.pitch = -0.08;
    recover(this.world, this.position);
    this.groundY = eyeGround(this.world, this.position.x, this.position.z, this.position.y);
  }

  update(dtIn: number, input: ExploreInput, reducedMotion: boolean): WalkerFrame {
    const dt = boundedDt(dtIn);
    const look = input.takeLook();
    this.yaw += look.yaw;
    this.pitch = clamp(this.pitch + look.pitch, -PITCH_LIMIT, PITCH_LIMIT);
    if (this.ride) return this.updateRide(dt);
    const intent = input.intent();
    const speed = (intent.sprint ? SPRINT_SPEED : WALK_SPEED) * dt;
    // Heading convention matches the civilization: yaw 0 looks toward +Z.
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    // Screen-right of a camera looking along (fx, fz) is (−fz, fx).
    const dx = (fx * intent.forward - fz * intent.strafe) * speed;
    const dz = (fz * intent.forward + fx * intent.strafe) * speed;
    const result = walk(this.world, this.position, dx, dz);
    // A position that is somehow invalid (it should never be) snaps to the nearest safe spot.
    recover(this.world, this.position);
    const ground = eyeGround(this.world, this.position.x, this.position.z, this.position.y);
    // Smooth height changes on steps and slopes (frame-rate independent).
    this.groundY += (ground - this.groundY) * (1 - Math.exp(-14 * dt));
    if (this.groundY < ground - 0.03) this.groundY = ground - 0.03;
    const moving = result.moved > 1e-5;
    if (moving && !reducedMotion) this.bobPhase += (result.moved / 0.09) * Math.PI;
    const bob = reducedMotion ? 0 : Math.sin(this.bobPhase) * 0.0035 * Math.min(1, result.moved / Math.max(1e-6, WALK_SPEED * dt));
    const out = this.frameOut;
    out.eye.x = this.position.x;
    out.eye.y = this.groundY + EYE_HEIGHT + bob;
    out.eye.z = this.position.z;
    const cp = Math.cos(this.pitch);
    out.look.x = out.eye.x + fx * cp;
    out.look.y = out.eye.y + Math.sin(this.pitch);
    out.look.z = out.eye.z + fz * cp;
    out.moving = moving;
    out.blocked = result.blocked;
    out.stride = result.moved;
    return out;
  }

  /** One frame in the elevator car: no walking, no collision, the eye follows the car's floor exactly. */
  private updateRide(dt: number): WalkerFrame {
    const ride = this.ride;
    const out = this.frameOut;
    if (!ride) return out;
    const k = 1 - Math.exp(-10 * dt);
    this.position.x += (ride.x - this.position.x) * k;
    this.position.z += (ride.z - this.position.z) * k;
    this.position.y = ride.y;
    this.groundY = ride.y;
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    out.eye.x = this.position.x;
    out.eye.y = ride.y + EYE_HEIGHT;
    out.eye.z = this.position.z;
    const cp = Math.cos(this.pitch);
    out.look.x = out.eye.x + fx * cp;
    out.look.y = out.eye.y + Math.sin(this.pitch);
    out.look.z = out.eye.z + fz * cp;
    out.moving = false;
    out.blocked = false;
    out.stride = 0;
    return out;
  }
}
