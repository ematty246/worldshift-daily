import type { AudioAnchor, AudioKind, IslandBlueprint, Vec3 } from '../island-design/blueprint-types.ts';
import { surfaceHeight } from '../island-design/island-terrain.ts';
import type { IslandArchetype } from '../world-types.ts';

/**
 * Phase 7E.1: named places on each island, anchored to existing blueprint
 * metadata (a structure, a gathering area or a water body). Used by the
 * guided tours and by landmark discovery in free exploration. Purely
 * informational: discovery creates no score, achievement or server state.
 */

export type LandmarkAnchor = { readonly structure: string } | { readonly gathering: string } | { readonly water: string } | { readonly point: { readonly x: number; readonly z: number } };

export type LandmarkCopy = {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly anchor: LandmarkAnchor;
  /** How close (island units) the explorer must come for the label to appear. */
  readonly radius: number;
};

export type Landmark = LandmarkCopy & { readonly position: Vec3 };

export const LANDMARKS: Readonly<Record<IslandArchetype, readonly LandmarkCopy[]>> = {
  residential: [
    { id: 'town-square', title: 'Town Square', description: 'The heart of Haven: a paved square around the fountain where neighbours meet.', anchor: { gathering: 'town-square' }, radius: 0.75 },
    { id: 'fountain', title: 'Fountain', description: 'Water from Aquafall plays in the village fountain, ringed by benches.', anchor: { water: 'fountain' }, radius: 0.45 },
    { id: 'watchtower', title: 'Observation Tower', description: 'Walk in through the door and ride the elevator to the glazed observation room and balcony: turning a full circle shows every island on the board.', anchor: { structure: 'watchtower' }, radius: 0.9 },
    { id: 'lookout', title: 'Lookout Gazebo', description: 'A shaded gazebo on the hill, close to the observation tower.', anchor: { structure: 'lookout' }, radius: 0.45 },
    { id: 'tudor-house', title: 'Tudor House', description: 'Timber-framed homes with warm windows line the loop road.', anchor: { structure: 'house-ne' }, radius: 0.55 },
    { id: 'gardens', title: 'Cottage Gardens', description: 'Vegetable plots and flower beds behind the cottages.', anchor: { structure: 'garden-sw' }, radius: 0.45 },
  ],
  power: [
    { id: 'turbine-field', title: 'Wind Turbine Field', description: 'Five turbines turn faster as the wind rises; the electricity they make never changes with the weather.', anchor: { structure: 'turbine-n' }, radius: 0.8 },
    { id: 'solar', title: 'Solar Arrays', description: 'Rows of panels tilt toward the sun beside the maintenance road.', anchor: { structure: 'solar-west' }, radius: 0.75 },
    { id: 'substation', title: 'Electrical Substation', description: 'Transformers step the power up before it crosses the bridges.', anchor: { structure: 'substation' }, radius: 0.65 },
    { id: 'battery', title: 'Battery Storage', description: 'Battery banks hold the surplus for calm nights.', anchor: { structure: 'battery-yard' }, radius: 0.6 },
    { id: 'control-hall', title: 'Control Hall', description: 'Engineers watch the grid from the control hall.', anchor: { structure: 'control-hall' }, radius: 0.6 },
    { id: 'workshop', title: 'Maintenance Workshop', description: 'Where technicians service the turbines.', anchor: { structure: 'workshop' }, radius: 0.45 },
  ],
  water: [
    { id: 'pump-house', title: 'Pumping Station', description: 'Pumps lift water back up to the reservoir in closed pipes.', anchor: { structure: 'pump-house' }, radius: 0.55 },
    { id: 'reservoir', title: 'Reservoir', description: 'The upper reservoir feeds the channels and the falls.', anchor: { water: 'reservoir' }, radius: 0.75 },
    { id: 'treatment', title: 'Water Treatment Facility', description: 'Filter beds and a clarifier clean the water before it leaves the island.', anchor: { structure: 'filter-beds' }, radius: 0.65 },
    { id: 'clarifier', title: 'Clarifier', description: 'A settling tank where sediment sinks out of the water.', anchor: { structure: 'clarifier' }, radius: 0.5 },
    { id: 'mid-pool', title: 'Channel Pool', description: 'Channels gather here before spilling over the cliff.', anchor: { water: 'mid-pool' }, radius: 0.65 },
    { id: 'sluice', title: 'Sluice House', description: 'The sluice gate controls the flow from the reservoir.', anchor: { structure: 'sluice-house' }, radius: 0.45 },
  ],
  farm: [
    { id: 'barn', title: 'Red Barn', description: 'Hay, tools and the tractors live in the big red barn.', anchor: { structure: 'barn' }, radius: 0.7 },
    { id: 'greenhouse', title: 'Greenhouse', description: 'Seedlings grow under glass before they move to the fields.', anchor: { structure: 'greenhouse' }, radius: 0.6 },
    { id: 'wheat', title: 'Wheat Field', description: 'Wheat sways with the wind and darkens when the rain soaks the soil.', anchor: { structure: 'field-wheat' }, radius: 0.65 },
    { id: 'pond', title: 'Irrigation Pond', description: 'The pond waters every field through the irrigation channels.', anchor: { water: 'farm-pond' }, radius: 0.45 },
    { id: 'orchard', title: 'Orchard', description: 'Fruit trees beside the farmhouse.', anchor: { structure: 'orchard' }, radius: 0.55 },
    { id: 'farm-turbine', title: 'Farm Wind Pump', description: 'A small turbine pumps water to the high fields.', anchor: { structure: 'wind-turbine' }, radius: 0.5 },
  ],
  factory: [
    { id: 'main-hall', title: 'Factory Hall', description: 'The main hall turns raw materials into building supplies.', anchor: { structure: 'main-hall' }, radius: 0.8 },
    { id: 'towers', title: 'Process Towers', description: 'Tall process towers linked by overhead pipelines.', anchor: { structure: 'tower-a' }, radius: 0.7 },
    { id: 'chimneys', title: 'Chimneys', description: 'Smoke and steam rise only while the Forge is working.', anchor: { structure: 'stack-a' }, radius: 0.6 },
    { id: 'loading-dock', title: 'Industrial Loading Dock', description: 'Trucks load finished materials for the other islands.', anchor: { structure: 'loading-dock' }, radius: 0.55 },
    { id: 'warehouses', title: 'Warehouses', description: 'Long warehouses store materials along the side lane.', anchor: { structure: 'warehouse-a' }, radius: 0.65 },
    { id: 'cooling-pond', title: 'Cooling Pond', description: 'Process water cools here before it is reused.', anchor: { water: 'cooling-pond' }, radius: 0.5 },
  ],
  forest: [
    { id: 'pond', title: 'Forest Pond', description: 'A still pond in the clearing; deer come to drink at dusk.', anchor: { water: 'pond' }, radius: 0.75 },
    { id: 'cabins', title: 'Log Cabins', description: 'Rangers live in the log cabins by the northern trail.', anchor: { structure: 'cabin-west' }, radius: 0.55 },
    { id: 'campfire', title: 'Campfire Clearing', description: 'A clearing where the trails meet.', anchor: { gathering: 'campfire' }, radius: 0.4 },
    { id: 'stream', title: 'Stepping Stream', description: 'The stream steps down from the spring to the pond.', anchor: { water: 'step-pool' }, radius: 0.45 },
    { id: 'spring', title: 'Hillside Spring', description: 'The spring that feeds the stream bubbles up on the hillside.', anchor: { water: 'spring' }, radius: 0.45 },
    { id: 'meadow', title: 'Wildflower Meadow', description: 'Butterflies and pollen drift over the meadow trail.', anchor: { point: { x: 0.2, z: 1.0 } }, radius: 0.5 },
  ],
};

/** Resolves landmark anchors to island-local positions. Unknown anchors are skipped (never invented). */
export function islandLandmarks(blueprint: IslandBlueprint): Landmark[] {
  const out: Landmark[] = [];
  for (const copy of LANDMARKS[blueprint.archetype]) {
    const a = copy.anchor;
    let x: number | null = null;
    let z: number | null = null;
    if ('structure' in a) {
      const s = blueprint.structures.find((candidate) => candidate.id === a.structure);
      if (s) [x, z] = [s.x, s.z];
    } else if ('gathering' in a) {
      const g = blueprint.navigation.gatherings.find((candidate) => candidate.id === a.gathering);
      if (g) [x, z] = [g.center.x, g.center.z];
    } else if ('water' in a) {
      const w = blueprint.water.bodies.find((candidate) => candidate.id === a.water);
      if (w) [x, z] = [w.x, w.z];
    } else {
      [x, z] = [a.point.x, a.point.z];
    }
    if (x === null || z === null) continue;
    out.push({ ...copy, position: { x, y: surfaceHeight(blueprint.terrain, x, z), z } });
  }
  return out;
}

/** The closest landmark within its discovery radius, or null. */
export function nearestLandmark(landmarks: readonly Landmark[], x: number, z: number): Landmark | null {
  let best: Landmark | null = null;
  let bestScore = Infinity;
  for (const l of landmarks) {
    const d = Math.hypot(x - l.position.x, z - l.position.z);
    if (d > l.radius) continue;
    const score = d / l.radius;
    if (score < bestScore) {
      bestScore = score;
      best = l;
    }
  }
  return best;
}

/** Phase 7F seam: how close a point is to each kind of sound source on the island (0 far → 1 at it). */
export type ProximityLevels = {
  waterfall: number;
  industrial: number;
  forest: number;
  water: number;
  residential: number;
  turbine: number;
  farm: number;
};

const AUDIO_CHANNEL: Readonly<Record<AudioKind, keyof ProximityLevels>> = {
  waterfall: 'waterfall',
  reservoir: 'water',
  stream: 'water',
  turbine: 'turbine',
  factory: 'industrial',
  farm: 'farm',
  forest: 'forest',
  residential: 'residential',
};

export function proximityLevels(anchors: readonly AudioAnchor[], x: number, y: number, z: number): ProximityLevels {
  const out: ProximityLevels = { waterfall: 0, industrial: 0, forest: 0, water: 0, residential: 0, turbine: 0, farm: 0 };
  for (const a of anchors) {
    const d = Math.hypot(x - a.position.x, y - a.position.y, z - a.position.z);
    const level = Math.max(0, 1 - d / Math.max(0.01, a.radius));
    const channel = AUDIO_CHANNEL[a.kind];
    out[channel] = Math.max(out[channel], level);
  }
  return out;
}
