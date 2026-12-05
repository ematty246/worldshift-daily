import { AUDIO_CHANNELS, DEFAULT_AUDIO_SETTINGS, type AudioChannel, type AudioSettings } from '../audio/audio-settings.ts';
import { DEFAULT_ENVIRONMENT_MODE, ENVIRONMENT_TIME_MODES, type EnvironmentTimeMode } from '../environment/time-of-day.ts';
import type { HandlerResponse } from '../modes/mode-handlers.ts';
import type { Parsed } from '../modes/modes.ts';
import { RateLimiter } from '../modes/rate-limit.ts';
import { rateSubjectFor, readRequestIdentity, requireCompetitor, type IdentitySource } from '../player/identity.ts';
import { playerKeys } from '../player/player-keys.ts';
import { DEFAULT_WEATHER_MODE, DEFAULT_WEATHER_OPTIONS, WEATHER_CONDITIONS, parseWeatherMode, type WeatherMode, type WeatherOptions } from '../weather/weather-types.ts';

/**
 * Player settings that follow a signed-in player across devices: audio (mute and every volume), graphics quality,
 * motion, environment time and weather (selection, intensity, particles, lightning). Guests keep them in this
 * browser's local storage only.
 *
 *   GET /api/settings  -> { status: 'ok', saved: boolean, settings: PlayerSettings }   (guests get 401)
 *   PUT /api/settings  { ...patch }  -> same shape; only the fields sent change, every value is validated here
 *
 * The account id never reaches the client: the player is the trusted Devvit identity, never the request.
 */

export const SETTINGS_ENDPOINT = '/api/settings';

export const QUALITY_CHOICES = ['auto', 'high', 'medium', 'low'] as const;
export type QualityChoice = (typeof QUALITY_CHOICES)[number];
export const MOTION_CHOICES = ['system', 'reduced', 'full'] as const;
export type MotionChoice = (typeof MOTION_CHOICES)[number];

export type PlayerSettings = {
  readonly audio: AudioSettings;
  readonly quality: QualityChoice;
  readonly motion: MotionChoice;
  readonly environmentTime: EnvironmentTimeMode;
  /** Always one fixed condition; there is no Automatic weather (it is migrated to Clear). */
  readonly weather: WeatherMode;
  readonly weatherOptions: WeatherOptions;
};

export const DEFAULT_PLAYER_SETTINGS: PlayerSettings = {
  audio: DEFAULT_AUDIO_SETTINGS,
  quality: 'auto',
  motion: 'system',
  environmentTime: DEFAULT_ENVIRONMENT_MODE,
  weather: DEFAULT_WEATHER_MODE,
  weatherOptions: DEFAULT_WEATHER_OPTIONS,
};

/** Only the fields that changed. Volumes and weather options are partial too, so two devices rarely collide. */
export type SettingsPatch = {
  readonly audio?: { readonly muted?: boolean; readonly volumes?: Readonly<Partial<Record<AudioChannel, number>>> };
  readonly quality?: QualityChoice;
  readonly motion?: MotionChoice;
  readonly environmentTime?: EnvironmentTimeMode;
  readonly weather?: WeatherMode;
  readonly weatherOptions?: Readonly<Partial<WeatherOptions>>;
};

const round2 = (value: number): number => Math.round(Math.min(1, Math.max(0, value)) * 100) / 100;

function isIn<T extends string>(list: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && list.some((item) => item === value);
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : null;
}

// ----------------------------------------------------------------- validation

/**
 * Validates a request body. Unknown keys are ignored; a known key with a bad value rejects the whole request (a
 * client bug must not be half-saved), and so does a body that changes nothing.
 */
export function parseSettingsPatch(text: string): Parsed<SettingsPatch> {
  if (text.length > 2000) return { ok: false, reason: 'too large' };
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'not JSON' };
  }
  return parseSettingsPatchValue(body);
}

export function parseSettingsPatchValue(body: unknown): Parsed<SettingsPatch> {
  const record = asRecord(body);
  if (!record) return { ok: false, reason: 'not an object' };
  const patch: { -readonly [K in keyof SettingsPatch]: SettingsPatch[K] } = {};
  let changes = 0;

  if (record['audio'] !== undefined) {
    const audio = asRecord(record['audio']);
    if (!audio) return { ok: false, reason: 'audio is not an object' };
    const next: { muted?: boolean; volumes?: Partial<Record<AudioChannel, number>> } = {};
    if (audio['muted'] !== undefined) {
      if (typeof audio['muted'] !== 'boolean') return { ok: false, reason: 'muted is not a boolean' };
      next.muted = audio['muted'];
      changes += 1;
    }
    if (audio['volumes'] !== undefined) {
      const volumes = asRecord(audio['volumes']);
      if (!volumes) return { ok: false, reason: 'volumes is not an object' };
      const out: Partial<Record<AudioChannel, number>> = {};
      for (const channel of AUDIO_CHANNELS) {
        const value = volumes[channel];
        if (value === undefined) continue;
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) return { ok: false, reason: `volume ${channel} is not 0 to 1` };
        out[channel] = round2(value);
        changes += 1;
      }
      next.volumes = out;
    }
    patch.audio = next;
  }
  if (record['quality'] !== undefined) {
    if (!isIn(QUALITY_CHOICES, record['quality'])) return { ok: false, reason: 'unknown quality' };
    patch.quality = record['quality'];
    changes += 1;
  }
  if (record['motion'] !== undefined) {
    if (!isIn(MOTION_CHOICES, record['motion'])) return { ok: false, reason: 'unknown motion' };
    patch.motion = record['motion'];
    changes += 1;
  }
  if (record['environmentTime'] !== undefined) {
    if (!isIn(ENVIRONMENT_TIME_MODES, record['environmentTime'])) return { ok: false, reason: 'unknown environment time' };
    patch.environmentTime = record['environmentTime'];
    changes += 1;
  }
  if (record['weather'] !== undefined) {
    const weather = record['weather'];
    // The retired "auto" from an old client is accepted and stored as Clear; anything else must be a real condition.
    if (weather !== 'auto' && !isIn(WEATHER_CONDITIONS, weather)) return { ok: false, reason: 'unknown weather' };
    patch.weather = typeof weather === 'string' ? parseWeatherMode(weather) : DEFAULT_WEATHER_MODE;
    changes += 1;
  }
  if (record['weatherOptions'] !== undefined) {
    const options = asRecord(record['weatherOptions']);
    if (!options) return { ok: false, reason: 'weatherOptions is not an object' };
    const next: { intensity?: number; particles?: boolean; lightning?: boolean } = {};
    if (options['intensity'] !== undefined) {
      const intensity = options['intensity'];
      if (typeof intensity !== 'number' || !Number.isFinite(intensity) || intensity < 0 || intensity > 1) return { ok: false, reason: 'intensity is not 0 to 1' };
      next.intensity = round2(intensity);
      changes += 1;
    }
    if (options['particles'] !== undefined) {
      if (typeof options['particles'] !== 'boolean') return { ok: false, reason: 'particles is not a boolean' };
      next.particles = options['particles'];
      changes += 1;
    }
    if (options['lightning'] !== undefined) {
      if (typeof options['lightning'] !== 'boolean') return { ok: false, reason: 'lightning is not a boolean' };
      next.lightning = options['lightning'];
      changes += 1;
    }
    patch.weatherOptions = next;
  }
  return changes === 0 ? { ok: false, reason: 'nothing to change' } : { ok: true, value: patch };
}

// ------------------------------------------------------------------- patches

/** Applies a patch to full settings. */
export function applyPatch(settings: PlayerSettings, patch: SettingsPatch): PlayerSettings {
  const volumes = { ...settings.audio.volumes, ...patch.audio?.volumes };
  return {
    audio: { volumes, muted: patch.audio?.muted ?? settings.audio.muted },
    quality: patch.quality ?? settings.quality,
    motion: patch.motion ?? settings.motion,
    environmentTime: patch.environmentTime ?? settings.environmentTime,
    weather: patch.weather ?? settings.weather,
    weatherOptions: { ...settings.weatherOptions, ...patch.weatherOptions },
  };
}

/** Combines two patches; wherever both set a field, `newer` wins (the latest choice is never lost). */
export function mergePatches(older: SettingsPatch, newer: SettingsPatch): SettingsPatch {
  const audio = older.audio || newer.audio ? { ...older.audio, ...newer.audio, volumes: { ...older.audio?.volumes, ...newer.audio?.volumes } } : undefined;
  const weatherOptions = older.weatherOptions || newer.weatherOptions ? { ...older.weatherOptions, ...newer.weatherOptions } : undefined;
  return {
    ...(audio ? { audio } : {}),
    ...(older.quality !== undefined || newer.quality !== undefined ? { quality: newer.quality ?? older.quality } : {}),
    ...(older.motion !== undefined || newer.motion !== undefined ? { motion: newer.motion ?? older.motion } : {}),
    ...(older.environmentTime !== undefined || newer.environmentTime !== undefined ? { environmentTime: newer.environmentTime ?? older.environmentTime } : {}),
    ...(older.weather !== undefined || newer.weather !== undefined ? { weather: newer.weather ?? older.weather } : {}),
    ...(weatherOptions ? { weatherOptions } : {}),
  };
}

export function isEmptyPatch(patch: SettingsPatch): boolean {
  return (
    patch.quality === undefined &&
    patch.motion === undefined &&
    patch.environmentTime === undefined &&
    patch.weather === undefined &&
    patch.audio?.muted === undefined &&
    Object.keys(patch.audio?.volumes ?? {}).length === 0 &&
    Object.keys(patch.weatherOptions ?? {}).length === 0
  );
}

/** Every field of the settings as a patch (used to upload what a player had saved only on this device). */
export function fullPatch(settings: PlayerSettings): SettingsPatch {
  return { audio: { muted: settings.audio.muted, volumes: settings.audio.volumes }, quality: settings.quality, motion: settings.motion, environmentTime: settings.environmentTime, weather: settings.weather, weatherOptions: settings.weatherOptions };
}

/** Only the fields that differ from the defaults: what a player actually chose. Empty for a brand-new player. */
export function changedFromDefaults(settings: PlayerSettings): SettingsPatch {
  const d = DEFAULT_PLAYER_SETTINGS;
  const volumes: Partial<Record<AudioChannel, number>> = {};
  for (const channel of AUDIO_CHANNELS) if (settings.audio.volumes[channel] !== d.audio.volumes[channel]) volumes[channel] = settings.audio.volumes[channel];
  const options: { intensity?: number; particles?: boolean; lightning?: boolean } = {};
  if (settings.weatherOptions.intensity !== d.weatherOptions.intensity) options.intensity = settings.weatherOptions.intensity;
  if (settings.weatherOptions.particles !== d.weatherOptions.particles) options.particles = settings.weatherOptions.particles;
  if (settings.weatherOptions.lightning !== d.weatherOptions.lightning) options.lightning = settings.weatherOptions.lightning;
  return {
    ...(settings.audio.muted !== d.audio.muted || Object.keys(volumes).length > 0
      ? { audio: { ...(settings.audio.muted !== d.audio.muted ? { muted: settings.audio.muted } : {}), volumes } }
      : {}),
    ...(settings.quality !== d.quality ? { quality: settings.quality } : {}),
    ...(settings.motion !== d.motion ? { motion: settings.motion } : {}),
    ...(settings.environmentTime !== d.environmentTime ? { environmentTime: settings.environmentTime } : {}),
    ...(settings.weather !== d.weather ? { weather: settings.weather } : {}),
    ...(Object.keys(options).length > 0 ? { weatherOptions: options } : {}),
  };
}

/** What changed between two audio settings (only those fields), so another device's other volumes are never overwritten. */
export function audioChange(before: AudioSettings, after: AudioSettings): SettingsPatch {
  const volumes: Partial<Record<AudioChannel, number>> = {};
  for (const channel of AUDIO_CHANNELS) if (before.volumes[channel] !== after.volumes[channel]) volumes[channel] = after.volumes[channel];
  const muted = before.muted !== after.muted;
  if (!muted && Object.keys(volumes).length === 0) return {};
  return { audio: { ...(muted ? { muted: after.muted } : {}), volumes } };
}

// ------------------------------------------------------------ stored fields

const AUDIO_FIELD = (channel: AudioChannel): string => `vol.${channel}`;
/** The hash fields one player's settings occupy (a fixed, bounded list: nothing scans or lists a hash). */
export const SETTINGS_FIELDS: readonly string[] = ['muted', ...AUDIO_CHANNELS.map(AUDIO_FIELD), 'quality', 'motion', 'environmentTime', 'weather', 'intensity', 'particles', 'lightning'];

/** Flat hash fields for a patch. */
export function encodePatch(patch: SettingsPatch): Record<string, string> {
  const out: Record<string, string> = {};
  if (patch.audio?.muted !== undefined) out['muted'] = patch.audio.muted ? '1' : '0';
  for (const channel of AUDIO_CHANNELS) {
    const value = patch.audio?.volumes?.[channel];
    if (value !== undefined) out[AUDIO_FIELD(channel)] = String(round2(value));
  }
  if (patch.quality !== undefined) out['quality'] = patch.quality;
  if (patch.motion !== undefined) out['motion'] = patch.motion;
  if (patch.environmentTime !== undefined) out['environmentTime'] = patch.environmentTime;
  if (patch.weather !== undefined) out['weather'] = patch.weather;
  if (patch.weatherOptions?.intensity !== undefined) out['intensity'] = String(round2(patch.weatherOptions.intensity));
  if (patch.weatherOptions?.particles !== undefined) out['particles'] = patch.weatherOptions.particles ? '1' : '0';
  if (patch.weatherOptions?.lightning !== undefined) out['lightning'] = patch.weatherOptions.lightning ? '1' : '0';
  return out;
}

function number01(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === '') return null;
  const value = Number(raw);
  return Number.isFinite(value) ? round2(value) : null;
}

/**
 * Reads stored fields back into full settings. A missing or corrupt field falls back to its default on its own, and
 * a stored weather of "auto" (from before Automatic was removed) reads as Clear.
 */
export function decodeSettings(fields: Readonly<Record<string, string | null | undefined>>): { readonly saved: boolean; readonly settings: PlayerSettings } {
  const get = (name: string): string | undefined => fields[name] ?? undefined;
  const d = DEFAULT_PLAYER_SETTINGS;
  const volumes: Record<AudioChannel, number> = { ...d.audio.volumes };
  for (const channel of AUDIO_CHANNELS) volumes[channel] = number01(get(AUDIO_FIELD(channel))) ?? d.audio.volumes[channel];
  const quality = get('quality');
  const motion = get('motion');
  const environmentTime = get('environmentTime');
  const settings: PlayerSettings = {
    audio: { volumes, muted: get('muted') === '1' ? true : get('muted') === '0' ? false : d.audio.muted },
    quality: isIn(QUALITY_CHOICES, quality) ? quality : d.quality,
    motion: isIn(MOTION_CHOICES, motion) ? motion : d.motion,
    environmentTime: isIn(ENVIRONMENT_TIME_MODES, environmentTime) ? environmentTime : d.environmentTime,
    weather: parseWeatherMode(get('weather')),
    weatherOptions: {
      intensity: number01(get('intensity')) ?? d.weatherOptions.intensity,
      particles: get('particles') === '1' ? true : get('particles') === '0' ? false : d.weatherOptions.particles,
      lightning: get('lightning') === '1' ? true : get('lightning') === '0' ? false : d.weatherOptions.lightning,
    },
  };
  return { saved: SETTINGS_FIELDS.some((name) => (get(name) ?? '') !== ''), settings };
}

// -------------------------------------------------------------- the response

export type SettingsResponse = { readonly status: 'ok'; readonly saved: boolean; readonly settings: PlayerSettings };

/** Validates a server answer on the client. */
export function parseSettingsResponse(input: unknown): Parsed<SettingsResponse> {
  const record = asRecord(input);
  if (!record || record['status'] !== 'ok' || typeof record['saved'] !== 'boolean') return { ok: false, reason: 'not a settings response' };
  const settings = asRecord(record['settings']);
  if (!settings) return { ok: false, reason: 'no settings' };
  const audio = asRecord(settings['audio']);
  const options = asRecord(settings['weatherOptions']);
  if (!audio || !options) return { ok: false, reason: 'incomplete settings' };
  const fields: Record<string, string> = {};
  if (typeof audio['muted'] === 'boolean') fields['muted'] = audio['muted'] ? '1' : '0';
  const volumes = asRecord(audio['volumes']);
  for (const channel of AUDIO_CHANNELS) {
    const value = volumes?.[channel];
    if (typeof value === 'number') fields[AUDIO_FIELD(channel)] = String(value);
  }
  for (const name of ['quality', 'motion', 'environmentTime', 'weather'] as const) {
    const value = settings[name];
    if (typeof value === 'string') fields[name] = value;
  }
  if (typeof options['intensity'] === 'number') fields['intensity'] = String(options['intensity']);
  if (typeof options['particles'] === 'boolean') fields['particles'] = options['particles'] ? '1' : '0';
  if (typeof options['lightning'] === 'boolean') fields['lightning'] = options['lightning'] ? '1' : '0';
  // Decoding validates every field again, so nothing the server (or a proxy) sends can put an invalid value in play.
  return { ok: true, value: { status: 'ok', saved: record['saved'], settings: decodeSettings(fields).settings } };
}

// ------------------------------------------------------------------- storage

/** The slice of the key-value store settings need (injectable for tests). */
export type SettingsKV = {
  hGet(key: string, field: string): Promise<string | null>;
  hSet(key: string, values: Readonly<Record<string, string>>): Promise<void>;
};

export class SettingsStore {
  private readonly kv: SettingsKV;

  constructor(kv: SettingsKV) {
    this.kv = kv;
  }

  async read(userId: string): Promise<{ readonly saved: boolean; readonly settings: PlayerSettings }> {
    const key = playerKeys.settings(userId);
    const values = await Promise.all(SETTINGS_FIELDS.map((field) => this.kv.hGet(key, field)));
    const fields: Record<string, string | null> = {};
    SETTINGS_FIELDS.forEach((field, index) => {
      fields[field] = values[index] ?? null;
    });
    return decodeSettings(fields);
  }

  /** Writes only the fields in the patch: a change on one device never overwrites another setting saved elsewhere. */
  async write(userId: string, patch: SettingsPatch): Promise<{ readonly saved: boolean; readonly settings: PlayerSettings }> {
    const fields = encodePatch(patch);
    if (Object.keys(fields).length > 0) await this.kv.hSet(playerKeys.settings(userId), fields);
    return this.read(userId);
  }
}

// ------------------------------------------------------------------ handlers

export type SettingsHandlerDeps = {
  readonly source: IdentitySource;
  readonly store: SettingsStore;
  readonly limiter: RateLimiter;
  readonly log?: (line: string) => void;
};

/** Per player a burst of 20, then two a second (a slider drag is one request after the client's pause); overall 200, then 40/s. */
export function defaultSettingsLimiter(now: () => number): RateLimiter {
  return new RateLimiter({ capacity: 20, refillPerSecond: 2, maxKeys: 4000, now }, { capacity: 200, refillPerSecond: 40, now });
}

const NO_STORE = { 'Cache-Control': 'private, no-store' } as const;

function failure(status: number, code: string, message: string, extra?: Readonly<Record<string, string>>): HandlerResponse {
  return { status, body: { status: 'error', code, message }, headers: { ...NO_STORE, ...extra } };
}

async function handle(deps: SettingsHandlerDeps, run: (userId: string) => Promise<{ readonly saved: boolean; readonly settings: PlayerSettings }>): Promise<HandlerResponse> {
  const log = deps.log ?? ((line: string) => console.info(line));
  const identity = readRequestIdentity(deps.source);
  const decision = deps.limiter.take(rateSubjectFor(identity));
  if (!decision.ok) return failure(429, 'rate_limited', 'Please wait a moment.', { 'Retry-After': String(Math.max(1, Math.ceil(decision.retryAfterMs / 1000))) });
  const competitor = requireCompetitor(identity);
  if (!competitor.ok) return failure(competitor.status, competitor.code, competitor.message);
  try {
    const result = await run(competitor.userId);
    const body: SettingsResponse = { status: 'ok', saved: result.saved, settings: result.settings };
    return { status: 200, body, headers: NO_STORE };
  } catch {
    log('[settings] storage error');
    return failure(503, 'storage_unavailable', 'Your settings could not be reached right now.', { 'Retry-After': '2' });
  }
}

export function handleGetSettings(deps: SettingsHandlerDeps): Promise<HandlerResponse> {
  return handle(deps, (userId) => deps.store.read(userId));
}

export function handlePutSettings(deps: SettingsHandlerDeps, bodyText: string): Promise<HandlerResponse> {
  const parsed = parseSettingsPatch(bodyText);
  if (!parsed.ok) return Promise.resolve(failure(400, 'bad_request', 'Those settings were not valid.'));
  return handle(deps, (userId) => deps.store.write(userId, parsed.value));
}
