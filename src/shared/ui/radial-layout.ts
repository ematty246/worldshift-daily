/**
 * Radial island controls for phones: pure geometry, no DOM.
 *
 * One compact circular menu of exactly ten buttons surrounds the selected island, evenly spaced (36 degrees apart),
 * clockwise from the top. The island name and a short description sit above the circle. All numbers are relative to
 * the island's projected centre; `placeRadial` slides the whole menu so it stays inside the free screen area.
 */

export type RadialControlId = 'up' | 'right' | 'down' | 'left' | 'cw' | 'ccw' | 'info' | 'focus' | 'explore' | 'tour';

/** Clockwise from the top: the order of the ten operations around the circle. */
export const RADIAL_RING_ORDER: readonly RadialControlId[] = ['up', 'cw', 'right', 'focus', 'explore', 'down', 'tour', 'info', 'left', 'ccw'];

/** Movement and rotation change the puzzle: they stay on the circle but are disabled and muted once it is restored or the moves are spent. */
export const RADIAL_ACTION_IDS: readonly RadialControlId[] = ['up', 'right', 'down', 'left', 'ccw', 'cw'];

export type Point = { readonly x: number; readonly y: number };
export type Rect = { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number };
export type RadialSlot = { readonly id: RadialControlId; readonly x: number; readonly y: number };

/** The largest touch target; smaller ones are tried only when the screen is too small for it. */
export const MIN_TOUCH_TARGET = 44;
/** Touch targets the menu may shrink to, roomiest first. 36 is the floor: it keeps the 34 px visible buttons tappable. */
const HIT_SIZES = [44, 40, 36] as const;
/** Visible diameter of a button: 32 to 36 px. */
const MAX_VISIBLE = 36;
const MIN_VISIBLE = 32;
/** Gap between the island's rim and the inner edge of the buttons. */
const RIM_CLEARANCE = 8;
const MAX_RADIUS = 118;
/** Space between the label and the top of the highest visible button: the label sits right on the circle. */
const LABEL_GAP = 2;

const SLOT_COUNT = RADIAL_RING_ORDER.length;
const STEP_DEG = 360 / SLOT_COUNT;
const DEG = Math.PI / 180;

/** Smallest circle on which ten evenly spaced targets of `hit` px do not touch (adjacent centres are 2R sin 18 deg apart). */
export function minRadiusFor(hit: number): number {
  return Math.ceil(hit / (2 * Math.sin((STEP_DEG / 2) * DEG)));
}

export type RadialInput = {
  /** The island's on-screen radius in px. */
  readonly islandRadius: number;
  readonly labelWidth: number;
  readonly labelHeight: number;
  /** The free screen area the whole menu (label included) must fit. */
  readonly free: Rect;
};

export type RadialGeometry = {
  readonly slots: readonly RadialSlot[];
  /** Circle radius (centres of the buttons). */
  readonly radius: number;
  /** Touch target edge in px (36 to 44). */
  readonly hit: number;
  /** Visible button diameter in px (32 to 36). */
  readonly visible: number;
  /** Centre of the name and description label, above the circle. */
  readonly label: Point;
  /** Everything the menu occupies, relative to the island centre. */
  readonly bounds: Rect;
  /** The largest island radius that still sits clearly inside the circle at this size. */
  readonly maxIslandRadius: number;
  /** False when even the smallest menu is larger than the free area. */
  readonly fits: boolean;
};

function visibleFor(hit: number): number {
  return Math.max(MIN_VISIBLE, Math.min(MAX_VISIBLE, hit - 2));
}

function build(radius: number, hit: number, input: RadialInput, fits: boolean): RadialGeometry {
  const visible = visibleFor(hit);
  const slots = RADIAL_RING_ORDER.map((id, index) => {
    const angle = (-90 + index * STEP_DEG) * DEG;
    return { id, x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
  });
  const label: Point = { x: 0, y: -(radius + visible / 2 + LABEL_GAP + input.labelHeight / 2) };
  const reach = radius + hit / 2;
  const bounds: Rect = {
    left: Math.min(-reach, label.x - input.labelWidth / 2),
    right: Math.max(reach, label.x + input.labelWidth / 2),
    top: label.y - input.labelHeight / 2,
    bottom: reach,
  };
  return { slots, radius, hit, visible, label, bounds, maxIslandRadius: Math.max(0, radius - visible / 2 - RIM_CLEARANCE), fits };
}

/**
 * The menu for an island of the given on-screen size: as large as the island needs (its rim stays clear of the buttons)
 * but never larger than the free area allows, with the roomiest touch targets that fit.
 */
export function buildRadialGeometry(input: RadialInput): RadialGeometry {
  const freeWidth = input.free.right - input.free.left;
  const freeHeight = input.free.bottom - input.free.top;
  for (const hit of HIT_SIZES) {
    const minR = minRadiusFor(hit);
    const widest = (freeWidth - hit) / 2;
    const tallest = (freeHeight - input.labelHeight - LABEL_GAP - hit) / 2;
    const maxR = Math.min(widest, tallest, MAX_RADIUS);
    if (maxR < minR) continue;
    const wanted = input.islandRadius + visibleFor(hit) / 2 + RIM_CLEARANCE;
    return build(Math.min(Math.max(wanted, minR), maxR), hit, input, true);
  }
  const last = HIT_SIZES[HIT_SIZES.length - 1] ?? MIN_TOUCH_TARGET;
  return build(minRadiusFor(last), last, input, false);
}

export type RadialPlacement = {
  /** Slide applied to the menu so it stays inside the free area. */
  readonly offset: Point;
  /** How far the menu still sticks out after the slide (the camera is eased by this much). Zero in the normal case. */
  readonly overflow: Point;
};

function slide(low: number, high: number, free: number, size: number, maxShift: number): { shift: number; overflow: number } {
  // `low` is the smallest shift keeping the near edge inside, `high` the largest keeping the far edge inside.
  const wanted = size > free ? low : Math.min(Math.max(0, low), high);
  const shift = Math.min(Math.max(wanted, -maxShift), maxShift);
  return { shift, overflow: wanted - shift };
}

/**
 * Slides the menu into the free area. It never slides further than keeps the island inside the circle; whatever is left
 * over is reported as `overflow`, which the caller uses to ease the camera so the whole menu fits.
 */
export function placeRadial(geometry: RadialGeometry, anchor: Point, free: Rect): RadialPlacement {
  const b = geometry.bounds;
  // The island's centre must stay inside the circle: it may not be pushed further than the radius less the button.
  const maxShift = Math.max(0, geometry.radius - geometry.visible / 2 - 4);
  const x = slide(free.left - (anchor.x + b.left), free.right - (anchor.x + b.right), free.right - free.left, b.right - b.left, maxShift);
  const y = slide(free.top - (anchor.y + b.top), free.bottom - (anchor.y + b.bottom), free.bottom - free.top, b.bottom - b.top, maxShift);
  return { offset: { x: x.shift, y: y.shift }, overflow: { x: x.overflow, y: y.overflow } };
}

/** Whether two round touch targets overlap (their centres are closer than one target width). */
export function slotsOverlap(a: RadialSlot, b: RadialSlot, hit: number): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) < hit - 0.001;
}

// ------------------------------------------------------------------ screen coordinates

/** The canvas's box on the page (CSS px), as `getBoundingClientRect` reports it. */
export type StageRect = { readonly left: number; readonly top: number; readonly width: number; readonly height: number };
/** The page position of the overlay the menu is drawn in (the HUD), whose top-left is the menu's coordinate origin. */
export type OverlayOrigin = { readonly left: number; readonly top: number };

/**
 * Converts a projected point (normalised device coordinates, -1..1, y up) to CSS pixels inside the overlay. One
 * coordinate system: CSS pixels, never multiplied by devicePixelRatio (the renderer's pixel ratio only scales the
 * canvas's backing store, not its CSS box), and the stage's page offset is taken off exactly once.
 */
export function ndcToOverlay(ndcX: number, ndcY: number, stage: StageRect, overlay: OverlayOrigin): Point {
  return {
    x: (ndcX * 0.5 + 0.5) * stage.width + (stage.left - overlay.left),
    y: (-ndcY * 0.5 + 0.5) * stage.height + (stage.top - overlay.top),
  };
}

/**
 * Whether a projected island may carry the menu. A point that is not a number, an island with no size, one behind the
 * camera, or one whose centre is off the screen would put the menu at (0, 0) or clip it, so the menu hides instead.
 */
export function isUsableProjection(projection: { readonly x: number; readonly y: number; readonly radius: number; readonly visible: boolean }, size: { readonly width: number; readonly height: number }): boolean {
  if (!projection.visible) return false;
  if (!Number.isFinite(projection.x) || !Number.isFinite(projection.y) || !Number.isFinite(projection.radius) || projection.radius <= 0) return false;
  if (!(size.width > 0) || !(size.height > 0)) return false;
  return projection.x >= 0 && projection.x <= size.width && projection.y >= 0 && projection.y <= size.height;
}

/**
 * Whether the menu's container needs a new position. The very first placement (no previous position, so NaN) must
 * always count as a change: comparing against NaN is false, which once left the menu stuck at the page origin.
 */
export function positionChanged(lastX: number, lastY: number, x: number, y: number, epsilon: number): boolean {
  if (!Number.isFinite(lastX) || !Number.isFinite(lastY)) return true;
  return Math.abs(x - lastX) >= epsilon || Math.abs(y - lastY) >= epsilon;
}

export type DeviceSignals = {
  /** The primary input is a finger (`pointer: coarse`) or there is no hover (`hover: none`). */
  readonly touchPrimary: boolean;
  readonly width: number;
  readonly height: number;
};

/**
 * Phones and small touch screens in either orientation use the radial controls. It is the input that decides, not
 * the width alone: a narrow desktop window keeps the desktop inspector, and a tablet keeps the desktop layout.
 */
export function usesRadialControls(signals: DeviceSignals): boolean {
  return signals.touchPrimary && (signals.width <= 720 || signals.height <= 500);
}
