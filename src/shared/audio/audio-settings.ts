import type { KeyValueStorage } from '../environment/environment-preference.ts';

/**
 * Phase 7F: audio channels and the player's volume settings. Pure and
 * storage-optional, so the mixing rules are unit-tested without Web Audio.
 */

export const AUDIO_CHANNELS = ['master', 'music', 'sfx', 'ambience', 'exploration', 'cinematic'] as const;
export type AudioChannel = (typeof AUDIO_CHANNELS)[number];
/** Every channel except master: each one is a gain node feeding the master bus. */
export type AudioBus = Exclude<AudioChannel, 'master'>;
export const AUDIO_BUSES: readonly AudioBus[] = ['music', 'sfx', 'ambience', 'exploration', 'cinematic'];

export type AudioVolumes = Readonly<Record<AudioChannel, number>>;
export type AudioSettings = { readonly volumes: AudioVolumes; readonly muted: boolean };

export const AUDIO_CHANNEL_LABELS: Readonly<Record<AudioChannel, string>> = {
  master: 'Master volume',
  music: 'Music',
  sfx: 'Sound effects',
  ambience: 'Environment',
  exploration: 'Exploration',
  cinematic: 'Cinematic',
};

/** Initial mixing targets (0‒1). Music sits well below gameplay feedback. */
export const DEFAULT_AUDIO_SETTINGS: AudioSettings = {
  volumes: { master: 1, music: 1, sfx: 0.65, ambience: 0.65, exploration: 0.7, cinematic: 0.7 },
  muted: false,
};

export const AUDIO_STORAGE_KEY = 'worldshift:audio';

const clamp01 = (value: number): number => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0);

/** Slider position (0‒1) → linear gain. A squared taper sounds even across the slider. */
export function perceptualGain(volume: number): number {
  const v = clamp01(volume);
  return v * v;
}

/** The gain of one bus node (its own slider only; master and mute are applied by the master node). */
export function busGain(settings: AudioSettings, bus: AudioBus): number {
  return perceptualGain(settings.volumes[bus]);
}

/** The gain of the master node: silent while muted. */
export function masterGain(settings: AudioSettings): number {
  return settings.muted ? 0 : perceptualGain(settings.volumes.master);
}

/** What a channel finally sounds at: master × channel, or zero while muted. */
export function effectiveGain(settings: AudioSettings, channel: AudioChannel): number {
  if (channel === 'master') return masterGain(settings);
  return masterGain(settings) * busGain(settings, channel);
}

/** Every channel silent? (Muted, master at zero, or the channel itself at zero.) */
export function isSilent(settings: AudioSettings, channel: AudioChannel): boolean {
  return effectiveGain(settings, channel) <= 1e-4;
}

export function withVolume(settings: AudioSettings, channel: AudioChannel, volume: number): AudioSettings {
  return { ...settings, volumes: { ...settings.volumes, [channel]: Math.round(clamp01(volume) * 100) / 100 } };
}

export function withMuted(settings: AudioSettings, muted: boolean): AudioSettings {
  return { ...settings, muted };
}

/** Parses stored settings; anything missing or corrupt falls back to the default for that field. */
export function parseAudioSettings(raw: string | null): AudioSettings {
  if (raw === null) return DEFAULT_AUDIO_SETTINGS;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return DEFAULT_AUDIO_SETTINGS;
  }
  if (typeof data !== 'object' || data === null) return DEFAULT_AUDIO_SETTINGS;
  const record = new Map(Object.entries(data));
  const volumesRaw = record.get('volumes');
  const volumeEntries = typeof volumesRaw === 'object' && volumesRaw !== null ? new Map(Object.entries(volumesRaw)) : new Map<string, unknown>();
  const volumes: Record<AudioChannel, number> = { ...DEFAULT_AUDIO_SETTINGS.volumes };
  for (const channel of AUDIO_CHANNELS) {
    const value = volumeEntries.get(channel);
    if (typeof value === 'number' && Number.isFinite(value)) volumes[channel] = Math.round(clamp01(value) * 100) / 100;
  }
  const muted = record.get('muted');
  return { volumes, muted: typeof muted === 'boolean' ? muted : DEFAULT_AUDIO_SETTINGS.muted };
}

export function serializeAudioSettings(settings: AudioSettings): string {
  return JSON.stringify({ volumes: settings.volumes, muted: settings.muted });
}

export function loadAudioSettings(storage: () => KeyValueStorage): AudioSettings {
  try {
    return parseAudioSettings(storage().getItem(AUDIO_STORAGE_KEY));
  } catch {
    return DEFAULT_AUDIO_SETTINGS;
  }
}

export function saveAudioSettings(storage: () => KeyValueStorage, settings: AudioSettings): void {
  try {
    storage().setItem(AUDIO_STORAGE_KEY, serializeAudioSettings(settings));
  } catch {
    // Storage can be unavailable inside sandboxed iframes; the settings then last for the session only.
  }
}
