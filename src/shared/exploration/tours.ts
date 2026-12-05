import type { IslandBlueprint, Vec3 } from '../island-design/blueprint-types.ts';
import { surfaceHeight } from '../island-design/island-terrain.ts';
import { ENTRANCE_ANGLE, WATCHTOWER_CENTER, towerPoint, watchtowerOf } from '../island-design/watchtower.ts';
import { ISLAND_RADIUS, cellToWorld } from '../world-layout.ts';
import type { IslandArchetype } from '../world-types.ts';

/**
 * Phase 7E.1: guided island tours, defined in island-local coordinates so they
 * stay correct wherever the island sits on the board and however it is
 * turned (the client converts every point through the island's live
 * transform). Each tour combines an aerial approach, street-level travel,
 * landmark close-ups, scenic views and an exit view.
 */

export type TourStopKind = 'aerial' | 'street' | 'landmark' | 'scenic' | 'exit';

/**
 * Eye or look point: x/z island-local, `h` = height above the ground there, `y` = absolute height (outside the island),
 * or `deck` = height above the watchtower's observation deck (Phase 7G.2).
 */
export type TourPoint = { readonly x: number; readonly z: number } & ({ readonly h: number } | { readonly y: number } | { readonly deck: number });

export type TourStopSpec = {
  readonly id: string;
  readonly kind: TourStopKind;
  readonly title: string;
  readonly description: string;
  readonly eye: TourPoint;
  readonly look: TourPoint;
  /** Seconds of travel from the previous stop (0 for the first). */
  readonly travel: number;
  /** Seconds the camera rests here. */
  readonly hold: number;
  /** Shown as a landmark (Previous / Next jump between landmarks). */
  readonly landmark: boolean;
  /** Vertical field of view at this stop. */
  readonly fov?: number;
  /** Travel to this stop is a straight line (not a curve through the neighbouring stops): through a doorway, up a lift shaft. */
  readonly linear?: boolean;
};

export type TourDefinition = { readonly archetype: IslandArchetype; readonly name: string; readonly stops: readonly TourStopSpec[] };

export type TourStop = Omit<TourStopSpec, 'eye' | 'look' | 'fov'> & { readonly eye: Vec3; readonly look: Vec3; readonly fov: number };

export type ResolvedTour = { readonly archetype: IslandArchetype; readonly name: string; readonly stops: readonly TourStop[] };

/** Lowest eye height above the ground at street level. */
export const TOUR_MIN_CLEARANCE = 0.12;
/** Lowest absolute eye height for points beyond the island edge (never below the island into the void). */
export const TOUR_OUTSIDE_MIN_Y = -0.2;
export const STREET_FOV = 58;
export const AERIAL_FOV = 46;

const S = (id: string, title: string, description: string, eye: TourPoint, look: TourPoint, travel: number, hold: number, landmark = true, kind: TourStopKind = 'landmark'): TourStopSpec => ({ id, kind, title, description, eye, look, travel, hold, landmark });

const TOWER = WATCHTOWER_CENTER;
/** A point on the line out through the tower's door, `radius` from the tower's centre. */
const DOOR_LINE = (radius: number): { x: number; z: number } => towerPoint(ENTRANCE_ANGLE, radius);

export const TOURS: Readonly<Record<IslandArchetype, TourDefinition>> = {
  residential: {
    archetype: 'residential',
    name: 'Haven village tour',
    stops: [
      S('approach', 'Haven', 'A hillside village of timber homes, gardens and a busy town square.', { x: 2.9, z: 2.5, y: 1.5 }, { x: 0.5, z: 0.5, h: 0.1 }, 0, 1, false, 'aerial'),
      S('entrance', 'Village Entrance', 'The east road leads into the village loop.', { x: 1.5, z: 0.12, h: 0.16 }, { x: 0.6, z: 0.35, h: 0.12 }, 2.8, 0.4, false, 'street'),
      S('main-street', 'Main Street', 'Tudor and gabled homes line the loop road; residents stroll the sidewalks and cars circle the square.', { x: 0.95, z: 0.8, h: 0.15 }, { x: 0.3, z: 1.12, h: 0.12 }, 2.2, 0.4, true, 'street'),
      S('square', 'Town Square', 'The heart of Haven, where neighbours meet around the fountain.', { x: -0.53, z: 0.75, h: 0.2 }, { x: 0.22, z: 0.28, h: 0.15 }, 2.2, 0.9),
      // The observation tower: seen from the hill, in through its door, up in the elevator, then the glazed room and the balcony.
      // Every stop from the approach to the balcony lies on the line through the tower's door, so the camera never swings into a wall.
      S('tower-path', 'Observation Tower', 'A white lighthouse-style tower crowns the hill. A gentle footpath leads to its door; there are no stairs to climb.', { ...DOOR_LINE(1.05), h: 0.22 }, { x: TOWER.x, z: TOWER.z, deck: -0.5 }, 2.4, 0.7),
      { ...S('tower-door', 'Tower Entrance', 'The doorway opens into a small lobby and the elevator.', { ...DOOR_LINE(0.5), h: 0.17 }, { x: TOWER.x, z: TOWER.z, h: 0.14 }, 1.6, 0.4, false, 'scenic'), linear: true },
      { ...S('tower-lift', 'Elevator', 'Step into the elevator: its doors close and it rises smoothly to the observation deck.', { x: TOWER.x, z: TOWER.z, h: 0.15 }, { ...DOOR_LINE(0.7), h: 0.15 }, 1.2, 0.6, false, 'scenic'), linear: true },
      { ...S('tower-rise', 'Ascent', 'The doors open on the observation room, high above every roof and treetop.', { x: TOWER.x, z: TOWER.z, deck: 0.15 }, { ...DOOR_LINE(0.7), deck: 0.15 }, 3.4, 0.2, false, 'scenic'), linear: true },
      { ...S('tower-room', 'Observation Room', 'Panoramic windows all the way round give a 360-degree view of the village and every island on the board.', { ...DOOR_LINE(0.27), deck: 0.15 }, { ...towerPoint(ENTRANCE_ANGLE + 1.1, 1.2), deck: 0.05 }, 1, 1), fov: 64, linear: true },
      { ...S('tower-balcony', 'Observation Balcony', 'Step out through the glass door onto the open balcony, with a rail all the way round.', { ...DOOR_LINE(0.52), deck: 0.14 }, { x: TOWER.x + Math.cos(ENTRANCE_ANGLE - 0.5) * 3, z: TOWER.z + Math.sin(ENTRANCE_ANGLE - 0.5) * 3, deck: -0.2 }, 2, 1.2), fov: 64, linear: true },
      S('exit', 'Haven', 'Back to the world.', { x: -2.4, z: 2.6, y: 2.4 }, { x: 0.2, z: 0.2, h: 0.2 }, 2.8, 0.5, false, 'exit'),
    ],
  },
  power: {
    archetype: 'power',
    name: 'Voltspire energy tour',
    stops: [
      S('approach', 'Voltspire', 'The renewable energy district: wind, sun and storage.', { x: 1.3, z: 3, y: 1.8 }, { x: 0, z: 0.2, h: 0.4 }, 0, 1.2, false, 'aerial'),
      S('road', 'Maintenance Road', 'The service road runs the length of the district.', { x: 0.39, z: 1.48, h: 0.16 }, { x: 0.35, z: 0.5, h: 0.15 }, 3, 0.5, false, 'street'),
      S('solar', 'Solar Arrays', 'Rows of panels tilt toward the sun on both sides of the road.', { x: 0.42, z: 0.9, h: 0.17 }, { x: 1.08, z: 0.32, h: 0.08 }, 2.2, 0.8),
      S('substation', 'Electrical Substation', 'Transformers step the power up before it crosses the bridges.', { x: 0.3, z: 0.2, h: 0.18 }, { x: -0.2, z: 0.58, h: 0.2 }, 2, 1),
      S('turbines', 'Wind Turbine Field', 'Seen from the ground, the turbines tower over the engineers.', { x: 0.0, z: -0.42, h: 0.2 }, { x: -0.42, z: -1.78, h: 1.55 }, 2.4, 1.4),
      S('control', 'Control Hall', 'Engineers watch the grid from the control hall.', { x: 0.3, z: -0.12, h: 0.2 }, { x: 0.84, z: -0.36, h: 0.25 }, 2, 1.1),
      S('battery', 'Battery Storage', 'Battery banks hold the surplus for calm nights.', { x: 0.45, z: 0.62, h: 0.2 }, { x: 0.92, z: 1.16, h: 0.12 }, 2.2, 0.8),
      S('reveal', 'The Energy District', 'Every turbine, panel and battery at work.', { x: -0.6, z: 3.0, y: 2.4 }, { x: 0, z: -0.3, h: 0.5 }, 3, 0.8, false, 'exit'),
    ],
  },
  water: {
    archetype: 'water',
    name: 'Aquafall water tour',
    stops: [
      S('approach', 'Aquafall', 'A closed water cycle: reservoir, channels, a waterfall and pumps.', { x: 1.6, z: 2.8, y: 1.6 }, { x: -0.5, z: 0.3, h: 0.2 }, 0, 1.2, false, 'aerial'),
      S('pump-house', 'Pumping Station', 'Pumps lift water back up to the reservoir.', { x: -0.55, z: 1.25, h: 0.2 }, { x: -1.4, z: 0.9, h: 0.2 }, 3.2, 1),
      S('bridge', 'Footbridge & Channels', 'A timber footbridge crosses the channel to the pump house.', { x: -0.2, z: 1.22, h: 0.22 }, { x: -0.95, z: 0.85, h: 0.05 }, 1.6, 0.6),
      S('treatment', 'Water Treatment Facility', 'Filter beds and a clarifier clean the water.', { x: 0.55, z: 0.2, h: 0.2 }, { x: 1.0, z: 0.42, h: 0.05 }, 2.4, 1),
      S('reservoir', 'Reservoir', 'The upper reservoir feeds every channel and the falls.', { x: -0.2, z: -0.5, h: 0.25 }, { x: -0.92, z: -0.86, h: 0.05 }, 2.6, 1.1),
      S('channels', 'Flowing Channels', 'Channels carry the water down to the cliff-edge pool.', { x: -0.35, z: -0.12, h: 0.32 }, { x: -0.86, z: 0.55, h: 0.0 }, 2, 0.8),
      S('waterfall', 'Cascading Waterfall', 'The pool spills over the cliff into the basin below.', { x: 0.3, z: 3.3, y: 0.35 }, { x: -1.45, z: 2.0, y: -0.3 }, 3, 1.6, true, 'scenic'),
      S('basin', 'Collection Basin', 'The lower basin, built into the cliff, catches the falls.', { x: -0.9, z: 3.4, y: 0 }, { x: -1.53, z: 2.1, y: -0.7 }, 1.8, 1),
      S('recirculation', 'Recirculation', 'Pumps return the water to the reservoir in closed pipes: nothing is lost.', { x: -2.9, z: 2.6, y: 1.5 }, { x: -1.3, z: 1.2, h: 0.0 }, 2.2, 1, true, 'scenic'),
      S('exit', 'Aquafall', 'Back to the world.', { x: -3, z: -1.5, y: 2.2 }, { x: -0.3, z: 0, h: 0.2 }, 2.6, 0.6, false, 'exit'),
    ],
  },
  farm: {
    archetype: 'farm',
    name: 'Harvest farm tour',
    stops: [
      S('approach', 'Harvest', 'Fields, orchards and a red barn feed the whole world.', { x: 2.6, z: 2.4, y: 1.7 }, { x: 0, z: 0, h: 0.2 }, 0, 1.2, false, 'aerial'),
      S('lane', 'Farm Lane', 'The east lane leads in between the fields.', { x: 1.48, z: 0.12, h: 0.16 }, { x: 0.3, z: 0.13, h: 0.15 }, 3, 0.6, false, 'street'),
      S('fields', 'Wheat Field', 'Crops sway with the wind; rain darkens the soil.', { x: 0.75, z: 0.13, h: 0.13 }, { x: 0.95, z: -0.46, h: 0.12 }, 1.8, 1),
      S('crossroads', 'Crossroads', 'Farmers and tractors work the lanes.', { x: 0.05, z: 0.13, h: 0.16 }, { x: 0.0, z: 1.2, h: 0.12 }, 2, 0.8),
      S('barn', 'Red Barn', 'Hay, tools and the tractors live in the big red barn.', { x: -0.08, z: -0.72, h: 0.18 }, { x: -1.04, z: -0.96, h: 0.25 }, 2.2, 1.2),
      S('greenhouse', 'Greenhouse', 'Seedlings grow under glass before they move to the fields.', { x: -0.35, z: 1.52, h: 0.18 }, { x: -1.1, z: 1.06, h: 0.2 }, 2.6, 1),
      S('irrigation', 'Irrigation Pond', 'The pond waters every field through the irrigation channels.', { x: 0.08, z: 0.1, h: 0.2 }, { x: 0.24, z: 0.36, h: 0.0 }, 2, 0.8),
      S('orchard', 'Orchard', 'Fruit trees beside the farmhouse.', { x: 0.0, z: -0.95, h: 0.18 }, { x: 0.38, z: -1.2, h: 0.25 }, 2.2, 0.8),
      S('reveal', 'The Farm District', 'Every field and orchard at work.', { x: -2.6, z: -2.2, y: 2 }, { x: 0, z: 0, h: 0.3 }, 3, 0.8, false, 'exit'),
    ],
  },
  factory: {
    archetype: 'factory',
    name: 'Forge industrial tour',
    stops: [
      S('approach', 'Forge', 'Halls, towers and chimneys that make the world’s materials.', { x: 2.4, z: 2.8, y: 2 }, { x: 0, z: -0.3, h: 0.4 }, 0, 1.2, false, 'aerial'),
      S('gate', 'Industrial Gate', 'The main road enters from the east.', { x: 1.48, z: -0.05, h: 0.17 }, { x: 0.3, z: -0.07, h: 0.2 }, 3, 0.6, false, 'street'),
      S('main-road', 'Main Road', 'Workers and utility trucks share the main road.', { x: 0.75, z: -0.06, h: 0.17 }, { x: -0.4, z: -0.08, h: 0.15 }, 1.8, 0.6, true, 'street'),
      S('warehouses', 'Warehouses', 'Long warehouses store materials along the side lane.', { x: -0.42, z: 0.3, h: 0.18 }, { x: -1.0, z: 0.66, h: 0.2 }, 2.2, 1),
      S('towers', 'Process Towers', 'Tall process towers turn raw materials into supplies.', { x: 0.5, z: -0.24, h: 0.2 }, { x: 0.74, z: -1.32, h: 0.8 }, 2.4, 1.2),
      S('pipelines', 'Overhead Pipelines', 'Pipes link the towers high above the yard.', { x: 1.05, z: -0.42, h: 0.2 }, { x: 1.1, z: -1.1, h: 0.9 }, 1.6, 1),
      S('chimneys', 'Chimneys & Steam', 'Smoke and steam rise only while the Forge is working.', { x: -0.1, z: -0.2, h: 0.25 }, { x: 0.3, z: -1.36, h: 1.7 }, 2, 1.4),
      S('dock', 'Loading Dock', 'Trucks load finished materials for the other islands.', { x: 0.75, z: 0.22, h: 0.2 }, { x: 1.24, z: 0.34, h: 0.15 }, 2, 1),
      S('reveal', 'The Industrial District', 'The whole Forge from above.', { x: -2.5, z: 2.2, y: 2.2 }, { x: 0, z: -0.4, h: 0.5 }, 3, 0.8, false, 'exit'),
    ],
  },
  forest: {
    archetype: 'forest',
    name: 'Verdantia forest tour',
    stops: [
      S('approach', 'Verdantia', 'An old forest of trails, cabins, a pond and wildlife.', { x: 2.6, z: 2.2, y: 1.8 }, { x: 0, z: 0, h: 0.2 }, 0, 1.2, false, 'aerial'),
      S('gate', 'Forest Trailhead', 'The trails begin at the western edge of the forest.', { x: -1.48, z: 0.1, h: 0.17 }, { x: -0.9, z: 0.6, h: 0.15 }, 3.2, 0.6, false, 'street'),
      S('trail', 'Meadow Trail', 'The trail winds between the trees.', { x: -0.9, z: 0.6, h: 0.16 }, { x: -0.4, z: 0.95, h: 0.15 }, 2.2, 0.5, true, 'street'),
      S('cabins', 'Log Cabins', 'Rangers live in the log cabins by the northern trail.', { x: -1.0, z: -0.3, h: 0.17 }, { x: -1.15, z: -0.8, h: 0.15 }, 2.4, 1),
      S('meadow', 'Wildflower Meadow', 'Butterflies and pollen drift over the meadow; deer graze nearby.', { x: -0.4, z: 0.95, h: 0.18 }, { x: 0.2, z: 1.0, h: 0.1 }, 2.4, 0.8),
      S('pond', 'Forest Pond', 'A still pond in the clearing.', { x: 0.2, z: 1.0, h: 0.18 }, { x: -0.12, z: 0.32, h: 0.02 }, 1.6, 1.2),
      S('stream', 'Stepping Stream', 'The stream steps down from the spring to the pond.', { x: 0.7, z: 0.62, h: 0.18 }, { x: 0.36, z: -0.16, h: 0.03 }, 1.8, 0.8),
      S('viewpoint', 'Forest Viewpoint', 'The canopy from above the spring.', { x: 2.4, z: -1.8, y: 1.4 }, { x: -0.2, z: 0.2, h: 0.2 }, 3, 1, true, 'scenic'),
    ],
  },
};

function resolvePoint(blueprint: IslandBlueprint, p: TourPoint): Vec3 {
  if ('h' in p) return { x: p.x, y: surfaceHeight(blueprint.terrain, p.x, p.z) + p.h, z: p.z };
  if ('deck' in p) return { x: p.x, y: (watchtowerOf(blueprint)?.deckY ?? surfaceHeight(blueprint.terrain, p.x, p.z)) + p.deck, z: p.z };
  return { x: p.x, y: p.y, z: p.z };
}

/** Turns a tour definition into island-local eye/look points for the island's blueprint. */
export function resolveTour(blueprint: IslandBlueprint, definition: TourDefinition = TOURS[blueprint.archetype]): ResolvedTour {
  return {
    archetype: definition.archetype,
    name: definition.name,
    stops: definition.stops.map((stop) => {
      const street = stop.kind === 'street' || stop.kind === 'landmark';
      return { ...stop, eye: resolvePoint(blueprint, stop.eye), look: resolvePoint(blueprint, stop.look), fov: stop.fov ?? (street && 'h' in stop.eye ? STREET_FOV : AERIAL_FOV) };
    }),
  };
}

/** Moving time of a tour (seconds), excluding rests at stops. */
export function tourTravelSeconds(tour: Pick<ResolvedTour, 'stops'> | Pick<TourDefinition, 'stops'>): number {
  return tour.stops.reduce((sum, stop) => sum + stop.travel, 0);
}

export function tourTotalSeconds(tour: Pick<ResolvedTour, 'stops'> | Pick<TourDefinition, 'stops'>): number {
  return tour.stops.reduce((sum, stop) => sum + stop.travel + stop.hold, 0);
}

/** True when a point is beyond the island's edge (aerial or scenic viewpoints). */
export function isOutsideIsland(p: { readonly x: number; readonly z: number }): boolean {
  return Math.hypot(p.x, p.z) > ISLAND_RADIUS;
}

/**
 * Island-local point → board space for an island at `cell` with `rotation`
 * quarter turns: the same transform as the island's scene root
 * (rotation.y = −rotation·π/2, then the cell offset). Bobbing is excluded.
 */
export function islandToBoard(point: Vec3, cell: { readonly row: number; readonly col: number }, rotation: number, gridSize = 3): Vec3 {
  const centre = cellToWorld(cell, gridSize);
  const theta = -rotation * (Math.PI / 2);
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  return { x: centre.x + point.x * c + point.z * s, y: point.y, z: centre.z - point.x * s + point.z * c };
}
