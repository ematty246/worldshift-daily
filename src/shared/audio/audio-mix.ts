import type { TimePeriod } from '../environment/time-of-day.ts';
import type { RestorationState } from '../world-types.ts';

/**
 * Phase 7F: pure mixing rules of the soundscape. The client turns these
 * numbers into gain ramps; nothing here touches the puzzle or the simulation.
 */

export const smoothstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const clamp01 = (x: number): number => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

// ------------------------------------------------------------ restoration
/** How alive an island sounds. Every value is 0‒1. */
export type RestorationAudio = {
  /** Working machinery (pumps, motors, turbines, factory lines). */
  readonly machinery: number;
  /** Residents, workers and their vehicles. */
  readonly civil: number;
  /** Birds, leaves, water at rest. */
  readonly nature: number;
  /** Extra layers of a flourishing island (more birds, fuller water). */
  readonly richness: number;
};

export const RESTORATION_AUDIO: Readonly<Record<RestorationState, RestorationAudio>> = {
  dormant: { machinery: 0, civil: 0, nature: 0.55, richness: 0 },
  recovering: { machinery: 0.35, civil: 0.35, nature: 0.75, richness: 0.15 },
  operational: { machinery: 0.85, civil: 0.8, nature: 0.9, richness: 0.55 },
  flourishing: { machinery: 1, civil: 1, nature: 1, richness: 1 },
};

const LEVEL_STATES: readonly RestorationState[] = ['dormant', 'recovering', 'operational', 'flourishing'];

/**
 * The island's animated restoration level (0 dormant … 3 flourishing, the
 * same value the visuals ease through) → its sound. Interpolating the level
 * gives the smooth audio transition for free; dormant machinery is exactly 0.
 */
export function restorationAudio(level: number): RestorationAudio {
  const l = Math.min(3, Math.max(0, Number.isFinite(level) ? level : 0));
  const i = Math.min(2, Math.floor(l));
  const t = l - i;
  const a = RESTORATION_AUDIO[LEVEL_STATES[i] ?? 'dormant'];
  const b = RESTORATION_AUDIO[LEVEL_STATES[i + 1] ?? 'flourishing'];
  return { machinery: lerp(a.machinery, b.machinery, t), civil: lerp(a.civil, b.civil, t), nature: lerp(a.nature, b.nature, t), richness: lerp(a.richness, b.richness, t) };
}

// ------------------------------------------------------------ time of day
/** The fields of the shared environment state the soundscape reads (no separate clock). */
export type TimeInput = {
  readonly period: TimePeriod;
  readonly night: number;
  readonly birdsong: number;
  readonly npcActivity: number;
  readonly vehicleActivity: number;
  readonly nocturnalWildlife: number;
};

export type TimeMix = {
  readonly birds: number;
  readonly crickets: number;
  readonly chatter: number;
  readonly traffic: number;
  /** Night is a touch windier and emptier; evening softens everything. */
  readonly wind: number;
  readonly insects: number;
  /** Essential infrastructure keeps running at night, quieter. */
  readonly machinery: number;
};

/** Continuous: every value follows the environment's own smoothly blended activity numbers. */
export function timeMix(t: TimeInput): TimeMix {
  const night = clamp01(t.night);
  const day = 1 - night;
  return {
    birds: clamp01(t.birdsong) * (0.25 + 0.75 * day),
    crickets: smoothstep(0.3, 0.85, night) * (0.6 + 0.4 * clamp01(t.nocturnalWildlife)),
    chatter: clamp01(t.npcActivity) * (0.35 + 0.65 * day),
    traffic: clamp01(t.vehicleActivity),
    wind: 0.85 + 0.25 * night,
    insects: day * smoothstep(0.2, 0.6, clamp01(t.birdsong) + (t.period === 'afternoon' ? 0.4 : 0)),
    machinery: 0.55 + 0.45 * day,
  };
}

// ------------------------------------------------------------ weather
/** Read from the weather system's audio snapshot (presentation only; nothing here feeds gameplay). */
export type WeatherInput = {
  readonly rain: number;
  readonly wind: number;
  readonly gust: number;
  readonly fog: number;
  readonly wetness: number;
  /** Snowfall 0‒1 (optional): lifts the existing wind bed softly and quietens birds. */
  readonly snow?: number;
};

export type WeatherMix = {
  readonly rain: number;
  readonly wind: number;
  readonly gust: number;
  /** Multiplier for birds and insects (rain silences them, they return after it). */
  readonly wildlife: number;
  /** Multiplier for distant sources (fog softens the distance, never mutes what is near). */
  readonly distance: number;
  /** Dripping after rain. */
  readonly drips: number;
  /** Close rain on surfaces (splashes) while exploring. */
  readonly splashes: number;
  /** Lowpass cutoff (Hz) for distant sources; fog closes it a little. */
  readonly distantCutoff: number;
};

/** Every term is continuous in the weather parameters, so a change never restarts or jumps a loop. */
export function weatherMix(w: WeatherInput): WeatherMix {
  const rain = clamp01(w.rain);
  const wind = clamp01(w.wind);
  const fog = clamp01(w.fog);
  const wet = clamp01(w.wetness);
  const snow = clamp01(w.snow ?? 0);
  return {
    rain: Math.pow(rain, 0.8),
    // Snow rides on the existing wind loop: a gentle, low winter whistle, never louder than a rain bed.
    wind: Math.min(1, 0.22 + 0.78 * wind + 0.16 * snow),
    gust: smoothstep(0.35, 0.9, wind) * (0.45 + 0.55 * clamp01(w.gust)),
    wildlife: (1 - 0.85 * smoothstep(0.12, 0.6, rain)) * (1 - 0.75 * smoothstep(0.1, 0.6, snow)),
    distance: 1 - 0.45 * fog,
    drips: wet * (1 - smoothstep(0.05, 0.3, rain)),
    splashes: smoothstep(0.2, 0.8, rain),
    distantCutoff: 8000 - 5200 * fog,
  };
}

// ------------------------------------------------------------ distance
/**
 * Distance attenuation (0‒1): full within `ref`, then an inverse falloff that
 * fades smoothly to exactly 0 at `max` (so culling there never clicks).
 */
export function attenuation(distance: number, ref: number, max: number, rolloff = 1): number {
  const d = Math.max(0, Number.isFinite(distance) ? distance : max);
  if (d <= ref) return 1;
  if (d >= max) return 0;
  const inverse = ref / (ref + rolloff * (d - ref));
  return inverse * (1 - smoothstep(max * 0.6, max, d));
}

// ------------------------------------------------------------ source limits
export type AudioQuality = 'low' | 'medium' | 'high';

/**
 * Simultaneous positional emitters (music and the global ambience buses are separate).
 * Each emitter is a looping source plus two filters and a panner running on the audio
 * thread, which phones share with the renderer: steady playback matters more than
 * how many far-away machines are heard at once, and the loudest ones always win.
 */
export const POSITIONAL_LIMITS: Readonly<Record<AudioQuality, number>> = { low: 4, medium: 8, high: 12 };
/** Simultaneous one-shot voices (separate from the emitters). */
export const ONE_SHOT_LIMITS: Readonly<Record<AudioQuality, number>> = { low: 3, medium: 5, high: 7 };
/** Seconds between soundscape re-prioritisation passes. */
export const PRIORITY_INTERVAL = 0.12;

export type EmitterCandidate = { readonly id: string; readonly gain: number };

/**
 * Picks the emitters that play: the loudest `limit` above the audibility
 * floor. Emitters already playing get a small bonus (hysteresis) so two
 * similar sources do not swap back and forth every pass.
 */
export function selectEmitters(candidates: readonly EmitterCandidate[], limit: number, playing: ReadonlySet<string>, floor = 0.004): string[] {
  const scored: { id: string; score: number }[] = [];
  for (const c of candidates) {
    if (!(c.gain > floor)) continue;
    scored.push({ id: c.id, score: c.gain * (playing.has(c.id) ? 1.3 : 1) });
  }
  scored.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
  return scored.slice(0, Math.max(0, limit)).map((s) => s.id);
}

// ------------------------------------------------------------ loops
/**
 * MP3 encoders pad the start and end with silence; a loop that includes it
 * would gap. Returns the first and last sample above the threshold.
 */
export function loopBounds(samples: ArrayLike<number>, threshold = 0.0015): { start: number; end: number } {
  let start = 0;
  while (start < samples.length && Math.abs(samples[start] ?? 0) < threshold) start += 1;
  let end = samples.length;
  while (end > start && Math.abs(samples[end - 1] ?? 0) < threshold) end -= 1;
  if (end <= start) return { start: 0, end: samples.length };
  return { start, end };
}

// ------------------------------------------------------------ camera modes
export type ListenerMode = 'overview' | 'inspect' | 'cinematic' | 'tour' | 'explore';

/** How present the far-away civilization is from each camera (the floating world heard from above). */
export const DISTANT_FLOOR: Readonly<Record<ListenerMode, number>> = { overview: 0.1, inspect: 0.1, cinematic: 0.12, tour: 0.03, explore: 0.015 };
/** Extra presence of the island the camera is on or focused on. */
export const FOCUS_FLOOR: Readonly<Record<ListenerMode, number>> = { overview: 0.1, inspect: 0.32, cinematic: 0.2, tour: 0.08, explore: 0.04 };
