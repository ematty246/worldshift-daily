import { loadAudioSettings, saveAudioSettings } from '../../shared/audio/audio-settings';
import { loadEnvironmentTime, saveEnvironmentTime } from '../../shared/environment/environment-preference';
import type { EnvironmentTimeMode } from '../../shared/environment/time-of-day';
import { DEFAULT_PLAYER_SETTINGS, type PlayerSettings, type SettingsPatch } from '../../shared/settings/settings';
import { loadWeatherPreferences, saveWeatherMode, saveWeatherOptions } from '../../shared/weather/weather-preference';
import type { WeatherMode, WeatherOptions } from '../../shared/weather/weather-types';
import type { QualityPreference } from '../systems/PerformanceSystem';

export type MotionPreference = 'system' | 'reduced' | 'full';

/** Where setting changes are sent so they follow a signed-in player (guests: nowhere, local storage only). */
export type SettingsSink = { save(patch: SettingsPatch): void };

const KEYS = {
  quality: 'worldshift:quality',
  motion: 'worldshift:motion',
  introSeen: 'worldshift:intro-seen',
  dev: 'worldshift:dev',
  tutorialSeen: 'worldshift:tutorial-seen',
} as const;

function read(storage: () => Storage, key: string): string | null {
  try {
    return storage().getItem(key);
  } catch {
    return null;
  }
}

function write(storage: () => Storage, key: string, value: string | null): void {
  try {
    if (value === null) storage().removeItem(key);
    else storage().setItem(key, value);
  } catch {
    // Storage can be unavailable inside sandboxed iframes; preferences then last for the session only.
  }
}

const local = (): Storage => window.localStorage;
const session = (): Storage => window.sessionStorage;

function isQuality(value: string | null): value is QualityPreference {
  return value === 'auto' || value === 'high' || value === 'medium' || value === 'low';
}

function isMotion(value: string | null): value is MotionPreference {
  return value === 'system' || value === 'reduced' || value === 'full';
}

/** The settings this device has stored (defaults wherever nothing is stored). */
export function readLocalSettings(): PlayerSettings {
  const quality = read(local, KEYS.quality);
  const motion = read(local, KEYS.motion);
  const weather = loadWeatherPreferences(local);
  return {
    audio: loadAudioSettings(local),
    quality: isQuality(quality) ? quality : DEFAULT_PLAYER_SETTINGS.quality,
    motion: isMotion(motion) ? motion : DEFAULT_PLAYER_SETTINGS.motion,
    environmentTime: loadEnvironmentTime(local),
    weather: weather.mode,
    weatherOptions: { intensity: weather.intensity, particles: weather.particles, lightning: weather.lightning },
  };
}

/** Stores the settings in this device's local storage (the first-paint cache; read again by the constructors below). */
export function writeLocalSettings(settings: PlayerSettings): void {
  saveAudioSettings(local, settings.audio);
  write(local, KEYS.quality, settings.quality);
  write(local, KEYS.motion, settings.motion);
  saveEnvironmentTime(local, settings.environmentTime);
  saveWeatherMode(local, settings.weather);
  saveWeatherOptions(local, settings.weatherOptions);
}

/** Player preferences with safe, storage-optional persistence. */
export class Preferences {
  private readonly media = window.matchMedia('(prefers-reduced-motion: reduce)');
  private readonly listeners = new Set<() => void>();
  quality: QualityPreference;
  motion: MotionPreference;
  /** Environment Time (Phase 7B): Automatic follows the device's local clock. */
  environmentTime: EnvironmentTimeMode;
  /** Weather (Phase 7D): Automatic follows the simulated schedule. */
  weather: WeatherMode;
  /** Effect intensity (0‒1), environmental particles and lightning (off by default). */
  weatherOptions: WeatherOptions;

  private readonly sink: SettingsSink | null;

  constructor(sink: SettingsSink | null = null) {
    this.sink = sink;
    const quality = read(local, KEYS.quality);
    const motion = read(local, KEYS.motion);
    this.quality = isQuality(quality) ? quality : 'auto';
    this.motion = isMotion(motion) ? motion : 'system';
    this.environmentTime = loadEnvironmentTime(local);
    const weather = loadWeatherPreferences(local);
    this.weather = weather.mode;
    this.weatherOptions = { intensity: weather.intensity, particles: weather.particles, lightning: weather.lightning };
    this.media.addEventListener('change', this.notify);
  }

  get reducedMotion(): boolean {
    if (this.motion === 'system') return this.media.matches;
    return this.motion === 'reduced';
  }

  setQuality(quality: QualityPreference): void {
    this.quality = quality;
    write(local, KEYS.quality, quality);
    this.sink?.save({ quality });
    this.notify();
  }

  setMotion(motion: MotionPreference): void {
    this.motion = motion;
    write(local, KEYS.motion, motion);
    this.sink?.save({ motion });
    this.notify();
  }

  setEnvironmentTime(mode: EnvironmentTimeMode): void {
    this.environmentTime = mode;
    saveEnvironmentTime(local, mode);
    this.sink?.save({ environmentTime: mode });
    this.notify();
  }

  setWeather(mode: WeatherMode): void {
    this.weather = mode;
    saveWeatherMode(local, mode);
    this.sink?.save({ weather: mode });
    this.notify();
  }

  setWeatherOptions(options: Partial<WeatherOptions>): void {
    this.weatherOptions = { ...this.weatherOptions, ...options };
    saveWeatherOptions(local, options);
    this.sink?.save({ weatherOptions: options });
    this.notify();
  }

  /** Restore Defaults: every setting here (weather back to Clear) returns to its default, saved like any other change. */
  restoreDefaults(): void {
    const defaults = DEFAULT_PLAYER_SETTINGS;
    this.quality = defaults.quality;
    this.motion = defaults.motion;
    this.environmentTime = defaults.environmentTime;
    this.weather = defaults.weather;
    this.weatherOptions = { ...defaults.weatherOptions };
    write(local, KEYS.quality, defaults.quality);
    write(local, KEYS.motion, defaults.motion);
    saveEnvironmentTime(local, defaults.environmentTime);
    saveWeatherMode(local, defaults.weather);
    saveWeatherOptions(local, defaults.weatherOptions);
    // Everything except audio, which the audio director restores and saves itself.
    this.sink?.save({ quality: defaults.quality, motion: defaults.motion, environmentTime: defaults.environmentTime, weather: defaults.weather, weatherOptions: defaults.weatherOptions });
    this.notify();
  }

  /** The intro plays once per browser session. */
  get introSeen(): boolean {
    return read(session, KEYS.introSeen) === '1';
  }

  markIntroSeen(): void {
    write(session, KEYS.introSeen, '1');
  }

  /** The tutorial auto-starts once; it can always be replayed from Help. */
  get tutorialSeen(): boolean {
    return read(local, KEYS.tutorialSeen) === '1';
  }

  markTutorialSeen(): void {
    write(local, KEYS.tutorialSeen, '1');
  }

  get devPreview(): boolean {
    return read(session, KEYS.dev) === '1';
  }

  setDevPreview(enabled: boolean): void {
    write(session, KEYS.dev, enabled ? '1' : null);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private readonly notify = (): void => {
    for (const listener of this.listeners) listener();
  };

  dispose(): void {
    this.media.removeEventListener('change', this.notify);
    this.listeners.clear();
  }
}
