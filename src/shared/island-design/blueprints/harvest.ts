import { BlueprintBuilder, entrancePoint } from '../blueprint-kit.ts';
import type { IslandBlueprint } from '../blueprint-types.ts';
import { TERRAIN_DESIGNS } from '../island-terrain.ts';

/** Crop varieties a field can carry; each reads differently in rows and colour. */
export const CROP_KINDS = ['wheat', 'lettuce', 'cabbage', 'corn', 'berries', 'sunflower'] as const;
export type CropKind = (typeof CROP_KINDS)[number];

/** Field structures encode their crop in the kind suffix, e.g. `field:wheat`. */
export function cropOf(kind: string): CropKind | null {
  const crop = kind.startsWith('field:') ? kind.slice(6) : '';
  return CROP_KINDS.find((c) => c === crop) ?? null;
}

/**
 * HARVEST — agricultural district. Reference: a red barn with a solar roof
 * and cupola, a little red farmhouse, a patchwork of row crops framed by dirt
 * lanes and hedges, round orchard trees, one wind turbine, and eroded
 * orange-brown strata beneath.
 */
export function harvestBlueprint(): IslandBlueprint {
  const b = new BlueprintBuilder('farm', TERRAIN_DESIGNS.farm);

  const barn = b.structure({ id: 'barn', kind: 'barn', x: -1.04, z: -0.96, width: 0.86, depth: 0.6, height: 0.42, rotation: 0, entrance: true, landmark: true, emissive: ['windows'] });
  b.structure({ id: 'silo-a', kind: 'silo', x: -1.66, z: -1.04, width: 0.34, depth: 0.34, height: 0.92 });
  b.structure({ id: 'silo-b', kind: 'silo', x: -1.44, z: -1.5, width: 0.28, depth: 0.28, height: 0.74 });
  const farmhouse = b.structure({ id: 'farmhouse', kind: 'farmhouse', x: 1.1, z: -1.12, width: 0.5, depth: 0.4, height: 0.3, face: { x: 0.2, z: -0.2 }, entrance: true, emissive: ['windows'] });
  b.structure({ id: 'wind-turbine', kind: 'turbine', x: 1.5, z: -1.42, width: 0.26, depth: 0.26, height: 2.0, rotation: 0.5, landmark: true, emissive: ['signals'] });
  const greenhouse = b.structure({ id: 'greenhouse', kind: 'greenhouse', x: -1.1, z: 1.06, width: 0.62, depth: 0.4, height: 0.38, rotation: 0, entrance: true, emissive: ['windows'] });
  const shed = b.structure({ id: 'equipment-shed', kind: 'equipment-shed', x: -1.16, z: 0.48, width: 0.46, depth: 0.32, height: 0.3, rotation: Math.PI / 2, entrance: true });

  // Fields: a patchwork of different crops and row directions.
  b.structure({ id: 'field-wheat', kind: 'field:wheat', x: 0.95, z: -0.46, width: 1.0, depth: 0.5, height: 0.2, rotation: 0 });
  b.structure({ id: 'field-lettuce', kind: 'field:lettuce', x: 0.62, z: 0.78, width: 0.5, depth: 0.82, height: 0.12, rotation: 0 });
  b.structure({ id: 'field-berries', kind: 'field:berries', x: 1.2, z: 0.62, width: 0.48, depth: 0.5, height: 0.14, rotation: 0 });
  b.structure({ id: 'field-sunflower', kind: 'field:sunflower', x: 1.2, z: 1.2, width: 0.48, depth: 0.42, height: 0.28, rotation: 0 });
  b.structure({ id: 'field-cabbage', kind: 'field:cabbage', x: -0.45, z: 1.0, width: 0.48, depth: 0.7, height: 0.1, rotation: 0 });
  b.structure({ id: 'field-corn', kind: 'field:corn', x: -0.5, z: -0.38, width: 0.5, depth: 0.42, height: 0.3, rotation: 0 });
  b.structure({ id: 'orchard', kind: 'orchard', x: 0.38, z: -1.2, width: 0.42, depth: 0.42, height: 0.5, rotation: 0 });
  b.body('farm-pond', 'pond', 0.24, 0.36, 0.14, 0.0);

  // ---- Lanes (tractor routes) ----
  const northSouth = [{ x: 0.0, z: -1.46 }, { x: 0.0, z: 0.14 }, { x: 0.02, z: 1.46 }];
  const eastWest = [{ x: -1.46, z: 0.14 }, { x: 0.0, z: 0.14 }, { x: 1.46, z: 0.12 }];
  b.road('lane-ns', 'dirt', northSouth, 0.2);
  b.road('lane-ew', 'dirt', eastWest, 0.2);
  b.road('barn-yard', 'dirt', [{ x: -0.0, z: -0.64 }, { x: -0.44, z: -0.64 }, entrancePoint(barn)], 0.18);
  b.road('farmhouse-walk', 'footpath', [entrancePoint(farmhouse), { x: 0.42, z: -0.82 }, { x: 0.0, z: -0.82 }], 0.1);
  b.road('greenhouse-walk', 'footpath', [entrancePoint(greenhouse), { x: -1.1, z: 1.32 }, { x: -0.18, z: 1.42 }], 0.1);

  // ---- Irrigation: from the north water intake down the lane to the pond and fields ----
  // The north intake feeds the irrigation pond through a buried main; open ditches run beside the fields.
  b.pipe('intake-feed', 'port:north', 'farm-pond', [b.at(0.16, -1.46, 0.02), b.at(0.16, -0.2, 0.02), b.at(0.24, 0.24, 0.02)], 0.03);

  // ---- Lights ----
  b.lightAt('barn-lamp', 'building', 'windows', b.at(entrancePoint(barn).x, entrancePoint(barn).z, 0.34));
  b.lightAt('farmhouse-lamp', 'building', 'windows', b.at(entrancePoint(farmhouse).x, entrancePoint(farmhouse).z, 0.24));
  [[0.16, 0.3], [-0.2, -0.75], [0.2, 1.1]].forEach(([x = 0, z = 0], i) => b.light(`lane-lamp-${i}`, 'lantern', 'streetlights', x, z, 0.36));
  b.light('turbine-beacon', 'beacon', 'signals', 1.5, -1.42, 1.5);

  // ---- Navigation ----
  b.path('tractor-ns', 'vehicle', northSouth);
  b.path('tractor-ew', 'vehicle', eastWest);
  b.path('barn-yard', 'vehicle', [{ x: 0.0, z: -0.64 }, { x: -0.44, z: -0.64 }, entrancePoint(barn)]);
  b.path('farmhouse-walk', 'pedestrian', [entrancePoint(farmhouse), { x: 0.42, z: -0.82 }, { x: 0.0, z: -0.82 }]);
  b.path('greenhouse-walk', 'pedestrian', [entrancePoint(greenhouse), { x: -1.1, z: 1.32 }, { x: -0.18, z: 1.42 }]);
  b.path('shed-walk', 'pedestrian', [entrancePoint(shed), { x: -0.7, z: 0.3 }]);
  b.path('fox-run', 'wildlife', [{ x: -0.22, z: 0.4 }, { x: -0.2, z: 0.62 }, { x: 0.3, z: 0.62 }]);
  b.spawn('tractor', 'vehicle', -0.7, 0.14, Math.PI / 2);
  b.spawn('farmer-barn', 'npc', entrancePoint(barn).x, entrancePoint(barn).z, 0);
  b.spawn('farmer-house', 'npc', entrancePoint(farmhouse).x, entrancePoint(farmhouse).z, farmhouse.rotation);
  b.activity('harvest-wheat', 'farmer', 'harvesting', 0.4, -0.12, Math.PI);
  b.activity('pick-berries', 'farmer', 'picking', 0.92, 0.26, 0);
  b.activity('water-greenhouse', 'farmer', 'watering', -0.72, 1.32, -Math.PI / 2);
  b.activity('tend-cabbage', 'farmer', 'weeding', -0.15, 0.72, -Math.PI / 2);
  b.activity('pick-apples', 'farmer', 'picking fruit', 0.38, -0.88, Math.PI);
  b.activity('fix-tractor', 'farmer', 'repairing', -0.8, 0.3, Math.PI / 2);
  b.gathering('crossroads', -0.22, -0.12, 0.12);
  b.perch(-1.04, b.ground(-1.04, -0.96) + 0.85, -0.96);
  b.perch(1.5, b.ground(1.5, -1.42) + 1.45, -1.42);
  b.insects('sunflowers', 1.2, 1.2, 0.25);
  b.insects('orchard-bees', 0.38, -1.2, 0.25);

  // ---- Effects, audio, cinematic ----
  b.effect('field-dust', 'dust', b.at(0.95, -0.46, 0.15));
  b.effect('wheat-wind', 'leaves', b.at(0.95, -0.46, 0.3));
  b.effect('farmhouse-chimney', 'smoke', b.at(1.2, -1.2, 0.62));
  b.sound('farmyard', 'farm', b.at(-0.9, -0.5, 0.2), 1.4);
  b.sound('fields', 'farm', b.at(0.9, 0.7, 0.2), 1.4);
  b.sound('turbine', 'turbine', b.at(1.5, -1.42, 1.5), 1.0);
  b.setCinematic({
    focal: b.at(0.1, 0.0, 0.2),
    reveal: [b.at(-1.04, -0.96, 0.6), b.at(0.95, -0.46, 0.2), b.at(0.9, 0.9, 0.15), b.at(1.5, -1.42, 1.5)],
    landmarks: ['barn', 'wind-turbine'],
    celebration: [b.at(0.0, 0.14, 0.6), b.at(-1.04, -0.96, 1.0)],
    framing: { yawOffset: -0.1, pitch: 0.7, distance: 9.5 },
  });
  return b.build();
}
