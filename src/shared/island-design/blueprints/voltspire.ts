import { BlueprintBuilder, entrancePoint } from '../blueprint-kit.ts';
import type { IslandBlueprint } from '../blueprint-types.ts';
import { TERRAIN_DESIGNS } from '../island-terrain.ts';

/** Wind turbine hub height above ground (blade tips stay inside the framing envelope). */
export const TURBINE_HUB_HEIGHT = 1.55;
export const TURBINE_BLADE_LENGTH = 0.6;

/**
 * VOLTSPIRE — renewable energy district. Reference: tall white three-blade
 * turbines ringing a compact plant of banded storage tanks and a glowing
 * control hall, tilted solar fields, battery containers and a fenced
 * substation on a pale rocky shore.
 */
export function voltspireBlueprint(): IslandBlueprint {
  const b = new BlueprintBuilder('power', TERRAIN_DESIGNS.power);
  const centre = { x: 0.1, z: 0.1 };

  const turbines: [string, number, number][] = [
    ['turbine-nw', -1.5, -1.25],
    ['turbine-n', -0.42, -1.78],
    ['turbine-ne', 0.72, -1.72],
    ['turbine-e', 1.62, -1.18],
    ['turbine-se', 1.72, 0.95],
  ];
  for (const [id, x, z] of turbines) {
    b.structure({ id, kind: 'turbine', x, z, width: 0.3, depth: 0.3, height: TURBINE_HUB_HEIGHT + TURBINE_BLADE_LENGTH, rotation: 0.35, landmark: id === 'turbine-n', emissive: ['signals'] });
  }
  b.structure({ id: 'tank-west', kind: 'storage-tank', x: -0.72, z: -0.74, width: 0.66, depth: 0.66, height: 0.95, emissive: ['industrial'] });
  b.structure({ id: 'tank-north', kind: 'storage-tank', x: 0.1, z: -0.98, width: 0.58, depth: 0.58, height: 0.8, emissive: ['industrial'] });
  const hall = b.structure({ id: 'control-hall', kind: 'control-hall', x: 0.84, z: -0.36, width: 0.66, depth: 0.44, height: 0.46, face: centre, entrance: true, landmark: true, emissive: ['screens', 'windows'] });
  b.structure({ id: 'substation', kind: 'substation', x: -0.2, z: 0.58, width: 0.74, depth: 0.6, height: 0.42, rotation: 0, emissive: ['signals'] });
  b.structure({ id: 'solar-west', kind: 'solar-field', x: -1.12, z: 1.02, width: 0.96, depth: 0.74, height: 0.24, rotation: 0.12 });
  b.structure({ id: 'solar-east', kind: 'solar-field', x: 1.08, z: 0.32, width: 0.58, depth: 0.48, height: 0.24, rotation: -0.08 });
  b.structure({ id: 'battery-yard', kind: 'battery-yard', x: 0.92, z: 1.16, width: 0.72, depth: 0.46, height: 0.3, rotation: -0.1, emissive: ['signals'] });
  const workshop = b.structure({ id: 'workshop', kind: 'workshop', x: -1.28, z: -0.22, width: 0.4, depth: 0.32, height: 0.3, face: centre, entrance: true, emissive: ['windows'] });

  // ---- Service roads ----
  const spine = [
    { x: 0.38, z: 1.46 },
    { x: 0.4, z: 0.62 },
    { x: 0.3, z: 0.02 },
    { x: -0.3, z: -0.18 },
    { x: -0.86, z: -0.12 },
  ];
  b.road('service-spine', 'service', spine, 0.22);
  b.road('hall-apron', 'service', [{ x: 0.3, z: 0.02 }, entrancePoint(hall)], 0.18);
  b.road('workshop-apron', 'service', [{ x: -0.86, z: -0.12 }, entrancePoint(workshop)], 0.18);
  b.road('array-walk', 'footpath', [{ x: -0.62, z: 0.36 }, { x: -0.72, z: 0.52 }], 0.1);

  // ---- Lights ----
  [[0.56, 1.1], [0.58, 0.32], [-0.2, -0.38], [-0.9, 0.1]].forEach(([x = 0, z = 0], i) => b.light(`road-${i}`, 'streetlight', 'streetlights', x, z, 0.46));
  b.light('substation-flood-a', 'floodlight', 'industrial', -0.56, 0.3, 0.42);
  b.light('substation-flood-b', 'floodlight', 'industrial', 0.16, 0.3, 0.42);
  for (const [id, x, z] of turbines) b.light(`${id}-beacon`, 'beacon', 'signals', x, z, TURBINE_HUB_HEIGHT + 0.1);

  // ---- Navigation ----
  b.path('service-route', 'vehicle', spine);
  b.path('engineer-loop', 'pedestrian', [
    { x: -0.3, z: -0.18 },
    { x: -0.25, z: -0.5 },
    { x: 0.4, z: -0.55 },
    { x: 0.42, z: -0.08 },
  ]);
  b.path('array-walk', 'pedestrian', [{ x: -0.62, z: 0.36 }, { x: -0.72, z: 0.52 }]);
  b.path('turbine-walk', 'service', [{ x: -0.86, z: -0.12 }, { x: -1.1, z: -0.5 }, { x: -1.22, z: -0.98 }]);
  b.path('shore-birds', 'wildlife', [{ x: -1.45, z: 0.5 }, { x: -0.62, z: 0.3 }, { x: -0.6, z: 1.0 }, { x: -0.35, z: 1.5 }]);
  b.spawn('maintenance-van', 'vehicle', -0.86, -0.12, Math.PI / 2);
  b.spawn('engineer-hall', 'npc', entrancePoint(hall).x, entrancePoint(hall).z, hall.rotation);
  b.activity('inspect-substation', 'engineer', 'inspecting', 0.3, 0.6, -Math.PI / 2);
  b.activity('inspect-turbine', 'engineer', 'maintaining', -1.22, -0.98, Math.PI);
  b.activity('clean-panels', 'technician', 'cleaning panels', -0.72, 0.52, Math.PI);
  b.activity('check-batteries', 'engineer', 'monitoring', 0.62, 0.82, 0);
  b.gathering('control-yard', 0.36, -0.2, 0.22);
  for (const [, x, z] of turbines) b.perch(x, b.ground(x, z) + TURBINE_HUB_HEIGHT + 0.1, z);
  b.insects('shore-flowers', -0.5, 1.55, 0.2);

  // ---- Effects, audio, cinematic ----
  b.effect('hall-vent-steam', 'steam', b.at(0.98, -0.44, 0.75));
  b.effect('tank-west-vent', 'steam', b.at(-0.72, -0.74, 1.12));
  b.effect('substation-sparks', 'sparks', b.at(-0.2, 0.58, 0.45));
  b.effect('shore-mist', 'mist', b.at(-1.4, 1.4, 0.1));
  for (const [id, x, z] of turbines) b.sound(`${id}-whoosh`, 'turbine', b.at(x, z, TURBINE_HUB_HEIGHT), 1.2);
  b.sound('substation-hum', 'factory', b.at(-0.2, 0.58, 0.3), 0.8);
  b.setCinematic({
    focal: b.at(0.1, -0.3, 0.5),
    reveal: [b.at(-0.42, -1.78, TURBINE_HUB_HEIGHT), b.at(-0.72, -0.74, 0.9), b.at(0.84, -0.36, 0.4), b.at(-1.12, 1.02, 0.2)],
    landmarks: ['turbine-n', 'control-hall'],
    celebration: [b.at(-0.42, -1.78, TURBINE_HUB_HEIGHT + 0.3), b.at(0.1, 0.1, 0.8)],
    framing: { yawOffset: 0.15, pitch: 0.55, distance: 10.5 },
  });
  return b.build();
}
