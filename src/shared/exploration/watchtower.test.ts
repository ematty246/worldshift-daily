import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createShot } from '../cinematic/camera-path.ts';
import { BOARD_TOP_Y, boardFramingPoints } from '../camera-framing.ts';
import { islandBlueprint } from '../island-design/island-blueprints.ts';
import { validateBlueprint } from '../island-design/blueprint-validation.ts';
import { sectorPrism, towerModel } from '../island-design/tower-model.ts';
import {
  CABIN_HALF,
  DECK_RADIUS,
  DECK_WALK_RADIUS,
  DOOR_HALF_WIDTH,
  ENTRANCE_ANGLE,
  FOOT_RADIUS,
  LOBBY_HEIGHT,
  MAX_TREE_HEIGHT,
  PATH_HALF_WIDTH,
  RAIL_RADIUS,
  ROOF_RADIUS,
  ROOM_HEIGHT,
  ROOM_INNER_RADIUS,
  ROOM_RADIUS,
  SHAFT_INNER_RADIUS,
  SHAFT_RADIUS,
  TOWER_TOP_ABOVE_DECK,
  WATCHTOWER_TOP_LIMIT,
  insideCabin,
  requiredDeckHeight,
  towerBoxes,
  towerPoint,
  watchtowerFramingPoints,
  watchtowerOf,
} from '../island-design/watchtower.ts';
import { cellToWorld } from '../world-layout.ts';
import { ELEVATOR_TIMES, Elevator, type ElevatorSound } from './elevator.ts';
import { ExploreInput, Walker } from './explore-controls.ts';
import { STEP_UP, buildWalkWorld, clearance, eyeGround, floorAt, groundHeight, isSafe, walk, type WalkPoint } from './island-walk.ts';
import { TourPlayer } from './tour-player.ts';
import { islandToBoard, resolveTour } from './tours.ts';

const SEED = 4242;
const blueprint = islandBlueprint('residential');
const tower = watchtowerOf(blueprint);
const TAU = Math.PI * 2;

function need<T>(value: T | null | undefined): T {
  assert.ok(value);
  return value;
}

/** Walks `p` toward (tx, tz) in small strides, like the explorer does each frame. */
function walkTo(world: ReturnType<typeof buildWalkWorld>, p: WalkPoint, tx: number, tz: number, stride = 0.012, maxSteps = 1500): void {
  for (let i = 0; i < maxSteps; i += 1) {
    const dx = tx - p.x;
    const dz = tz - p.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.01) return;
    walk(world, p, (dx / d) * Math.min(stride, d), (dz / d) * Math.min(stride, d));
  }
}

const at = (angle: number, radius: number): { x: number; z: number } => towerPoint(angle, radius);

void describe('Haven observation tower: geometry', () => {
  void it('is a validated blueprint with one deck, a footpath ramp, a clear footing and no stair of any kind', () => {
    assert.deepEqual(validateBlueprint(blueprint), []);
    const t = need(tower);
    assert.ok(blueprint.navigation.keepClear.some((c) => c.id === 'watchtower-footing' && c.x === t.x && c.z === t.z && c.radius >= ROOF_RADIUS));
    const spec = need(blueprint.structures.find((s) => s.kind === 'watchtower'));
    assert.equal(spec.width, SHAFT_RADIUS * 2);
    assert.ok(spec.y + spec.height <= WATCHTOWER_TOP_LIMIT + 1e-9, 'inside the framing allowance');
    const ids = blueprint.navigation.surfaces.map((s) => s.id).sort();
    assert.deepEqual(ids, ['watchtower:deck', 'watchtower:path']);
    for (const road of blueprint.roads) assert.ok(!/stair/.test(road.id), road.id);
    for (const path of blueprint.navigation.paths) assert.ok(!/stair/.test(path.id), path.id);
    const deck = need(blueprint.navigation.surfaces.find((s) => s.id === 'watchtower:deck'));
    assert.ok(deck.kind === 'disk' && !('well' in deck), 'a full deck: no stair well');
    const model = towerModel(t, (x, z) => groundHeight({ blueprint }, x, z));
    for (const gone of ['treads', 'stairRails', 'stairPosts', 'approachTreads', 'approachRails', 'approachPosts']) assert.ok(!(gone in model), `${gone} is gone`);
  });

  void it('puts the deck above the tallest trees and every roof, computed from the island', () => {
    const t = need(tower);
    const roofs = blueprint.structures.filter((s) => s.kind.startsWith('house') || s.kind === 'cottage').map((s) => s.y + s.height + s.width * 0.62);
    assert.ok(roofs.length >= 6);
    assert.ok(t.deckY >= t.ground + MAX_TREE_HEIGHT + 0.5, 'above the canopy with room to spare');
    for (const top of roofs) assert.ok(t.deckY >= top + 0.5, `above a roof at ${top.toFixed(2)}`);
    assert.equal(requiredDeckHeight({ ground: 1, buildingTops: [] }), 1 + MAX_TREE_HEIGHT + 0.7);
    assert.ok(requiredDeckHeight({ ground: 0, buildingTops: [5] }) > 5, 'a taller roof raises the deck');
    assert.ok(Math.abs(t.topY - t.deckY - TOWER_TOP_ABOVE_DECK) < 1e-9 && t.topY <= WATCHTOWER_TOP_LIMIT);
  });

  void it('draws a white shaft with a doorway, lit windows up its side, a glazed room, a roof and a railed balcony', () => {
    const t = need(tower);
    const model = towerModel(t, (x, z) => groundHeight({ blueprint }, x, z));
    // The doorway: the lobby wall stops short of the entrance angle on both sides, and a lintel closes the top.
    const wall = need(model.lobbyWall[0]);
    const gap = (wall.a0 - ENTRANCE_ANGLE) * ((SHAFT_RADIUS + SHAFT_INNER_RADIUS) / 2);
    assert.ok(gap > DOOR_HALF_WIDTH && gap < DOOR_HALF_WIDTH + 0.02, `doorway half width ${gap}`);
    assert.ok(model.lobbyLintel.bottom >= t.ground + 0.2 && model.lobbyLintel.top <= t.ground + LOBBY_HEIGHT + 1e-9);
    // Windows: vertical columns (several rows, four columns round the shaft), all on the shaft between the lobby and the deck.
    const rows = new Set(model.shaftWindows.map((w) => w.y.toFixed(3)));
    assert.ok(rows.size >= 3, `${rows.size} rows of windows`);
    assert.ok(model.shaftWindows.length >= rows.size * 4);
    for (const w of model.shaftWindows) assert.ok(w.y > t.ground + LOBBY_HEIGHT && w.y < t.deckY, 'between the lobby and the deck');
    // The room: glass from the sill to the head, all the way round except the door, and slim posts between panes.
    const glass = need(model.roomGlass[0]);
    assert.ok(glass.a1 - glass.a0 > TAU - 0.8, 'panoramic: the glass goes nearly all the way round');
    assert.ok(glass.top - glass.bottom >= 0.15);
    assert.ok(model.mullions.length >= 12);
    assert.ok(model.roofBottom > t.deckY + ROOM_HEIGHT - 1e-9 && model.roofTop <= t.topY);
    // The balcony: a post every step of the arc all the way round, on the rail circle.
    assert.ok(model.deckPosts.length >= TAU / 0.2 - 1);
    for (const post of model.deckPosts) assert.ok(Math.abs(Math.hypot(post.x - t.x, post.z - t.z) - RAIL_RADIUS) < 1e-9);
    assert.ok(model.lanterns.length >= 3, 'lamps on the balcony');
    // The deck is a full disk.
    const slab = need(model.deck[0]);
    assert.equal(slab.inner, 0);
    assert.ok(slab.outer === DECK_RADIUS && slab.a1 - slab.a0 === TAU);
    const mesh = sectorPrism(t.x, t.z, glass);
    assert.ok(mesh.positions.length % 9 === 0 && mesh.positions.length > 0 && mesh.positions.length === mesh.normals.length);
  });

  void it('stays on its own land: clear of every road, the fountain plaza and the cliff', () => {
    const t = need(tower);
    for (const road of blueprint.roads) {
      for (const p of road.points) assert.ok(Math.hypot(p.x - t.x, p.z - t.z) > FOOT_RADIUS + road.width / 2 + 0.1 || road.id === 'tower-path', `${road.id} point clear of the plinth`);
    }
    const loop = need(blueprint.roads.find((r) => r.id === 'loop-road'));
    assert.ok(loop.closed, 'the circular road is unbroken');
    for (const o of blueprint.navigation.obstacles) assert.ok(Math.hypot(o.x - t.x, o.z - t.z) > ROOF_RADIUS || o.id === 'watchtower', `${o.id} clear of the tower`);
    const fountain = need(blueprint.water.bodies.find((w) => w.id === 'fountain'));
    assert.ok(Math.hypot(fountain.x - t.x, fountain.z - t.z) > 1.5, 'the fountain plaza is far from the tower');
    const world = buildWalkWorld(blueprint, SEED);
    for (const b of world.boxes.filter((x) => /^(lobby|room|lift|car)-/.test(x.id))) assert.ok(Math.hypot(b.x - t.x, b.z - t.z) < ROOM_RADIUS + 0.01, `${b.id} inside the tower`);
  });
});

void describe('Haven observation tower: footpath up the hill', () => {
  const t = need(tower);

  void it('is a flight of shallow steps with an even gradient, from the ground at the road up to the door', () => {
    assert.ok(t.path.length >= 12, 'a real flight of steps');
    const foot = need(t.path[0]);
    const top = need(t.path[t.path.length - 1]);
    assert.ok(Math.abs(foot.y - groundHeight({ blueprint }, foot.x, foot.z)) < 0.05, 'starts on the ground');
    assert.ok(Math.hypot(top.x - t.x, top.z - t.z) < FOOT_RADIUS + 0.2, 'ends at the door');
    assert.ok(Math.abs(top.y - (t.ground)) < 0.05, 'level with the lobby floor');
    let rise = 0;
    for (let i = 1; i < t.path.length; i += 1) {
      const a = need(t.path[i - 1]);
      const b = need(t.path[i]);
      const run = Math.hypot(b.x - a.x, b.z - a.z);
      assert.ok(b.y >= a.y - 1e-9, 'never descends towards the door');
      assert.ok((b.y - a.y) / run < 1.15, `climbable gradient (${((b.y - a.y) / run).toFixed(2)})`);
      rise = Math.max(rise, b.y - a.y);
    }
    assert.ok(rise > 0.02 && rise < 0.05, `every step rises a comfortable 2–5 cm, never a wall: ${rise}`);
  });

  void it('has one solid step per segment, all the same width, each standing on (never below) the rock', () => {
    const model = towerModel(t, (x, z) => groundHeight({ blueprint }, x, z));
    assert.equal(model.path.length, t.path.length - 1);
    for (const slab of model.path) {
      assert.ok(Math.abs(slab.width - 2 * PATH_HALF_WIDTH) < 1e-9, 'same width everywhere');
      assert.equal(slab.angle, ENTRANCE_ANGLE, 'every step runs straight down the slope from the door');
      assert.ok(slab.top >= groundHeight({ blueprint }, slab.x, slab.z) - 0.02, 'the step stands on the rock, not inside it');
      assert.ok(slab.top - slab.bottom >= 0.03, 'a solid block');
    }
  });

  void it('is walked from the road to the door, up the hill, without stalling or falling', () => {
    const world = buildWalkWorld(blueprint, SEED);
    const foot = need(t.path[0]);
    const p: WalkPoint = { x: foot.x, z: foot.z };
    let last = groundHeight(world, p.x, p.z);
    for (const q of t.path) {
      walkTo(world, p, q.x, q.z, 0.012, 400);
      const y = p.y ?? groundHeight(world, p.x, p.z);
      assert.ok(Math.hypot(p.x - q.x, p.z - q.z) < 0.03, 'follows the path');
      assert.ok(y - last < 0.05 && y >= last - 0.05, 'no jumps');
      last = y;
    }
    assert.ok(Math.abs(last - t.ground) < 0.06, 'arrives level with the lobby');
  });
});

void describe('Haven observation tower: elevator ride', () => {
  void it('closes the doors, rises smoothly, then opens the doors, and ignores a second press', () => {
    const lift = new Elevator(1, 3);
    assert.equal(lift.phase, 'idle');
    assert.equal(lift.doorOpen, 1);
    assert.equal(lift.cabinY, 1);
    assert.equal(lift.request(), true);
    assert.equal(lift.request(), false, 'duplicate press ignored');
    assert.equal(lift.phase, 'closing');
    const heard: ElevatorSound[] = [...lift.takeSounds()];
    let lastY = lift.cabinY;
    let lastDoor = lift.doorOpen;
    const phases: string[] = [lift.phase];
    for (let i = 0; i < 600 && lift.riding; i += 1) {
      lift.update(1 / 60);
      heard.push(...lift.takeSounds());
      if (phases[phases.length - 1] !== lift.phase) phases.push(lift.phase);
      assert.ok(lift.cabinY >= lastY - 1e-12, 'never goes down on the way up');
      assert.ok(lift.cabinY - lastY < 0.02, 'no jump in one frame');
      if (lift.phase === 'moving') assert.equal(lift.doorOpen, 0, 'doors stay shut while it moves');
      if (lift.phase === 'closing') assert.ok(lift.doorOpen <= lastDoor + 1e-12);
      if (lift.phase === 'opening') assert.ok(lift.doorOpen >= lastDoor - 1e-12);
      lastY = lift.cabinY;
      lastDoor = lift.doorOpen;
    }
    assert.deepEqual(phases, ['closing', 'moving', 'opening', 'idle']);
    assert.equal(lift.level, 'top');
    assert.equal(lift.cabinY, 3);
    assert.equal(lift.doorOpen, 1);
    assert.deepEqual(heard, ['doors', 'start', 'arrive', 'doors']);
    // And back down.
    assert.equal(lift.request(), true);
    for (let i = 0; i < 600 && lift.riding; i += 1) lift.update(1 / 60);
    assert.equal(lift.level, 'ground');
    assert.equal(lift.cabinY, 1);
    const total = ELEVATOR_TIMES.close + ELEVATOR_TIMES.travel + ELEVATOR_TIMES.open;
    assert.ok(total > 4 && total < 8, 'a calm, unhurried ride');
  });

  void it('survives a long frame and can be reset in the middle of a ride', () => {
    const lift = new Elevator(0, 1);
    lift.request();
    lift.update(100);
    assert.equal(lift.phase, 'idle');
    assert.equal(lift.level, 'top');
    lift.request();
    lift.update(1.5);
    assert.ok(lift.riding);
    lift.reset();
    assert.equal(lift.phase, 'idle');
    assert.equal(lift.level, 'ground');
    assert.equal(lift.cabinY, 0);
    assert.equal(lift.doorOpen, 1);
    assert.deepEqual(lift.takeSounds(), []);
    lift.update(Number.NaN);
    assert.equal(lift.phase, 'idle');
  });
});

void describe('Haven observation tower: entering, riding and exploring the room', () => {
  const world = buildWalkWorld(blueprint, SEED);
  const t = need(tower);
  const door = (radius: number): { x: number; z: number } => at(ENTRANCE_ANGLE, radius);

  /** A walker on the ground at the door, then inside the car (as the explorer would be). */
  function enterCar(): Walker {
    const walker = new Walker(world, { x: door(0.55).x, z: door(0.55).z, yaw: ENTRANCE_ANGLE + Math.PI });
    walkTo(world, walker.position, door(0.2).x, door(0.2).z);
    walkTo(world, walker.position, t.x, t.z);
    return walker;
  }

  /** Runs a whole ride with the real elevator, the real walker and the player holding forward the entire time. */
  function ride(walker: Walker, lift: Elevator): number[] {
    const input = new ExploreInput();
    input.press('forward');
    const eye: number[] = [];
    assert.ok(lift.request());
    let guard = 0;
    while (lift.riding && guard < 2000) {
      guard += 1;
      lift.update(1 / 60);
      walker.holdInCar(t.x, t.z, lift.cabinY);
      const frame = walker.update(1 / 60, input, true);
      assert.ok(Math.hypot(frame.eye.x - t.x, frame.eye.z - t.z) < CABIN_HALF - 0.03, 'held inside the car for the whole ride');
      eye.push(frame.eye.y);
    }
    assert.ok(guard < 2000, 'the ride ends');
    walker.leaveCar(lift.level === 'top' ? t.deckY : null);
    return eye;
  }

  void it('lets the walker in through the door and into the car, which is solid on its other sides', () => {
    const walker = enterCar();
    assert.ok(insideCabin(t, walker.position.x, walker.position.z), 'standing in the car');
    assert.ok(Math.abs((walker.position.y ?? t.ground) - t.ground) < 0.05, 'on the ground floor');
    // The doorway is wide enough for the walker, all the way in.
    for (let r = 0.7; r >= 0; r -= 0.02) {
      const p = door(r);
      assert.ok(isSafe(world, p.x, p.z), `clear at ${r.toFixed(2)} from the middle`);
    }
    // Walking into the lobby wall beside the door, or the back of the car, goes nowhere.
    for (const angle of [ENTRANCE_ANGLE + 0.5, ENTRANCE_ANGLE + Math.PI / 2, ENTRANCE_ANGLE + Math.PI, ENTRANCE_ANGLE - 1.2]) {
      const p: WalkPoint = { x: at(angle, 0.6).x, z: at(angle, 0.6).z };
      walkTo(world, p, t.x, t.z);
      assert.ok(Math.hypot(p.x - t.x, p.z - t.z) > SHAFT_RADIUS, `stopped outside the shaft wall at angle ${angle.toFixed(2)}`);
    }
  });

  void it('rides up with the walker held in the car, then lets them out on the deck', () => {
    const walker = enterCar();
    const lift = new Elevator(t.ground, t.deckY);
    const eye = ride(walker, lift);
    for (let i = 1; i < eye.length; i += 1) {
      assert.ok(eye[i]! >= eye[i - 1]! - 1e-9, 'rises, never dips');
      assert.ok(eye[i]! - eye[i - 1]! < 0.02, 'smooth, no jump');
    }
    assert.ok(Math.abs(need(eye[eye.length - 1]) - (t.deckY + 0.15)) < 1e-6, 'eyes level with the room');
    assert.equal(walker.riding, false);
    assert.equal(walker.position.y, t.deckY);
    assert.ok(Math.abs(eyeGround(world, walker.position.x, walker.position.z, walker.position.y) - t.deckY) < 1e-9);
    assert.ok(isSafe(world, walker.position.x, walker.position.z, t.deckY), 'a valid place to stand');
  });

  void it('explores the room, steps out onto the balcony, and cannot leave through a window, the roof or over the rail', () => {
    const walker = enterCar();
    ride(walker, new Elevator(t.ground, t.deckY));
    const p = walker.position;
    // Out of the car, then all the way round the room between the car and the glass.
    walkTo(world, p, door(0.28).x, door(0.28).z);
    assert.ok(!insideCabin(t, p.x, p.z));
    for (let k = 0; k <= 16; k += 1) {
      const target = at(ENTRANCE_ANGLE + (k / 16) * TAU, 0.29);
      walkTo(world, p, target.x, target.z);
      assert.ok(Math.hypot(p.x - target.x, p.z - target.z) < 0.03, `reaches the ring at ${k}/16`);
      assert.equal(p.y, t.deckY, 'stays on the deck');
      assert.ok(Math.hypot(p.x - t.x, p.z - t.z) < ROOM_INNER_RADIUS, 'inside the glass');
    }
    // Pressing into the glass from inside: stopped at the panes, in every direction except the door.
    for (let k = 1; k < 16; k += 1) {
      const angle = ENTRANCE_ANGLE + (k / 16) * TAU;
      const q: WalkPoint = { x: at(angle, 0.29).x, z: at(angle, 0.29).z, y: t.deckY };
      walkTo(world, q, at(angle, 0.9).x, at(angle, 0.9).z);
      assert.ok(Math.hypot(q.x - t.x, q.z - t.z) < ROOM_INNER_RADIUS, `stopped by the glass at ${k}/16`);
    }
    // Through the door onto the balcony.
    const q: WalkPoint = { x: door(0.29).x, z: door(0.29).z, y: t.deckY };
    walkTo(world, q, door(0.52).x, door(0.52).z);
    assert.ok(Math.hypot(q.x - t.x, q.z - t.z) > ROOM_RADIUS, 'out on the balcony');
    assert.equal(q.y, t.deckY);
    // All the way round the balcony, and no further than the rail.
    for (let k = 0; k <= 24; k += 1) {
      const target = at(ENTRANCE_ANGLE + (k / 24) * TAU, 0.5);
      walkTo(world, q, target.x, target.z);
      assert.ok(Math.hypot(q.x - target.x, q.z - target.z) < 0.03, `walks the balcony at ${k}/24`);
    }
    for (let k = 0; k < 24; k += 1) {
      const angle = (k / 24) * TAU;
      const edge: WalkPoint = { x: at(angle, 0.5).x, z: at(angle, 0.5).z, y: t.deckY };
      walkTo(world, edge, at(angle, 1.2).x, at(angle, 1.2).z);
      assert.ok(Math.hypot(edge.x - t.x, edge.z - t.z) <= DECK_WALK_RADIUS + 1e-6, 'never past the rail');
      assert.equal(edge.y, t.deckY, 'never falls');
    }
    assert.ok(DECK_WALK_RADIUS < RAIL_RADIUS);
  });

  void it('returns to the elevator, rides down, and walks out of the door', () => {
    const walker = enterCar();
    const lift = new Elevator(t.ground, t.deckY);
    ride(walker, lift);
    const p = walker.position;
    walkTo(world, p, door(0.3).x, door(0.3).z);
    walkTo(world, p, t.x, t.z);
    assert.ok(insideCabin(t, p.x, p.z), 'back in the car');
    const eye = ride(walker, lift);
    for (let i = 1; i < eye.length; i += 1) assert.ok(eye[i]! <= eye[i - 1]! + 1e-9, 'descends, never rises');
    assert.equal(walker.position.y, undefined, 'back on the ground');
    assert.ok(Math.abs(need(eye[eye.length - 1]) - (t.ground + 0.15)) < 1e-6);
    walkTo(world, walker.position, door(0.7).x, door(0.7).z);
    assert.ok(Math.hypot(walker.position.x - t.x, walker.position.z - t.z) > FOOT_RADIUS, 'out of the door');
    assert.ok((walker.position.y ?? 0) < t.deckY - 1, 'on the ground');
  });

  void it('is cancelled safely: reset the lift and return the walker to the entrance, free to walk', () => {
    const walker = enterCar();
    const lift = new Elevator(t.ground, t.deckY);
    lift.request();
    for (let i = 0; i < 150; i += 1) {
      lift.update(1 / 60);
      walker.holdInCar(t.x, t.z, lift.cabinY);
      walker.update(1 / 60, new ExploreInput(), true);
    }
    assert.ok(lift.riding && walker.riding);
    lift.reset();
    walker.returnToEntrance();
    assert.equal(walker.riding, false);
    assert.equal(lift.level, 'ground');
    assert.ok(isSafe(world, walker.position.x, walker.position.z, walker.position.y));
    const input = new ExploreInput();
    input.press('forward');
    const before = { x: walker.position.x, z: walker.position.z };
    for (let i = 0; i < 30; i += 1) walker.update(1 / 60, input, true);
    assert.ok(Math.hypot(walker.position.x - before.x, walker.position.z - before.z) > 0.05, 'can walk again');
  });

  void it('keeps the room and the lobby apart: someone on the ground ignores the room, someone on the deck ignores the lobby', () => {
    const lobby = world.boxes.filter((b) => b.id.startsWith('lobby-'));
    const room = world.boxes.filter((b) => b.id.startsWith('room-'));
    assert.ok(lobby.length > 10 && room.length > 10);
    for (const b of lobby) assert.equal(b.clearAbove, t.deckY - STEP_UP);
    for (const b of room) assert.ok(b.floor === t.deckY - STEP_UP && b.clearAbove === undefined);
    // On the ground a point in the room wall's ring is free (the room is far above); on the deck it is a wall.
    const wall = at(ENTRANCE_ANGLE + 1.3, (ROOM_RADIUS + ROOM_INNER_RADIUS) / 2);
    assert.ok(clearance(world, wall.x, wall.z, t.ground) > clearance(world, wall.x, wall.z, t.deckY));
    assert.ok(clearance(world, wall.x, wall.z, t.deckY) < 0);
    const boxes = towerBoxes();
    assert.equal(world.boxes.filter((b) => /^(lobby|lift)-/.test(b.id)).length, boxes.ground.length);
    assert.equal(world.boxes.filter((b) => /^(room|car)-/.test(b.id)).length, boxes.deck.length);
    // The deck is the floor above the lobby, not the other way round.
    assert.equal(floorAt(world, t.x, t.z, t.deckY).on, true);
    assert.equal(floorAt(world, t.x, t.z, t.ground).on, false);
  });

  void it('tries the keyboard and the joystick on the whole route: road, path, door, car, ride, room', () => {
    const foot = need(t.path[0]);
    for (const device of ['keyboard', 'joystick'] as const) {
      const walker = new Walker(world, { x: foot.x, z: foot.z, yaw: 0 });
      const input = new ExploreInput();
      const route = [...t.path, door(0.45), door(0.2), { x: t.x, z: t.z }];
      let guard = 0;
      for (const q of route) {
        while (Math.hypot(q.x - walker.position.x, q.z - walker.position.z) > 0.03 && guard < 20000) {
          guard += 1;
          const wanted = Math.atan2(q.x - walker.position.x, q.z - walker.position.z);
          const turn = Math.atan2(Math.sin(wanted - walker.yaw), Math.cos(wanted - walker.yaw));
          input.look(-turn / 0.0024, 0, 0.0024);
          if (device === 'keyboard') input.press('forward');
          else input.setJoystick(true, 0, 1);
          walker.update(1 / 60, input, true);
        }
      }
      input.clear();
      assert.ok(guard < 20000, `${device} reaches the car`);
      assert.ok(insideCabin(t, walker.position.x, walker.position.z), `${device} ends in the car`);
    }
  });
});

void describe('Haven observation tower: island-local transform', () => {
  void it('keeps the deck and path in island-local space: board positions follow the island when it moves and turns', () => {
    const t = need(tower);
    for (const cell of [{ row: 0, col: 0 }, { row: 1, col: 1 }, { row: 2, col: 2 }]) {
      const centre = cellToWorld(cell);
      for (let rotation = 0; rotation < 4; rotation += 1) {
        const deck = islandToBoard({ x: t.x, y: t.deckY, z: t.z }, cell, rotation);
        assert.equal(deck.y, t.deckY, 'height is unchanged');
        assert.ok(Math.abs(Math.hypot(deck.x - centre.x, deck.z - centre.z) - Math.hypot(t.x, t.z)) < 1e-9);
        for (const q of t.path) {
          const b = islandToBoard(q, cell, rotation);
          assert.ok(Math.abs(Math.hypot(b.x - deck.x, b.z - deck.z) - Math.hypot(q.x - t.x, q.z - t.z)) < 1e-9);
        }
      }
    }
    // The walk world is island-local: it does not depend on where the island is.
    assert.deepEqual(buildWalkWorld(blueprint, SEED).boxes, buildWalkWorld(blueprint, SEED).boxes);
  });
});

void describe('Haven observation tower: guided tour and landmark', () => {
  const tour = resolveTour(blueprint);
  const t = need(tower);

  void it('shows the tower: from the hill, the door, the elevator, the ascent, the room and the balcony', () => {
    const ids = tour.stops.map((s) => s.id);
    for (const id of ['tower-path', 'tower-door', 'tower-lift', 'tower-rise', 'tower-room', 'tower-balcony']) assert.ok(ids.includes(id), id);
    assert.ok(ids.indexOf('tower-path') < ids.indexOf('tower-door') && ids.indexOf('tower-door') < ids.indexOf('tower-lift') && ids.indexOf('tower-lift') < ids.indexOf('tower-rise') && ids.indexOf('tower-rise') < ids.indexOf('tower-room') && ids.indexOf('tower-room') < ids.indexOf('tower-balcony'));
    assert.ok(!ids.includes('tower-climb'), 'no stair stop');
    const lift = need(tour.stops.find((s) => s.id === 'tower-lift'));
    const rise = need(tour.stops.find((s) => s.id === 'tower-rise'));
    assert.ok(insideCabin(t, lift.eye.x, lift.eye.z) && insideCabin(t, rise.eye.x, rise.eye.z), 'both lift stops are inside the car');
    assert.ok(Math.abs(rise.eye.y - (t.deckY + 0.15)) < 1e-9 && rise.eye.y - lift.eye.y > 1);
    const room = need(tour.stops.find((s) => s.id === 'tower-room'));
    const balcony = need(tour.stops.find((s) => s.id === 'tower-balcony'));
    assert.ok(Math.hypot(room.eye.x - t.x, room.eye.z - t.z) < ROOM_INNER_RADIUS);
    assert.ok(Math.hypot(balcony.eye.x - t.x, balcony.eye.z - t.z) > ROOM_RADIUS && Math.hypot(balcony.eye.x - t.x, balcony.eye.z - t.z) < DECK_WALK_RADIUS);
    assert.ok(room.landmark && balcony.landmark && room.fov >= 60 && balcony.fov >= 60);
    assert.equal(tour.stops[tour.stops.length - 1]?.kind, 'exit');
  });

  void it('flies a safe path through the tower: in through the door, up the shaft, out through the room door, never through a wall, the roof or a post', () => {
    const world = buildWalkWorld(blueprint, SEED);
    const model = towerModel(t, (x, z) => groundHeight({ blueprint }, x, z));
    const player = new TourPlayer(tour);
    const shot = createShot();
    for (let time = 0; time < player.total; time += 0.02) {
      player.update(0.02);
      player.sample(shot);
      const { x, y, z } = shot.eye;
      const r = Math.hypot(x - t.x, z - t.z);
      assert.ok(y - groundHeight(world, x, z) >= 0.1, 'above the hill');
      assert.ok(clearance(world, x, z, y >= t.deckY - 0.1 ? t.deckY : undefined) > -1e-6 || r > ROOF_RADIUS + 0.2 || y > t.deckY + ROOM_HEIGHT, `clear of the walls at ${time.toFixed(2)}`);
      if (r < ROOM_RADIUS + 0.05) assert.ok(y < t.deckY + ROOM_HEIGHT - 0.02 || y > t.topY, `under the roof at ${time.toFixed(2)}`);
      for (const post of model.deckPosts) {
        if (y > post.bottom - 0.02 && y < post.top + 0.02) assert.ok(Math.hypot(x - post.x, z - post.z) > 0.03, `not through a post at ${time.toFixed(2)}`);
      }
    }
  });

  void it('names the tower as a landmark', () => {
    const landmark = need(blueprint.structures.find((s) => s.id === 'watchtower'));
    assert.ok(landmark.landmark);
    assert.ok(LOBBY_HEIGHT > 0.2);
  });
});

void describe('Haven observation tower: camera framing', () => {
  void it('includes the top and rim of the tower for every cell and turn', () => {
    const points = boardFramingPoints();
    const tip = need(watchtowerFramingPoints()[0]);
    assert.ok(tip.y >= BOARD_TOP_Y - 0.5, 'bounded by the same envelope');
    assert.equal(tip.y, WATCHTOWER_TOP_LIMIT);
    for (let row = 0; row < 3; row += 1) {
      for (let col = 0; col < 3; col += 1) {
        for (let turn = 0; turn < 4; turn += 1) {
          const b = islandToBoard(tip, { row, col }, turn);
          assert.ok(points.some((p) => p.y === tip.y && Math.hypot(p.x - b.x, p.z - b.z) < 1e-9), `tip for cell ${row},${col} turn ${turn}`);
        }
      }
    }
  });
});
