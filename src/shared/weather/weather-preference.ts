import type { KeyValueStorage } from '../environment/environment-preference.ts';
import { DEFAULT_WEATHER_MODE, DEFAULT_WEATHER_OPTIONS, parseWeatherMode, type WeatherMode, type WeatherOptions } from './weather-types.ts';

/** Local storage keys (defaults are stored as the absence of a value; an absent or retired 'auto' weather value reads as Clear). */
export const WEATHER_STORAGE_KEYS = {
  mode: 'worldshift:weather',
  intensity: 'worldshift:weather-intensity',
  particles: 'worldshift:weather-particles',
  lightning: 'worldshift:weather-lightning',
} as const;

export type WeatherPreferences = { mode: WeatherMode } & WeatherOptions;

function readKey(storage: () => KeyValueStorage, key: string): string | null {
  try {
    return storage().getItem(key);
  } catch {
    return null;
  }
}

function writeKey(storage: () => KeyValueStorage, key: string, value: string | null): void {
  try {
    if (value === null) storage().removeItem(key);
    else storage().setItem(key, value);
  } catch {
    // Storage can be unavailable inside sandboxed iframes; the choice then lasts for the session only.
  }
}

/** Parses an intensity percentage ("0"–"100"); anything else means the default. */
export function parseIntensity(value: string | null): number {
  if (value === null || value.trim() === '') return DEFAULT_WEATHER_OPTIONS.intensity;
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_WEATHER_OPTIONS.intensity;
  return Math.min(100, Math.max(0, Math.round(n))) / 100;
}

/** Reads every weather setting; missing, corrupt or unreadable values fall back to the defaults (Clear, 100 %, particles on, lightning off). */
export function loadWeatherPreferences(storage: () => KeyValueStorage): WeatherPreferences {
  const particles = readKey(storage, WEATHER_STORAGE_KEYS.particles);
  const lightning = readKey(storage, WEATHER_STORAGE_KEYS.lightning);
  return {
    mode: parseWeatherMode(readKey(storage, WEATHER_STORAGE_KEYS.mode)),
    intensity: parseIntensity(readKey(storage, WEATHER_STORAGE_KEYS.intensity)),
    particles: particles === '0' ? false : DEFAULT_WEATHER_OPTIONS.particles,
    lightning: lightning === '1' ? true : DEFAULT_WEATHER_OPTIONS.lightning,
  };
}

export function saveWeatherMode(storage: () => KeyValueStorage, mode: WeatherMode): void {
  writeKey(storage, WEATHER_STORAGE_KEYS.mode, mode === DEFAULT_WEATHER_MODE ? null : mode);
}

export function saveWeatherOptions(storage: () => KeyValueStorage, options: Partial<WeatherOptions>): void {
  if (options.intensity !== undefined) {
    const pct = Math.min(100, Math.max(0, Math.round(options.intensity * 100)));
    writeKey(storage, WEATHER_STORAGE_KEYS.intensity, pct === 100 ? null : String(pct));
  }
  if (options.particles !== undefined) writeKey(storage, WEATHER_STORAGE_KEYS.particles, options.particles ? null : '0');
  if (options.lightning !== undefined) writeKey(storage, WEATHER_STORAGE_KEYS.lightning, options.lightning ? '1' : null);
}
