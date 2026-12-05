import type { EmissiveGroup } from '../island-design/blueprint-types.ts';
import { clampKeyElevation, moonDirectionAt, moonElevation, moonSkyDirectionAt, sunDirectionAt, sunElevation, type Direction } from './celestial.ts';
import { createInterpolatedFrame, sampleKeyframes, type InterpolatedFrame } from './daylight-keyframes.ts';
import { MINUTES_PER_DAY, hourOf, minuteOf, normalizeMinutes, periodAt, periodProgress, type EnvironmentTimeMode, type TimePeriod } from './time-of-day.ts';

/**
 * The single, typed description of the visual environment at one moment.
 * Phase 7C (NPC routines, vehicles, wildlife), 7D (weather), 7E (cinematic
 * restoration), 7F (ambient audio) and 7H (optimisation) all read this; only
 * the environment controller writes it. Treat it as read-only outside that.
 */

/** Which body currently drives the (single) shadow-casting directional light. */
export type KeyLightSource = 'sun' | 'moon';

export type EnvironmentActivity = {
  /** 0‒1 morning chorus / daytime birdsong strength (Phase 7C wildlife, 7F audio). */
  birdsong: number;
  /** 0‒1 how busy residents and workers are (Phase 7C NPC routines). */
  npcActivity: number;
  /** 0‒1 vehicle traffic (Phase 7C). */
  vehicleActivity: number;
  /** 0‒1 night creatures such as owls, bats and fireflies (Phase 7C). */
  nocturnalWildlife: number;
  /** Ambient audio bed to use (Phase 7F). */
  ambientBed: TimePeriod;
};

export type EnvironmentTransition = {
  /** True while the displayed time is gliding toward a distant target (mode change, clock jump, resume). */
  active: boolean;
  /** 0 → 1 across the current glide. */
  progress: number;
  /** Local minutes the environment is heading for. */
  targetMinutes: number;
};

export type EnvironmentState = {
  /** 'auto' follows the device clock; 'manual' holds a preset. */
  mode: 'auto' | 'manual';
  /** The player's selection as stored in settings. */
  preference: EnvironmentTimeMode;
  /** Displayed local time (minutes since midnight, fractional). */
  minutesOfDay: number;
  hour: number;
  minute: number;
  /** 0 at midnight → 1 the next midnight. */
  normalizedTimeOfDay: number;
  period: TimePeriod;
  /** Progress through the current period, 0 → 1. */
  periodProgress: number;
  /** 0 (dark) → 1 (full daylight). */
  daylight: number;
  /** 0 (day) → 1 (deep night). */
  night: number;
  /** Radians above the horizon (negative = below). */
  sunElevation: number;
  moonElevation: number;
  sunDirection: Direction;
  moonDirection: Direction;
  /** Where the moon disc is drawn in the sky (see `moonSkyDirectionAt`); the light uses `moonDirection`. */
  moonSkyDirection: Direction;
  transition: EnvironmentTransition;
  keyLight: KeyLightSource;
  /** The one shadow-casting directional light (sun by day, moon by night), height-clamped. */
  lighting: {
    sunColor: number;
    sunIntensity: number;
    sunDirection: Direction;
    skyColor: number;
    groundColor: number;
    hemisphereIntensity: number;
    fillColor: number;
    fillIntensity: number;
    emissiveBoost: number;
  };
  /** 0‒1 shadow darkness. */
  shadowStrength: number;
  sky: {
    zenith: number;
    horizon: number;
    warm: number;
    deep: number;
    abyss: number;
    sunColor: number;
    sunGlow: number;
    moonColor: number;
    moonGlow: number;
    stars: number;
  };
  fog: { color: number; near: number; far: number };
  exposure: number;
  clouds: { color: number; emissive: number; emissiveIntensity: number };
  /** Multipliers over the restoration glow of each emissive group (0 = off). */
  emissive: Record<EmissiveGroup, number>;
  /** Bridges, links and ports glow more at night so resource connections stay readable. */
  connectionGlow: number;
  water: { sky: number; tint: number; specular: number; glow: number };
  activity: EnvironmentActivity;
};

const DEG = Math.PI / 180;

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** Trapezoid 0 → 1 → 0 across four times (hours). */
function plateau(hours: number, riseStart: number, riseEnd: number, fallStart: number, fallEnd: number): number {
  return smoothstep(riseStart, riseEnd, hours) * (1 - smoothstep(fallStart, fallEnd, hours));
}

export function createEnvironmentState(): EnvironmentState {
  return {
    mode: 'auto',
    preference: 'auto',
    minutesOfDay: 0,
    hour: 0,
    minute: 0,
    normalizedTimeOfDay: 0,
    period: 'night',
    periodProgress: 0,
    daylight: 0,
    night: 1,
    sunElevation: 0,
    moonElevation: 0,
    sunDirection: { x: 0, y: 1, z: 0 },
    moonDirection: { x: 0, y: 1, z: 0 },
    moonSkyDirection: { x: 0, y: -1, z: 0 },
    transition: { active: false, progress: 1, targetMinutes: 0 },
    keyLight: 'moon',
    lighting: {
      sunColor: 0,
      sunIntensity: 0,
      sunDirection: { x: 0, y: 1, z: 0 },
      skyColor: 0,
      groundColor: 0,
      hemisphereIntensity: 0,
      fillColor: 0,
      fillIntensity: 0,
      emissiveBoost: 1,
    },
    shadowStrength: 1,
    sky: { zenith: 0, horizon: 0, warm: 0, deep: 0, abyss: 0, sunColor: 0, sunGlow: 0, moonColor: 0, moonGlow: 0, stars: 0 },
    fog: { color: 0, near: 75, far: 290 },
    exposure: 1,
    clouds: { color: 0, emissive: 0, emissiveIntensity: 0 },
    emissive: { windows: 0, streetlights: 0, signals: 0, screens: 0, industrial: 0 },
    connectionGlow: 1,
    water: { sky: 0, tint: 0, specular: 0, glow: 0 },
    activity: { birdsong: 0, npcActivity: 0, vehicleActivity: 0, nocturnalWildlife: 0, ambientBed: 'night' },
  };
}

const scratchFrame: InterpolatedFrame = createInterpolatedFrame();
const scratchKey: Direction = { x: 0, y: 1, z: 0 };

/** Key-light handover times: the moon owns shadows from 18:30 to 05:30, when both are faint. */
const MOON_KEY_START = 18 * 60 + 30;
const SUN_KEY_START = 5 * 60 + 30;

/**
 * Recomputes every environment value for a local time, in place. Pure apart
 * from mutating `state`; mode, preference and transition are the controller's.
 */
export function updateEnvironmentState(state: EnvironmentState, minutes: number): EnvironmentState {
  const time = normalizeMinutes(minutes);
  const f = sampleKeyframes(time, scratchFrame);
  const hours = time / 60;

  state.minutesOfDay = time;
  state.hour = hourOf(time);
  state.minute = minuteOf(time);
  state.normalizedTimeOfDay = time / MINUTES_PER_DAY;
  state.period = periodAt(time);
  state.periodProgress = periodProgress(time);

  const sunElev = sunElevation(time);
  const moonElev = moonElevation(time);
  state.sunElevation = sunElev;
  state.moonElevation = moonElev;
  sunDirectionAt(time, state.sunDirection);
  moonDirectionAt(time, state.moonDirection);
  moonSkyDirectionAt(time, state.moonSkyDirection);
  state.daylight = smoothstep(-4 * DEG, 20 * DEG, sunElev);
  state.night = 1 - smoothstep(-18 * DEG, -2 * DEG, sunElev);

  const useSun = time >= SUN_KEY_START && time < MOON_KEY_START;
  state.keyLight = useSun ? 'sun' : 'moon';
  const key = state.lighting;
  clampKeyElevation(useSun ? state.sunDirection : state.moonDirection, scratchKey);
  key.sunDirection.x = scratchKey.x;
  key.sunDirection.y = scratchKey.y;
  key.sunDirection.z = scratchKey.z;
  key.sunColor = useSun ? f.sun : f.moon;
  key.sunIntensity = useSun ? f.sunI : f.moonI;
  key.skyColor = f.hSky;
  key.groundColor = f.hGround;
  key.hemisphereIntensity = f.hI;
  key.fillColor = f.fill;
  key.fillIntensity = f.fillI;
  key.emissiveBoost = 1;
  state.shadowStrength = Math.min(1, 0.4 + key.sunIntensity * 0.32);

  const sky = state.sky;
  sky.zenith = f.zen;
  sky.horizon = f.hor;
  sky.warm = f.warm;
  sky.deep = f.deep;
  sky.abyss = f.abyss;
  sky.sunColor = f.sun;
  sky.sunGlow = smoothstep(-0.14, 0.1, Math.sin(sunElev));
  sky.moonColor = f.moon;
  sky.moonGlow = smoothstep(-0.1, 0.12, Math.sin(moonElev)) * (0.35 + 0.65 * state.night);
  sky.stars = Math.pow(state.night, 1.5);

  state.fog.color = f.fog;
  state.fog.near = f.fogN;
  state.fog.far = f.fogF;
  state.exposure = f.exp;
  state.clouds.color = f.cloud;
  state.clouds.emissive = f.cloudE;
  state.clouds.emissiveIntensity = f.cloudEI;

  state.emissive.windows = f.win;
  state.emissive.streetlights = f.lamp;
  state.emissive.signals = f.sig;
  state.emissive.screens = f.scr;
  state.emissive.industrial = f.ind;
  state.connectionGlow = f.glow;
  state.water.sky = f.wSky;
  state.water.tint = f.wTint;
  state.water.specular = f.wSpec;
  state.water.glow = f.wGlow;

  const a = state.activity;
  const day = plateau(hours, 5.5, 8, 17.5, 20);
  a.birdsong = Math.min(1, 0.3 * day + 0.7 * plateau(hours, 5, 6.2, 8.8, 11));
  a.npcActivity = 0.12 + 0.88 * plateau(hours, 6, 8.5, 17.5, 21.5);
  a.vehicleActivity = 0.08 + 0.92 * Math.max(plateau(hours, 6.5, 8, 9.5, 11), plateau(hours, 15.5, 17, 18.5, 20) * 0.9, day * 0.55);
  a.nocturnalWildlife = state.night;
  a.ambientBed = state.period;
  return state;
}

/**
 * Tier-dependent behaviour. Every tier renders the complete day/night cycle;
 * lower tiers only trade decoration (star density) and lift night ambient light
 * a little to make up for the missing shadows and antialiasing.
 */
export type EnvironmentQualityPolicy = {
  /** Fraction of the star field drawn (0‒1). */
  readonly starDensity: number;
  /** Extra hemisphere light at full night so readability never depends on shadows. */
  readonly nightLift: number;
};

export const ENVIRONMENT_QUALITY: Readonly<Record<'low' | 'medium' | 'high', EnvironmentQualityPolicy>> = {
  low: { starDensity: 0.55, nightLift: 0.14 },
  medium: { starDensity: 0.8, nightLift: 0.07 },
  high: { starDensity: 1, nightLift: 0 },
};

/** Final glow of an emissive group: the restoration glow scaled by the time-of-day boost. A dormant (0) glow stays 0. */
export function illumination(restorationGlow: number, boost: number): number {
  return Math.max(0, restorationGlow) * Math.max(0, boost);
}

/** Restoration glow (dormant, recovering, operational, flourishing) of the emissive groups that cast ground light. */
export const GROUND_GLOW_BY_LEVEL: Readonly<Record<'windows' | 'streetlights' | 'industrial', readonly [number, number, number, number]>> = {
  windows: [0, 0.45, 1.15, 1.35],
  streetlights: [0, 0.25, 1.5, 1.9],
  industrial: [0, 0.25, 1.5, 1.9],
};

/** Time-of-day boost at which a light's ground pool reaches full strength. */
const GROUND_GLOW_REFERENCE_BOOST = 1.5;

/**
 * Strength (0 – ~1.4) of the soft pool of light on the ground under a lamp or
 * window. Restoration decides how much of the lamp is alive; the hour decides
 * whether it is on. A dormant island (level 0) therefore never lights its ground.
 */
export function groundGlowIntensity(group: 'windows' | 'streetlights' | 'industrial', level: number, boost: number): number {
  const table = GROUND_GLOW_BY_LEVEL[group];
  const clamped = Math.min(3, Math.max(0, level));
  const index = Math.min(2, Math.floor(clamped));
  const t = clamped - index;
  const from = table[index] ?? 0;
  const to = table[index + 1] ?? from;
  const fraction = (from + (to - from) * t) / (table[3] ?? 1);
  // Floodlights keep their daytime indicator glow but only pool light on the ground once it is dim.
  const effective = group === 'industrial' ? Math.max(0, ((boost - 0.9) / 0.6) * GROUND_GLOW_REFERENCE_BOOST) : boost;
  const strength = fraction * Math.min(1.4, Math.max(0, effective) / GROUND_GLOW_REFERENCE_BOOST);
  return strength < 0.06 ? 0 : strength;
}
