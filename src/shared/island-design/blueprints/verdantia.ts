import { BlueprintBuilder, entrancePoint } from '../blueprint-kit.ts';
import type { IslandBlueprint, Vec2, Vec3 } from '../blueprint-types.ts';
import { TERRAIN_DESIGNS } from '../island-terrain.ts';

export const SPRING = { x: 1.0, z: -0.8, radius: 0.18, level: 0.34 } as const;
export const STEP_POOL = { x: 0.36, z: -0.16, radius: 0.14, level: 0.03 } as const;
export const FOREST_POND = { x: -0.12, z: 0.32, radius: 0.46, level: 0.02 } as const;
/** Meadow kept open for trails, flowers and wildlife. */
export const MEADOW = { x: 0.1, z: 1.0, radius: 0.55 } as const;

/**
 * VERDANTIA — ancient forest. Reference: a dense rim of tall pines and broad
 * round-crowned trees around a sunny meadow, pale winding trails, a stream
 * stepping down mossy rocks into a turquoise pond, a few timber cabins, and
 * grey columnar cliffs under a thick turf edge.
 */
export function verdantiaBlueprint(): IslandBlueprint {
  const b = new BlueprintBuilder('forest', TERRAIN_DESIGNS.forest);

  // ---- Spring, stepped stream and pond ----
  b.body('spring', 'pool', SPRING.x, SPRING.z, SPRING.radius, SPRING.level);
  b.body('step-pool', 'pool', STEP_POOL.x, STEP_POOL.z, STEP_POOL.radius, STEP_POOL.level);
  b.body('pond', 'pond', FOREST_POND.x, FOREST_POND.z, FOREST_POND.radius, FOREST_POND.level);
  const dir: Vec2 = { x: -Math.SQRT1_2, z: Math.SQRT1_2 };
  const along = (t: number, y: number): Vec3 => ({ x: SPRING.x + dir.x * t, y, z: SPRING.z + dir.z * t });
  const upper: Vec3[] = [along(SPRING.radius, SPRING.level), along(0.36, 0.33), along(0.55, 0.32)];
  for (let i = 1; i <= 5; i += 1) {
    const t = i / 5;
    upper.push(along(0.55 + 0.25 * Math.sqrt(t), 0.32 - (0.32 - STEP_POOL.level) * t * t));
  }
  b.course('stream-upper', 'cascade', 'spring', 'step-pool', upper, 0.12);
  b.course('stream-lower', 'cascade', 'step-pool', 'pond', [
    { x: 0.28, y: 0.03, z: -0.08 },
    { x: 0.2, y: 0.028, z: -0.02 },
    { x: 0.16, y: 0.022, z: 0.03 },
    { x: 0.08, y: 0.021, z: 0.1 },
    { x: -0.02, y: 0.02, z: 0.2 },
  ], 0.11);
  b.pipe('spring-feed', 'port:east', 'spring', [b.at(1.48, -0.06, 0.03), b.at(1.36, -0.4, 0.03), b.at(1.18, -0.74, 0.03)], 0.03);

  // ---- Cabins ----
  const cabinWest = b.structure({ id: 'cabin-west', kind: 'log-cabin', x: -1.15, z: -0.8, width: 0.38, depth: 0.32, height: 0.24, face: { x: -0.5, z: 0.1 }, entrance: true, landmark: true, emissive: ['windows'] });
  const cabinNorth = b.structure({ id: 'cabin-north', kind: 'log-cabin', x: -0.55, z: -1.38, width: 0.34, depth: 0.3, height: 0.22, rotation: 0.15, entrance: true, emissive: ['windows'] });
  b.structure({ id: 'shelter', kind: 'lean-to', x: -0.95, z: 1.05, width: 0.3, depth: 0.24, height: 0.22, face: { x: -0.4, z: 0.6 } });

  // ---- Trails ----
  const northTrail = [{ x: -1.46, z: 0.05 }, { x: -1.0, z: -0.3 }, entrancePoint(cabinWest), { x: -0.7, z: -0.86 }, entrancePoint(cabinNorth), { x: -0.2, z: -1.2 }, { x: 0.02, z: -1.45 }];
  const meadowTrail = [{ x: -1.46, z: 0.12 }, { x: -0.9, z: 0.6 }, { x: -0.4, z: 0.95 }, { x: 0.2, z: 1.0 }, { x: 0.7, z: 0.62 }, { x: 0.85, z: 0.1 }];
  const streamTrail = [{ x: 0.85, z: 0.1 }, { x: 0.4, z: 0.12 }, { x: 0.0, z: -0.25 }, { x: -0.2, z: -0.7 }, { x: -0.2, z: -1.2 }];
  b.road('trail-north', 'trail', northTrail, 0.11);
  b.road('trail-meadow', 'trail', meadowTrail, 0.11);
  b.road('trail-stream', 'trail', streamTrail, 0.1);
  b.road('stream-bridge', 'bridge', [{ x: 0.3, z: 0.03 }, { x: 0.1, z: -0.15 }], 0.12);

  // ---- Lights ----
  b.lightAt('cabin-west-lamp', 'lantern', 'windows', b.at(entrancePoint(cabinWest).x, entrancePoint(cabinWest).z, 0.22));
  b.lightAt('cabin-north-lamp', 'lantern', 'windows', b.at(entrancePoint(cabinNorth).x, entrancePoint(cabinNorth).z, 0.2));
  [[-0.55, 0.82], [0.48, 0.86], [0.55, 0.2]].forEach(([x = 0, z = 0], i) => b.light(`trail-lantern-${i}`, 'lantern', 'streetlights', x, z, 0.28));

  // ---- Navigation ----
  b.path('trail-north', 'pedestrian', northTrail);
  b.path('trail-meadow', 'pedestrian', meadowTrail);
  b.path('trail-stream', 'pedestrian', streamTrail);
  b.path('deer-run', 'wildlife', [{ x: 0.95, z: 0.25 }, { x: 1.3, z: 0.45 }, { x: 1.05, z: 0.9 }, { x: 0.5, z: 1.35 }]);
  b.path('fox-trail', 'wildlife', [{ x: -0.7, z: 0.15 }, { x: -1.2, z: 0.5 }, { x: -1.3, z: 0.95 }]);
  b.spawn('caretaker', 'npc', entrancePoint(cabinWest).x, entrancePoint(cabinWest).z, cabinWest.rotation);
  b.spawn('hiker', 'npc', -1.3, 0.12, Math.PI / 2);
  b.activity('chop-wood', 'caretaker', 'chopping wood', -0.86, -0.5, 0);
  b.activity('fish-pond', 'visitor', 'fishing', -0.48, 0.72, -Math.PI / 4);
  b.activity('plant-saplings', 'caretaker', 'planting', 0.3, 1.18, 0);
  b.activity('watch-birds', 'visitor', 'birdwatching', 0.62, 0.3, -Math.PI / 2);
  b.gathering('campfire', -0.75, 0.15, 0.15);
  b.perch(cabinWest.x, cabinWest.y + cabinWest.height + 0.2, cabinWest.z);
  b.perch(cabinNorth.x, cabinNorth.y + cabinNorth.height + 0.2, cabinNorth.z);
  b.insects('meadow', MEADOW.x, MEADOW.z, 0.4);
  b.insects('pond-edge', 0.3, 0.55, 0.18);

  // ---- Effects, audio, cinematic ----
  b.effect('stream-fall', 'waterfall', along(0.55, 0.32), { x: dir.x, y: -1, z: dir.z });
  b.effect('step-splash', 'splash', { x: STEP_POOL.x, y: STEP_POOL.level, z: STEP_POOL.z });
  b.effect('pond-mist', 'mist', { x: FOREST_POND.x, y: 0.15, z: FOREST_POND.z });
  b.effect('canopy-leaves', 'leaves', b.at(0.9, -0.9, 1.0));
  b.effect('cabin-smoke', 'smoke', { x: cabinWest.x, y: cabinWest.y + cabinWest.height + 0.28, z: cabinWest.z });
  b.sound('canopy-north', 'forest', b.at(0.2, -1.2, 0.8), 1.5);
  b.sound('canopy-east', 'forest', b.at(1.2, -0.6, 0.8), 1.4);
  b.sound('meadow', 'forest', b.at(MEADOW.x, MEADOW.z, 0.3), 1.2);
  b.sound('stream', 'stream', b.at(0.45, -0.3, 0.2), 0.8);
  b.sound('pond', 'reservoir', { x: FOREST_POND.x, y: 0.1, z: FOREST_POND.z }, 0.7);
  b.setCinematic({
    focal: { x: FOREST_POND.x, y: 0.2, z: FOREST_POND.z },
    reveal: [b.at(0.9, -0.9, 1.0), along(0.55, 0.4), { x: FOREST_POND.x, y: 0.1, z: FOREST_POND.z }, b.at(MEADOW.x, MEADOW.z, 0.2)],
    landmarks: ['cabin-west'],
    celebration: [{ x: FOREST_POND.x, y: 0.6, z: FOREST_POND.z }, b.at(MEADOW.x, MEADOW.z, 0.6)],
    framing: { yawOffset: -0.3, pitch: 0.6, distance: 9.5 },
  });
  return b.build();
}
