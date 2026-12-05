import { createWeatherParams, type WeatherCondition, type WeatherParams } from './weather-types.ts';

/**
 * The look of each condition as a point in parameter space. Wind direction is
 * not part of a preset (it comes from the slowly turning wind field) and
 * wetness here is the equilibrium the surfaces move toward.
 */
type Preset = Omit<WeatherParams, 'windDirection'>;

const PRESET_TABLE: Readonly<Record<WeatherCondition, Preset>> = {
  clear: { cloudCoverage: 0.12, cloudDarkness: 0, rainIntensity: 0, windSpeed: 0.22, fogDensity: 0, visibility: 1, wetness: 0, ambient: 1, sunAttenuation: 0, waterDisturbance: 0.12, particleIntensity: 0.45, rainbow: 0, snowIntensity: 0, snowCover: 0 },
  cloudy: { cloudCoverage: 0.64, cloudDarkness: 0.22, rainIntensity: 0, windSpeed: 0.4, fogDensity: 0.06, visibility: 0.9, wetness: 0, ambient: 1.06, sunAttenuation: 0.46, waterDisturbance: 0.28, particleIntensity: 0.55, rainbow: 0, snowIntensity: 0, snowCover: 0 },
  rain: { cloudCoverage: 0.86, cloudDarkness: 0.5, rainIntensity: 0.68, windSpeed: 0.52, fogDensity: 0.16, visibility: 0.72, wetness: 0.85, ambient: 1.05, sunAttenuation: 0.66, waterDisturbance: 0.6, particleIntensity: 0.85, rainbow: 0, snowIntensity: 0, snowCover: 0 },
  fog: { cloudCoverage: 0.48, cloudDarkness: 0.1, rainIntensity: 0, windSpeed: 0.08, fogDensity: 0.88, visibility: 0.35, wetness: 0.22, ambient: 1.08, sunAttenuation: 0.38, waterDisturbance: 0.05, particleIntensity: 0.6, rainbow: 0, snowIntensity: 0, snowCover: 0 },
  storm: { cloudCoverage: 0.97, cloudDarkness: 0.86, rainIntensity: 1, windSpeed: 0.9, fogDensity: 0.24, visibility: 0.55, wetness: 1, ambient: 0.97, sunAttenuation: 0.8, waterDisturbance: 1, particleIntensity: 1, rainbow: 0, snowIntensity: 0, snowCover: 0 },
  snow: { cloudCoverage: 0.9, cloudDarkness: 0.3, rainIntensity: 0, windSpeed: 0.34, fogDensity: 0.3, visibility: 0.62, wetness: 0, ambient: 1.08, sunAttenuation: 0.58, waterDisturbance: 0.26, particleIntensity: 0.8, rainbow: 0, snowIntensity: 0.75, snowCover: 1 },
  postrain: { cloudCoverage: 0.36, cloudDarkness: 0.14, rainIntensity: 0, windSpeed: 0.28, fogDensity: 0.2, visibility: 0.86, wetness: 0.55, ambient: 1.03, sunAttenuation: 0.14, waterDisturbance: 0.22, particleIntensity: 0.6, rainbow: 1, snowIntensity: 0, snowCover: 0 },
};

/** Writes a condition's preset into `out` (wind direction untouched). */
export function presetFor(condition: WeatherCondition, out: WeatherParams = createWeatherParams()): WeatherParams {
  const preset = PRESET_TABLE[condition];
  out.cloudCoverage = preset.cloudCoverage;
  out.cloudDarkness = preset.cloudDarkness;
  out.rainIntensity = preset.rainIntensity;
  out.windSpeed = preset.windSpeed;
  out.fogDensity = preset.fogDensity;
  out.visibility = preset.visibility;
  out.wetness = preset.wetness;
  out.ambient = preset.ambient;
  out.sunAttenuation = preset.sunAttenuation;
  out.waterDisturbance = preset.waterDisturbance;
  out.particleIntensity = preset.particleIntensity;
  out.rainbow = preset.rainbow;
  out.snowIntensity = preset.snowIntensity;
  out.snowCover = preset.snowCover;
  return out;
}

export type WeatherQualityTier = 'low' | 'medium' | 'high';

/**
 * Strict per-tier effect budgets (engineering budgets; Phase 7H may scale them
 * adaptively). Particle capacities are fixed at start-up; tiers only change how
 * many are drawn, so a tier change never allocates.
 */
export type WeatherBudget = {
  /** Rain streaks drawn at full rainfall (one instanced draw call). */
  readonly rainDrops: number;
  /** Snowflakes drawn at full snowfall (one instanced draw call). */
  readonly snowFlakes: number;
  /** Ground splash rings per island at full rainfall. */
  readonly splashesPerIsland: number;
  /** Rain puddles per island. */
  readonly puddlesPerIsland: number;
  /** Floating particles per island emitter set (smoke, steam, mist, dust, leaves, spray, sparks). */
  readonly particlesPerIsland: number;
  /** Decorative fireflies and pollen allowed. */
  readonly decorative: boolean;
  /** Mist banks drifting in the void below the board. */
  readonly mistBanks: number;
  /** Procedural cloud texture in the sky shader. */
  readonly skyClouds: boolean;
  /** Extra wave detail on water (rain rings, wind chop octave). */
  readonly waterDetail: number;
  /** Island effects further than this from the camera draw only their essential particles. */
  readonly detailDistance: number;
  /** Wind flags on landmarks. */
  readonly flags: boolean;
};

export const WEATHER_BUDGETS: Readonly<Record<WeatherQualityTier, WeatherBudget>> = {
  low: { rainDrops: 650, snowFlakes: 700, splashesPerIsland: 0, puddlesPerIsland: 4, particlesPerIsland: 36, decorative: false, mistBanks: 5, skyClouds: false, waterDetail: 0, detailDistance: 0, flags: false },
  medium: { rainDrops: 1500, snowFlakes: 1600, splashesPerIsland: 22, puddlesPerIsland: 9, particlesPerIsland: 84, decorative: false, mistBanks: 9, skyClouds: true, waterDetail: 0.6, detailDistance: 26, flags: true },
  high: { rainDrops: 2800, snowFlakes: 2800, splashesPerIsland: 40, puddlesPerIsland: 14, particlesPerIsland: 150, decorative: true, mistBanks: 13, skyClouds: true, waterDetail: 1, detailDistance: 40, flags: true },
};

/** Largest budget of any tier: the capacity every buffer is built with. */
export const WEATHER_CAPACITY: WeatherBudget = WEATHER_BUDGETS.high;
