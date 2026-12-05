import { BlueprintBuilder, entrancePoint } from '../blueprint-kit.ts';
import type { IslandBlueprint, Vec2, Vec3 } from '../blueprint-types.ts';
import { AQUAFALL_SPILL_ANGLE, TERRAIN_DESIGNS, nominalRadius } from '../island-terrain.ts';

export const RESERVOIR = { x: -0.92, z: -0.86, radius: 0.42, level: 0.48 } as const;
export const MID_POOL = { x: -0.86, z: 0.55, radius: 0.38, level: 0.06 } as const;
/** Twin overflow gaps in the reservoir wall (radians around the reservoir, +Z = south). */
export const SPILL_GAPS = [Math.PI * 0.36, Math.PI * 0.58] as const;
const PLATEAU = { x: -0.78, z: -0.8, top: 0.8 };

function polar(radius: number, angle: number): Vec2 {
  return { x: Math.cos(angle) * radius, z: Math.sin(angle) * radius };
}

/** Ballistic sheet of water leaving a lip: horizontal push, then gravity. */
function fallArc(lip: Vec3, dir: Vec2, push: number, landY: number, steps = 6): Vec3[] {
  const drop = lip.y - landY;
  return Array.from({ length: steps }, (_, i) => {
    const t = (i + 1) / steps;
    const out = push * Math.sqrt(t);
    return { x: lip.x + dir.x * out, y: lip.y - drop * t * t, z: lip.z + dir.z * out };
  });
}

/**
 * AQUAFALL — water district. Reference: a two-level water garden where a
 * walled upper pool spills in twin falls into a lower pool among mossy rock,
 * with timber houses, stairways and footbridges. Here the water follows one
 * readable path: reservoir → twin cascades → mid pool → stone channel with a
 * weir → rim fall → a basin carved into the cliff → pumped back up.
 */
export function aquafallBlueprint(): IslandBlueprint {
  const b = new BlueprintBuilder('water', TERRAIN_DESIGNS.water);
  const rim = nominalRadius(b.terrain, AQUAFALL_SPILL_ANGLE);
  const outward = polar(1, AQUAFALL_SPILL_ANGLE);

  // ---- Water bodies ----
  b.body('reservoir', 'reservoir', RESERVOIR.x, RESERVOIR.z, RESERVOIR.radius, RESERVOIR.level);
  b.body('mid-pool', 'pool', MID_POOL.x, MID_POOL.z, MID_POOL.radius, MID_POOL.level);
  const basinCentre = polar(rim + 0.12, AQUAFALL_SPILL_ANGLE);
  const basin = b.body('lower-basin', 'basin', basinCentre.x, basinCentre.z, 0.4, -0.72, true);

  // ---- Twin spillways and upper cascades ----
  SPILL_GAPS.forEach((angle, i) => {
    const start = { x: RESERVOIR.x + Math.cos(angle) * RESERVOIR.radius, z: RESERVOIR.z + Math.sin(angle) * RESERVOIR.radius };
    const lipZ = PLATEAU.z + Math.sqrt(PLATEAU.top * PLATEAU.top - (start.x - PLATEAU.x) ** 2);
    const lip: Vec3 = { x: start.x, y: RESERVOIR.level - 0.02, z: lipZ };
    const points: Vec3[] = [{ x: start.x, y: RESERVOIR.level, z: start.z }, lip, ...fallArc(lip, { x: 0, z: 1 }, 0.3, MID_POOL.level)];
    b.course(`spill-${i}`, 'cascade', 'reservoir', 'mid-pool', points, 0.14);
    b.effect(`spill-${i}-top`, 'waterfall', lip, { x: 0, y: -1, z: 0 });
    const landing = points[points.length - 1] ?? lip;
    b.effect(`spill-${i}-splash`, 'splash', landing);
  });

  // ---- Overflow channel, weir and the rim fall ----
  const lip: Vec3 = { ...polar(rim - 0.07, AQUAFALL_SPILL_ANGLE), y: 0.02 };
  const channelStart = { x: MID_POOL.x - 0.12, z: MID_POOL.z + MID_POOL.radius - 0.02 };
  const bend = { x: -1.02, z: 1.1 };
  const weir = { x: -1.18, z: 1.42 };
  const channel: Vec3[] = [
    { ...channelStart, y: MID_POOL.level },
    { ...bend, y: 0.05 },
    { ...weir, y: 0.048 },
    { x: weir.x - 0.03, y: 0.032, z: weir.z + 0.06 },
    lip,
    ...fallArc(lip, outward, 0.24, basin.level, 8),
  ];
  b.course('overflow', 'cascade', 'mid-pool', 'lower-basin', channel, 0.2);
  b.effect('rim-fall-top', 'waterfall', lip, { x: outward.x, y: -1, z: outward.z });
  b.effect('basin-splash', 'splash', { ...polar(rim + 0.2, AQUAFALL_SPILL_ANGLE), y: basin.level });
  b.effect('basin-mist', 'mist', { ...polar(rim + 0.15, AQUAFALL_SPILL_ANGLE), y: basin.level + 0.15 });
  b.effect('weir-foam', 'splash', { x: weir.x, y: 0.05, z: weir.z });

  // ---- Structures ----
  const pumpHouse = b.structure({ id: 'pump-house', kind: 'pump-house', x: -1.4, z: 0.9, width: 0.42, depth: 0.36, height: 0.32, face: { x: 0, z: 0.7 }, entrance: true, landmark: true, emissive: ['windows', 'signals'] });
  const sluice = b.structure({ id: 'sluice-house', kind: 'sluice-house', x: -0.22, z: -1.0, width: 0.3, depth: 0.26, height: 0.26, face: { x: 0.3, z: -0.4 }, entrance: true, emissive: ['windows'] });
  const cottage = b.structure({ id: 'keeper-cottage', kind: 'timber-house', x: 0.5, z: -1.12, width: 0.44, depth: 0.36, height: 0.32, face: { x: 0.3, z: 0 }, entrance: true, emissive: ['windows'] });
  b.structure({ id: 'filter-beds', kind: 'filter-beds', x: 1.0, z: 0.42, width: 0.78, depth: 0.46, height: 0.12, rotation: -0.2, emissive: ['signals'] });
  b.structure({ id: 'clarifier', kind: 'clarifier', x: 0.12, z: 0.82, width: 0.46, depth: 0.46, height: 0.12 });
  b.structure({ id: 'tank-east', kind: 'water-tank', x: 1.28, z: 1.12, width: 0.4, depth: 0.4, height: 0.44 });
  b.structure({ id: 'tank-south', kind: 'water-tank', x: 0.85, z: 1.55, width: 0.32, depth: 0.32, height: 0.34 });
  b.structure({ id: 'power-intake', kind: 'transformer', x: 0.62, z: 1.22, width: 0.26, depth: 0.22, height: 0.22, rotation: 0.2, emissive: ['signals'] });

  // ---- Pumped recirculation and supply mains ----
  const riserBase = polar(rim + 0.02, AQUAFALL_SPILL_ANGLE + 0.17);
  const riserTop = polar(rim - 0.08, AQUAFALL_SPILL_ANGLE + 0.17);
  const pumpSide = { x: pumpHouse.x - 0.05, z: pumpHouse.z + 0.22 };
  b.pipe('recirculation', 'lower-basin', 'reservoir', [
    { ...riserBase, y: basin.level + 0.02 },
    { ...riserBase, y: -0.16 },
    { ...riserTop, y: b.ground(riserTop.x, riserTop.z) + 0.07 },
    { ...pumpSide, y: b.ground(pumpSide.x, pumpSide.z) + 0.07 },
    b.at(-1.62, 0.5, 0.07),
    b.at(-1.62, 0.12, 0.07),
    b.at(-1.4, -0.35, 0.07),
    b.at(-1.28, -0.58, 0.07),
    { x: -1.25, y: RESERVOIR.level + 0.06, z: -0.62 },
  ], 0.035);
  b.pipe('supply-north', 'reservoir', 'port:north', [
    { x: -0.5, y: RESERVOIR.level + 0.04, z: -1.06 },
    b.at(-0.36, -1.32, 0.07),
    b.at(-0.12, -1.38, 0.07),
    b.at(0.05, -1.52, 0.07),
  ], 0.035);
  b.pipe('supply-east', 'reservoir', 'port:east', [
    b.at(0.62, 0.3, 0.07),
    b.at(1.0, 0.12, 0.07),
    b.at(1.45, 0.05, 0.07),
  ], 0.035);

  // ---- Paths, stairs and bridges ----
  const stairFoot = { x: 0.38, z: -0.5 };
  const stairTop = { x: 0.0, z: -0.62 };
  b.road('plateau-stairs', 'footpath', [stairFoot, stairTop], 0.16);
  b.road('plateau-walk', 'footpath', [stairTop, entrancePoint(sluice)], 0.12);
  b.road('reservoir-walk', 'footpath', [stairTop, { x: -0.36, z: -0.55 }, { x: -0.5, z: -0.38 }], 0.12);
  b.road('south-walk', 'footpath', [{ x: 0.12, z: 1.42 }, { x: -0.35, z: 1.18 }, { x: -0.75, z: 1.05 }], 0.13);
  b.road('channel-bridge', 'bridge', [{ x: -0.75, z: 1.05 }, entrancePoint(pumpHouse)], 0.14);
  b.road('plant-walk', 'footpath', [{ x: 0.6, z: 0.75 }, { x: 0.55, z: 0.0 }, stairFoot], 0.12);
  b.road('cottage-walk', 'footpath', [entrancePoint(cottage), stairFoot], 0.12);

  // ---- Lights ----
  [[0.48, -0.42], [-0.32, 1.28], [0.68, 0.48], [-0.48, -0.5]].forEach(([x = 0, z = 0], i) => b.light(`lantern-${i}`, 'lantern', 'streetlights', x, z, 0.34));
  b.lightAt('pump-lamp', 'building', 'windows', b.at(entrancePoint(pumpHouse).x, entrancePoint(pumpHouse).z, 0.26));
  b.lightAt('sluice-lamp', 'building', 'windows', b.at(entrancePoint(sluice).x, entrancePoint(sluice).z, 0.22));
  b.light('plant-flood', 'floodlight', 'industrial', 1.34, 0.72, 0.4);

  // ---- Navigation ----
  b.path('south-walk', 'pedestrian', [{ x: 0.12, z: 1.42 }, { x: -0.35, z: 1.18 }, { x: -0.75, z: 1.05 }, entrancePoint(pumpHouse)]);
  b.path('plant-walk', 'pedestrian', [{ x: 0.6, z: 0.75 }, { x: 0.55, z: 0.0 }, stairFoot]);
  b.path('cottage-walk', 'pedestrian', [entrancePoint(cottage), stairFoot]);
  b.path('plateau-stairs', 'pedestrian', [stairFoot, stairTop], false, true);
  b.path('plateau-walk', 'pedestrian', [stairTop, entrancePoint(sluice)]);
  b.path('reservoir-walk', 'pedestrian', [stairTop, { x: -0.36, z: -0.55 }, { x: -0.5, z: -0.38 }]);
  b.path('service-cart', 'service', [{ x: 0.12, z: 1.42 }, { x: 0.45, z: 1.02 }, { x: 0.6, z: 0.75 }]);
  b.path('heron-wade', 'wildlife', [{ x: -1.25, z: 0.42 }, { x: -1.45, z: 0.5 }]);
  b.spawn('technician-pump', 'npc', entrancePoint(pumpHouse).x, entrancePoint(pumpHouse).z, pumpHouse.rotation);
  b.spawn('keeper', 'npc', entrancePoint(cottage).x, entrancePoint(cottage).z, cottage.rotation);
  b.spawn('service-cart', 'vehicle', 0.12, 1.42, Math.PI);
  b.activity('check-pumps', 'technician', 'operating pumps', -1.62, 0.42, -Math.PI / 2);
  b.activity('sample-filters', 'technician', 'sampling', 0.6, 0.62, Math.PI / 2);
  b.activity('open-sluice', 'technician', 'opening sluice', -0.08, -0.82, 0);
  b.activity('rake-clarifier', 'technician', 'raking', 0.42, 0.82, -Math.PI / 2);
  b.activity('watch-falls', 'caretaker', 'watching the falls', -0.5, 1.02, Math.PI);
  b.gathering('pool-terrace', -0.42, 1.0, 0.16);
  b.perch(pumpHouse.x, pumpHouse.y + pumpHouse.height + 0.22, pumpHouse.z);
  b.perch(cottage.x, cottage.y + cottage.height + 0.24, cottage.z);
  b.insects('reed-bed', -1.32, 0.38, 0.18);

  // ---- Audio and cinematic ----
  b.sound('rim-fall', 'waterfall', { ...polar(rim + 0.1, AQUAFALL_SPILL_ANGLE), y: -0.3 }, 1.8);
  b.sound('twin-falls', 'waterfall', { x: -0.88, y: 0.25, z: 0.12 }, 1.2);
  b.sound('reservoir', 'reservoir', { x: RESERVOIR.x, y: RESERVOIR.level, z: RESERVOIR.z }, 0.9);
  b.sound('channel', 'stream', b.at(bend.x, bend.z, 0.05), 0.7);
  b.setCinematic({
    focal: { x: MID_POOL.x, y: 0.2, z: MID_POOL.z },
    reveal: [{ x: RESERVOIR.x, y: RESERVOIR.level, z: RESERVOIR.z }, { x: -0.88, y: 0.3, z: 0.1 }, { x: MID_POOL.x, y: 0.1, z: MID_POOL.z }, { ...basinCentre, y: basin.level }],
    landmarks: ['pump-house', 'sluice-house'],
    celebration: [{ x: RESERVOIR.x, y: RESERVOIR.level + 0.4, z: RESERVOIR.z }, { ...basinCentre, y: basin.level + 0.3 }],
    framing: { yawOffset: 0.45, pitch: 0.42, distance: 9 },
  });
  return b.build();
}
