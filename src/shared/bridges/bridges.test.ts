import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { applyAction, createPuzzleState, detectGeometricConnections, type PuzzleState } from '../puzzle-engine.ts';
import { boardToConfig } from '../daily/board-key.ts';
import { RESTORED_BOARDS_V1 } from '../daily/restored-boards.ts';
import { islandBlueprint } from '../island-design/island-blueprints.ts';
import { validateBlueprint } from '../island-design/blueprint-validation.ts';
import { DEFAULT_RESOURCE_CONFIGURATION } from '../resource-model.ts';
import { evaluateBoard } from '../resource-engine.ts';
import { PORT_DIRECTIONS, rotateDirection } from '../resource-types.ts';
import { ExploreInput, Walker } from '../exploration/explore-controls.ts';
import { buildWalkWorld, isElevated, isSafe, type WalkWorld } from '../exploration/island-walk.ts';
import { ISLAND_ARCHETYPES } from '../world-types.ts';
import { BRIDGE_GATES_V1 } from './bridge-gates.ts';
import { BRIDGE_WALK_HALF_WIDTH, GATE_DIRECTIONS, axisOf, gatePoint } from './gate-frame.ts';
import { PLANK_LENGTH, PLANK_PITCH, bridgeModel } from './bridge-model.ts';
import { searchGates } from './gate-search.ts';
import { boardToLocal, carryYaw, directionToBoard, localToBoard } from './island-frame.ts';
import {
  HANDOFF_MARGIN,
  bridgeEntryOn,
  bridgeHandoff,
  bridgeSurfaces,
  evacuationPoint,
  onBridge,
  pedestrianComponents,
  planBridges,
  projectOnBridge,
  sampleBridge,
  type BridgePlan,
} from './bridge-plan.ts';
import { islandToBoard } from '../exploration/tours.ts';
import { surfaceHeight } from '../island-design/island-terrain.ts';

const SEEDS = [1, 7, 12345, 99999];

function restoredState(key: string): PuzzleState {
  return createPuzzleState(boardToConfig(key, `bridge-${key}`, 'bridge-test'));
}

function isRestored(state: PuzzleState): boolean {
  return evaluateBoard(state, DEFAULT_RESOURCE_CONFIGURATION).simulation.fullyRestored;
}

void describe('bridge gates', () => {
  void it('match a fresh search of the blueprints (the committed table is not stale)', () => {
    for (const archetype of ISLAND_ARCHETYPES) assert.deepEqual(BRIDGE_GATES_V1[archetype], searchGates(islandBlueprint(archetype)), archetype);
  });

  void it('exist in all four directions of every island, and are attached to the blueprint', () => {
    for (const archetype of ISLAND_ARCHETYPES) {
      const blueprint = islandBlueprint(archetype);
      assert.equal(blueprint.navigation.gates, BRIDGE_GATES_V1[archetype]);
      for (const direction of GATE_DIRECTIONS) assert.ok(BRIDGE_GATES_V1[archetype].some((g) => g.direction === direction), `${archetype} ${direction}`);
      assert.deepEqual(validateBlueprint(blueprint), [], `${archetype} still validates`);
    }
  });

  void it('keep trees and rocks off the boardwalks and walkways', () => {
    for (const archetype of ISLAND_ARCHETYPES) {
      const blueprint = islandBlueprint(archetype);
      const ids = blueprint.navigation.keepClear.filter((c) => c.id.startsWith('gate-'));
      assert.ok(ids.length >= 10 && ids.length < 120, `${archetype} reserves ground for its gates, and only for them (${ids.length})`);
    }
  });

  void it('start on ground the walker can reach from the entrance, on every seed', () => {
    for (const archetype of ISLAND_ARCHETYPES) {
      for (const seed of SEEDS) {
        const world = buildWalkWorld(islandBlueprint(archetype), seed);
        for (const gate of BRIDGE_GATES_V1[archetype]) {
          const first = gate.entry[0];
          assert.ok(first && isSafe(world, first.x, first.z), `${archetype} ${gate.direction}${gate.side} entry is safe (seed ${seed})`);
          for (const p of gate.approach) assert.ok(isSafe(world, p.x, p.z), `${archetype} ${gate.direction}${gate.side} approach point ${p.x},${p.z} is safe (seed ${seed})`);
        }
      }
    }
  });

  void it('keep the walkway clear of the port pad and the connector', () => {
    for (const gate of Object.values(BRIDGE_GATES_V1).flat()) assert.ok(gate.lateral >= 0.64, `${gate.direction} lateral ${gate.lateral}`);
  });
});

void describe('island frame', () => {
  void it('round-trips positions and agrees with islandToBoard', () => {
    for (const row of [0, 1, 2]) {
      for (const col of [0, 1, 2]) {
        for (const rotation of [0, 1, 2, 3]) {
          const at = { cell: { row, col }, rotation };
          const p = { x: 0.7, z: -1.3 };
          const board = localToBoard(p, at);
          const reference = islandToBoard({ x: p.x, y: 0, z: p.z }, at.cell, rotation);
          assert.ok(Math.abs(board.x - reference.x) < 1e-9 && Math.abs(board.z - reference.z) < 1e-9);
          const back = boardToLocal(board, at);
          assert.ok(Math.abs(back.x - p.x) < 1e-9 && Math.abs(back.z - p.z) < 1e-9);
        }
      }
    }
  });

  void it('turns a local direction to the port direction rotation produces, for every rotation', () => {
    for (const rotation of [0, 1, 2, 3]) {
      for (const direction of GATE_DIRECTIONS) {
        const world = directionToBoard(axisOf(direction), { cell: { row: 1, col: 1 }, rotation });
        const expected = axisOf(rotateDirection(direction, rotation));
        assert.ok(Math.abs(world.x - expected.x) < 1e-9 && Math.abs(world.z - expected.z) < 1e-9, `${direction} @${rotation}`);
      }
    }
  });

  void it('carries a heading across islands with different orientations without changing where it points on the board', () => {
    const a = { cell: { row: 0, col: 0 }, rotation: 1 };
    const b = { cell: { row: 0, col: 1 }, rotation: 3 };
    const yaw = 0.8;
    const there = carryYaw(yaw, a, b);
    const boardA = directionToBoard({ x: Math.sin(yaw), z: Math.cos(yaw) }, a);
    const boardB = directionToBoard({ x: Math.sin(there), z: Math.cos(there) }, b);
    assert.ok(Math.abs(boardA.x - boardB.x) < 1e-9 && Math.abs(boardA.z - boardB.z) < 1e-9);
  });
});

void describe('bridge generation', () => {
  void it('exists only while the world is fully restored', () => {
    const state = restoredState(RESTORED_BOARDS_V1[0] ?? '');
    assert.equal(planBridges(state, false).length, 0);
    assert.ok(planBridges(state, true).length > 0);
    // A board that is not restored (the first island turned) has none either, whatever the caller asks.
    const first = state.islands[0];
    assert.ok(first);
    const turned = applyAction(state, { type: 'ROTATE_ISLAND', islandId: first.id, direction: 'clockwise' });
    assert.ok(turned.ok);
    if (turned.ok) {
      assert.equal(isRestored(turned.state), false);
      assert.equal(planBridges(turned.state, isRestored(turned.state)).length, 0);
    }
  });

  void it('builds exactly one bridge per matched connection, on every restored board', () => {
    for (const key of RESTORED_BOARDS_V1) {
      const state = restoredState(key);
      assert.ok(isRestored(state), key);
      const plans = planBridges(state, true);
      const matched = detectGeometricConnections(state).filter((c) => c.kind === 'matched').map((c) => c.id).sort();
      assert.deepEqual(plans.map((p) => p.id).sort(), matched, key);
    }
  });

  void it('never invents connections: every bridge joins two islands that face each other on neighbouring cells', () => {
    for (const key of RESTORED_BOARDS_V1) {
      const state = restoredState(key);
      for (const plan of planBridges(state, true)) {
        const a = plan.a.placement.cell;
        const b = plan.b.placement.cell;
        assert.equal(Math.abs(a.row - b.row) + Math.abs(a.col - b.col), 1, `${key} ${plan.id}`);
      }
    }
  });

  void it('ends each bridge on the right side of each island for every orientation', () => {
    for (const archetype of ISLAND_ARCHETYPES) {
      for (const rotation of [0, 1, 2, 3]) {
        for (const gate of BRIDGE_GATES_V1[archetype]) {
          const at = { cell: { row: 1, col: 1 }, rotation };
          const tip = localToBoard(gatePoint(gate, gate.tipRadius), at);
          const heading = axisOf(rotateDirection(gate.direction, rotation));
          // The tip lies out along the port's world direction from the island's centre, and beside it by the gate's lateral.
          const along = tip.x * heading.x + tip.z * heading.z;
          const beside = Math.abs(tip.x * -heading.z + tip.z * heading.x);
          const cell = { x: 0, z: 0 };
          assert.ok(Math.abs(along - gate.tipRadius) < 1e-9, `${archetype} @${rotation} ${gate.direction}`);
          assert.ok(Math.abs(beside - gate.lateral) < 1e-9);
          assert.equal(tip.x * 0 + cell.x, 0);
        }
      }
    }
  });

  void it('runs beside the connector: parallel to it at both ends and never across its axis', () => {
    for (const key of RESTORED_BOARDS_V1) {
      const state = restoredState(key);
      for (const plan of planBridges(state, true)) {
        const from = plan.points[plan.spanFrom];
        const to = plan.points[plan.spanTo];
        assert.ok(from && to);
        const axisIsX = Math.abs(to.x - from.x) > Math.abs(to.z - from.z);
        const lateral = (p: { x: number; z: number }): number => (axisIsX ? p.z : p.x);
        const centre = axisIsX ? plan.a.placement.cell.row : plan.a.placement.cell.col;
        const centreLine = (centre - 1) * 6.6;
        const sideA = Math.sign(lateral(from) - centreLine);
        const sideB = Math.sign(lateral(to) - centreLine);
        assert.equal(sideA, sideB, `${key} ${plan.id}: both ends on the same side of the connector`);
        assert.ok(Math.abs(lateral(from) - centreLine) >= 0.6 && Math.abs(lateral(to) - centreLine) >= 0.6, `${key} ${plan.id}: clear of the connector`);
      }
    }
  });

  void it('has a gently curved profile: sagging, not steep, continuous', () => {
    for (const key of RESTORED_BOARDS_V1) {
      for (const plan of planBridges(restoredState(key), true)) {
        let previous = plan.points[0];
        let lowest = Infinity;
        let highest = -Infinity;
        for (const p of plan.points) {
          assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z));
          if (previous && p !== previous) {
            const run = Math.hypot(p.x - previous.x, p.z - previous.z);
            assert.ok(run > 1e-6 && run < 0.2, `${plan.id} spacing ${run}`);
            assert.ok(Math.abs(p.y - previous.y) / run < 0.45, `${plan.id} slope`);
          }
          previous = p;
          lowest = Math.min(lowest, p.y);
          highest = Math.max(highest, p.y);
        }
        const mid = plan.points[Math.floor((plan.spanFrom + plan.spanTo) / 2)];
        const a = plan.points[plan.spanFrom];
        const b = plan.points[plan.spanTo];
        assert.ok(mid && a && b);
        assert.ok(mid.y < Math.min(a.y, b.y) - 0.1, `${plan.id} sags in the middle`);
        assert.ok(highest - lowest < 0.5);
      }
    }
  });
});

void describe('deck height', () => {
  void it('stays above the ground wherever either island has any, so no plank is buried', () => {
    for (const key of RESTORED_BOARDS_V1) {
      for (const plan of planBridges(restoredState(key), true)) {
        for (const end of [plan.a, plan.b]) {
          const terrain = islandBlueprint(end.archetype).terrain;
          for (const p of plan.points) {
            const local = boardToLocal(p, end.placement);
            if (Math.hypot(local.x, local.z) > 2.35 * 1.15) continue;
            assert.ok(p.y >= surfaceHeight(terrain, local.x, local.z) + 0.001, `${key} ${plan.id} buried at ${local.x.toFixed(2)},${local.z.toFixed(2)}`);
          }
        }
      }
    }
  });
});

void describe('pedestrian network', () => {
  void it('connects all six islands for every valid restored board', () => {
    for (const key of RESTORED_BOARDS_V1) {
      const state = restoredState(key);
      const plans = planBridges(state, true);
      const parts = pedestrianComponents(state.islands.map((i) => i.id), plans);
      assert.equal(parts.length, 1, `${key} has ${parts.length} separate groups`);
      assert.equal(parts[0]?.length, state.islands.length);
    }
  });

  void it('has no bridges, and so no links, before restoration', () => {
    const state = restoredState(RESTORED_BOARDS_V1[0] ?? '');
    assert.equal(pedestrianComponents(state.islands.map((i) => i.id), planBridges(state, false)).length, state.islands.length);
  });

  void it('gives every island ramps only for its own bridges, in its own frame', () => {
    for (const key of RESTORED_BOARDS_V1.slice(0, 6)) {
      const state = restoredState(key);
      const plans = planBridges(state, true);
      const surfaces = bridgeSurfaces(plans);
      for (const island of state.islands) {
        const mine = plans.filter((p) => p.a.islandId === island.id || p.b.islandId === island.id);
        assert.equal((surfaces.get(island.id) ?? []).length, mine.length, `${key} ${island.id}`);
        for (const surface of surfaces.get(island.id) ?? []) {
          assert.equal(surface.kind, 'ramp');
          if (surface.kind !== 'ramp') continue;
          // The ramp begins on the island's own ground at the gate's entry.
          const first = surface.points[0];
          assert.ok(first);
          const plan = mine.find((p) => `bridge:${p.id}` === surface.id);
          const entry = plan ? bridgeEntryOn(plan, island.id) : null;
          assert.ok(entry && Math.abs(first.x - entry.x) < 1e-6 && Math.abs(first.z - entry.z) < 1e-6);
        }
      }
    }
  });
});

type Crossing = { readonly steps: number; readonly maxEyeStep: number; readonly maxJump: number; readonly handoffs: number; readonly finished: boolean; readonly blockedFrames: number };

function worldsFor(state: PuzzleState, plans: readonly BridgePlan[], seed: number): Map<string, WalkWorld> {
  const surfaces = bridgeSurfaces(plans);
  const worlds = new Map<string, WalkWorld>();
  for (const island of state.islands) {
    const world = buildWalkWorld(islandBlueprint(island.archetype), seed);
    world.extraSurfaces = surfaces.get(island.id) ?? [];
    worlds.set(island.id, world);
  }
  return worlds;
}

/** Walks the real Walker the whole way along a bridge (either direction), steering at the path and handing off like the director. */
function cross(plan: BridgePlan, plans: readonly BridgePlan[], worlds: Map<string, WalkWorld>, reverse: boolean, sprint: boolean): Crossing {
  const startEnd = reverse ? plan.b : plan.a;
  const endEnd = reverse ? plan.a : plan.b;
  const startWorld = worlds.get(startEnd.islandId);
  assert.ok(startWorld);
  const entry = bridgeEntryOn(plan, startEnd.islandId);
  assert.ok(entry);
  const walker = new Walker(startWorld, { x: entry.x, z: entry.z, yaw: 0 });
  let island = startEnd;
  const input = new ExploreInput();
  input.press('forward');
  if (sprint) input.press('sprint');
  const order = plan.points.map((_, i) => (reverse ? plan.points.length - 1 - i : i));
  let next = 1;
  let maxEyeStep = 0;
  let maxJump = 0;
  let handoffs = 0;
  let blockedFrames = 0;
  let previousEye = Number.NaN;
  let steps = 0;
  const dt = 1 / 60;
  for (; steps < 6000; steps += 1) {
    // Steer at the next point of the path, in the frame of the island the walker is on.
    while (next < order.length) {
      const point = plan.points[order[next] ?? 0];
      assert.ok(point);
      const local = boardToLocal(point, island.placement);
      if (Math.hypot(local.x - walker.position.x, local.z - walker.position.z) > 0.1) break;
      next += 1;
    }
    const target = plan.points[order[Math.min(next, order.length - 1)] ?? 0];
    assert.ok(target);
    const goal = boardToLocal(target, island.placement);
    walker.yaw = Math.atan2(goal.x - walker.position.x, goal.z - walker.position.z);
    const before = { x: walker.position.x, z: walker.position.z };
    const frame = walker.update(dt, input, true);
    blockedFrames += frame.blocked ? 1 : 0;
    maxJump = Math.max(maxJump, Math.hypot(walker.position.x - before.x, walker.position.z - before.z));
    if (Number.isFinite(previousEye)) maxEyeStep = Math.max(maxEyeStep, Math.abs(frame.eye.y - previousEye));
    previousEye = frame.eye.y;
    const handoff = bridgeHandoff(plans, island.islandId, walker.position, walker.yaw, walker.position.y ?? 0);
    if (handoff && handoff.plan.id === plan.id) {
      const world = worlds.get(handoff.toIsland);
      assert.ok(world);
      walker.transfer(world, { x: handoff.x, z: handoff.z, y: handoff.y, yaw: handoff.yaw });
      island = handoff.toIsland === plan.a.islandId ? plan.a : plan.b;
      handoffs += 1;
      previousEye = Number.NaN;
      next = Math.max(next, 1);
    }
    const arrival = bridgeEntryOn(plan, endEnd.islandId);
    if (arrival && island.islandId === endEnd.islandId && Math.hypot(walker.position.x - arrival.x, walker.position.z - arrival.z) < 0.08) {
      return { steps, maxEyeStep, maxJump, handoffs, finished: true, blockedFrames };
    }
  }
  return { steps, maxEyeStep, maxJump, handoffs, finished: false, blockedFrames };
}

void describe('walking across a bridge', () => {
  void it('crosses every bridge of every restored board without stalling, jumping or handing off twice', () => {
    for (const key of RESTORED_BOARDS_V1) {
      const state = restoredState(key);
      const plans = planBridges(state, true);
      const worlds = worldsFor(state, plans, 12345);
      for (const plan of plans) {
        for (const reverse of [false, true]) {
          const result = cross(plan, plans, worlds, reverse, false);
          const label = `${key} ${plan.id} ${reverse ? 'b→a' : 'a→b'}`;
          assert.ok(result.finished, `${label} arrived (${result.steps} steps)`);
          assert.equal(result.handoffs, 1, `${label} hands off exactly once`);
          assert.ok(result.maxJump < 0.0075, `${label} moves smoothly (${result.maxJump})`);
          assert.ok(result.maxEyeStep < 0.012, `${label} eye height is smooth (${result.maxEyeStep})`);
          assert.ok(result.blockedFrames < 12, `${label} is not blocked (${result.blockedFrames})`);
        }
      }
    }
  });

  void it('can be sprinted across on other island shapes too', () => {
    for (const seed of SEEDS) {
      for (const key of RESTORED_BOARDS_V1.slice(0, 4)) {
        const state = restoredState(key);
        const plans = planBridges(state, true);
        const worlds = worldsFor(state, plans, seed);
        for (const plan of plans) {
          const result = cross(plan, plans, worlds, false, true);
          assert.ok(result.finished, `${key} ${plan.id} seed ${seed}`);
          assert.ok(result.maxEyeStep < 0.02, `${key} ${plan.id} sprint eye ${result.maxEyeStep}`);
        }
      }
    }
  });

  void it('keeps the walker on the deck: the side of the walkway is a wall, never a fall', () => {
    const state = restoredState(RESTORED_BOARDS_V1[0] ?? '');
    const plans = planBridges(state, true);
    const worlds = worldsFor(state, plans, 12345);
    const plan = plans[0];
    assert.ok(plan);
    const world = worlds.get(plan.a.islandId);
    assert.ok(world);
    const entry = bridgeEntryOn(plan, plan.a.islandId);
    assert.ok(entry);
    const walker = new Walker(world, { x: entry.x, z: entry.z, yaw: 0 });
    const input = new ExploreInput();
    input.press('forward');
    // Pushing straight forward from the entry in a fixed direction for a long time must never leave the deck for the void.
    for (let i = 0; i < 4000; i += 1) {
      walker.yaw = 0.3 + (i % 400) * 0.0157;
      walker.update(1 / 60, input, true);
      assert.ok(isSafe(world, walker.position.x, walker.position.z, walker.position.y), `step ${i}`);
    }
  });
});

void describe('standing on a bridge', () => {
  void it('is on boards (wooden footsteps) on the deck, and on the ground back on the island', () => {
    const state = restoredState(RESTORED_BOARDS_V1[0] ?? '');
    const plans = planBridges(state, true);
    const worlds = worldsFor(state, plans, 12345);
    const plan = plans[0];
    assert.ok(plan);
    const world = worlds.get(plan.a.islandId);
    assert.ok(world);
    const pose = { x: 0, y: 0, z: 0, dx: 0, dz: 1 };
    sampleBridge(plan, plan.midpoint - 0.4, pose);
    const local = boardToLocal(pose, plan.a.placement);
    assert.equal(isElevated(world, local.x, local.z, pose.y), true, 'on the span');
    assert.equal(isElevated(world, 0.1, 0.1, 0), false, 'island ground is not a deck');
  });

  void it('puts a walker back on solid ground when the bridge is taken away, and they can walk on from there', () => {
    const state = restoredState(RESTORED_BOARDS_V1[1] ?? '');
    const plans = planBridges(state, true);
    const worlds = worldsFor(state, plans, 12345);
    for (const plan of plans) {
      const world = worlds.get(plan.a.islandId);
      assert.ok(world);
      const pose = { x: 0, y: 0, z: 0, dx: 0, dz: 1 };
      sampleBridge(plan, plan.midpoint - 0.5, pose);
      const local = boardToLocal(pose, plan.a.placement);
      const walker = new Walker(world, { x: local.x, z: local.z, yaw: 0 });
      walker.position.y = pose.y;
      const entry = evacuationPoint(plans, plan.a.islandId, walker.position);
      assert.ok(entry, `${plan.id} has a way back`);
      if (!entry) continue;
      world.extraSurfaces = [];
      walker.placeOnGround(entry.x, entry.z);
      assert.ok(isSafe(world, walker.position.x, walker.position.z, walker.position.y));
      assert.equal(walker.position.y, undefined);
      const input = new ExploreInput();
      input.press('forward');
      for (let i = 0; i < 120; i += 1) {
        walker.yaw = i * 0.05;
        walker.update(1 / 60, input, true);
        assert.ok(isSafe(world, walker.position.x, walker.position.z, walker.position.y), `${plan.id} step ${i}`);
      }
    }
  });
});

void describe('handoff between islands', () => {
  void it('tracks the current island: only past the midpoint, with hysteresis, and never ping-pongs', () => {
    for (const key of RESTORED_BOARDS_V1.slice(0, 6)) {
      const state = restoredState(key);
      const plans = planBridges(state, true);
      for (const plan of plans) {
        const pose = { x: 0, y: 0, z: 0, dx: 0, dz: 1 };
        sampleBridge(plan, plan.midpoint - 0.2, pose);
        const early = boardToLocal(pose, plan.a.placement);
        assert.equal(bridgeHandoff(plans, plan.a.islandId, early, 0, pose.y), null, 'not yet');
        sampleBridge(plan, plan.midpoint + HANDOFF_MARGIN + 0.05, pose);
        const late = boardToLocal(pose, plan.a.placement);
        const handoff = bridgeHandoff(plans, plan.a.islandId, late, 0, pose.y);
        assert.ok(handoff && handoff.toIsland === plan.b.islandId, 'crossed');
        if (!handoff) continue;
        // Standing at the arrival point on the other island does not send the walker straight back.
        const back = bridgeHandoff(plans, handoff.toIsland, { x: handoff.x, z: handoff.z }, handoff.yaw, handoff.y);
        assert.equal(back && back.plan.id === plan.id ? back : null, null, 'no ping-pong');
        // The arrival point is the same place on the board.
        const there = localToBoard({ x: handoff.x, z: handoff.z }, handoff.placement);
        assert.ok(Math.abs(there.x - pose.x) < 1e-9 && Math.abs(there.z - pose.z) < 1e-9);
      }
    }
  });

  void it('projects positions onto the path consistently', () => {
    const state = restoredState(RESTORED_BOARDS_V1[0] ?? '');
    const plan = planBridges(state, true)[0];
    assert.ok(plan);
    const pose = { x: 0, y: 0, z: 0, dx: 0, dz: 1 };
    for (const s of [0.2, 1, plan.length / 2, plan.length - 0.3]) {
      sampleBridge(plan, s, pose);
      const found = projectOnBridge(plan, pose.x, pose.z);
      assert.ok(found.distance < 1e-9 && Math.abs(found.s - s) < 1e-6);
    }
  });
});

void describe('bridge lifecycle', () => {
  void it('disappears after Undo or Reset leaves the restored state, and returns when it is restored again', () => {
    const state = restoredState(RESTORED_BOARDS_V1[0] ?? '');
    const first = state.islands[0];
    assert.ok(first);
    const turned = applyAction(state, { type: 'ROTATE_ISLAND', islandId: first.id, direction: 'clockwise' });
    assert.ok(turned.ok);
    if (!turned.ok) return;
    assert.equal(planBridges(turned.state, isRestored(turned.state)).length, 0, 'no bridges once the board is disturbed');
    const undone = applyAction(turned.state, { type: 'UNDO' });
    assert.ok(undone.ok);
    if (!undone.ok) return;
    assert.equal(planBridges(undone.state, isRestored(undone.state)).length, 6, 'back after Undo');
    const reset = applyAction(turned.state, { type: 'RESET' });
    assert.ok(reset.ok);
    if (reset.ok) assert.equal(planBridges(reset.state, isRestored(reset.state)).length, isRestored(reset.state) ? 6 : 0);
  });

  void it('builds the same bridges whenever a restored board is loaded (saved game, Play Again, other modes)', () => {
    for (const key of RESTORED_BOARDS_V1.slice(0, 8)) {
      const a = planBridges(restoredState(key), true);
      const b = planBridges(createPuzzleState(boardToConfig(key, 'another-id', 'other-seed')), true);
      assert.deepEqual(a, b, key);
    }
  });

  void it('moves a walker who is on a bridge to solid ground before the bridge goes away', () => {
    const state = restoredState(RESTORED_BOARDS_V1[0] ?? '');
    const plans = planBridges(state, true);
    const plan = plans[0];
    assert.ok(plan);
    const pose = { x: 0, y: 0, z: 0, dx: 0, dz: 1 };
    sampleBridge(plan, plan.midpoint - 0.3, pose);
    const local = boardToLocal(pose, plan.a.placement);
    assert.equal(onBridge(plans, plan.a.islandId, local), true);
    const safe = evacuationPoint(plans, plan.a.islandId, local);
    assert.ok(safe, 'has somewhere to go');
    const world = buildWalkWorld(islandBlueprint(plan.a.archetype), 12345);
    assert.ok(safe && isSafe(world, safe.x, safe.z), 'on safe island ground without the bridge');
    assert.equal(evacuationPoint(plans, plan.a.islandId, { x: 0, z: 0 }), null, 'someone in the island centre needs no help');
  });

  void it('changes neither the puzzle nor the evaluation (no moves, scores or verification inputs)', () => {
    for (const key of RESTORED_BOARDS_V1.slice(0, 6)) {
      const state = restoredState(key);
      const before = JSON.stringify(state);
      const evaluation = JSON.stringify(evaluateBoard(state, DEFAULT_RESOURCE_CONFIGURATION).simulation);
      planBridges(state, true);
      assert.equal(JSON.stringify(state), before);
      assert.equal(JSON.stringify(evaluateBoard(state, DEFAULT_RESOURCE_CONFIGURATION).simulation), evaluation);
      assert.equal(state.history.length, 0);
    }
  });

  void it('lists every direction a port can have', () => {
    assert.deepEqual([...PORT_DIRECTIONS].sort(), [...GATE_DIRECTIONS].sort());
  });
});

void describe('bridge model', () => {
  void it('keeps every rope and post outside the walkable corridor, on both sides', () => {
    for (const key of RESTORED_BOARDS_V1) {
      for (const plan of planBridges(restoredState(key), true)) {
        const model = bridgeModel(plan);
        const lateral = (x: number, z: number): number => projectOnBridge(plan, x, z).distance;
        for (const rope of model.ropes) {
          for (const end of [rope.from, rope.to]) {
            assert.ok(lateral(end.x, end.z) >= BRIDGE_WALK_HALF_WIDTH + 0.005, `${key} ${plan.id} rope ${lateral(end.x, end.z).toFixed(3)} from the centre line`);
          }
        }
        for (const post of model.posts) assert.ok(lateral(post.x, post.z) >= BRIDGE_WALK_HALF_WIDTH + 0.005, `${key} ${plan.id} post`);
      }
    }
  });

  void it('lays individual planks with no gap a foot could fall through, and stays within a draw budget', () => {
    let planks = 0;
    let ropes = 0;
    let posts = 0;
    for (const plan of planBridges(restoredState(RESTORED_BOARDS_V1[0] ?? ''), true)) {
      const model = bridgeModel(plan);
      assert.ok(model.planks.length >= plan.length / PLANK_PITCH - 2);
      assert.ok(PLANK_PITCH - PLANK_LENGTH < 0.03, 'gaps between planks are narrow');
      for (const piece of [...model.planks, ...model.ropes.flatMap((r) => [r.from, r.to]), ...model.posts]) {
        for (const v of Object.values(piece)) assert.ok(Number.isFinite(v));
      }
      planks += model.planks.length;
      ropes += model.ropes.length;
      posts += model.posts.length;
    }
    // Merged into a handful of instanced meshes: a whole restored world is a few hundred instances, never thousands.
    assert.ok(planks < 400 && ropes < 1500 && posts < 200, `${planks} planks, ${ropes} ropes, ${posts} posts`);
  });

  void it('puts the reveal order from both ends towards the middle', () => {
    const plan = planBridges(restoredState(RESTORED_BOARDS_V1[0] ?? ''), true)[0];
    assert.ok(plan);
    const model = bridgeModel(plan);
    const first = model.planks[0];
    const middle = model.planks[Math.floor(model.planks.length / 2)];
    assert.ok(first && middle && first.u < 0.1 && middle.u > 0.9);
  });
});
