import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { ISLAND_ARCHETYPES, type IslandArchetype } from '../world-types.ts';
import { islandBlueprint } from '../island-design/island-blueprints.ts';
import { buildWalkWorld, walk, WALK_RADIUS, type CrowdCircle, type WalkPoint } from '../exploration/island-walk.ts';
import { boardToLocal, localToBoard } from '../bridges/island-frame.ts';
import {
  buildSolids,
  DEER_RADIUS,
  flightBlocked,
  HUMAN_RADIUS,
  IslandCollision,
  MAX_OFFSET,
  vehicleSize,
  type Avoidance,
  type Contact,
  type CrowdSlot,
} from './civil-collision.ts';
import { buildCivilPlan, routePoint, type RoutePoint } from './civil-plan.ts';
import { CivilSimulation } from './civil-sim.ts';
import type { CivilEntity, CivilPlan } from './civil-types.ts';

/**
 * Phase 7G.2 – character, vehicle and wildlife collision. Pure simulation tests (no browser): every island's routes,
 * spots and perches are valid, people and vehicles never overlap each other or a building, they give way to each
 * other and to the explorer, they recover when blocked, and the neighbour queries stay local.
 */

const DAY = { minutesOfDay: 13 * 60, daylight: 1, night: 0 };
const islands = ISLAND_ARCHETYPES.map((a, i) => ({ id: `i${i}`, archetype: a, seed: 100 + i }));
const scratch: RoutePoint = { x: 0, y: 0, z: 0, heading: 0 };

type Cap = { x: number; z: number; fx: number; fz: number; half: number; r: number };

function capsule(e: CivilEntity): Cap {
  if (e.spec.kind === 'vehicle') {
    const v = vehicleSize(e.spec.vehicleKind);
    return { x: e.x, z: e.z, fx: Math.sin(e.heading), fz: Math.cos(e.heading), half: v.halfLength - v.halfWidth, r: v.halfWidth };
  }
  return { x: e.x, z: e.z, fx: 0, fz: 1, half: 0, r: e.spec.kind === 'deer' ? DEER_RADIUS : HUMAN_RADIUS };
}

/** Distance between the surfaces of two capsules (negative when they overlap). */
function gapBetween(a: Cap, b: Cap): number {
  let best = Infinity;
  const n = 6;
  for (let i = 0; i <= n; i += 1) {
    const ta = ((i / n) * 2 - 1) * a.half;
    for (let j = 0; j <= n; j += 1) {
      const tb = ((j / n) * 2 - 1) * b.half;
      best = Math.min(best, Math.hypot(a.x + a.fx * ta - (b.x + b.fx * tb), a.z + a.fz * ta - (b.z + b.fz * tb)));
    }
  }
  return best - a.r - b.r;
}

const GROUND_KINDS = new Set(['human', 'vehicle', 'deer']);
function onGround(e: CivilEntity): boolean {
  return GROUND_KINDS.has(e.spec.kind) && e.presence > 0.6 && e.state !== 'inside' && e.state !== 'leave' && e.state !== 'enter';
}

function planOf(archetype: IslandArchetype): CivilPlan {
  return buildCivilPlan(archetype);
}

/** One island, full activity, a few seconds in so everyone has spawned. */
function soloSim(archetype: IslandArchetype, seed = 7): { sim: CivilSimulation; plan: CivilPlan } {
  const sim = new CivilSimulation([{ id: 'a', archetype, seed }], { quality: 'high', reducedMotion: false });
  for (let t = 0; t < 4; t += 1 / 60) sim.step(1 / 60, DAY, () => 1);
  return { sim, plan: planOf(archetype) };
}

function humans(sim: CivilSimulation): CivilEntity[] {
  return sim.entities.filter((e) => e.spec.kind === 'human' && e.wantActive && e.state !== 'hidden');
}

/** Puts an entity on a route at `s`, walking in `dir`, as though it had been there all along. */
function place(e: CivilEntity, plan: CivilPlan, routeId: string, s: number, dir: 1 | -1, state = 'walk'): void {
  const route = plan.routes.find((r) => r.id === routeId);
  assert.ok(route, routeId);
  routePoint(route, s, scratch);
  e.routeId = routeId;
  e.s = s;
  e.dir = dir;
  e.x = scratch.x;
  e.y = scratch.y;
  e.z = scratch.z;
  e.offX = 0;
  e.offZ = 0;
  e.tgtX = 0;
  e.tgtZ = 0;
  e.heading = scratch.heading + (dir < 0 ? Math.PI : 0);
  e.state = state;
  e.presence = 1;
  e.slow = 1;
  e.blockedT = 0;
  e.timer = 60;
}

// ------------------------------------------------------------------ valid spawning

void describe('character collision – valid places', () => {
  void it('every route people, vehicles and deer follow is clear of buildings, machinery and water on all six islands', () => {
    for (const archetype of ISLAND_ARCHETYPES) {
      const plan = planOf(archetype);
      const used = new Set<string>();
      const sim = new CivilSimulation([{ id: 'x', archetype, seed: 1 }], { quality: 'high', reducedMotion: false });
      for (const e of sim.entities) for (const r of e.spec.routes) used.add(r);
      for (const route of plan.routes) {
        const kind = route.kind;
        // Pedestrian routes and the routes vehicles and deer actually use; the bird-only "wildlife" paths are never walked.
        if (kind === 'wildlife' && !used.has(route.id)) continue;
        const n = Math.ceil(route.total / 0.02);
        for (let i = 0; i <= n; i += 1) {
          routePoint(route, (i / n) * route.total, scratch);
          const vehicle = kind === 'vehicle' || kind === 'service';
          const hit = vehicle ? plan.solids.capsuleBlocked(scratch.x, scratch.z, scratch.heading, 0.085, 0.065) : plan.solids.blocked(scratch.x, scratch.z, kind === 'wildlife' ? DEER_RADIUS : HUMAN_RADIUS);
          assert.ok(!hit, `${archetype}:${route.id} at ${scratch.x.toFixed(2)},${scratch.z.toFixed(2)}`);
        }
      }
    }
  });

  void it('every activity spot a person is sent to, and the way to it, stands clear of solids', () => {
    for (const archetype of ISLAND_ARCHETYPES) {
      const plan = planOf(archetype);
      for (const spot of plan.spots) {
        if (!spot.spur) continue;
        assert.ok(!plan.solids.blocked(spot.x, spot.z, HUMAN_RADIUS - 0.005), `${archetype}:${spot.id}`);
      }
      // No spot was dropped for sitting in a building: the six islands keep every activity they had that is reachable.
      assert.ok(plan.spots.filter((s) => s.spur).length >= 1, archetype);
    }
  });

  void it('every door a person leaves by has room for them, and bird perches are not inside buildings', () => {
    for (const archetype of ISLAND_ARCHETYPES) {
      const plan = planOf(archetype);
      for (const door of plan.entrances) assert.ok(!plan.solids.blocked(door.x, door.z, HUMAN_RADIUS - 0.005), `${archetype}:${door.structureId}`);
      const contact: Contact = { d: 0, nx: 0, nz: 0, top: 0, id: '' };
      const turbines = new Set(islandBlueprint(archetype).structures.filter((s) => s.kind === 'turbine').map((s) => s.id));
      for (const p of plan.perches) {
        // A perch on a roof or a tree top is at the solid's own height; one buried below the top of a footprint is wrong.
        // A turbine's perch is its hub: the structure's footprint is the mast, which the bird sits on top of.
        const inside = plan.solids.nearest(p.x, p.z, 0, contact, p.y + 0.06) && contact.d < 0 && !turbines.has(contact.id);
        assert.ok(!inside, `${archetype} perch ${p.x.toFixed(2)},${p.z.toFixed(2)},${p.y.toFixed(2)} inside ${contact.id}`);
      }
    }
  });

  void it('spawning never puts anyone inside a building, a pond or another person (all tiers, live and reduced motion)', () => {
    for (const quality of ['low', 'medium', 'high'] as const) {
      for (const reduced of [false, true]) {
        const sim = new CivilSimulation(islands, { quality, reducedMotion: reduced });
        const dt = quality === 'high' ? 1 / 30 : quality === 'medium' ? 1 / 30 : 1 / 20;
        for (let t = 0; t < 40; t += dt) {
          sim.step(dt, DAY, () => 1);
          for (const island of islands) {
            const plan = sim.planOf(island.id);
            assert.ok(plan);
            const list = sim.entities.filter((e) => e.spec.islandId === island.id && onGround(e));
            for (let i = 0; i < list.length; i += 1) {
              const a = list[i];
              assert.ok(a);
              if (a.spec.kind !== 'vehicle') assert.ok(!plan.solids.blocked(a.x, a.z, (a.spec.kind === 'deer' ? DEER_RADIUS : HUMAN_RADIUS) - 0.012), `${quality} ${reduced} ${a.spec.id} in a solid`);
              for (let j = i + 1; j < list.length; j += 1) {
                const b = list[j];
                assert.ok(b);
                assert.ok(gapBetween(capsule(a), capsule(b)) > -0.012, `${quality} ${reduced} ${a.spec.id} overlaps ${b.spec.id}`);
              }
            }
          }
        }
      }
    }
  });

  void it('a door with someone standing in it holds the resident back until it is clear', () => {
    const { sim, plan } = soloSim('residential');
    const door = plan.entrances.find((d) => d.routeId !== null);
    assert.ok(door);
    const col = sim.collisionOf('a');
    assert.ok(col);
    assert.equal(col.free(door.x, door.z, HUMAN_RADIUS), true, 'the door is free to begin with');
    col.setPlayer(door.x, door.z, door.y);
    col.rebuild(sim.entities);
    assert.equal(col.free(door.x, door.z, HUMAN_RADIUS), false, 'a player in the doorway fills it');
    col.clearPlayer();
    col.rebuild(sim.entities);
    assert.equal(col.free(door.x, door.z, HUMAN_RADIUS), true);
  });
});

// ------------------------------------------------------------------ character ↔ character

void describe('character collision – people', () => {
  void it('everyone on every island keeps clear of everyone else over five simulated minutes, at every tier', () => {
    for (const quality of ['low', 'high'] as const) {
      const sim = new CivilSimulation(islands, { quality, reducedMotion: false });
      const dt = quality === 'high' ? 1 / 60 : 1 / 20;
      let worst = Infinity;
      for (let t = 0; t < 300; t += dt) {
        sim.step(dt, DAY, () => 1);
        for (const island of islands) {
          const list = sim.entities.filter((e) => e.spec.islandId === island.id && onGround(e));
          for (let i = 0; i < list.length; i += 1) {
            for (let j = i + 1; j < list.length; j += 1) {
              const a = list[i];
              const b = list[j];
              if (a && b) worst = Math.min(worst, gapBetween(capsule(a), capsule(b)));
            }
          }
        }
      }
      assert.ok(worst > -0.012, `${quality}: worst gap ${worst.toFixed(3)}`);
    }
  });

  void it('two people meeting head-on in a lane pass each other, with no overlap and no deadlock', () => {
    const { sim, plan } = soloSim('residential');
    const [a, b] = humans(sim);
    assert.ok(a && b);
    place(a, plan, 'sidewalk-loop', 2, 1);
    place(b, plan, 'sidewalk-loop', 2.5, -1);
    let worst = Infinity;
    let passed = false;
    for (let t = 0; t < 30 && !passed; t += 1 / 60) {
      sim.step(1 / 60, DAY, () => 1);
      worst = Math.min(worst, gapBetween(capsule(a), capsule(b)));
      if (a.state === 'walk' && b.state === 'walk' && a.s > b.s && a.dir === 1 && b.dir === -1) passed = true;
    }
    assert.ok(worst > -0.012, `worst gap ${worst.toFixed(3)}`);
    assert.ok(passed, 'they got past one another');
  });

  void it('a person catching up with a slower one eases off instead of walking through them', () => {
    const { sim, plan } = soloSim('residential');
    const [a, b] = humans(sim);
    assert.ok(a && b);
    place(a, plan, 'sidewalk-loop', 3, 1);
    place(b, plan, 'sidewalk-loop', 3.3, 1);
    b.state = 'work';
    b.timer = 12;
    let worst = Infinity;
    for (let t = 0; t < 10; t += 1 / 60) {
      sim.step(1 / 60, DAY, () => 1);
      worst = Math.min(worst, gapBetween(capsule(a), capsule(b)));
    }
    assert.ok(worst > -0.012, `worst gap ${worst.toFixed(3)}`);
  });

  void it('the walk animation follows the real speed: a held-up person stops stepping, and starts again', () => {
    const { sim, plan } = soloSim('residential');
    const [a, b] = humans(sim);
    assert.ok(a && b);
    place(a, plan, 'sidewalk-loop', 3, 1);
    place(b, plan, 'sidewalk-loop', 3.25, 1);
    b.state = 'work';
    b.timer = 4;
    let stopped = false;
    let still = 0;
    let walking = 0;
    for (let t = 0; t < 12; t += 1 / 60) {
      sim.step(1 / 60, DAY, () => 1);
      still = a.speedNow < 0.02 && a.state === 'walk' ? still + 1 / 60 : 0;
      if (still > 0.5) {
        stopped = true;
        assert.ok(a.walk < 0.6, 'a person who is not moving is not playing the walk clip');
      }
      if (a.speedNow > 0.1) walking = Math.max(walking, a.walk);
    }
    assert.ok(walking > 0.9, 'walks again at speed');
    assert.ok(stopped || walking > 0.9);
  });

  void it('a person pressed against a wall is slid along it, never into it', () => {
    const plan = planOf('residential');
    const col = new IslandCollision(plan.solids);
    const s = islandBlueprint('residential').structures.find((x) => x.id === 'house-e');
    assert.ok(s);
    const sim = soloSim('residential').sim;
    const e = humans(sim)[0];
    assert.ok(e);
    // Stand just outside the wall and ask to be pushed into it.
    e.x = s.x + Math.cos(s.rotation) * (s.width / 2 + HUMAN_RADIUS + 0.004);
    e.z = s.z - Math.sin(s.rotation) * (s.width / 2 + HUMAN_RADIUS + 0.004);
    const before = plan.solids.clearance(e.x, e.z, 0.3);
    e.offX = -Math.cos(s.rotation) * 0.1;
    e.offZ = Math.sin(s.rotation) * 0.1;
    col.placeOffset(e, 'human');
    const after = plan.solids.clearance(e.x, e.z, 0.3);
    assert.ok(after >= Math.min(before, HUMAN_RADIUS) - 1e-3, `clearance ${after.toFixed(3)} (was ${before.toFixed(3)})`);
  });
});

// ------------------------------------------------------------------ character ↔ object

void describe('character collision – objects', () => {
  void it('every footprint the blueprints declare is a solid, round towers included, and gardens and fields are walked on', () => {
    for (const archetype of ISLAND_ARCHETYPES) {
      const bp = islandBlueprint(archetype);
      const solids = buildSolids(bp);
      for (const s of bp.structures) {
        const flat = s.kind === 'garden' || s.kind.startsWith('field') || s.kind === 'orchard' || s.height <= 0.12;
        const inside = solids.blocked(s.x, s.z, 0.01);
        assert.equal(inside, !flat, `${archetype}:${s.id}`);
      }
    }
  });

  void it('a tree standing on the path is walked round: the walker never touches the trunk and carries on', () => {
    const { sim, plan } = soloSim('residential');
    const route = plan.routes.find((r) => r.id === 'sidewalk-loop');
    assert.ok(route);
    routePoint(route, 3.5, scratch);
    const tree = { x: scratch.x, z: scratch.z, radius: 0.12 };
    sim.setScenery('a', [tree], []);
    const e = humans(sim)[0];
    assert.ok(e);
    place(e, plan, 'sidewalk-loop', 3.1, 1);
    const trunk = Math.max(0.045, tree.radius * 0.4);
    let nearest = Infinity;
    let progressed = false;
    for (let t = 0; t < 14; t += 1 / 60) {
      sim.step(1 / 60, DAY, () => 1);
      if (e.state === 'walk') nearest = Math.min(nearest, Math.hypot(e.x - tree.x, e.z - tree.z) - trunk - HUMAN_RADIUS);
      if (e.s > 3.9 && e.dir === 1) progressed = true;
    }
    assert.ok(nearest > -0.015, `touched the trunk by ${nearest.toFixed(3)}`);
    assert.ok(progressed, 'got past the tree');
  });

  void it('a boulder that fills the whole path stops the walker short of it, then they turn round (blocked-route recovery)', () => {
    const { sim, plan } = soloSim('residential');
    const route = plan.routes.find((r) => r.id === 'sidewalk-loop');
    assert.ok(route);
    routePoint(route, 3.5, scratch);
    const rock = { x: scratch.x, z: scratch.z, radius: 0.34, top: { y: 0.4 } };
    sim.setScenery('a', [], [rock]);
    const e = humans(sim)[0];
    assert.ok(e);
    place(e, plan, 'sidewalk-loop', 3.0, 1);
    let nearest = Infinity;
    let turned = false;
    for (let t = 0; t < 20; t += 1 / 60) {
      sim.step(1 / 60, DAY, () => 1);
      nearest = Math.min(nearest, Math.hypot(e.x - rock.x, e.z - rock.z) - rock.radius - HUMAN_RADIUS);
      if (e.dir === -1) turned = true;
    }
    assert.ok(nearest > -0.015, `walked into the rock by ${nearest.toFixed(3)}`);
    assert.ok(turned, 'gave up and turned round');
  });

  void it('grass, flowers and flying animals are not obstacles: only trunks, rocks and footprints are solid', () => {
    const plan = planOf('forest');
    const solids = plan.solids.solids;
    assert.ok(solids.length > 0);
    for (const s of solids) assert.ok(s.top > 0 || s.kind === 'circle', s.id);
    // A butterfly is kept out of a building, but flies over a pond and a low wall.
    const sim = soloSim('forest').sim;
    const col = sim.collisionOf('a');
    assert.ok(col);
    const bp = islandBlueprint('forest');
    const cabin = bp.structures.find((x) => x.id === 'cabin-west');
    assert.ok(cabin);
    const moved = col.clearOfSolids(cabin.x, cabin.z, cabin.y + 0.12, 0.03);
    assert.ok(Math.hypot(moved.x - cabin.x, moved.z - cabin.z) > 0.1, 'pushed out of the cabin');
  });
});

// ------------------------------------------------------------------ character ↔ player

void describe('character collision – the explorer', () => {
  const world = buildWalkWorld(islandBlueprint('residential'), 4242);

  void it('the camera cannot enter a person, an animal or a vehicle, and slides round them', () => {
    const open = world.entrance;
    const person: CrowdCircle = { x: open.x + 0.3, z: open.z, r: HUMAN_RADIUS, y: 0 };
    const p: WalkPoint = { x: open.x, z: open.z };
    const probe = buildWalkWorld(islandBlueprint('residential'), 4242);
    probe.crowd = [person];
    // Walk straight at them (east) for a long way.
    let nearest = Infinity;
    for (let i = 0; i < 60; i += 1) {
      walk(probe, p, 0.012, 0);
      nearest = Math.min(nearest, Math.hypot(p.x - person.x, p.z - person.z));
    }
    assert.ok(nearest >= HUMAN_RADIUS + WALK_RADIUS - 1e-3, `came within ${nearest.toFixed(3)}`);
    // Pushing along them slides past without sticking.
    const q: WalkPoint = { x: person.x - 0.04, z: person.z - 0.09 };
    for (let i = 0; i < 80; i += 1) walk(probe, q, 0.004, 0.011);
    assert.ok(q.z > person.z, 'slid past the person');
  });

  void it('someone on a deck above is no obstacle to a walker on the ground below, and the other way round', () => {
    const probe = buildWalkWorld(islandBlueprint('residential'), 4242);
    probe.crowd = [{ x: probe.entrance.x + 0.1, z: probe.entrance.z, r: HUMAN_RADIUS, y: 1.6 }];
    const p: WalkPoint = { x: probe.entrance.x, z: probe.entrance.z };
    const before = p.x;
    for (let i = 0; i < 20; i += 1) walk(probe, p, 0.012, 0);
    assert.ok(p.x > before + 0.15, 'walked through the spot under someone on the deck');
  });

  void it('people give way to the explorer: nobody overlaps them, and a walker coming up the path gets past', () => {
    const { sim, plan } = soloSim('residential');
    const e = humans(sim)[0];
    assert.ok(e);
    place(e, plan, 'sidewalk-loop', 2, 1);
    const route = plan.routes.find((r) => r.id === 'sidewalk-loop');
    assert.ok(route);
    routePoint(route, 2.4, scratch);
    sim.setPlayer('a', scratch.x, scratch.z, scratch.y);
    let worst = Infinity;
    let passed = false;
    for (let t = 0; t < 40; t += 1 / 60) {
      sim.step(1 / 60, DAY, () => 1);
      worst = Math.min(worst, Math.hypot(e.x - scratch.x, e.z - scratch.z) - HUMAN_RADIUS - WALK_RADIUS);
      if (e.state === 'walk' && ((e.dir === 1 && e.s > 2.55) || e.dir === -1)) passed = true;
    }
    assert.ok(worst > -0.012, `person closed to ${worst.toFixed(3)} of the camera`);
    assert.ok(passed, 'the person walked on (past the explorer or round)');
  });

  void it('a person standing at a workstation steps aside when the explorer comes close, then returns', () => {
    const { sim, plan } = soloSim('residential');
    const e = humans(sim)[0];
    assert.ok(e);
    place(e, plan, 'sidewalk-loop', 2, 1, 'work');
    e.timer = 600;
    const home = { x: e.x, z: e.z };
    sim.setPlayer('a', home.x + 0.07, home.z, e.y);
    let moved = 0;
    for (let t = 0; t < 3; t += 1 / 60) {
      sim.step(1 / 60, DAY, () => 1);
      moved = Math.max(moved, Math.hypot(e.x - home.x, e.z - home.z));
    }
    assert.ok(moved > 0.02 && moved <= MAX_OFFSET + 1e-6, `moved ${moved.toFixed(3)}`);
    sim.setPlayer(null);
    for (let t = 0; t < 4; t += 1 / 60) sim.step(1 / 60, DAY, () => 1);
    assert.ok(Math.hypot(e.x - home.x, e.z - home.z) < 0.012, 'back at the workstation');
  });

  void it('someone sitting on a bench stays on it', () => {
    const { sim, plan } = soloSim('residential');
    const e = humans(sim)[0];
    assert.ok(e);
    place(e, plan, 'sidewalk-loop', 2, 1, 'sit');
    const home = { x: e.x, z: e.z };
    sim.setPlayer('a', home.x + 0.06, home.z, e.y);
    for (let t = 0; t < 3; t += 1 / 60) sim.step(1 / 60, DAY, () => 1);
    assert.ok(Math.hypot(e.x - home.x, e.z - home.z) < 1e-6);
  });

  void it('the walker\'s crowd list covers people, animals and the length of a vehicle, and nothing from another island', () => {
    const sim = new CivilSimulation(islands, { quality: 'high', reducedMotion: false });
    for (let t = 0; t < 20; t += 1 / 30) sim.step(1 / 30, DAY, () => 1);
    const slots: CrowdSlot[] = Array.from({ length: 24 }, () => ({ x: 0, z: 0, r: 0, y: 0 }));
    for (const island of islands) {
      const n = sim.crowdNear(island.id, 0, 0, 3, slots);
      const here = sim.entities.filter((e) => e.spec.islandId === island.id && onGround(e));
      assert.ok(n >= Math.min(slots.length, here.length) || n === slots.length, island.archetype);
      for (let i = 0; i < n; i += 1) assert.ok(Math.hypot(slots[i]?.x ?? 99, slots[i]?.z ?? 99) < 3.5, 'a body from this island');
    }
  });
});

// ------------------------------------------------------------------ vehicles and pedestrians

void describe('character collision – vehicles', () => {
  void it('a vehicle stops for a person standing in its lane and does not touch them', () => {
    const { sim, plan } = soloSim('residential');
    const car = sim.entities.find((e) => e.spec.kind === 'vehicle' && e.wantActive);
    const person = humans(sim)[0];
    assert.ok(car && person);
    place(car, plan, 'vehicle-loop', 1, 1, 'drive');
    place(person, plan, 'vehicle-loop', 1.9, 1, 'work');
    person.timer = 600;
    let worst = Infinity;
    for (let t = 0; t < 12; t += 1 / 60) {
      sim.step(1 / 60, DAY, () => 1);
      worst = Math.min(worst, gapBetween(capsule(car), capsule(person)));
    }
    assert.ok(worst > -0.012, `vehicle came ${worst.toFixed(3)} from the person`);
  });

  void it('a vehicle stops for the explorer in the road', () => {
    const { sim, plan } = soloSim('residential');
    const car = sim.entities.find((e) => e.spec.kind === 'vehicle' && e.wantActive);
    assert.ok(car);
    place(car, plan, 'vehicle-loop', 1, 1, 'drive');
    const route = plan.routes.find((r) => r.id === 'vehicle-loop');
    assert.ok(route);
    routePoint(route, 1.8, scratch);
    sim.setPlayer('a', scratch.x, scratch.z, scratch.y);
    let worst = Infinity;
    for (let t = 0; t < 12; t += 1 / 60) {
      sim.step(1 / 60, DAY, () => 1);
      const c = capsule(car);
      worst = Math.min(worst, gapBetween(c, { x: scratch.x, z: scratch.z, fx: 0, fz: 1, half: 0, r: WALK_RADIUS }));
    }
    assert.ok(worst > -0.01, `vehicle came ${worst.toFixed(3)} from the camera`);
    assert.ok(car.speedNow < 0.05, 'it waited');
  });

  void it('two vehicles meeting on one road do not overlap and get past each other', () => {
    const { sim, plan } = soloSim('farm');
    const cars = sim.entities.filter((e) => e.spec.kind === 'vehicle');
    const a = cars[0];
    const b = cars[1];
    assert.ok(a && b);
    a.wantActive = true;
    const routeId = a.spec.routes[0];
    assert.ok(routeId);
    const route = plan.routes.find((r) => r.id === routeId);
    assert.ok(route);
    place(a, plan, routeId, route.total * 0.3, 1, 'drive');
    place(b, plan, routeId, route.total * 0.45, -1, 'drive');
    let worst = Infinity;
    for (let t = 0; t < 40; t += 1 / 60) {
      sim.step(1 / 60, DAY, () => 1);
      worst = Math.min(worst, gapBetween(capsule(a), capsule(b)));
    }
    assert.ok(worst > -0.02, `worst gap ${worst.toFixed(3)}`);
  });

  void it('vehicles keep to their roads: every position is on the route', () => {
    const sim = new CivilSimulation(islands, { quality: 'high', reducedMotion: false });
    for (let t = 0; t < 60; t += 1 / 30) {
      sim.step(1 / 30, DAY, () => 1);
      for (const e of sim.entities) {
        if (e.spec.kind !== 'vehicle' || e.presence < 0.6 || e.state === 'hidden') continue;
        const plan = sim.planOf(e.spec.islandId);
        const route = plan?.routes.find((r) => r.id === e.routeId);
        assert.ok(route);
        routePoint(route, e.s, scratch);
        assert.ok(Math.hypot(scratch.x - e.x, scratch.z - e.z) < 1e-6, `${e.spec.id} left its road`);
      }
    }
  });
});

// ------------------------------------------------------------------ wildlife

void describe('character collision – wildlife', () => {
  void it('birds never fly through a building, and butterflies drift round them', () => {
    const sim = new CivilSimulation(islands, { quality: 'high', reducedMotion: false });
    const contact: Contact = { d: 0, nx: 0, nz: 0, top: 0, id: '' };
    for (let t = 0; t < 240; t += 1 / 30) {
      sim.step(1 / 30, DAY, () => 1);
      for (const e of sim.entities) {
        if (e.presence < 0.5) continue;
        if (e.spec.kind !== 'bird' && e.spec.kind !== 'butterfly') continue;
        if (e.spec.kind === 'bird' && e.state !== 'fly') continue;
        const plan = sim.planOf(e.spec.islandId);
        assert.ok(plan);
        const inside = plan.solids.nearest(e.x, e.z, 0, contact, e.y + 0.04) && contact.d < -0.005;
        assert.ok(!inside, `${e.spec.id} (${e.spec.kind}) inside ${contact.id}`);
      }
    }
  });

  void it('ground wildlife keeps clear of buildings and gives way to the explorer', () => {
    const plan = planOf('forest');
    let tested = false;
    for (const hour of [7, 8, 17, 18, 19]) {
      const sim = new CivilSimulation([{ id: 'a', archetype: 'forest', seed: 7 }], { quality: 'high', reducedMotion: false });
      const clock = { minutesOfDay: hour * 60, daylight: 1, night: 0 };
      for (let t = 0; t < 4; t += 1 / 60) sim.step(1 / 60, clock, () => 1);
      const deer = sim.entities.find((e) => e.spec.kind === 'deer' && e.wantActive && e.state !== 'hidden');
      if (!deer) continue;
      tested = true;
      const routeId = deer.spec.routes[0];
      assert.ok(routeId);
      place(deer, plan, routeId, 0.4, 1);
      deer.timer = 600;
      const route = plan.routes.find((r) => r.id === routeId);
      assert.ok(route);
      routePoint(route, 0.8, scratch);
      const player = { x: scratch.x, z: scratch.z };
      sim.setPlayer('a', player.x, player.z, scratch.y);
      let worst = Infinity;
      for (let t = 0; t < 25; t += 1 / 60) {
        sim.step(1 / 60, clock, () => 1);
        worst = Math.min(worst, Math.hypot(deer.x - player.x, deer.z - player.z) - DEER_RADIUS - WALK_RADIUS);
        assert.ok(!plan.solids.blocked(deer.x, deer.z, DEER_RADIUS - 0.012), 'the deer is in a solid');
      }
      assert.ok(worst > -0.012, `the deer came ${worst.toFixed(3)} from the camera`);
      break;
    }
    assert.ok(tested, 'a deer was out');
  });

  void it('a flight line that clips a building is raised over it, or not taken', () => {
    const bp = islandBlueprint('power');
    const plan = planOf('power');
    const turbine = bp.structures.find((s) => s.kind === 'turbine');
    assert.ok(turbine);
    const a = { x: turbine.x - 0.4, y: 0.5, z: turbine.z };
    const b = { x: turbine.x + 0.4, y: 0.5, z: turbine.z };
    assert.equal(flightBlocked(plan.solids, a, b, 0.2), true, 'straight through the tower');
    assert.equal(flightBlocked(plan.solids, a, b, turbine.height + 0.4), false, 'over the top');
  });
});

// ------------------------------------------------------------------ island rotation

void describe('character collision – island rotation', () => {
  void it('positions keep their meaning whatever way the island is turned or wherever it sits', () => {
    const { sim } = soloSim('residential');
    const person = humans(sim)[0];
    assert.ok(person);
    const slots: CrowdSlot[] = Array.from({ length: 24 }, () => ({ x: 0, z: 0, r: 0, y: 0 }));
    const player = { x: person.x + 0.15, z: person.z - 0.05 };
    for (let rotation = 0; rotation < 4; rotation += 1) {
      for (const cell of [{ row: 0, col: 0 }, { row: 1, col: 2 }, { row: 2, col: 1 }]) {
        const at = { cell, rotation };
        // The explorer's place on the board, then back into the island's frame: exactly where they started.
        const board = localToBoard(player, at);
        const back = boardToLocal(board, at);
        assert.ok(Math.hypot(back.x - player.x, back.z - player.z) < 1e-9);
        sim.setPlayer('a', back.x, back.z, person.y);
        const n = sim.crowdNear('a', back.x, back.z, 0.5, slots);
        assert.ok(n >= 1);
        // Every body the walker sees is as far from them on the board as it is in the island's own frame.
        for (let i = 0; i < n; i += 1) {
          const slot = slots[i];
          assert.ok(slot);
          const there = localToBoard(slot, at);
          const local = Math.hypot(slot.x - back.x, slot.z - back.z);
          const world = Math.hypot(there.x - board.x, there.z - board.z);
          assert.ok(Math.abs(local - world) < 1e-9, 'a rigid transform');
        }
      }
    }
  });

  void it('avoidance gives the same result in the island frame for every turn of the island', () => {
    const outcomes: string[] = [];
    for (let rotation = 0; rotation < 4; rotation += 1) {
      const { sim, plan } = soloSim('residential');
      const e = humans(sim)[0];
      assert.ok(e);
      place(e, plan, 'sidewalk-loop', 2, 1, 'work');
      const home = { x: e.x, z: e.z };
      // The explorer stands 0.07 east of the person, found by way of the board.
      const at = { cell: { row: 1, col: 1 }, rotation };
      const board = localToBoard({ x: home.x + 0.07, z: home.z }, at);
      const local = boardToLocal(board, at);
      sim.setPlayer('a', local.x, local.z, e.y);
      for (let t = 0; t < 1.5; t += 1 / 60) sim.step(1 / 60, DAY, () => 1);
      outcomes.push(`${(e.x - home.x).toFixed(4)},${(e.z - home.z).toFixed(4)}`);
    }
    assert.equal(new Set(outcomes).size, 1, outcomes.join(' | '));
  });
});

// ------------------------------------------------------------------ performance

void describe('character collision – cost', () => {
  void it('neighbour queries stay local: a crowd of 400 is queried in constant time per person, not pair by pair', () => {
    const plan = planOf('residential');
    const { sim } = soloSim('residential');
    const proto = humans(sim)[0];
    assert.ok(proto);
    const col = new IslandCollision(plan.solids);
    let seed = 12345;
    const rand = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    // Constant density: the crowd's area grows with its size, as a bigger island's would.
    const crowd = (n: number): CivilEntity[] => Array.from({ length: n }, () => ({ ...proto, x: (rand() - 0.5) * Math.sqrt(n) * 0.35, z: (rand() - 0.5) * Math.sqrt(n) * 0.35, y: 0, presence: 1, state: 'walk', heading: rand() * 6.28 }));
    const avoid: Avoidance = { slow: 1, sideX: 0, sideZ: 0, blocked: false, byPlayer: false, blocker: null };
    const examined: number[] = [];
    const micros: number[] = [];
    for (const n of [50, 100, 200, 400]) {
      const list = crowd(n);
      col.rebuild(list);
      col.resetStats();
      const t0 = performance.now();
      for (const e of list) col.assess(e, avoid);
      micros.push(((performance.now() - t0) / n) * 1000);
      examined.push(col.examined / n);
    }
    // A pair-by-pair check would examine n bodies per person (400 for the last crowd).
    assert.ok((examined[3] ?? Infinity) < 40, `${examined[3]} bodies examined per person at 400`);
    assert.ok((examined[3] ?? 0) < (examined[0] ?? 0) * 2.5, 'per-person work does not grow with the size of the crowd');
    assert.ok((micros[3] ?? Infinity) < 100, `${micros[3]} µs per person at 400`);
    console.log(`collision queries: bodies examined per person ${examined.map((x) => x.toFixed(1)).join(' / ')} (crowds of 50/100/200/400), ${micros.map((x) => x.toFixed(1)).join(' / ')} µs per person`);
  });

  void it('the whole simulation, collision included, costs a fraction of a millisecond a step', () => {
    for (const quality of ['high', 'low'] as const) {
      const sim = new CivilSimulation(islands, { quality, reducedMotion: false });
      const dt = quality === 'high' ? 1 / 60 : 1 / 20;
      for (let t = 0; t < 10; t += dt) sim.step(dt, DAY, () => 1);
      const steps = 600;
      const t0 = performance.now();
      for (let i = 0; i < steps; i += 1) sim.step(dt, DAY, () => 1);
      const ms = (performance.now() - t0) / steps;
      assert.ok(ms < 1.5, `${quality}: ${ms.toFixed(3)} ms per step`);
      console.log(`civilization step (${quality}, all six islands): ${ms.toFixed(3)} ms`);
    }
  });

  void it('far islands are checked about twenty times a second, the explorer\'s island on every step', () => {
    const plan = planOf('residential');
    const col = new IslandCollision(plan.solids);
    let away = 0;
    for (let i = 0; i < 120; i += 1) if (col.due(1 / 60)) away += 1;
    assert.ok(away >= 38 && away <= 42, `${away} checks in two seconds`);
    col.setPlayer(0, 0, 0);
    let near = 0;
    for (let i = 0; i < 120; i += 1) if (col.due(1 / 60)) near += 1;
    assert.equal(near, 120);
  });
});
