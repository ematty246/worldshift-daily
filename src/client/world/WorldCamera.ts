import * as THREE from 'three';
import {
  CAMERA_LIMITS,
  boardFramingPoints,
  computeFraming,
  homeAngles,
  type ScreenInsets,
  type ScreenRect,
  type Vec3,
} from '../../shared/camera-framing';
import { FOCUS_FILL_X, FOCUS_FILL_Y, frameFocus } from '../../shared/focus-framing';
import type { DisposalManager } from '../utils/DisposalManager';
import { clamp, damp, dampAngle, easeInOutCubic } from '../utils/math';
import type { FrameInfo, Updatable } from '../systems/AnimationSystem';

export type CameraPose = {
  target: THREE.Vector3;
  yaw: number;
  /** Elevation above the horizon in radians. */
  pitch: number;
  distance: number;
};

/** Screen space the HUD occupies, reported by the HUD whenever its layout changes. */
export type HudLayout = {
  /** Panels that board geometry must never sit under. */
  readonly obstacles: readonly ScreenRect[];
  /** Bands at the screen edges; the board is centred in the space between them. */
  readonly insets: ScreenInsets;
};

/** The view to return to when Focus Camera mode ends. */
export type CameraRestore = { readonly pose: CameraPose; readonly followingHome: boolean };

type PointerRecord = { x: number; y: number; startX: number; startY: number; type: string; button: number };

type Transition = { from: CameraPose; to: CameraPose; t: number; duration: number; home: boolean };

const PITCH_MIN = CAMERA_LIMITS.pitchMin;
const PITCH_MAX = CAMERA_LIMITS.pitchMax;
const PAN_RADIUS = CAMERA_LIMITS.panRadius;
const DEFAULT_YAW = CAMERA_LIMITS.defaultYaw;
const DEFAULT_PITCH = CAMERA_LIMITS.defaultPitch;
const FOV = CAMERA_LIMITS.fovDeg;
const BOARD_POINTS = boardFramingPoints();
const FRAME_MARGIN = 8;
const EMPTY_LAYOUT: HudLayout = { obstacles: [], insets: { top: 0, right: 0, bottom: 0, left: 0 } };

function clonePose(pose: CameraPose): CameraPose {
  return { target: pose.target.clone(), yaw: pose.yaw, pitch: pose.pitch, distance: pose.distance };
}

function toVector(v: Vec3): THREE.Vector3 {
  return new THREE.Vector3(v.x, v.y, v.z);
}

/**
 * Constrained orbit rig with damping, pinch/scroll zoom, panning and eased
 * focus transitions. It also classifies gestures so a drag never becomes a tap,
 * and frames the board around the HUD (see `reframe`).
 */
export class WorldCamera implements Updatable {
  readonly camera: THREE.PerspectiveCamera;
  private readonly current: CameraPose;
  private readonly desired: CameraPose;
  private home: CameraPose;
  private readonly minDistance: number = CAMERA_LIMITS.minDistance;
  private maxDistance = 48;
  private transition: Transition | null = null;
  /** True until the player orbits, zooms, pans or focuses; while true, reframing moves the camera. */
  private followingHome = true;
  private framed = false;
  private layout: HudLayout = EMPTY_LAYOUT;
  private readonly offset = { x: 0, y: 0, targetX: 0, targetY: 0 };
  private readonly pointers = new Map<number, PointerRecord>();
  private gestureMoved = false;
  private gestureMulti = false;
  private gestureStart = 0;
  private pinchDistance = 0;
  private pinchMid = new THREE.Vector2();
  private width = 1;
  private height = 1;
  /** Focus Camera mode: the island's geometry points to keep framed (re-framed on resize and rotation until the player moves the camera). */
  private focusFrame: { readonly points: readonly Vec3[]; userMoved: boolean } | null = null;
  /** Phase 7E: while the camera director owns the camera, the orbit rig keeps its pose but never moves the camera or reads input. */
  private directed = false;

  onTap: (clientX: number, clientY: number) => void = () => {};
  onHover: (clientX: number, clientY: number) => void = () => {};
  onHoverEnd: () => void = () => {};
  onUserInteract: () => void = () => {};

  constructor(
    private readonly element: HTMLElement,
    disposal: DisposalManager,
  ) {
    this.camera = new THREE.PerspectiveCamera(FOV, 1, CAMERA_LIMITS.near, 600);
    this.home = { target: new THREE.Vector3(), yaw: DEFAULT_YAW, pitch: DEFAULT_PITCH, distance: 30 };
    this.current = clonePose(this.home);
    this.desired = clonePose(this.home);

    disposal.listen(element, 'pointerdown', this.handlePointerDown);
    disposal.listen(element, 'pointermove', this.handlePointerMove);
    disposal.listen(element, 'pointerup', this.handlePointerUp);
    disposal.listen(element, 'pointercancel', this.handlePointerCancel);
    disposal.listen(element, 'pointerleave', () => this.onHoverEnd());
    disposal.listen(element, 'wheel', this.handleWheel, { passive: false });
    disposal.listen(element, 'contextmenu', (event) => event.preventDefault());
  }

  resize(width: number, height: number): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
    this.reframe();
    this.refocus();
  }

  /** Called by the HUD whenever panels open, close or change size. */
  setHudLayout(layout: HudLayout): void {
    this.layout = layout;
    this.reframe();
    this.refocus();
  }

  /**
   * Viewport-aware framing: finds the closest home distance at which all nine
   * cells (rooftops, port bays and the upper underside included) are on screen
   * and clear of every HUD panel, then centres the board in the free space.
   * The camera itself only moves while the player has not taken manual control;
   * otherwise only the Reset Camera target is updated.
   */
  private reframe(): void {
    const angles = homeAngles(this.width, this.height);
    const result = computeFraming({
      width: this.width,
      height: this.height,
      fovDeg: FOV,
      yaw: angles.yaw,
      pitch: angles.pitch,
      points: BOARD_POINTS,
      obstacles: this.layout.obstacles,
      insets: this.layout.insets,
      margin: FRAME_MARGIN,
      minDistance: 10,
      maxDistance: CAMERA_LIMITS.maxDistance,
      baseTarget: { x: 0, y: 0, z: 0 },
    });
    const home: CameraPose = {
      target: toVector(result.target),
      yaw: angles.yaw,
      pitch: angles.pitch,
      distance: result.distance,
    };
    const changed =
      !this.framed ||
      Math.abs(home.distance - this.home.distance) > 0.15 ||
      home.target.distanceTo(this.home.target) > 0.05;
    this.home = home;
    this.maxDistance = Math.min(CAMERA_LIMITS.maxDistance, Math.max(home.distance * 1.4, home.distance + 8));
    this.offset.targetX = result.offsetX;
    this.offset.targetY = result.offsetY;

    if (!this.framed) {
      // First layout: place the camera directly, without animation.
      this.framed = true;
      this.offset.x = result.offsetX;
      this.offset.y = result.offsetY;
      this.applyViewOffset();
      this.jumpTo(home);
      return;
    }
    if (!changed) return;
    if (this.transition?.home) {
      // Retarget an in-flight return-to-home (e.g. the intro) instead of restarting it.
      this.transition.to = clonePose(home);
    } else if (this.followingHome && !this.transition) {
      this.transitionTo(home, 0.45, true);
    } else {
      this.desired.distance = clamp(this.desired.distance, this.minDistance, this.maxDistance);
    }
  }

  private applyViewOffset(): void {
    const { x, y } = this.offset;
    if (Math.abs(x) > 0.5 || Math.abs(y) > 0.5) {
      this.camera.setViewOffset(this.width, this.height, x, y, this.width, this.height);
    } else {
      this.camera.clearViewOffset();
    }
    this.camera.updateProjectionMatrix();
  }

  /** Hands the camera to (or takes it back from) the camera director. Gestures in progress are dropped. */
  setDirected(directed: boolean): void {
    if (directed === this.directed) return;
    this.directed = directed;
    for (const id of this.pointers.keys()) if (this.element.hasPointerCapture(id)) this.element.releasePointerCapture(id);
    this.pointers.clear();
    this.gestureMoved = false;
    this.gestureMulti = false;
    if (!directed) {
      // Back to the rig's own optics.
      this.camera.fov = FOV;
      this.camera.near = CAMERA_LIMITS.near;
      this.camera.up.set(0, 1, 0);
      this.camera.updateProjectionMatrix();
      this.applyPose();
    }
  }

  get isDirected(): boolean {
    return this.directed;
  }

  getCurrentPose(): CameraPose {
    return clonePose(this.current);
  }

  /** Eye and look point of a pose (the director blends to and from the orbit view with these). */
  poseShot(pose: CameraPose, eye: THREE.Vector3, look: THREE.Vector3): void {
    const { target, yaw, pitch, distance } = pose;
    eye.set(target.x + Math.cos(pitch) * Math.sin(yaw) * distance, target.y + Math.sin(pitch) * distance, target.z + Math.cos(pitch) * Math.cos(yaw) * distance);
    look.copy(target);
  }

  /** Where the orbit rig is heading (its settled view). */
  getDesiredPose(): CameraPose {
    return clonePose(this.desired);
  }

  /** Field of view the orbit rig uses. */
  get baseFov(): number {
    return FOV;
  }

  getHomePose(): CameraPose {
    return clonePose(this.home);
  }

  /** Places the camera immediately (used to start the intro). */
  jumpTo(pose: CameraPose): void {
    Object.assign(this.current, clonePose(pose));
    Object.assign(this.desired, clonePose(pose));
    this.transition = null;
    this.applyPose();
  }

  transitionTo(pose: CameraPose, duration: number, home = false): void {
    if (duration <= 0) {
      Object.assign(this.desired, clonePose(pose));
      this.transition = null;
      return;
    }
    this.transition = { from: clonePose(this.desired), to: clonePose(pose), t: 0, duration, home };
  }

  /** Eases back to the framed home view and resumes automatic reframing. */
  goHome(duration: number): void {
    this.followingHome = true;
    this.transitionTo(this.home, duration, true);
  }

  reset(reducedMotion: boolean): void {
    this.focusFrame = null;
    this.goHome(reducedMotion ? 0 : 1.1);
  }

  focusOn(point: THREE.Vector3, reducedMotion: boolean): void {
    this.followingHome = false;
    const pose: CameraPose = {
      target: new THREE.Vector3(point.x, 0.1, point.z),
      yaw: this.desired.yaw,
      pitch: clamp(this.desired.pitch, 0.6, 0.95),
      distance: clamp(this.home.distance * 0.42, 9, 16),
    };
    this.transitionTo(pose, reducedMotion ? 0 : 0.9);
  }

  // ---- Focus Camera mode (phones) ----

  /** The view as it is heading now: what Focus Camera mode returns to. */
  captureRestore(): CameraRestore {
    return { pose: clonePose(this.transition ? this.transition.to : this.desired), followingHome: this.followingHome };
  }

  /**
   * Close-up on one island, from its own geometry: its footprint fills about 98% of the usable width (95% of the height in
   * landscape) and tall structures stay in. Neighbouring islands may be cut off. Yaw and pitch are kept,
   * only the target and distance change. Manual orbit and zoom still work afterwards.
   */
  focusIsland(points: readonly Vec3[], reducedMotion: boolean): void {
    this.followingHome = false;
    this.focusFrame = { points, userMoved: false };
    this.applyFocusFrame(reducedMotion ? 0 : 0.9);
  }

  /** Leaves Focus Camera mode and eases back to the view remembered when it began. */
  restoreView(restore: CameraRestore, reducedMotion: boolean): void {
    this.focusFrame = null;
    this.followingHome = restore.followingHome;
    const duration = reducedMotion ? 0 : 0.9;
    // A board that was following the framed home view returns to the home view of the screen as it is now.
    if (restore.followingHome) this.transitionTo(this.home, duration, true);
    else this.transitionTo(restore.pose, duration);
  }

  /** Leaves Focus Camera mode without moving the camera (Reset Camera or a cleared selection takes over). */
  endFocus(): void {
    this.focusFrame = null;
  }

  private applyFocusFrame(duration: number): void {
    const focus = this.focusFrame;
    if (!focus) return;
    const base = this.transition ? this.transition.to : this.desired;
    const result = frameFocus({
      width: this.width,
      height: this.height,
      fovDeg: FOV,
      yaw: base.yaw,
      pitch: base.pitch,
      points: focus.points,
      insets: this.layout.insets,
      fractionX: FOCUS_FILL_X,
      fractionY: FOCUS_FILL_Y,
      minDistance: this.minDistance,
      maxDistance: CAMERA_LIMITS.maxDistance,
    });
    this.transitionTo({ target: toVector(result.target), yaw: base.yaw, pitch: base.pitch, distance: result.distance }, duration);
  }

  /** A new screen size, a rotation or a HUD change while focused keeps the island framed, unless the player has taken the camera. */
  private refocus(): void {
    if (this.focusFrame && !this.focusFrame.userMoved) this.applyFocusFrame(0.35);
  }

  /** Absolute distance limit; the intro and the cloud-safety envelope both respect it. */
  getMaxDistance(): number {
    return CAMERA_LIMITS.maxDistance;
  }

  isTransitioning(): boolean {
    return this.transition !== null;
  }

  // ---- Programmatic controls (keyboard / buttons) ----
  orbit(deltaYaw: number, deltaPitch: number): void {
    if (this.directed) return;
    this.cancelTransition();
    this.desired.yaw += deltaYaw;
    this.desired.pitch = clamp(this.desired.pitch + deltaPitch, PITCH_MIN, PITCH_MAX);
  }

  zoom(factor: number): void {
    if (this.directed) return;
    this.cancelTransition();
    this.desired.distance = clamp(this.desired.distance * factor, this.minDistance, this.maxDistance);
  }

  pan(dx: number, dy: number): void {
    if (this.directed) return;
    this.cancelTransition();
    const scale = this.desired.distance * 0.0016;
    const right = new THREE.Vector3(Math.cos(this.desired.yaw), 0, -Math.sin(this.desired.yaw));
    const forward = new THREE.Vector3(-Math.sin(this.desired.yaw), 0, -Math.cos(this.desired.yaw));
    this.desired.target.addScaledVector(right, -dx * scale).addScaledVector(forward, dy * scale);
    const flat = new THREE.Vector2(this.desired.target.x, this.desired.target.z);
    if (flat.length() > PAN_RADIUS) {
      flat.setLength(PAN_RADIUS);
      this.desired.target.x = flat.x;
      this.desired.target.z = flat.y;
    }
  }

  /**
   * A gentle, programmatic nudge that keeps the phone's radial menu on screen: it eases the distance by `distanceFactor`
   * and pans by (dx, dy) drag-pixels, and never interrupts a transition or counts as the player touching the camera.
   * Returns false (and does nothing) while a transition or a directed shot owns the camera.
   */
  ease(distanceFactor: number, dx: number, dy: number): boolean {
    if (this.directed || this.transition) return false;
    this.desired.distance = clamp(this.desired.distance * distanceFactor, this.minDistance, this.maxDistance);
    const scale = this.desired.distance * 0.0016;
    const right = new THREE.Vector3(Math.cos(this.desired.yaw), 0, -Math.sin(this.desired.yaw));
    const forward = new THREE.Vector3(-Math.sin(this.desired.yaw), 0, -Math.cos(this.desired.yaw));
    this.desired.target.addScaledVector(right, -dx * scale).addScaledVector(forward, dy * scale);
    const flat = new THREE.Vector2(this.desired.target.x, this.desired.target.z);
    if (flat.length() > PAN_RADIUS) {
      flat.setLength(PAN_RADIUS);
      this.desired.target.x = flat.x;
      this.desired.target.z = flat.y;
    }
    return true;
  }

  private cancelTransition(): void {
    this.transition = null;
    this.followingHome = false;
    if (this.focusFrame) this.focusFrame.userMoved = true;
    this.onUserInteract();
  }

  update(frame: FrameInfo): void {
    const { dt } = frame;
    // Ease the optical centre when panels open or close instead of snapping the image.
    const dx = this.offset.targetX - this.offset.x;
    const dy = this.offset.targetY - this.offset.y;
    if (dx !== 0 || dy !== 0) {
      const settle = frame.reducedMotion || (Math.abs(dx) < 0.25 && Math.abs(dy) < 0.25);
      this.offset.x = settle ? this.offset.targetX : damp(this.offset.x, this.offset.targetX, 8, dt);
      this.offset.y = settle ? this.offset.targetY : damp(this.offset.y, this.offset.targetY, 8, dt);
      this.applyViewOffset();
    }

    if (this.transition) {
      const tr = this.transition;
      tr.t = Math.min(1, tr.t + dt / tr.duration);
      const k = easeInOutCubic(tr.t);
      this.desired.target.lerpVectors(tr.from.target, tr.to.target, k);
      this.desired.yaw = tr.from.yaw + (tr.to.yaw - tr.from.yaw) * k;
      this.desired.pitch = tr.from.pitch + (tr.to.pitch - tr.from.pitch) * k;
      this.desired.distance = tr.from.distance + (tr.to.distance - tr.from.distance) * k;
      if (tr.t >= 1) this.transition = null;
    }
    const lambda = this.transition ? 14 : 9;
    this.current.target.x = damp(this.current.target.x, this.desired.target.x, lambda, dt);
    this.current.target.y = damp(this.current.target.y, this.desired.target.y, lambda, dt);
    this.current.target.z = damp(this.current.target.z, this.desired.target.z, lambda, dt);
    this.current.yaw = dampAngle(this.current.yaw, this.desired.yaw, lambda, dt);
    this.current.pitch = damp(this.current.pitch, this.desired.pitch, lambda, dt);
    this.current.distance = damp(this.current.distance, this.desired.distance, lambda, dt);
    if (!this.directed) this.applyPose();
  }

  private applyPose(): void {
    if (this.directed) return;
    const { target, yaw, pitch, distance } = this.current;
    this.camera.position.set(
      target.x + Math.cos(pitch) * Math.sin(yaw) * distance,
      target.y + Math.sin(pitch) * distance,
      target.z + Math.cos(pitch) * Math.cos(yaw) * distance,
    );
    this.camera.lookAt(target);
  }

  // ---- Pointer handling ----
  private readonly handlePointerDown = (event: PointerEvent): void => {
    if (this.directed) return;
    if (event.pointerType === 'mouse' && event.button > 2) return;
    this.element.setPointerCapture(event.pointerId);
    this.pointers.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
      startX: event.clientX,
      startY: event.clientY,
      type: event.pointerType,
      button: event.button,
    });
    if (this.pointers.size === 1) {
      this.gestureMoved = false;
      this.gestureMulti = false;
      this.gestureStart = performance.now();
    } else {
      this.gestureMulti = true;
      this.beginPinch();
    }
  };

  private beginPinch(): void {
    const [a, b] = [...this.pointers.values()];
    if (!a || !b) return;
    this.pinchDistance = Math.hypot(a.x - b.x, a.y - b.y);
    this.pinchMid.set((a.x + b.x) / 2, (a.y + b.y) / 2);
  }

  private readonly handlePointerMove = (event: PointerEvent): void => {
    const record = this.pointers.get(event.pointerId);
    if (!record) {
      if (this.directed) return;
      if (event.pointerType === 'mouse' && event.buttons === 0) this.onHover(event.clientX, event.clientY);
      return;
    }
    const dx = event.clientX - record.x;
    const dy = event.clientY - record.y;
    record.x = event.clientX;
    record.y = event.clientY;
    const threshold = record.type === 'mouse' ? 5 : 10;
    if (Math.hypot(record.x - record.startX, record.y - record.startY) > threshold) this.gestureMoved = true;
    if (!this.gestureMoved && !this.gestureMulti) return;

    if (this.pointers.size >= 2) {
      const [a, b] = [...this.pointers.values()];
      if (!a || !b) return;
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      const mid = new THREE.Vector2((a.x + b.x) / 2, (a.y + b.y) / 2);
      if (this.pinchDistance > 0 && distance > 0) this.zoom(this.pinchDistance / distance);
      this.pan(mid.x - this.pinchMid.x, mid.y - this.pinchMid.y);
      this.pinchDistance = distance;
      this.pinchMid.copy(mid);
      return;
    }
    const panning = record.button === 2 || record.button === 1 || event.shiftKey;
    if (panning) this.pan(dx, dy);
    else this.orbit((-dx / this.width) * Math.PI * 1.4, (dy / this.height) * Math.PI * 0.7);
  };

  private readonly handlePointerUp = (event: PointerEvent): void => {
    const record = this.pointers.get(event.pointerId);
    this.pointers.delete(event.pointerId);
    if (this.element.hasPointerCapture(event.pointerId)) this.element.releasePointerCapture(event.pointerId);
    if (!record) return;
    if (this.pointers.size === 1) this.beginPinch();
    const quick = performance.now() - this.gestureStart < 650;
    if (this.pointers.size === 0 && !this.gestureMoved && !this.gestureMulti && quick && record.button === 0) {
      this.onTap(event.clientX, event.clientY);
    }
  };

  private readonly handlePointerCancel = (event: PointerEvent): void => {
    this.pointers.delete(event.pointerId);
    this.gestureMulti = true;
  };

  private readonly handleWheel = (event: WheelEvent): void => {
    event.preventDefault();
    if (this.directed) return;
    const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
    this.zoom(Math.exp(clamp(delta, -120, 120) * 0.0015));
  };
}
