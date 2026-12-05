/**
 * Phase 7B – local time-of-day model. Pure and deterministic: everything takes
 * minutes-since-local-midnight, never the real clock, so it is trivially testable.
 *
 * LOCAL TIME IS PRESENTATION ONLY. Nothing here may feed puzzle generation,
 * deadlines, scoring, leaderboards, streaks or server verification – those use
 * the UTC day key in `shared/daily`.
 */

export const MINUTES_PER_DAY = 1440;

export const TIME_PERIODS = ['morning', 'afternoon', 'evening', 'night'] as const;
export type TimePeriod = (typeof TIME_PERIODS)[number];

/** First minute of each period (local time). Night wraps through midnight. */
export const PERIOD_START_MINUTES: Readonly<Record<TimePeriod, number>> = {
  morning: 6 * 60,
  afternoon: 10 * 60,
  evening: 16 * 60,
  night: 19 * 60,
};

/** Representative moment of each period, used by the manual presets. */
export const PRESET_MINUTES: Readonly<Record<TimePeriod, number>> = {
  morning: 8 * 60,
  afternoon: 13 * 60,
  evening: 17 * 60 + 30,
  night: 22 * 60,
};

export const ENVIRONMENT_TIME_MODES = ['auto', ...TIME_PERIODS] as const;
export type EnvironmentTimeMode = (typeof ENVIRONMENT_TIME_MODES)[number];

export const DEFAULT_ENVIRONMENT_MODE: EnvironmentTimeMode = 'auto';

export function isEnvironmentTimeMode(value: unknown): value is EnvironmentTimeMode {
  return typeof value === 'string' && ENVIRONMENT_TIME_MODES.some((mode) => mode === value);
}

/** Stored value → mode; anything unknown (or missing) falls back to Automatic. */
export function parseEnvironmentTimeMode(value: string | null | undefined): EnvironmentTimeMode {
  return isEnvironmentTimeMode(value) ? value : DEFAULT_ENVIRONMENT_MODE;
}

/** Wraps any number of minutes into [0, 1440). */
export function normalizeMinutes(minutes: number): number {
  if (!Number.isFinite(minutes)) return 0;
  const wrapped = minutes % MINUTES_PER_DAY;
  return wrapped < 0 ? wrapped + MINUTES_PER_DAY : wrapped;
}

export function minutesFromClock(hour: number, minute: number, second = 0): number {
  return normalizeMinutes(hour * 60 + minute + second / 60);
}

/** Shortest signed distance from one time to another on the 24-hour circle, in (-720, 720]. */
export function circularDelta(from: number, to: number): number {
  let delta = (normalizeMinutes(to) - normalizeMinutes(from)) % MINUTES_PER_DAY;
  if (delta > MINUTES_PER_DAY / 2) delta -= MINUTES_PER_DAY;
  if (delta <= -MINUTES_PER_DAY / 2) delta += MINUTES_PER_DAY;
  return delta;
}

export function periodAt(minutes: number): TimePeriod {
  const m = normalizeMinutes(minutes);
  if (m >= PERIOD_START_MINUTES.night || m < PERIOD_START_MINUTES.morning) return 'night';
  if (m >= PERIOD_START_MINUTES.evening) return 'evening';
  if (m >= PERIOD_START_MINUTES.afternoon) return 'afternoon';
  return 'morning';
}

/** How far through the current period we are (0 at its first minute, → 1 at its end). */
export function periodProgress(minutes: number): number {
  const m = normalizeMinutes(minutes);
  const period = periodAt(m);
  const start = PERIOD_START_MINUTES[period];
  const nextStart = PERIOD_START_MINUTES[TIME_PERIODS[(TIME_PERIODS.indexOf(period) + 1) % TIME_PERIODS.length] ?? 'morning'];
  const length = normalizeMinutes(nextStart - start) || MINUTES_PER_DAY;
  return normalizeMinutes(m - start) / length;
}

export function hourOf(minutes: number): number {
  return Math.floor(normalizeMinutes(minutes) / 60);
}

export function minuteOf(minutes: number): number {
  return Math.floor(normalizeMinutes(minutes) % 60);
}

/** "HH:MM" on a 24-hour clock. */
export function formatClock(minutes: number): string {
  const hh = String(hourOf(minutes)).padStart(2, '0');
  const mm = String(minuteOf(minutes)).padStart(2, '0');
  return `${hh}:${mm}`;
}

export const PERIOD_LABELS: Readonly<Record<TimePeriod, string>> = {
  morning: 'Morning',
  afternoon: 'Afternoon',
  evening: 'Evening',
  night: 'Night',
};

/** A reading of the player's local wall clock. */
export type LocalClockReading = { readonly hour: number; readonly minute: number; readonly second: number };
export type LocalClock = () => LocalClockReading;

/** The device clock. Only the client calls this; tests inject their own. */
export function deviceLocalClock(now: () => Date = () => new Date()): LocalClockReading {
  const date = now();
  return { hour: date.getHours(), minute: date.getMinutes(), second: date.getSeconds() };
}

export function readClockMinutes(clock: LocalClock): number {
  const reading = clock();
  return minutesFromClock(reading.hour, reading.minute, reading.second);
}
