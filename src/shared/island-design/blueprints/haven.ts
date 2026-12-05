import { BlueprintBuilder, ellipse, entrancePoint, toward } from '../blueprint-kit.ts';
import type { IslandBlueprint, Vec2 } from '../blueprint-types.ts';
import { TERRAIN_DESIGNS } from '../island-terrain.ts';
import { DECK_WALK_RADIUS, ENTRANCE_ANGLE, HANDRAIL_HEIGHT, PATH_WALK_HALF_WIDTH, RAIL_RADIUS, ROOF_RADIUS, SHAFT_RADIUS, towerPoint, watchtowerPlan } from '../watchtower.ts';

/**
 * HAVEN — residential district. Reference: a rocky hill crowned by a round
 * white observation tower (an elevator inside it rises to a glazed observation
 * room with a balcony) above a ring of timber-framed, orange-roofed houses around a cobbled square,
 * linked by a pale curving road.
 */
export function havenBlueprint(): IslandBlueprint {
  const b = new BlueprintBuilder('residential', TERRAIN_DESIGNS.residential);
  const square: Vec2 = { x: 0.22, z: 0.28 };
  const loopRx = 0.9;
  const loopRz = 0.84;

  // ---- Homes facing the loop road ----
  const homes: { id: string; kind: string; x: number; z: number; w: number; d: number; h: number }[] = [
    { id: 'house-ne', kind: 'house-tudor', x: 1.08, z: -0.78, w: 0.6, d: 0.48, h: 0.5 },
    { id: 'house-e', kind: 'house-gable', x: 1.42, z: 0.86, w: 0.52, d: 0.44, h: 0.44 },
    { id: 'house-se', kind: 'cottage', x: 0.8, z: 1.5, w: 0.44, d: 0.38, h: 0.28 },
    { id: 'house-sw', kind: 'house-saltbox', x: -0.72, z: 1.42, w: 0.5, d: 0.42, h: 0.38 },
    { id: 'house-w', kind: 'house-hip', x: -1.38, z: 0.74, w: 0.48, d: 0.44, h: 0.34 },
    { id: 'house-n', kind: 'cottage', x: 0.38, z: -1.28, w: 0.4, d: 0.34, h: 0.26 },
  ];
  // ---- Hill with the observation tower and lookout ----
  // The deck is as low as it can be while still clearing the hill's trees and every roof (see `requiredDeckHeight`).
  // Chimney tops are the tallest part of each house (the same point the chimney smoke rises from).
  const tower = watchtowerPlan(
    (x, z) => b.ground(x, z),
    homes.map((home) => b.ground(home.x, home.z) + home.h + home.w * 0.62),
  );
  b.structure({ id: 'watchtower', kind: 'watchtower', x: tower.x, z: tower.z, width: SHAFT_RADIUS * 2, depth: SHAFT_RADIUS * 2, height: tower.topY - b.ground(tower.x, tower.z), face: square, entrance: false, landmark: true, emissive: ['windows', 'signals'] });
  // One walkable deck: the observation room's floor and the balcony round it. The way up is the elevator (see exploration/elevator).
  b.surface({ kind: 'disk', id: 'watchtower:deck', x: tower.x, z: tower.z, radius: DECK_WALK_RADIUS, y: tower.deckY });
  // Trees and boulders keep clear of the tower, its plinth and the footpath to its door.
  b.keepClear('watchtower-footing', tower.x, tower.z, ROOF_RADIUS + 0.12);
  // The footpath: a smooth ramp (no steps) leaving the door and winding down the hill's flank to the village.
  b.surface({ kind: 'ramp', id: 'watchtower:path', halfWidth: PATH_WALK_HALF_WIDTH, points: tower.path.map((p) => ({ x: p.x, y: p.y, z: p.z })) });
  tower.path.forEach((p, i) => { if (i % 3 === 0) b.keepClear(`tower-path-${i}`, p.x, p.z, 0.26); });
  b.structure({ id: 'lookout', kind: 'gazebo', x: -0.58, z: -1.26, width: 0.3, depth: 0.3, height: 0.36, face: square });

  const homeSpecs = homes.map((home) =>
    b.structure({ id: home.id, kind: home.kind, x: home.x, z: home.z, width: home.w, depth: home.d, height: home.h, face: square, entrance: true, emissive: ['windows'] }),
  );

  // Gardens beside the homes.
  const gardens: [string, number, number][] = [
    ['garden-ne', 1.4, -1.32],
    ['garden-se', 1.24, 1.42],
    ['garden-sw', -1.22, 1.22],
    ['garden-n', -0.08, -1.15],
  ];
  for (const [id, x, z] of gardens) b.structure({ id, kind: 'garden', x, z, width: 0.34, depth: 0.24, height: 0.12, face: square });

  // ---- Square, fountain and loop road ----
  b.body('fountain', 'fountain', square.x, square.z, 0.2, 0.11);
  b.road('square', 'plaza', [square], 0.56);
  const loop = ellipse(square.x, square.z, loopRx, loopRz, 16, Math.PI / 16);
  b.road('loop-road', 'road', loop, 0.24, true);
  b.road('spur-south', 'road', [{ x: square.x - 0.05, z: square.z + loopRz }, { x: 0.05, z: 1.46 }], 0.2);
  b.road('spur-east', 'road', [{ x: square.x + loopRx, z: square.z - 0.05 }, { x: 1.46, z: 0.12 }], 0.2);
  b.road('spur-west', 'road', [{ x: square.x - loopRx, z: square.z - 0.02 }, { x: -1.42, z: 0.12 }], 0.2);

  // Footpaths from each front door to the loop.
  for (const home of homeSpecs) {
    const door = entrancePoint(home);
    b.road(`walk-${home.id}`, 'footpath', [door, toward(door, square, 0.32)], 0.12);
  }
  // The footpath's foot is at the loop road's nearest point.
  const pathFoot = tower.path[0] ?? loop[0] ?? { x: 0, z: 0 };
  const roadJoin = loop.reduce((best, p) => (Math.hypot(p.x - pathFoot.x, p.z - pathFoot.z) < Math.hypot(best.x - pathFoot.x, best.z - pathFoot.z) ? p : best), loop[0] ?? pathFoot);

  // ---- Streetlights around the loop ----
  ellipse(square.x, square.z, loopRx + 0.2, loopRz + 0.2, 8, Math.PI / 8).forEach((p, i) => b.light(`street-${i}`, 'streetlight', 'streetlights', p.x, p.z, 0.44));
  // A lantern burns on the balcony rail, opposite the door.
  const lantern = towerPoint(ENTRANCE_ANGLE + Math.PI, RAIL_RADIUS);
  b.lightAt('tower-beacon', 'beacon', 'signals', { x: lantern.x, y: tower.deckY + HANDRAIL_HEIGHT + 0.06, z: lantern.z });
  for (const home of homeSpecs) b.lightAt(`porch-${home.id}`, 'building', 'windows', b.at(entrancePoint(home).x, entrancePoint(home).z, 0.26));

  // ---- Navigation (Phase 7C) ----
  b.path('sidewalk-loop', 'pedestrian', ellipse(square.x, square.z, loopRx + 0.17, loopRz + 0.17, 20), true);
  b.path('plaza-ring', 'pedestrian', ellipse(square.x, square.z, 0.36, 0.36, 12), true);
  b.path('vehicle-loop', 'vehicle', loop, true);
  for (const home of homeSpecs) {
    const door = entrancePoint(home);
    b.path(`to-${home.id}`, 'pedestrian', [door, toward(door, square, 0.3)]);
  }
  b.path('tower-path', 'pedestrian', [roadJoin, ...tower.path.map((p) => ({ x: p.x, z: p.z }))], false, true);
  b.path('birds-edge', 'wildlife', [{ x: 1.2, z: -0.3 }, { x: 0.6, z: -0.55 }, { x: -0.2, z: -0.6 }]);

  b.spawn('resident-plaza', 'npc', square.x + 0.4, square.z, -Math.PI / 2);
  b.spawn('resident-hill', 'npc', -0.62, -0.82, 0.4);
  b.spawn('car-east', 'vehicle', square.x + loopRx, square.z + 0.3, 0);
  b.spawn('car-west', 'vehicle', square.x - loopRx, square.z - 0.3, Math.PI);
  for (const [id, x, z] of gardens) {
    const spot = toward({ x, z }, square, 0.22);
    b.activity(`tend-${id}`, 'resident', 'gardening', spot.x, spot.z);
  }
  b.activity('fountain-chat', 'resident', 'chatting', square.x - 0.36, square.z + 0.05, Math.PI / 2);
  b.activity('bench-rest', 'resident', 'sitting', square.x + 0.05, square.z - 0.36);
  b.activity('lookout-view', 'visitor', 'sightseeing', -0.58, -0.84, 0.8);
  b.gathering('town-square', square.x, square.z, 0.5);
  b.gathering('hill-lookout', -0.62, -0.82, 0.15);
  // Birds rest on the balcony's rail (inside the flight ceiling), away from the door.
  const perch = towerPoint(ENTRANCE_ANGLE + Math.PI * 0.75, RAIL_RADIUS);
  b.perch(perch.x, tower.deckY + HANDRAIL_HEIGHT + 0.03, perch.z);
  for (const home of homeSpecs) b.perch(home.x, home.y + home.height + home.width * 0.5, home.z);
  for (const [id, x, z] of gardens) b.insects(`bees-${id}`, x, z, 0.2);

  // ---- Effects, audio, cinematic ----
  for (const home of homeSpecs.filter((h) => h.kind !== 'cottage')) b.effect(`chimney-${home.id}`, 'smoke', { x: home.x, y: home.y + home.height + home.width * 0.62, z: home.z });
  b.effect('fountain-splash', 'splash', b.at(square.x, square.z, 0.3));
  b.effect('hill-leaves', 'leaves', b.at(-1.0, -0.9, 0.9));
  b.sound('square-life', 'residential', b.at(square.x, square.z, 0.3), 1.6);
  b.sound('fountain', 'stream', b.at(square.x, square.z, 0.2), 0.6);
  b.sound('hill-wind', 'forest', b.at(-1.0, -1.0, 0.8), 1.2);
  b.setCinematic({
    focal: b.at(square.x, square.z, 0.25),
    reveal: [{ x: tower.x, y: tower.deckY + 0.5, z: tower.z }, b.at(square.x, square.z, 0.3), b.at(1.08, -0.78, 0.6), b.at(-0.72, 1.42, 0.5)],
    landmarks: ['watchtower'],
    celebration: [b.at(square.x, square.z, 0.6), { x: tower.x, y: tower.topY + 0.1, z: tower.z }],
    framing: { yawOffset: -0.2, pitch: 0.6, distance: 9.5 },
  });
  return b.build();
}
