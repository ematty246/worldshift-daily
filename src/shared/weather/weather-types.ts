/**
 * Phase 7D weather: the typed vocabulary shared by the schedule, the
 * controller, the environment composition and every renderer. Weather is
 * purely cosmetic: nothing in gameplay, scoring, puzzles, deadlines or
 * restoration reads it.
 */

export const WEATHER_CONDITIONS = ['clear', 'cloudy', 'rain', 'fog', 'storm', 'postrain', 'snow'] as const;
export type WeatherCondition = (typeof WEATHER_CONDITIONS)[number];

/**
 * The player's Weather setting: always one fixed condition. There is no automatic schedule: the weather stays Clear
 * until the player picks another condition, and then stays that way.
 */
export const WEATHER_MODES = WEATHER_CONDITIONS;
export type WeatherMode = WeatherCondition;

export const DEFAULT_WEATHER_MODE: WeatherMode = 'clear';

export function isWeatherCondition(value: unknown): value is WeatherCondition {
  return typeof value === 'string' && (WEATHER_CONDITIONS as readonly string[]).includes(value);
}

export function isWeatherMode(value: unknown): value is WeatherMode {
  return typeof value === 'string' && (WEATHER_MODES as readonly string[]).includes(value);
}

/** Unknown values and the retired 'auto' (Automatic, simulated) both become Clear: that is the migration for old saved settings. */
export function parseWeatherMode(value: string | null | undefined): WeatherMode {
  return isWeatherMode(value) ? value : DEFAULT_WEATHER_MODE;
}

export const WEATHER_LABELS: Readonly<Record<WeatherCondition, string>> = {
  clear: 'Clear',
  cloudy: 'Cloudy',
  rain: 'Rain',
  fog: 'Fog',
  storm: 'Thunderstorm',
  postrain: 'After the rain',
  snow: 'Snowfall',
};

/**
 * Continuous weather parameters. Every condition is a point in this space and
 * every transition is an interpolation through it, so nothing ever switches
 * abruptly. All values are 0‒1 unless stated otherwise.
 */
export type WeatherParams = {
  /** Share of the sky covered by cloud. */
  cloudCoverage: number;
  /** How dark and heavy the clouds are (storm towers). */
  cloudDarkness: number;
  /** Rainfall strength. */
  rainIntensity: number;
  /** Direction the wind blows TOWARD, radians in the world XZ plane (0 = +X, π/2 = +Z). */
  windDirection: number;
  /** Wind strength (0 calm, 1 gale). */
  windSpeed: number;
  /** Fog and mist density (does not reach the board; see compose). */
  fogDensity: number;
  /** Atmospheric visibility (1 crisp, 0 murky). */
  visibility: number;
  /** Surface wetness (roads, roofs, soil). */
  wetness: number;
  /** Ambient (sky) light multiplier, around 1. */
  ambient: number;
  /** How much direct sun or moon light is blocked by cloud. */
  sunAttenuation: number;
  /** Water surface agitation (waves, chop). */
  waterDisturbance: number;
  /** Overall environmental particle strength (rain, smoke drift, spray, leaves). */
  particleIntensity: number;
  /** Post-rain rainbow strength (also needs a low sun; see compose). */
  rainbow: number;
  /** Snowfall strength (falling flakes). */
  snowIntensity: number;
  /** Snow lying on surfaces: builds slowly while it snows and melts slowly after (like wetness, much slower). */
  snowCover: number;
};

export type WeatherParamKey = keyof WeatherParams;

export const WEATHER_PARAM_KEYS: readonly WeatherParamKey[] = [
  'cloudCoverage',
  'cloudDarkness',
  'rainIntensity',
  'windDirection',
  'windSpeed',
  'fogDensity',
  'visibility',
  'wetness',
  'ambient',
  'sunAttenuation',
  'waterDisturbance',
  'particleIntensity',
  'rainbow',
  'snowIntensity',
  'snowCover',
];

/** Valid range of each parameter (tests check every state stays inside). */
export const WEATHER_PARAM_RANGES: Readonly<Record<WeatherParamKey, readonly [number, number]>> = {
  cloudCoverage: [0, 1],
  cloudDarkness: [0, 1],
  rainIntensity: [0, 1],
  windDirection: [-Math.PI, Math.PI],
  windSpeed: [0, 1],
  fogDensity: [0, 1],
  visibility: [0, 1],
  wetness: [0, 1],
  ambient: [0.8, 1.2],
  sunAttenuation: [0, 1],
  waterDisturbance: [0, 1],
  particleIntensity: [0, 1],
  rainbow: [0, 1],
  snowIntensity: [0, 1],
  snowCover: [0, 1],
};

export function createWeatherParams(): WeatherParams {
  return {
    cloudCoverage: 0,
    cloudDarkness: 0,
    rainIntensity: 0,
    windDirection: 0,
    windSpeed: 0,
    fogDensity: 0,
    visibility: 1,
    wetness: 0,
    ambient: 1,
    sunAttenuation: 0,
    waterDisturbance: 0,
    particleIntensity: 0,
    rainbow: 0,
    snowIntensity: 0,
    snowCover: 0,
  };
}

export function copyWeatherParams(from: WeatherParams, to: WeatherParams): WeatherParams {
  for (const key of WEATHER_PARAM_KEYS) to[key] = from[key];
  return to;
}

/** Shortest signed angular difference a → b, in (-π, π]. */
export function angleDelta(a: number, b: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d <= -Math.PI) d += Math.PI * 2;
  return d;
}

export function wrapAngle(a: number): number {
  return angleDelta(0, a);
}

/** Interpolates every parameter (wind direction the short way round). */
export function lerpWeatherParams(a: WeatherParams, b: WeatherParams, t: number, out: WeatherParams): WeatherParams {
  const k = Math.min(1, Math.max(0, t));
  for (const key of WEATHER_PARAM_KEYS) {
    if (key === 'windDirection') out.windDirection = wrapAngle(a.windDirection + angleDelta(a.windDirection, b.windDirection) * k);
    else out[key] = a[key] + (b[key] - a[key]) * k;
  }
  return out;
}

/** Player options that scale the effects (never the gameplay). */
export type WeatherOptions = {
  /** 0‒1 environmental effect intensity (particles, wind motion, water chop, rain density). */
  intensity: number;
  /** Environmental particles (rain, smoke, mist, leaves…) on or off. */
  particles: boolean;
  /** Distant lightning flashes; off by default and always off with reduced motion. */
  lightning: boolean;
};

export const DEFAULT_WEATHER_OPTIONS: Readonly<WeatherOptions> = { intensity: 1, particles: true, lightning: false };

export function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}
