import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createDailyPuzzleState } from '../daily/daily-format.ts';
import { generateDailyPuzzle } from '../daily/daily-generator.ts';
import { islandBlueprint } from '../island-design/island-blueprints.ts';
import { surfaceHeight } from '../island-design/island-terrain.ts';
import { createShot } from '../cinematic/camera-path.ts';
import { ISLAND_RADIUS, cellToWorld } from '../world-layout.ts';
import { ISLAND_ARCHETYPES } from '../world-types.ts';
import { ExploreInput, LOOK_SENSITIVITY, PITCH_LIMIT, WALK_SPEED, Walker, joystickVector, moveKeyFor } from './explore-controls.ts';
import { EYE_HEIGHT, WALK_BOUNDARY, buildWalkWorld, clearance, clearanceAt, groundHeight, insideBoundary, isSafe, recover, walk } from './island-walk.ts';
import { LANDMARKS, islandLandmarks, nearestLandmark, proximityLevels } from './landmarks.ts';
import { TourPlayer } from './tour-player.ts';
import { TOURS, islandToBoard, isOutsideIsland, resolveTour, tourTotalSeconds, tourTravelSeconds } from './tours.ts';

const SEED = 12345;

function walkFor(walker: Walker, input: ExploreInput, seconds: number, dt = 1 / 60): void {
  for (let t = 0; t < seconds; t += dt) walker.update(dt, input, true);
}

void describe('guided tours', () => {
  void it('defines a tour for all six islands of about 20‒30 seconds of travel', () => {
    for (const archetype of ISLAND_ARCHETYPES) {
      const tour = TOURS[archetype];
      assert.equal(tour.archetype, archetype);
      assert.ok(tour.stops.length >= 7, `${archetype} has enough stops`);
      const travel = tourTravelSeconds(tour);
      assert.ok(travel >= 15 && travel <= 30, `${archetype} travel ${travel}`);
      assert.ok(tourTotalSeconds(tour) <= 34, `${archetype} total`);
      assert.equal(tour.stops[0]?.travel, 0, 'the first stop is where the tour begins');
      assert.ok(tour.stops.filter((s) => s.landmark).length >= 4, `${archetype} landmarks`);
      const kinds = new Set(tour.stops.map((s) => s.kind));
      assert.ok(kinds.has('aerial') && (kinds.has('street') || kinds.has('landmark')), `${archetype} mixes aerial and street level`);
    }
  });

  void it('never puts the camera inside a building, below the ground or into the void along the whole path', () => {
    for (const archetype of ISLAND_ARCHETYPES) {
      const blueprint = islandBlueprint(archetype);
      const world = buildWalkWorld(blueprint, SEED);
      const player = new TourPlayer(resolveTour(blueprint));
      const shot = createShot();
      for (let t = 0; t < player.total; t += 0.05) {
        player.update(0.05);
        player.sample(shot);
        const e = shot.eye;
        const r = Math.hypot(e.x, e.z);
        if (r <= ISLAND_RADIUS) {
          assert.ok(e.y - groundHeight(world, e.x, e.z) >= 0.1, `${archetype} above ground at t=${t.toFixed(2)}`);
          assert.ok(clearanceAt(world, e.x, e.y, e.z) > -1e-6, `${archetype} clear of obstacles at t=${t.toFixed(2)}`);
        } else {
          assert.ok(e.y >= -0.4, `${archetype} not below the island at t=${t.toFixed(2)}`);
        }
        assert.ok(Number.isFinite(e.x + e.y + e.z + shot.look.x + shot.look.y + shot.look.z));
      }
    }
  });

  void it('places street-level stops at human eye height above the real terrain', () => {
    for (const archetype of ISLAND_ARCHETYPES) {
      const blueprint = islandBlueprint(archetype);
      for (const stop of resolveTour(blueprint).stops) {
        if (stop.kind !== 'street' || isOutsideIsland(stop.eye)) continue;
        const above = stop.eye.y - surfaceHeight(blueprint.terrain, stop.eye.x, stop.eye.z);
        assert.ok(above >= 0.12 && above <= 0.3, `${archetype}/${stop.id} ${above}`);
      }
    }
  });

  void it('converts island-local stops to the board through the island transform, after moving and rotating', () => {
    const blueprint = islandBlueprint('water');
    const stops = resolveTour(blueprint).stops;
    for (const cell of [{ row: 0, col: 0 }, { row: 1, col: 2 }, { row: 2, col: 1 }]) {
      for (let rotation = 0; rotation < 4; rotation += 1) {
        const centre = cellToWorld(cell);
        for (const stop of stops) {
          const p = islandToBoard(stop.eye, cell, rotation);
          // Distance from the island centre and height are preserved; the direction turns with the island.
          assert.ok(Math.abs(Math.hypot(p.x - centre.x, p.z - centre.z) - Math.hypot(stop.eye.x, stop.eye.z)) < 1e-9);
          assert.equal(p.y, stop.eye.y);
        }
        const east = islandToBoard({ x: 1, y: 0, z: 0 }, cell, rotation);
        // A quarter turn clockwise seen from above (three.js rotation.y = −π/2) maps +X to +Z.
        const expected = [
          [1, 0],
          [0, 1],
          [-1, 0],
          [0, -1],
        ][rotation];
        assert.ok(expected);
        assert.ok(Math.abs(east.x - centre.x - (expected[0] ?? 0)) < 1e-9 && Math.abs(east.z - centre.z - (expected[1] ?? 0)) < 1e-9, `rotation ${rotation}`);
      }
    }
  });
});

void describe('tour player', () => {
  const tour = resolveTour(islandBlueprint('residential'));

  void it('announces arrivals, pauses, resumes and finishes', () => {
    const player = new TourPlayer(tour);
    const arrived: number[] = [];
    let finished = false;
    const run = (seconds: number): void => {
      for (let t = 0; t < seconds; t += 0.05) {
        for (const e of player.update(0.05)) {
          if (e.type === 'arrive') arrived.push(e.index);
          else finished = true;
        }
      }
    };
    run(0.1);
    assert.deepEqual(arrived, [0]);
    player.pause();
    const at = player.elapsed;
    run(2);
    assert.equal(player.elapsed, at, 'paused tours do not advance');
    player.resume();
    run(player.total + 1);
    assert.ok(finished && player.finished);
    assert.deepEqual(arrived, tour.stops.map((_, i) => i), 'every stop announced once, in order');
    assert.equal(player.progress, 1);
  });

  void it('steps between stops with Previous and Next, and Replay starts over', () => {
    const player = new TourPlayer(tour);
    player.update(0.016);
    const jumps = player.jumpCount;
    assert.ok(player.next());
    assert.equal(player.currentIndex, 1);
    assert.ok(player.jumpCount > jumps, 'the client blends over the jump');
    player.update(0.016);
    assert.ok(player.previous());
    assert.equal(player.currentIndex, 0);
    assert.equal(player.previous(), false, 'nothing before the first stop');
    for (let i = 0; i < tour.stops.length + 2; i += 1) player.next();
    assert.ok(player.finished);
    player.restart();
    assert.equal(player.currentIndex, 0);
    assert.equal(player.finished, false);
  });

  void it('holds every viewpoint still with reduced motion and never travels on its own', () => {
    const player = new TourPlayer(tour, true);
    const a = createShot();
    const b = createShot();
    player.update(0.016);
    player.sample(a);
    for (let i = 0; i < 300; i += 1) player.update(0.05);
    player.sample(b);
    assert.deepEqual(a, b);
    assert.equal(player.currentIndex, 0);
    player.next();
    player.update(0.016);
    player.sample(b);
    assert.deepEqual(b.eye, tour.stops[1]?.eye);
  });
});

void describe('landmarks', () => {
  void it('resolves every landmark to real blueprint metadata on the island', () => {
    for (const archetype of ISLAND_ARCHETYPES) {
      const blueprint = islandBlueprint(archetype);
      const resolved = islandLandmarks(blueprint);
      assert.equal(resolved.length, LANDMARKS[archetype].length, `${archetype}: every anchor exists`);
      for (const l of resolved) {
        assert.ok(Math.hypot(l.position.x, l.position.z) < ISLAND_RADIUS, `${archetype}/${l.id} on the island`);
        assert.ok(l.title.length > 0 && l.description.length > 0);
      }
    }
  });

  void it('discovers the nearest landmark within its radius only', () => {
    const list = islandLandmarks(islandBlueprint('water'));
    const reservoir = list.find((l) => l.id === 'reservoir');
    assert.ok(reservoir);
    assert.equal(nearestLandmark(list, reservoir.position.x + 0.05, reservoir.position.z)?.id, 'reservoir');
    assert.equal(nearestLandmark(list, 9, 9), null);
  });

  void it('reports sound proximity for the 7F hooks', () => {
    const blueprint = islandBlueprint('water');
    const fall = blueprint.audio.find((a) => a.kind === 'waterfall');
    assert.ok(fall);
    const near = proximityLevels(blueprint.audio, fall.position.x, fall.position.y, fall.position.z);
    assert.ok(near.waterfall > 0.9);
    assert.equal(proximityLevels(blueprint.audio, 50, 0, 50).waterfall, 0);
  });
});

void describe('free exploration: collision and terrain', () => {
  void it('starts every island at a safe entrance inside the walkable area', () => {
    for (const archetype of ISLAND_ARCHETYPES) {
      const world = buildWalkWorld(islandBlueprint(archetype), SEED);
      assert.ok(isSafe(world, world.entrance.x, world.entrance.z), archetype);
    }
  });

  void it('walks forward at the walking speed, frame-rate independently', () => {
    const world = buildWalkWorld(islandBlueprint('farm'), SEED);
    const fast = new Walker(world);
    const slow = new Walker(world);
    const input = new ExploreInput();
    input.press('forward');
    walkFor(fast, input, 0.5, 1 / 120);
    walkFor(slow, input, 0.5, 1 / 30);
    const da = Math.hypot(fast.position.x - world.entrance.x, fast.position.z - world.entrance.z);
    const db = Math.hypot(slow.position.x - world.entrance.x, slow.position.z - world.entrance.z);
    assert.ok(da > WALK_SPEED * 0.4, `moved ${da}`);
    assert.ok(Math.abs(da - db) < 0.03, `${da} vs ${db}`);
  });

  void it('never enters a building, rock, tree or pond, whatever the direction', () => {
    for (const archetype of ISLAND_ARCHETYPES) {
      const blueprint = islandBlueprint(archetype);
      const world = buildWalkWorld(blueprint, SEED, [{ x: 0.5, z: -0.5, radius: 0.2 }]);
      for (let k = 0; k < 16; k += 1) {
        const walker = new Walker(world);
        walker.yaw = (k / 16) * Math.PI * 2;
        const input = new ExploreInput();
        input.press('forward');
        input.press('sprint');
        for (let i = 0; i < 400; i += 1) {
          walker.update(1 / 30, input, true);
          assert.ok(clearance(world, walker.position.x, walker.position.z) > -1e-3, `${archetype} heading ${k} step ${i}`);
          assert.ok(insideBoundary(world, walker.position.x, walker.position.z), `${archetype} stays on the island`);
        }
      }
    }
  });

  void it('stops at the cliff edge (the boundary sits inside the island outline)', () => {
    const world = buildWalkWorld(islandBlueprint('water'), SEED);
    assert.ok(WALK_BOUNDARY < 1);
    const p = { x: world.entrance.x, z: world.entrance.z };
    for (let i = 0; i < 200; i += 1) walk(world, p, 0.05, 0.05);
    const outline = world.shape.radiusAt(Math.atan2(p.z, p.x));
    assert.ok(Math.hypot(p.x, p.z) < outline * 0.9, 'well inside the island outline');
  });

  void it('does not tunnel through thin obstacles on a huge step', () => {
    const world = buildWalkWorld(islandBlueprint('factory'), SEED);
    const hall = world.boxes.find((b) => b.id === 'main-hall');
    assert.ok(hall);
    const p = { x: hall.x + 0.9, z: hall.z };
    if (!isSafe(world, p.x, p.z)) recover(world, p);
    walk(world, p, -2, 0);
    assert.ok(clearance(world, p.x, p.z) > -1e-3);
  });

  void it('follows the terrain at eye height, including hills', () => {
    const blueprint = islandBlueprint('residential');
    const world = buildWalkWorld(blueprint, SEED);
    const walker = new Walker(world);
    const input = new ExploreInput();
    input.press('forward');
    for (let i = 0; i < 240; i += 1) {
      const frame = walker.update(1 / 60, input, true);
      const ground = groundHeight(world, frame.eye.x, frame.eye.z);
      assert.ok(frame.eye.y > ground + EYE_HEIGHT * 0.6, 'never below eye height');
      assert.ok(frame.eye.y < ground + EYE_HEIGHT + 0.2, 'never floating');
    }
  });

  void it('recovers a camera that ends up somewhere invalid', () => {
    const world = buildWalkWorld(islandBlueprint('farm'), SEED);
    const barn = world.boxes.find((b) => b.id === 'barn');
    assert.ok(barn);
    const inside = { x: barn.x, z: barn.z };
    assert.ok(recover(world, inside));
    assert.ok(isSafe(world, inside.x, inside.z));
    const lost = { x: Number.NaN, z: 7 };
    recover(world, lost);
    assert.ok(isSafe(world, lost.x, lost.z));
    const walker = new Walker(world, { x: 40, z: 40, yaw: 0 });
    assert.ok(isSafe(world, walker.position.x, walker.position.z));
    walker.returnToEntrance();
    assert.deepEqual(walker.position, { x: world.entrance.x, z: world.entrance.z });
  });
});

void describe('free exploration: controls', () => {
  void it('maps WASD, arrows and Shift, and leaves other keys to the page', () => {
    assert.equal(moveKeyFor('KeyW'), 'forward');
    assert.equal(moveKeyFor('ArrowUp'), 'forward');
    assert.equal(moveKeyFor('KeyA'), 'left');
    assert.equal(moveKeyFor('ArrowRight'), 'right');
    assert.equal(moveKeyFor('ShiftLeft'), 'sprint');
    assert.equal(moveKeyFor('KeyQ'), null);
    assert.equal(moveKeyFor('Escape'), null);
  });

  void it('normalises diagonal movement and merges keyboard and joystick', () => {
    const input = new ExploreInput();
    input.press('forward');
    input.press('right');
    const both = input.intent();
    assert.ok(Math.abs(Math.hypot(both.forward, both.strafe) - 1) < 1e-9);
    input.clear();
    input.setJoystick(true, 0, 0.5);
    assert.equal(input.intent().forward, 0.5);
    input.setJoystick(false);
    assert.equal(input.intent().forward, 0);
  });

  void it('has a dead zone and clamps the joystick to its rim', () => {
    assert.deepEqual(joystickVector(100, 100, 103, 101, 52), { x: 0, y: 0 });
    const full = joystickVector(100, 100, 100, 0, 52);
    assert.ok(Math.abs(full.y - 1) < 1e-9 && Math.abs(full.x) < 1e-9, 'up is forward, clamped');
    const half = joystickVector(100, 100, 126, 100, 52);
    assert.ok(half.x > 0 && half.x < 1);
  });

  void it('turns look gestures into yaw and pitch, with pointer lock and drag sensitivities, and clamps pitch', () => {
    const world = buildWalkWorld(islandBlueprint('forest'), SEED);
    const walker = new Walker(world);
    const input = new ExploreInput();
    const yaw = walker.yaw;
    input.look(100, 0, LOOK_SENSITIVITY.drag);
    walker.update(1 / 60, input, true);
    assert.ok(Math.abs(walker.yaw - (yaw - 100 * LOOK_SENSITIVITY.drag)) < 1e-9);
    input.look(0, 100, LOOK_SENSITIVITY.locked);
    walker.update(1 / 60, input, true);
    input.look(0, -100000, LOOK_SENSITIVITY.touch);
    walker.update(1 / 60, input, true);
    assert.equal(walker.pitch, PITCH_LIMIT);
    input.look(Number.NaN, 4, 1);
    walker.update(1 / 60, input, true);
    assert.ok(Number.isFinite(walker.yaw));
  });

  void it('stops moving when input is cleared (touch cancelled, focus lost, page hidden)', () => {
    const world = buildWalkWorld(islandBlueprint('power'), SEED);
    const walker = new Walker(world);
    const input = new ExploreInput();
    input.setJoystick(true, 0, 1);
    input.press('forward');
    input.clear();
    const before = { ...walker.position };
    walkFor(walker, input, 1);
    assert.deepEqual(walker.position, before);
  });

  void it('does not bob the camera with reduced motion', () => {
    const world = buildWalkWorld(islandBlueprint('farm'), SEED);
    const walker = new Walker(world);
    const input = new ExploreInput();
    input.press('forward');
    const heights = new Set<number>();
    for (let i = 0; i < 30; i += 1) {
      const f = walker.update(1 / 60, input, true);
      heights.add(Math.round((f.eye.y - groundHeight(world, f.eye.x, f.eye.z)) * 1e4));
    }
    // Only smoothing toward the (changing) ground remains; there is no periodic bob.
    assert.ok(heights.size < 30);
  });
});

void describe('puzzle and competitive isolation', () => {
  void it('tours, exploration and victory planning never touch the puzzle state', () => {
    const { puzzle } = generateDailyPuzzle('2027-05-02');
    const state = createDailyPuzzleState(puzzle);
    const snapshot = JSON.stringify(state);
    for (const archetype of ISLAND_ARCHETYPES) {
      const blueprint = islandBlueprint(archetype);
      const player = new TourPlayer(resolveTour(blueprint));
      for (let i = 0; i < 50; i += 1) player.update(0.1);
      const walker = new Walker(buildWalkWorld(blueprint, SEED));
      const input = new ExploreInput();
      input.press('forward');
      walkFor(walker, input, 1);
    }
    assert.equal(JSON.stringify(state), snapshot);
    assert.equal(state.history.length, 0, 'no moves spent');
  });
});
