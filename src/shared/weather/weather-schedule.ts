import { hashString, mixSeed } from '../seeded-random.ts';
import { presetFor } from './weather-presets.ts';
import { createWeatherParams, lerpWeatherParams, smoothstep, wrapAngle, type WeatherCondition, type WeatherParams } from './weather-types.ts';

/**
 * Deterministic simulated weather. The schedule is a pure function of absolute
 * time (epoch milliseconds from an injected clock) and a fixed seed, so a
 * refresh, a mode switch or another device at the same moment all see the
 * same sky. It never reads the daily puzzle seed, the UTC puzzle day or any
 * gameplay state, and it never calls external services.
 */

/** Epoch milliseconds. Injected so tests never touch the real clock. */
export type WeatherClock = () => number;

export const WEATHER_SEED = 'worldshift-weather-v1';
/** Length of one weather slot in minutes. */
export const WEATHER_SLOT_MINUTES = 12;
/** Slots per scripted block (2 hours). */
export const WEATHER_BLOCK_SLOTS = 10;
/** Share of a slot spent blending in from the previous condition. */
export const WEATHER_BLEND_SHARE = 0.45;

type Pattern = { readonly weight: number; readonly slots: readonly WeatherCondition[] };

/**
 * Natural weather spells. Every block starts clear, cloudy or foggy and ends
 * clear, so neighbouring blocks always join naturally (no storm → sunshine
 * jumps), and rain is always followed by a drying "after the rain" spell.
 */
export const WEATHER_PATTERNS: readonly Pattern[] = [
  { weight: 3, slots: ['clear', 'clear', 'clear', 'clear', 'clear', 'clear', 'clear', 'clear', 'clear', 'clear'] },
  { weight: 3, slots: ['clear', 'clear', 'clear', 'cloudy', 'cloudy', 'cloudy', 'clear', 'clear', 'clear', 'clear'] },
  { weight: 3, slots: ['clear', 'cloudy', 'cloudy', 'rain', 'rain', 'rain', 'postrain', 'postrain', 'clear', 'clear'] },
  { weight: 2, slots: ['cloudy', 'cloudy', 'rain', 'storm', 'storm', 'rain', 'postrain', 'postrain', 'cloudy', 'clear'] },
  { weight: 2, slots: ['fog', 'fog', 'fog', 'cloudy', 'clear', 'clear', 'clear', 'clear', 'clear', 'clear'] },
  { weight: 2, slots: ['cloudy', 'cloudy', 'cloudy', 'cloudy', 'rain', 'rain', 'postrain', 'postrain', 'clear', 'clear'] },
  { weight: 2, slots: ['clear', 'clear', 'clear', 'clear', 'cloudy', 'cloudy', 'rain', 'postrain', 'postrain', 'clear'] },
  { weight: 1, slots: ['cloudy', 'fog', 'fog', 'cloudy', 'cloudy', 'clear', 'clear', 'cloudy', 'cloudy', 'clear'] },
];

/**
 * A cold spell. Blocks are chosen for it by a separate hash (about one in sixteen), so every other block keeps
 * exactly the weather it always had. Starts clear, ends clear; the snow melts away gradually afterwards.
 */
export const SNOW_PATTERN: Pattern = { weight: 0, slots: ['clear', 'cloudy', 'cloudy', 'snow', 'snow', 'snow', 'snow', 'cloudy', 'clear', 'clear'] };
export const SNOW_BLOCK_SHARE = 1 / 16;

const TOTAL_WEIGHT = WEATHER_PATTERNS.reduce((sum, p) => sum + p.weight, 0);

function patternForBlock(block: number, seed: string): Pattern {
  if (mixSeed(hashString(`${seed}:cold`), block >>> 0) / 4294967296 < SNOW_BLOCK_SHARE) return SNOW_PATTERN;
  const h = mixSeed(hashString(seed), block >>> 0) / 4294967296;
  let pick = h * TOTAL_WEIGHT;
  for (const pattern of WEATHER_PATTERNS) {
    pick -= pattern.weight;
    if (pick < 0) return pattern;
  }
  return WEATHER_PATTERNS[0] ?? { weight: 1, slots: ['clear'] };
}

export function slotOf(epochMs: number): number {
  return Math.floor(epochMs / 60000 / WEATHER_SLOT_MINUTES);
}

/** The scheduled condition of one slot. */
export function conditionForSlot(slot: number, seed = WEATHER_SEED): WeatherCondition {
  const block = Math.floor(slot / WEATHER_BLOCK_SLOTS);
  const index = slot - block * WEATHER_BLOCK_SLOTS;
  return patternForBlock(block, seed).slots[index] ?? 'clear';
}

/** Position (0‒1) inside the current "after the rain" spell: 0 just after the rain, 1 when dry. */
function postrainProgress(slot: number, slotProgress: number, seed: string): number {
  let before = 0;
  while (before < WEATHER_BLOCK_SLOTS && conditionForSlot(slot - before - 1, seed) === 'postrain') before += 1;
  let after = 0;
  while (after < WEATHER_BLOCK_SLOTS && conditionForSlot(slot + after + 1, seed) === 'postrain') after += 1;
  return (before + slotProgress) / (before + after + 1);
}

const scratchA = createWeatherParams();
const scratchB = createWeatherParams();

/** The parameters of one slot at a point inside it (drying and the fading rainbow move with time). */
function slotParams(slot: number, slotProgress: number, seed: string, out: WeatherParams): WeatherParams {
  const condition = conditionForSlot(slot, seed);
  presetFor(condition, out);
  if (condition === 'postrain') {
    const p = postrainProgress(slot, slotProgress, seed);
    // Surfaces dry gradually through the spell; the rainbow shows early and fades.
    out.wetness = 0.78 - 0.66 * smoothstep(0, 1, p);
    out.rainbow = 1 - smoothstep(0.35, 0.8, p);
    out.fogDensity = 0.26 - 0.16 * p;
  }
  return out;
}

/**
 * Slowly turning prevailing wind (radians, toward). Two long, incommensurate
 * swings so the direction wanders naturally without ever snapping.
 */
export function windDirectionAt(epochMs: number, seed = WEATHER_SEED): number {
  const minutes = epochMs / 60000;
  const h = hashString(`${seed}:wind`);
  const base = (h / 4294967296) * Math.PI * 2;
  const p1 = ((h >>> 8) & 255) / 40;
  const p2 = ((h >>> 16) & 255) / 40;
  return wrapAngle(base + 0.9 * Math.sin((minutes / 53) * Math.PI * 2 + p1) + 0.45 * Math.sin((minutes / 17) * Math.PI * 2 + p2));
}

export type ScheduleSample = {
  /** The condition that dominates right now (the label to show). */
  condition: WeatherCondition;
  from: WeatherCondition;
  to: WeatherCondition;
  /** 0 → 1 blend from `from` to `to`. */
  blend: number;
  slot: number;
  slotProgress: number;
};

export function createScheduleSample(): ScheduleSample {
  return { condition: 'clear', from: 'clear', to: 'clear', blend: 1, slot: 0, slotProgress: 0 };
}

/**
 * The scheduled weather at an absolute time, written into `out`. Continuous in
 * time: each slot eases in from where the previous one ended.
 */
export function sampleSchedule(epochMs: number, out: WeatherParams, sample: ScheduleSample = createScheduleSample(), seed = WEATHER_SEED): ScheduleSample {
  const slotFloat = epochMs / 60000 / WEATHER_SLOT_MINUTES;
  const slot = Math.floor(slotFloat);
  const progress = slotFloat - slot;
  const blend = smoothstep(0, WEATHER_BLEND_SHARE, progress);
  slotParams(slot - 1, 1, seed, scratchA);
  slotParams(slot, progress, seed, scratchB);
  lerpWeatherParams(scratchA, scratchB, blend, out);
  out.windDirection = windDirectionAt(epochMs, seed);
  sample.from = conditionForSlot(slot - 1, seed);
  sample.to = conditionForSlot(slot, seed);
  sample.blend = blend;
  sample.condition = blend < 0.5 ? sample.from : sample.to;
  sample.slot = slot;
  sample.slotProgress = progress;
  return sample;
}
