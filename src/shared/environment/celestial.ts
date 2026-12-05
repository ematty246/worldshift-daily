import { MINUTES_PER_DAY, normalizeMinutes } from './time-of-day.ts';

/**
 * Stylised astronomy: a fixed 12-hour day (sunrise 06:00, sunset 18:00) and a
 * moon that mirrors it. Latitude, season and real ephemerides are deliberately
 * ignored – no geolocation is ever requested.
 */

export type Direction = { x: number; y: number; z: number };

export const SUNRISE_MINUTES = 6 * 60;
export const SUNSET_MINUTES = 18 * 60;
export const SUN_MAX_ELEVATION = (60 * Math.PI) / 180;
export const MOON_MAX_ELEVATION = (54 * Math.PI) / 180;

/** Lowest elevation (as sin) the *shadow-casting* light may use, so shadows stay long but bounded. */
export const MIN_KEY_ELEVATION_SIN = 0.2;

/** Sun height above the horizon in radians; negative once it has set. */
export function sunElevation(minutes: number): number {
  const t = normalizeMinutes(minutes - SUNRISE_MINUTES) / MINUTES_PER_DAY;
  return SUN_MAX_ELEVATION * Math.sin(t * Math.PI * 2);
}

/** Moon height: it rises at sunset and sets at sunrise. */
export function moonElevation(minutes: number): number {
  const t = normalizeMinutes(minutes - SUNSET_MINUTES) / MINUTES_PER_DAY;
  return MOON_MAX_ELEVATION * Math.sin(t * Math.PI * 2);
}

/**
 * Writes a unit direction toward a body. `phase` runs 0 → 1 across its 12-hour
 * arc (east → west). The sun swings through the south (toward the camera side,
 * so the board is lit in readable three-quarter view); the moon swings through
 * the north so it appears in front of the camera.
 */
function arc(target: Direction, phase: number, elevation: number, north: boolean): Direction {
  const azimuth = phase * Math.PI;
  const hx = Math.cos(azimuth);
  const hz = (north ? -1 : 1) * (Math.sin(azimuth) * 0.8 + 0.12);
  const length = Math.hypot(hx, hz) || 1;
  const horizontal = Math.cos(elevation);
  target.x = (hx / length) * horizontal;
  target.y = Math.sin(elevation);
  target.z = (hz / length) * horizontal;
  return target;
}

function arcPhase(minutes: number, startMinutes: number): number {
  // 0 → 1 across the 12 hours the body is up. Before rising it continues just east of 0 (and after
  // setting just west of 1) rather than wrapping, so the key light never swings across the sky.
  let elapsed = normalizeMinutes(minutes - startMinutes);
  if (elapsed >= (MINUTES_PER_DAY * 3) / 4) elapsed -= MINUTES_PER_DAY;
  return Math.min(1.1, Math.max(-0.1, elapsed / (MINUTES_PER_DAY / 2)));
}

export function sunDirectionAt(minutes: number, target: Direction): Direction {
  return arc(target, arcPhase(minutes, SUNRISE_MINUTES), sunElevation(minutes), false);
}

export function moonDirectionAt(minutes: number, target: Direction): Direction {
  return arc(target, arcPhase(minutes, SUNSET_MINUTES), moonElevation(minutes), true);
}

/** Clamps a direction's height so the key light never grazes the horizon (writes into `target`). */
export function clampKeyElevation(source: Direction, target: Direction): Direction {
  const y = Math.max(source.y, MIN_KEY_ELEVATION_SIN);
  const horizontal = Math.hypot(source.x, source.z);
  const scale = horizontal > 1e-6 ? Math.sqrt(Math.max(0, 1 - y * y)) / horizontal : 0;
  target.x = source.x * scale;
  target.y = y;
  target.z = source.z * scale;
  return target;
}

/**
 * Where the moon is *drawn*. The play camera looks steeply down at the board
 * (its view never rises above about 27° below the horizon at the default pitch),
 * so a physically placed moon would never be seen. The sky treats the cloud sea
 * under the islands as the visible sky: the moon shines up through it, drifting
 * slowly across the far side of the board during the night. The *light* still
 * comes from `moonDirectionAt`.
 */
export const MOON_DISPLAY_ELEVATION = (-31 * Math.PI) / 180;
/** Display azimuth sweep, degrees east of north: just right of the default view centre to just left of it. */
export const MOON_DISPLAY_AZIMUTH_FROM = -4;
export const MOON_DISPLAY_AZIMUTH_TO = -38;

export function moonSkyDirectionAt(minutes: number, target: Direction): Direction {
  const phase = Math.min(1, Math.max(0, arcPhase(minutes, SUNSET_MINUTES)));
  const azimuth = ((MOON_DISPLAY_AZIMUTH_FROM + (MOON_DISPLAY_AZIMUTH_TO - MOON_DISPLAY_AZIMUTH_FROM) * phase) * Math.PI) / 180;
  const horizontal = Math.cos(MOON_DISPLAY_ELEVATION);
  target.x = Math.sin(azimuth) * horizontal;
  target.y = Math.sin(MOON_DISPLAY_ELEVATION);
  target.z = -Math.cos(azimuth) * horizontal;
  return target;
}
