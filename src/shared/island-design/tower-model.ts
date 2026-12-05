import type { Vec3 } from './blueprint-types.ts';
import {
  ARC_STEP,
  DECK_RADIUS,
  DECK_THICKNESS,
  DOOR_HALF_WIDTH,
  DOOR_HEIGHT,
  ENTRANCE_ANGLE,
  PATH_HALF_WIDTH,
  HANDRAIL_HEIGHT,
  LOBBY_HEIGHT,
  RAIL_RADIUS,
  ROOM_HEIGHT,
  ROOM_INNER_RADIUS,
  ROOM_RADIUS,
  SHAFT_INNER_RADIUS,
  SHAFT_RADIUS,
  TOWER_TOP_ABOVE_DECK,
  WINDOW_HEAD,
  WINDOW_SILL,
  type WatchtowerView,
} from './watchtower.ts';

/**
 * The round tower's drawn pieces as plain primitives, described once for the renderer and the tests. None of it is
 * collision: that is `towerBoxes` and the deck disk in the blueprint. Every piece that stands where a walker can go
 * (the lobby wall, the room wall, the posts of the balcony rail) is matched by those boxes, so the model is what you
 * can touch.
 *
 * Angles are polar angles seen from the tower's centre (`atan2(z, x)`), the same convention the blueprint uses.
 */

/** An annular sector: between radii `inner` and `outer`, polar angles `a0`..`a1`, from `bottom` up to `top`. */
/** One step of the stairway: a box centred at (x, z) with its length along the climb (polar `angle`, away from the tower). */
export type TowerStep = { readonly x: number; readonly z: number; readonly angle: number; readonly length: number; readonly width: number; readonly top: number; readonly bottom: number };

export type TowerSector = { readonly a0: number; readonly a1: number; readonly inner: number; readonly outer: number; readonly bottom: number; readonly top: number };
export type TowerBeam = { readonly from: Vec3; readonly to: Vec3 };
export type TowerPost = { readonly x: number; readonly z: number; readonly bottom: number; readonly top: number };
/** A lit window set into the shaft: where it faces (polar angle) and the height of its middle. */
export type ShaftWindow = { readonly angle: number; readonly y: number };

export type TowerModel = {
  /** The lobby's wall (with the doorway cut out), the lintel over the doorway, and the ceiling above the lobby. */
  readonly lobbyWall: readonly TowerSector[];
  readonly lobbyLintel: TowerSector;
  /** The solid shaft above the lobby: a plain cylinder from this height up to the deck. */
  readonly shaftBottom: number;
  readonly shaftTop: number;
  /** The room's wall below the glass (the sill) and above it (the head), the glass itself, and the lintel over the room's door. */
  readonly roomSill: readonly TowerSector[];
  readonly roomHead: readonly TowerSector[];
  readonly roomGlass: readonly TowerSector[];
  readonly roomLintel: TowerSector;
  /** Thin frame rails along the sill and the head of the glass (the window frames). */
  readonly roomFrames: readonly TowerSector[];
  /** Slim posts between the panes (polar angles), all the way round except at the door. */
  readonly mullions: readonly number[];
  /** The deck boards (a full disk) and the cornice beneath them. */
  readonly deck: readonly TowerSector[];
  /** The balcony's rail: top and middle rails and the posts that carry them, all the way round the deck's rim. */
  readonly deckRails: readonly TowerBeam[];
  readonly deckPosts: readonly TowerPost[];
  /** Posts that carry a lamp (the tallest points of the balcony). */
  readonly lanterns: readonly TowerPost[];
  /** The lit windows up the shaft. */
  readonly shaftWindows: readonly ShaftWindow[];
  /** The stairway up the rock slope: one solid step per segment of its walking line, each carried down to the rock beneath it. */
  readonly path: readonly TowerStep[];
  /** Height of the roof's underside and top above the deck. */
  readonly roofBottom: number;
  readonly roofTop: number;
};

/** Handrail's middle rail sits at this share of the handrail height. */
const MID_RAIL = 0.5;
/** Window columns up the shaft: how many round it, and the spacing between the rows. */
const SHAFT_WINDOW_COLUMNS = 4;
const SHAFT_WINDOW_ROW = 0.3;
const MULLIONS = 16;

const point = (view: Pick<WatchtowerView, 'x' | 'z'>, angle: number, radius: number, y: number): Vec3 => ({
  x: view.x + Math.cos(angle) * radius,
  y,
  z: view.z + Math.sin(angle) * radius,
});

/** Every polar angle of a rendered arc from `a0` to `a1`, at most `ARC_STEP` apart. */
export function arcAngles(a0: number, a1: number): number[] {
  const n = Math.max(1, Math.ceil(Math.abs(a1 - a0) / ARC_STEP));
  return Array.from({ length: n + 1 }, (_, i) => a0 + ((a1 - a0) * i) / n);
}

/** Half the angle a doorway takes up on a ring of this radius. */
function doorAngle(radius: number): number {
  return Math.asin(Math.min(1, (DOOR_HALF_WIDTH + 0.004) / radius));
}

/** The ring from one side of the doorway round to the other, at heights `bottom`..`top`. */
function ringWithDoor(inner: number, outer: number, bottom: number, top: number): TowerSector {
  const half = doorAngle((inner + outer) / 2);
  return { a0: ENTRANCE_ANGLE + half, a1: ENTRANCE_ANGLE + Math.PI * 2 - half, inner, outer, bottom, top };
}

/** The piece of wall over a doorway. */
function lintelOver(inner: number, outer: number, bottom: number, top: number): TowerSector {
  const half = doorAngle((inner + outer) / 2);
  return { a0: ENTRANCE_ANGLE - half, a1: ENTRANCE_ANGLE + half, inner, outer, bottom, top };
}

/** How low a slab of the path may stand above the ground and still be carried down to it. */
const PATH_SKIRT = 0.03;

/** Builds every drawn piece of the tower. `ground` samples the terrain height (for the footpath's footing). */
export function towerModel(view: WatchtowerView, ground: (x: number, z: number) => number): TowerModel {
  const g = view.ground;
  const deck = view.deckY;

  const lobbyWall = [ringWithDoor(SHAFT_INNER_RADIUS, SHAFT_RADIUS, g - 0.02, g + LOBBY_HEIGHT)];
  const lobbyLintel = lintelOver(SHAFT_INNER_RADIUS, SHAFT_RADIUS, g + DOOR_HEIGHT, g + LOBBY_HEIGHT);

  const roomSill = [ringWithDoor(ROOM_INNER_RADIUS, ROOM_RADIUS, deck, deck + WINDOW_SILL)];
  const roomHead = [ringWithDoor(ROOM_INNER_RADIUS, ROOM_RADIUS + 0.008, deck + WINDOW_HEAD, deck + ROOM_HEIGHT)];
  const mid = (ROOM_INNER_RADIUS + ROOM_RADIUS) / 2;
  const roomGlass = [ringWithDoor(mid - 0.002, mid + 0.002, deck + WINDOW_SILL, deck + WINDOW_HEAD)];
  const roomLintel = lintelOver(ROOM_INNER_RADIUS, ROOM_RADIUS + 0.008, deck + DOOR_HEIGHT, deck + ROOM_HEIGHT);

  const roomFrames = [
    ringWithDoor(mid - 0.012, mid + 0.012, deck + WINDOW_SILL - 0.006, deck + WINDOW_SILL + 0.006),
    ringWithDoor(mid - 0.012, mid + 0.012, deck + WINDOW_HEAD - 0.006, deck + WINDOW_HEAD + 0.006),
  ];

  const door = doorAngle(mid);
  const mullions: number[] = [];
  for (let i = 0; i < MULLIONS; i += 1) {
    const angle = ENTRANCE_ANGLE + ((i + 0.5) / MULLIONS) * Math.PI * 2;
    // Distance (radians) from the doorway, going the short way round.
    const away = Math.abs(((((angle - ENTRANCE_ANGLE) % (Math.PI * 2)) + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
    if (away < door + 0.05) continue;
    mullions.push(angle);
  }

  // Windows up the shaft: columns round it, one row every SHAFT_WINDOW_ROW, staggered, none above the lobby door.
  const shaftWindows: ShaftWindow[] = [];
  for (let row = 0, y = g + LOBBY_HEIGHT + 0.22; y < deck - 0.16; row += 1, y += SHAFT_WINDOW_ROW) {
    for (let c = 0; c < SHAFT_WINDOW_COLUMNS; c += 1) {
      const angle = ENTRANCE_ANGLE + ((c + (row % 2) * 0.5) / SHAFT_WINDOW_COLUMNS) * Math.PI * 2;
      shaftWindows.push({ angle, y });
    }
  }

  // Balcony rail: a post every ARC_STEP all the way round the rim, a top rail and a middle rail between them.
  const deckPosts: TowerPost[] = [];
  const deckRails: TowerBeam[] = [];
  const lanterns: TowerPost[] = [];
  const rim = arcAngles(0, Math.PI * 2);
  rim.forEach((angle, i) => {
    const base = point(view, angle, RAIL_RADIUS, deck);
    const carry = i % 3 === 1;
    const post: TowerPost = { x: base.x, z: base.z, bottom: deck - 0.02, top: deck + (carry ? TOWER_TOP_ABOVE_DECK - 0.1 : HANDRAIL_HEIGHT) };
    // The last point is the first again.
    if (i < rim.length - 1) {
      deckPosts.push(post);
      if (carry) lanterns.push(post);
    }
    const before = rim[i - 1];
    if (before !== undefined) {
      const a = point(view, before, RAIL_RADIUS, deck);
      deckRails.push({ from: { ...a, y: a.y + HANDRAIL_HEIGHT }, to: { ...base, y: base.y + HANDRAIL_HEIGHT } });
      deckRails.push({ from: { ...a, y: a.y + HANDRAIL_HEIGHT * MID_RAIL }, to: { ...base, y: base.y + HANDRAIL_HEIGHT * MID_RAIL } });
    }
  });

  // The stairway: a block between each pair of vertices of its walking line (straight down the slope from the door).
  const path: TowerStep[] = [];
  const along = { x: Math.cos(ENTRANCE_ANGLE), z: Math.sin(ENTRANCE_ANGLE) };
  const across = { x: -along.z, z: along.x };
  view.path.forEach((p, k) => {
    const upper = view.path[k + 1];
    if (!upper) return;
    const x = (p.x + upper.x) / 2;
    const z = (p.z + upper.z) / 2;
    const length = Math.hypot(upper.x - p.x, upper.z - p.z);
    const top = (p.y + upper.y) / 2;
    let low = Infinity;
    for (const u of [-length / 2, 0, length / 2]) {
      for (const v of [-PATH_HALF_WIDTH, 0, PATH_HALF_WIDTH]) low = Math.min(low, ground(x + along.x * u + across.x * v, z + along.z * u + across.z * v));
    }
    path.push({ x, z, angle: ENTRANCE_ANGLE, length, width: PATH_HALF_WIDTH * 2, top, bottom: Math.min(low - PATH_SKIRT, top - 0.03) });
  });

  const slab: TowerSector[] = [
    { a0: 0, a1: Math.PI * 2, inner: 0, outer: DECK_RADIUS, bottom: deck - DECK_THICKNESS, top: deck },
    // A slightly wider moulding under the boards.
    { a0: 0, a1: Math.PI * 2, inner: 0, outer: DECK_RADIUS + 0.015, bottom: deck - DECK_THICKNESS - 0.025, top: deck - DECK_THICKNESS },
  ];
  return {
    lobbyWall,
    lobbyLintel,
    shaftBottom: g + LOBBY_HEIGHT,
    shaftTop: deck - DECK_THICKNESS - 0.025,
    roomSill,
    roomHead,
    roomGlass,
    roomLintel,
    roomFrames,
    mullions,
    deck: slab,
    deckRails,
    deckPosts,
    lanterns,
    shaftWindows,
    path,
    roofBottom: deck + ROOM_HEIGHT,
    roofTop: deck + ROOM_HEIGHT + 0.045,
  };
}

/** Flat-shaded triangles of an annular sector prism, as non-indexed position and normal arrays (three.js winding). */
export type PrismMesh = { readonly positions: number[]; readonly normals: number[] };

type V3 = readonly [number, number, number];

function pushTriangle(out: PrismMesh, a: V3, b: V3, c: V3, outward: V3): void {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const uz = b[2] - a[2];
  const vx = c[0] - a[0];
  const vy = c[1] - a[1];
  const vz = c[2] - a[2];
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-12) return;
  nx /= len;
  ny /= len;
  nz /= len;
  const flip = nx * outward[0] + ny * outward[1] + nz * outward[2] < 0;
  const [p, q, s] = flip ? [a, c, b] : [a, b, c];
  const sign = flip ? -1 : 1;
  out.positions.push(p[0], p[1], p[2], q[0], q[1], q[2], s[0], s[1], s[2]);
  for (let i = 0; i < 3; i += 1) out.normals.push(nx * sign, ny * sign, nz * sign);
}

function pushQuad(out: PrismMesh, a: V3, b: V3, c: V3, d: V3, outward: V3): void {
  pushTriangle(out, a, b, c, outward);
  pushTriangle(out, a, c, d, outward);
}

/**
 * An annular sector as a solid: between radii `inner` and `outer`, polar angles `a0`..`a1` (any order of magnitude up to
 * a full turn), from `bottom` up to `top`. The arc is cut into pieces at most `ARC_STEP` wide.
 */
export function sectorPrism(cx: number, cz: number, sector: { readonly a0: number; readonly a1: number; readonly inner: number; readonly outer: number; readonly bottom: number; readonly top: number }): PrismMesh {
  const out: PrismMesh = { positions: [], normals: [] };
  const angles = arcAngles(sector.a0, sector.a1);
  const at = (angle: number, radius: number, y: number): V3 => [cx + Math.cos(angle) * radius, y, cz + Math.sin(angle) * radius];
  for (let i = 1; i < angles.length; i += 1) {
    const p = angles[i - 1] ?? 0;
    const q = angles[i] ?? 0;
    const mid = (p + q) / 2;
    const radial: V3 = [Math.cos(mid), 0, Math.sin(mid)];
    pushQuad(out, at(p, sector.inner, sector.top), at(q, sector.inner, sector.top), at(q, sector.outer, sector.top), at(p, sector.outer, sector.top), [0, 1, 0]);
    pushQuad(out, at(p, sector.inner, sector.bottom), at(q, sector.inner, sector.bottom), at(q, sector.outer, sector.bottom), at(p, sector.outer, sector.bottom), [0, -1, 0]);
    pushQuad(out, at(p, sector.outer, sector.bottom), at(q, sector.outer, sector.bottom), at(q, sector.outer, sector.top), at(p, sector.outer, sector.top), radial);
    pushQuad(out, at(p, sector.inner, sector.bottom), at(q, sector.inner, sector.bottom), at(q, sector.inner, sector.top), at(p, sector.inner, sector.top), [-radial[0], 0, -radial[2]]);
  }
  // The two straight end faces (the riser of a step, the edge of the well).
  const first = angles[0] ?? sector.a0;
  const last = angles[angles.length - 1] ?? sector.a1;
  const direction = last >= first ? 1 : -1;
  const startNormal: V3 = [Math.sin(first) * direction, 0, -Math.cos(first) * direction];
  const endNormal: V3 = [-Math.sin(last) * direction, 0, Math.cos(last) * direction];
  pushQuad(out, at(first, sector.inner, sector.bottom), at(first, sector.outer, sector.bottom), at(first, sector.outer, sector.top), at(first, sector.inner, sector.top), startNormal);
  pushQuad(out, at(last, sector.inner, sector.bottom), at(last, sector.outer, sector.bottom), at(last, sector.outer, sector.top), at(last, sector.inner, sector.top), endNormal);
  return out;
}
