import type { QualityTier, ScheduleCategory } from './civil-types.ts';

/**
 * Phase 7D cosmetic weather response. `rain` is rainfall (0‒1) and `storm`
 * thunderstorm severity (0‒1). Absent means fair weather.
 */
export type CivilWeather = { readonly rain: number; readonly storm: number; /** Snowfall 0‒1 (optional). Heavy snow sends people indoors like rain does. */ readonly snow?: number };

/** The slice of the Phase 7B environment state (plus optional Phase 7D weather) the civilization needs. */
export type CivilClock = { readonly minutesOfDay: number; readonly daylight: number; readonly night: number; readonly weather?: CivilWeather | undefined };

/**
 * Share of a group that stays outdoors in this weather (1 = unaffected).
 * Rain sends residents and visitors toward their doors and thins leisure
 * activity; storms thin it further. Essential industrial and maintenance
 * crews keep working. Visual only: nothing here feeds the puzzle.
 */
export function weatherActivityFactor(category: ScheduleCategory, weather: CivilWeather | undefined): number {
  if (!weather) return 1;
  const snow = Math.min(1, Math.max(0, weather.snow ?? 0));
  const heavySnow = Math.min(1, Math.max(0, (snow - 0.35) / 0.6));
  // Light snow barely matters; heavy snow is treated like steady rain (shelter-seeking), never harsher.
  const rain = Math.max(Math.min(1, Math.max(0, weather.rain)), 0.1 * snow + 0.8 * heavySnow * heavySnow * (3 - 2 * heavySnow));
  const storm = Math.min(1, Math.max(0, weather.storm));
  let factor: number;
  switch (category) {
    case 'resident':
    case 'caretaker':
      factor = 1 - 0.6 * rain - 0.25 * storm;
      break;
    case 'farm':
      factor = 1 - 0.45 * rain - 0.4 * storm;
      break;
    case 'industry':
      factor = 1 - 0.15 * storm;
      break;
    case 'maintenance':
    case 'maintenance-vehicle':
      factor = 1;
      break;
    case 'traffic':
      factor = 1 - 0.15 * rain - 0.2 * storm;
      break;
    case 'farm-vehicle':
      factor = 1 - 0.5 * rain - 0.4 * storm;
      break;
    case 'industrial-vehicle':
      factor = 1 - 0.1 * storm;
      break;
    case 'bird':
      factor = 1 - 0.7 * rain - 0.25 * storm;
      break;
    case 'butterfly':
      factor = 1 - 0.95 * rain;
      break;
    case 'deer':
      factor = 1 - 0.3 * rain - 0.3 * storm;
      break;
  }
  return Math.min(1, Math.max(0, factor));
}

type Curve = readonly (readonly [number, number])[];

/** Cyclic piecewise-linear curve over the 24-hour day (hour, value). */
function sample(curve: Curve, hours: number): number {
  const h = ((hours % 24) + 24) % 24;
  let index = curve.length - 1;
  for (let k = 0; k < curve.length; k += 1) if ((curve[k]?.[0] ?? 0) <= h) index = k;
  const a = curve[index];
  const b = curve[(index + 1) % curve.length];
  if (!a || !b) return 0;
  const end = index + 1 < curve.length ? b[0] : 24 + b[0];
  const t = end === a[0] ? 0 : (h - a[0]) / (end - a[0]);
  return a[1] + (b[1] - a[1]) * (t * t * (3 - 2 * t));
}

const RESIDENT: Curve = [[0, 0.2], [5.5, 0.14], [6.5, 0.45], [8.5, 0.85], [10, 0.95], [16, 1], [19, 1], [21, 0.45], [23, 0.2]];
const FARM: Curve = [[0, 0], [5.5, 0], [6.5, 0.75], [8, 1], [16, 1], [17.5, 0.4], [19, 0.08], [20, 0]];
const INDUSTRY: Curve = [[0, 0.4], [5.5, 0.4], [7, 0.65], [9, 0.9], [12, 1], [16, 1], [18, 0.6], [20, 0.45], [22, 0.4]];
const MAINTENANCE: Curve = [[0, 0.4], [5.5, 0.4], [7, 0.85], [9, 1], [16, 0.9], [18, 0.55], [20, 0.45], [22, 0.4]];
const CARETAKER: Curve = [[0, 0.15], [5.5, 0.15], [7, 0.7], [10, 0.85], [16, 0.8], [18, 0.6], [20, 0.35], [22, 0.15]];
const TRAFFIC: Curve = [[0, 0.25], [5.5, 0.2], [7, 0.8], [9, 1], [16, 0.9], [18, 1], [20, 0.6], [22, 0.3]];
const FARM_VEHICLE: Curve = [[0, 0], [5.5, 0], [6.5, 0.8], [8, 1], [16, 1], [17.5, 0.35], [19, 0], [24, 0]];
const INDUSTRIAL_VEHICLE: Curve = [[0, 0.25], [5.5, 0.25], [7, 0.7], [9, 1], [16, 1], [18, 0.6], [20, 0.35], [22, 0.25]];
const MAINT_VEHICLE: Curve = [[0, 0.25], [5.5, 0.25], [7, 0.8], [9, 1], [16, 0.9], [18, 0.5], [20, 0.35], [22, 0.25]];
const BIRD: Curve = [[0, 0], [5, 0.1], [6.5, 1], [9, 0.9], [11, 0.65], [17, 0.65], [19, 0.25], [20.5, 0]];
const DEER: Curve = [[0, 0.4], [4.5, 0.55], [6.5, 0.9], [9.5, 0.55], [15, 0.5], [17, 0.9], [19.5, 1], [22, 0.6]];
const BUTTERFLY: Curve = [[0, 0], [7.5, 0], [9, 0.7], [12, 1], [16, 1], [17.5, 0.35], [19, 0]];

const CURVES: Readonly<Record<ScheduleCategory, Curve>> = {
  resident: RESIDENT,
  farm: FARM,
  industry: INDUSTRY,
  maintenance: MAINTENANCE,
  caretaker: CARETAKER,
  traffic: TRAFFIC,
  'farm-vehicle': FARM_VEHICLE,
  'industrial-vehicle': INDUSTRIAL_VEHICLE,
  'maintenance-vehicle': MAINT_VEHICLE,
  bird: BIRD,
  deer: DEER,
  butterfly: BUTTERFLY,
};

/** 0‒1 share of an entity group that is out and about at this hour (before restoration). */
export function scheduleLevel(category: ScheduleCategory, clock: CivilClock): number {
  return sample(CURVES[category], clock.minutesOfDay / 60);
}

const HUMAN_STATE: readonly [number, number, number, number] = [0, 0.25, 0.7, 1];
const MAINTENANCE_STATE: readonly [number, number, number, number] = [0, 0.4, 0.85, 1];
/** Nature carries on while an island is dormant, but thinly – it must not read as "restored". */
const WILDLIFE_STATE: readonly [number, number, number, number] = [0.35, 0.55, 0.85, 1];

function interpolate(table: readonly [number, number, number, number], level: number): number {
  const l = Math.min(3, Math.max(0, level));
  const i = Math.min(2, Math.floor(l));
  const a = table[i] ?? 0;
  const b = table[i + 1] ?? a;
  return a + (b - a) * (l - i);
}

/** Share of the population that exists at a restoration level (0 dormant … 3 flourishing). Visual only. */
export function restorationFactor(category: ScheduleCategory, level: number): number {
  switch (category) {
    case 'bird':
    case 'deer':
    case 'butterfly':
      return interpolate(WILDLIFE_STATE, level);
    case 'maintenance':
    case 'maintenance-vehicle':
      return interpolate(MAINTENANCE_STATE, level);
    default:
      return interpolate(HUMAN_STATE, level);
  }
}

/** Fraction of an island's roster (by rank) that is present right now. */
export function activityLevel(category: ScheduleCategory, clock: CivilClock, level: number): number {
  return scheduleLevel(category, clock) * restorationFactor(category, level) * weatherActivityFactor(category, clock.weather);
}

/**
 * Population budgets across the whole board (initial engineering budgets; the
 * roster supplies at most this many in each tier).
 */
export const CIVIL_BUDGETS: Readonly<Record<QualityTier, { readonly humans: number; readonly vehicles: number; readonly wildlife: number }>> = {
  low: { humans: 12, vehicles: 4, wildlife: 6 },
  medium: { humans: 24, vehicles: 8, wildlife: 12 },
  high: { humans: 40, vehicles: 12, wildlife: 24 },
};

/** Simulation step length per tier in seconds (0 = every frame). */
export const CIVIL_STEP_SECONDS: Readonly<Record<QualityTier, number>> = { low: 1 / 20, medium: 1 / 30, high: 0 };
