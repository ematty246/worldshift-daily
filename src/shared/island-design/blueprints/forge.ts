import { BlueprintBuilder, entrancePoint } from '../blueprint-kit.ts';
import type { IslandBlueprint } from '../blueprint-types.ts';
import { TERRAIN_DESIGNS } from '../island-terrain.ts';

/**
 * FORGE — industrial district. Reference: tall banded steel towers with domed
 * caps, slim smoking stacks, orange spherical and cylindrical tanks, boxy
 * halls linked by pipe racks, a canal crossed by a small bridge, paved
 * yards, conifers and a square island with brown blocky cliffs.
 */
export function forgeBlueprint(): IslandBlueprint {
  const b = new BlueprintBuilder('factory', TERRAIN_DESIGNS.factory);

  const hall = b.structure({ id: 'main-hall', kind: 'factory-hall', x: -0.78, z: -0.98, width: 1.06, depth: 0.68, height: 0.5, rotation: 0, entrance: true, landmark: true, emissive: ['windows', 'industrial'] });
  b.structure({ id: 'tower-a', kind: 'process-tower', x: 0.74, z: -1.32, width: 0.52, depth: 0.52, height: 1.25, landmark: true, emissive: ['industrial'] });
  b.structure({ id: 'tower-b', kind: 'process-tower', x: 1.32, z: -0.92, width: 0.44, depth: 0.44, height: 1.0, emissive: ['industrial'] });
  b.structure({ id: 'tower-c', kind: 'process-tower', x: 1.42, z: -1.58, width: 0.34, depth: 0.34, height: 0.78 });
  b.structure({ id: 'stack-a', kind: 'chimney', x: 0.3, z: -1.36, width: 0.2, depth: 0.2, height: 1.7, emissive: ['signals'] });
  b.structure({ id: 'stack-b', kind: 'chimney', x: 0.12, z: -1.08, width: 0.16, depth: 0.16, height: 1.3 });
  const warehouseA = b.structure({ id: 'warehouse-a', kind: 'warehouse', x: -1.0, z: 0.66, width: 0.84, depth: 0.42, height: 0.32, rotation: 0, entrance: true, emissive: ['windows'] });
  b.structure({ id: 'warehouse-b', kind: 'warehouse', x: -0.92, z: 1.24, width: 0.72, depth: 0.4, height: 0.28, rotation: 0, entrance: true });
  b.structure({ id: 'sphere-tank', kind: 'sphere-tank', x: 0.98, z: 0.92, width: 0.58, depth: 0.58, height: 0.62 });
  b.structure({ id: 'tank-pair', kind: 'tank-pair', x: 1.48, z: 1.32, width: 0.42, depth: 0.3, height: 0.42 });
  b.structure({ id: 'tank-small', kind: 'process-tank', x: 0.66, z: 1.38, width: 0.28, depth: 0.28, height: 0.38 });
  const dock = b.structure({ id: 'loading-dock', kind: 'loading-dock', x: 1.24, z: 0.34, width: 0.5, depth: 0.46, height: 0.12, rotation: -Math.PI / 2, entrance: true, emissive: ['signals'] });
  b.structure({ id: 'containers', kind: 'container-stack', x: -1.3, z: -0.42, width: 0.5, depth: 0.24, height: 0.24, rotation: 0 });
  const office = b.structure({ id: 'office', kind: 'office', x: 0.02, z: -0.5, width: 0.34, depth: 0.28, height: 0.3, rotation: 0, entrance: true, emissive: ['windows'] });

  // ---- Canal from the south water intake to the cooling pond ----
  b.body('cooling-pond', 'pond', 0.32, 0.5, 0.28, -0.03);
  b.body('canal-intake', 'canal', 0.04, 1.32, 0.16, -0.02);
  b.course('canal', 'channel', 'canal-intake', 'cooling-pond', [
    { x: 0.04, y: -0.02, z: 1.32 },
    { x: 0.16, y: -0.024, z: 1.02 },
    { x: 0.14, y: -0.027, z: 0.86 },
    { x: 0.26, y: -0.03, z: 0.66 },
  ], 0.18);
  b.pipe('cooling-return', 'cooling-pond', 'port:south', [b.at(0.5, 0.68, 0.06), b.at(0.42, 1.2, 0.06), b.at(0.18, 1.48, 0.06)], 0.03);

  // ---- Roads and yards ----
  const mainRoad = [{ x: -1.46, z: -0.06 }, { x: -0.4, z: -0.08 }, { x: 0.7, z: -0.06 }, { x: 1.46, z: -0.04 }];
  b.road('main-road', 'road', mainRoad, 0.26);
  b.road('hall-apron', 'plaza', [{ x: -0.78, z: -0.42 }], 0.5);
  b.road('yard-east', 'plaza', [{ x: 0.98, z: -0.48 }], 0.42);
  b.road('warehouse-lane', 'service', [{ x: -0.4, z: -0.08 }, { x: -0.42, z: 0.95 }, { x: -0.5, z: 1.5 }], 0.2);
  b.road('canal-bridge', 'bridge', [{ x: -0.16, z: 1.04 }, { x: 0.46, z: 1.06 }], 0.14);
  b.road('office-walk', 'footpath', [entrancePoint(office), { x: 0.06, z: -0.12 }], 0.1);

  // ---- Lights ----
  [[-1.1, 0.14], [-0.1, 0.14], [0.9, 0.16], [-0.22, 0.6], [0.66, -0.62]].forEach(([x = 0, z = 0], i) => b.light(`yard-lamp-${i}`, 'streetlight', 'streetlights', x, z, 0.5));
  b.lightAt('stack-beacon', 'beacon', 'signals', b.at(0.3, -1.36, 1.72));
  b.light('dock-flood', 'floodlight', 'industrial', 1.52, 0.52, 0.44);
  b.lightAt('hall-door', 'building', 'windows', b.at(entrancePoint(hall).x, entrancePoint(hall).z, 0.3));

  // ---- Navigation ----
  b.path('truck-route', 'vehicle', mainRoad);
  b.path('warehouse-lane', 'vehicle', [{ x: -0.4, z: -0.08 }, { x: -0.42, z: 0.95 }, { x: -0.5, z: 1.5 }]);
  b.path('worker-walk', 'pedestrian', [entrancePoint(hall), { x: -0.62, z: -0.24 }, { x: 0.06, z: -0.12 }, entrancePoint(office)]);
  b.path('canal-crossing', 'pedestrian', [{ x: -0.42, z: 1.02 }, { x: -0.16, z: 1.04 }, { x: 0.46, z: 1.06 }, { x: 0.5, z: 1.18 }]);
  b.path('dock-walk', 'pedestrian', [{ x: 0.7, z: 0.2 }, entrancePoint(dock)]);
  b.path('warehouse-door', 'pedestrian', [entrancePoint(warehouseA), { x: -0.62, z: 0.95 }, { x: -0.42, z: 0.95 }]);
  b.path('crow-hop', 'wildlife', [{ x: -1.5, z: 0.25 }, { x: -1.42, z: 0.4 }]);
  b.spawn('truck-west', 'vehicle', -1.2, -0.06, Math.PI / 2);
  b.spawn('truck-east', 'vehicle', 0.96, -0.05, -Math.PI / 2);
  b.spawn('forklift', 'vehicle', -0.42, 0.4, 0);
  b.spawn('worker-gate', 'npc', entrancePoint(hall).x, entrancePoint(hall).z, 0);
  b.activity('load-truck', 'worker', 'loading', 0.86, 0.22, Math.PI / 2);
  b.activity('weld-line', 'worker', 'welding', -0.3, -0.48, 0);
  b.activity('check-towers', 'engineer', 'reading gauges', 0.96, -0.62, Math.PI);
  b.activity('stack-crates', 'worker', 'stacking', -1.3, -0.18, Math.PI);
  b.activity('canal-sample', 'technician', 'sampling water', 0.58, 0.32, -Math.PI / 2);
  b.gathering('break-area', -0.2, 0.32, 0.14);
  b.perch(0.74, b.ground(0.74, -1.32) + 1.35, -1.32);
  b.perch(-0.78, b.ground(-0.78, -0.98) + 0.72, -0.98);
  b.insects('canal-reeds', -0.12, 1.36, 0.12);

  // ---- Effects, audio, cinematic ----
  b.effect('stack-a-smoke', 'smoke', b.at(0.3, -1.36, 1.72));
  b.effect('stack-b-smoke', 'smoke', b.at(0.12, -1.08, 1.32));
  b.effect('tower-a-steam', 'steam', b.at(0.74, -1.32, 1.4));
  b.effect('tower-b-steam', 'steam', b.at(1.32, -0.92, 1.14));
  b.effect('hall-vent', 'steam', b.at(-0.5, -0.98, 0.78));
  b.effect('dock-sparks', 'sparks', b.at(1.24, 0.34, 0.3));
  b.sound('hall-machinery', 'factory', b.at(-0.78, -0.98, 0.3), 1.4);
  b.sound('towers', 'factory', b.at(1.0, -1.1, 0.6), 1.2);
  b.sound('canal', 'stream', b.at(0.16, 0.9, 0.0), 0.6);
  b.setCinematic({
    focal: b.at(0.2, -0.5, 0.5),
    reveal: [b.at(0.3, -1.36, 1.7), b.at(0.74, -1.32, 1.2), b.at(-0.78, -0.98, 0.5), b.at(0.98, 0.92, 0.4)],
    landmarks: ['main-hall', 'tower-a'],
    celebration: [b.at(0.3, -1.36, 1.9), b.at(0.2, 0.0, 0.6)],
    framing: { yawOffset: 0.25, pitch: 0.58, distance: 10.5 },
  });
  return b.build();
}
