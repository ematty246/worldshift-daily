import type { IslandBlueprint, Vec2, Vec3 } from './blueprint-types.ts';

/**
 * Haven's round white observation tower, described once and used by the blueprint (walkable surfaces and collision),
 * the client model, the elevator, the tours, the camera framing and the tests, so what the player sees is exactly what
 * they can walk in.
 *
 * A lighthouse-style tower: a white cylindrical shaft stands on a low plinth. A doorway in its foot opens into a small
 * lobby and the elevator car (the only way up: there is no stair). The shaft is solid above the lobby, with a column of
 * lit windows up its side. It carries a round deck: an enclosed observation room with panoramic glass all the way round
 * (and a door out), a roof, and an open balcony with a rail between the room and the deck's rim. The car rises through
 * the shaft and stops on the deck in the middle of the room.
 *
 * The hill is climbed by a smooth, wide footpath ramp (no steps, rails or supports) that winds down from the door to the
 * village. Collision is a set of oriented boxes (`towerBoxes`): the lobby wall (with its doorway), the room wall (with its
 * door to the balcony) and the three walls of the car. The deck is one disk surface. Everything is island-local (it
 * moves and turns with the island).
 */

export const WATCHTOWER_CENTER: Vec2 = { x: -1.06, z: -1.04 };

/** Tallest generated tree on Haven's hill above its own ground (the pine at the largest scale). */
export const MAX_TREE_HEIGHT = 0.8;
/** Clearance between the deck and the tallest thing around it (canopy or roof) so the horizon is open. */
export const DECK_CLEARANCE = 0.7;
/** Eye height of the first-person walker (kept in step with `EYE_HEIGHT` in island-walk). */
export const WALKER_EYE = 0.15;

/** How far the roof, its lantern and the balcony's lamp posts rise above the deck: the tallest thing on the tower. */
export const TOWER_TOP_ABOVE_DECK = 0.36;
/**
 * The tallest the watchtower may be (absolute island-local y of its highest point). The overview camera frames this
 * height for every cell and every island turn, and blueprint validation holds the tower to it.
 */
export const WATCHTOWER_TOP_LIMIT = 2.4;
/** Height of the deck boards below `WATCHTOWER_TOP_LIMIT` (the framing point on the deck's rim). */
export const DECK_BELOW_LIMIT = 0.38;

/** Outer and inner radius of the shaft's wall (the lobby inside it is walkable). */
export const SHAFT_RADIUS = 0.32;
export const SHAFT_INNER_RADIUS = 0.28;
/** The low stone plinth the shaft stands on. */
export const FOOT_RADIUS = 0.38;
/** Visible radius of the deck slab. */
export const DECK_RADIUS = 0.66;
/** Radius the walker may use on the deck: inside the rail, so the camera never leaves through it. */
export const DECK_WALK_RADIUS = 0.59;
export const DECK_THICKNESS = 0.045;
/** Dark metal rail posts stand on this circle, the balcony's outer edge. */
export const RAIL_RADIUS = 0.645;
export const HANDRAIL_HEIGHT = 0.11;

/** The observation room: wall radii, and the height of its walls above the deck (the roof sits on top of them). */
export const ROOM_RADIUS = 0.4;
export const ROOM_INNER_RADIUS = 0.37;
export const ROOM_HEIGHT = 0.3;
export const ROOF_THICKNESS = 0.035;
/** The glass runs from the sill to the head of the room wall. */
export const WINDOW_SILL = 0.07;
export const WINDOW_HEAD = 0.27;
/** The roof's eave reaches past the room wall. */
export const ROOF_RADIUS = 0.46;

/** Height of the lobby at the tower's foot (its ceiling), and of the doorway into it. */
export const LOBBY_HEIGHT = 0.34;
export const DOOR_HEIGHT = 0.26;
/** Half width of both doorways (the lobby's and the room's): the walker has a radius of 0.05. */
export const DOOR_HALF_WIDTH = 0.105;
/** Polar angle (seen from the tower) of the lobby doorway, the elevator's doors and the room's door: they face the village. */
export const ENTRANCE_ANGLE = 1.9;

/** The elevator car: inside half width (the car is square), its height, and the half width of its door opening. */
export const CABIN_HALF = 0.12;
export const CABIN_HEIGHT = 0.28;
export const CABIN_DOOR_HALF = 0.075;
const CABIN_WALL = 0.01;
/** Thickness of the lobby and room walls (their collision boxes). */
const LOBBY_WALL = (SHAFT_RADIUS - SHAFT_INNER_RADIUS) / 2;
const ROOM_WALL = (ROOM_RADIUS - ROOM_INNER_RADIUS) / 2;
/** Wall segments around each ring (a doorway is where segments are left out). */
const LOBBY_SEGMENTS = 24;
const ROOM_SEGMENTS = 32;
/**
 * The stairway up the hill: a straight flight of steps from the lobby door down the rock slope to the ground.
 */
export const PATH_TOP_RADIUS = FOOT_RADIUS + 0.14;
/** Half width of the drawn path, and of the walkable strip inside it. */
export const PATH_HALF_WIDTH = 0.16;
export const PATH_WALK_HALF_WIDTH = 0.125;
/** Length along the path of each of its segments, and the most it rises over one. */
export const PATH_STEP = 0.04;
export const MAX_PATH_RISE = 0.04;
/** Largest angular step of a rendered arc. */
export const ARC_STEP = 0.2;

/**
 * Island-local points that bound the tower for camera framing: the top of its roof, and the deck's rim on the
 * side facing away from the island centre (the farthest the deck reaches). The board camera frames these for every
 * cell and island turn.
 */
export function watchtowerFramingPoints(): Vec3[] {
  const { x, z } = WATCHTOWER_CENTER;
  const len = Math.hypot(x, z) || 1;
  const rimY = WATCHTOWER_TOP_LIMIT - DECK_BELOW_LIMIT;
  return [
    { x, y: WATCHTOWER_TOP_LIMIT, z },
    { x: x + (x / len) * DECK_RADIUS, y: rimY, z: z + (z / len) * DECK_RADIUS },
  ];
}

export type WatchtowerPlan = {
  readonly x: number;
  readonly z: number;
  /** Hill ground under the shaft. */
  readonly ground: number;
  readonly deckY: number;
  /** Top of the roof's lantern: the tallest point (used for the structure height and the camera framing). */
  readonly topY: number;
  /** The footpath's walking line, foot (on the ground at the bottom of the hill) to top (at the door), one vertex per segment. */
  readonly path: readonly Vec3[];
};

/** Everything that decides how tall the deck must be (see `requiredDeckHeight`). */
export type DeckInputs = {
  /** Ground at the tower. */
  readonly ground: number;
  /** Tops of nearby buildings (absolute island-local y). */
  readonly buildingTops: readonly number[];
};

/**
 * The lowest deck that rises above the canopy of the hill's trees and every nearby roof with `DECK_CLEARANCE` to
 * spare. The walker's eye sits `WALKER_EYE` above the deck, so the horizon is clear at eye level.
 */
export function requiredDeckHeight(input: DeckInputs): number {
  const canopy = input.ground + MAX_TREE_HEIGHT;
  const roofs = input.buildingTops.length > 0 ? Math.max(...input.buildingTops) : 0;
  return Math.max(canopy, roofs) + DECK_CLEARANCE;
}

/** Point at polar `angle` and `radius` round the tower. */
export function towerPoint(angle: number, radius: number): Vec2 {
  return { x: WATCHTOWER_CENTER.x + Math.cos(angle) * radius, z: WATCHTOWER_CENTER.z + Math.sin(angle) * radius };
}

/**
 * The stairway up the hill: a straight flight that leaves the lobby door and runs directly down the rock slope the tower
 * stands above, to the ground at its foot. Every step rises the same (about 4 cm) and is as deep as it is high, so the
 * flight climbs at roughly 45 degrees; each step is a solid block carried down to the rock beneath it.
 * Vertex 0 is the foot, the last vertex is at the door.
 */
function hillPath(ground: (x: number, z: number) => number): Vec3[] {
  const top = towerPoint(ENTRANCE_ANGLE, PATH_TOP_RADIUS);
  const h0 = ground(top.x, top.z);
  const nodes: Vec3[] = [];
  let y = h0;
  for (let j = 0; j <= 60; j += 1) {
    const p = towerPoint(ENTRANCE_ANGLE, PATH_TOP_RADIUS + j * PATH_STEP);
    const rock = ground(p.x, p.z);
    // Down from the door, each step falls one riser, but never below the rock (near the top the slope is still higher
    // than the flight) and never by more than a stride can climb.
    if (j > 0) y = Math.max(y - MAX_PATH_RISE, rock + 0.004, y - MAX_PATH_RISE * 1.12);
    const done = j > 0 && y <= rock + 0.02 && rock < 0.05;
    nodes.push({ x: p.x, y: done ? Math.max(rock, 0) : y, z: p.z });
    if (done) break;
  }
  return nodes.reverse();
}

/** Builds the plan from the island's ground function and the tops of the buildings around the tower. */
export function watchtowerPlan(ground: (x: number, z: number) => number, buildingTops: readonly number[] = []): WatchtowerPlan {
  const { x, z } = WATCHTOWER_CENTER;
  const g = ground(x, z);
  const deckY = requiredDeckHeight({ ground: g, buildingTops });
  return { x, z, ground: g, deckY, topY: deckY + TOWER_TOP_ABOVE_DECK, path: hillPath(ground) };
}

/** Reads the tower back from a blueprint (the renderer, the camera, the elevator and the tests all use this one source). */
export type WatchtowerView = WatchtowerPlan;

export function watchtowerOf(blueprint: IslandBlueprint): WatchtowerView | null {
  const spec = blueprint.structures.find((s) => s.kind === 'watchtower');
  const deck = blueprint.navigation.surfaces.find((surface) => surface.kind === 'disk' && surface.id === 'watchtower:deck');
  const path = blueprint.navigation.surfaces.find((surface) => surface.kind === 'ramp' && surface.id === 'watchtower:path');
  if (!spec || !deck || deck.kind !== 'disk') return null;
  return { x: spec.x, z: spec.z, ground: spec.y, deckY: deck.y, topY: deck.y + TOWER_TOP_ABOVE_DECK, path: path && path.kind === 'ramp' ? path.points : [] };
}

/** Where the elevator's doors face, as a unit vector (u) and its perpendicular (v). */
export const CABIN_U: Vec2 = { x: Math.cos(ENTRANCE_ANGLE), z: Math.sin(ENTRANCE_ANGLE) };
export const CABIN_V: Vec2 = { x: -Math.sin(ENTRANCE_ANGLE), z: Math.cos(ENTRANCE_ANGLE) };

/** A point in the car's frame: `u` towards the doors, `v` to their left (both from the tower's centre). */
export function cabinLocal(view: Pick<WatchtowerView, 'x' | 'z'>, x: number, z: number): { u: number; v: number } {
  const dx = x - view.x;
  const dz = z - view.z;
  return { u: dx * CABIN_U.x + dz * CABIN_U.z, v: dx * CABIN_V.x + dz * CABIN_V.z };
}

/** True when a walker standing at (x, z) is inside the car (clear of its walls, with a little to spare). */
export function insideCabin(view: Pick<WatchtowerView, 'x' | 'z'>, x: number, z: number): boolean {
  const { u, v } = cabinLocal(view, x, z);
  return Math.abs(u) <= CABIN_HALF - 0.02 && Math.abs(v) <= CABIN_HALF - 0.02;
}

/** An oriented box in the engine's convention: `hw` along the direction (cos, -sin), `hd` along (sin, cos) (three.js `rotation.y`). */
export type TowerBox = { readonly id: string; readonly x: number; readonly z: number; readonly hw: number; readonly hd: number; readonly cos: number; readonly sin: number };

/** A box whose `hw` axis points along the polar direction `angle`. */
function boxAlong(id: string, cx: number, cz: number, angle: number, hw: number, hd: number): TowerBox {
  return { id, x: cx, z: cz, hw, hd, cos: Math.cos(angle), sin: -Math.sin(angle) };
}

/** The segments of a wall ring (centre radius `radius`), leaving a gap `DOOR_HALF_WIDTH` either side of the entrance angle. */
function ringBoxes(prefix: string, radius: number, thickness: number, segments: number): TowerBox[] {
  const step = (Math.PI * 2) / segments;
  const out: TowerBox[] = [];
  // Overlap neighbours a little, so no crack opens between segments.
  const half = radius * Math.sin(step / 2) * 1.22;
  for (let i = 0; i < segments; i += 1) {
    const angle = ENTRANCE_ANGLE + i * step;
    const offset = Math.min(i, segments - i) * step * radius;
    if (offset <= DOOR_HALF_WIDTH + 0.02) continue;
    const c = towerPoint(angle, radius);
    out.push(boxAlong(`${prefix}-${i}`, c.x, c.z, angle, thickness, half));
  }
  return out;
}

/** The car's three walls and the two jambs at its doors (the doors themselves are drawn, and open or shut with the ride). */
function cabinBoxes(prefix: string): TowerBox[] {
  const at = (u: number, v: number): Vec2 => ({ x: WATCHTOWER_CENTER.x + CABIN_U.x * u + CABIN_V.x * v, z: WATCHTOWER_CENTER.z + CABIN_U.z * u + CABIN_V.z * v });
  const reach = CABIN_HALF + CABIN_WALL * 2;
  const back = at(-(CABIN_HALF + CABIN_WALL), 0);
  const left = at(-CABIN_WALL, CABIN_HALF + CABIN_WALL);
  const right = at(-CABIN_WALL, -(CABIN_HALF + CABIN_WALL));
  const jamb = (CABIN_HALF + CABIN_WALL * 2 - CABIN_DOOR_HALF) / 2;
  const jambV = CABIN_DOOR_HALF + jamb;
  const jambLeft = at(CABIN_HALF - CABIN_WALL, jambV);
  const jambRight = at(CABIN_HALF - CABIN_WALL, -jambV);
  return [
    boxAlong(`${prefix}-back`, back.x, back.z, ENTRANCE_ANGLE, CABIN_WALL, reach),
    boxAlong(`${prefix}-left`, left.x, left.z, ENTRANCE_ANGLE, CABIN_HALF + CABIN_WALL, CABIN_WALL),
    boxAlong(`${prefix}-right`, right.x, right.z, ENTRANCE_ANGLE, CABIN_HALF + CABIN_WALL, CABIN_WALL),
    boxAlong(`${prefix}-jamb-left`, jambLeft.x, jambLeft.z, ENTRANCE_ANGLE, CABIN_WALL, jamb),
    boxAlong(`${prefix}-jamb-right`, jambRight.x, jambRight.z, ENTRANCE_ANGLE, CABIN_WALL, jamb),
  ];
}

/**
 * The tower's collision, in two groups. `ground`: the lobby's wall and the car as it stands in the lobby, solid for
 * someone on the ground and passed over by someone on the deck. `deck`: the observation room's wall and the car as it
 * stands in the room, solid for someone on the deck (see `floor` in island-walk) and invisible to someone below it.
 */
export function towerBoxes(): { readonly ground: readonly TowerBox[]; readonly deck: readonly TowerBox[] } {
  return {
    ground: [...ringBoxes('lobby', (SHAFT_RADIUS + SHAFT_INNER_RADIUS) / 2, LOBBY_WALL, LOBBY_SEGMENTS), ...cabinBoxes('lift')],
    deck: [...ringBoxes('room', (ROOM_RADIUS + ROOM_INNER_RADIUS) / 2, ROOM_WALL, ROOM_SEGMENTS), ...cabinBoxes('car')],
  };
}
