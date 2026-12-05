import { lerpHex } from '../environment/daylight-keyframes.ts';
import type { EnvironmentState } from '../environment/environment-state.ts';
import { EMISSIVE_GROUPS } from '../island-design/blueprint-types.ts';
import { clamp01, smoothstep, type WeatherParams } from './weather-types.ts';

/**
 * Weather as a modifier of the Phase 7B time-of-day environment. The day/night
 * controller still owns the clock and the base look; this pure function layers
 * cloud, rain, fog and storm on top, producing the state the rig applies. There
 * is no second lighting controller. Tested for all 24 weather × period pairs.
 */

/** Extra sky values the time-of-day state has no slot for. */
export type WeatherSky = {
  /** 0‒1 cloud cover for the sky shader's cloud field and the instanced cloud banks. */
  coverage: number;
  /** 0‒1 storm darkness of the clouds. */
  darkness: number;
  /** 0‒1 haze added to the lower sky (fog, rain curtains). */
  haze: number;
  /** 0‒1 visible rainbow (needs post-rain, daylight and a sun below ~40°). */
  rainbow: number;
  /** 0‒1 soft lightning brightening. */
  flash: number;
};

export function createWeatherSky(): WeatherSky {
  return { coverage: 0, darkness: 0, haze: 0, rainbow: 0, flash: 0 };
}

/** Never let night readability fall below this share of the clear-night ambient light. */
export const NIGHT_AMBIENT_FLOOR = 0.98;
/** Margin (world units) kept between the camera's farthest board point and the start of fog. */
export const FOG_BOARD_MARGIN = 2;

function luminance(hex: number): number {
  return (0.2126 * ((hex >> 16) & 255) + 0.7152 * ((hex >> 8) & 255) + 0.0722 * (hex & 255)) / 255;
}

/** Moves a colour toward its own grey. */
export function desaturateHex(hex: number, amount: number): number {
  const l = Math.round(luminance(hex) * 255);
  return lerpHex(hex, (l << 16) | (l << 8) | l, clamp01(amount));
}

export function scaleHex(hex: number, factor: number): number {
  const f = Math.max(0, factor);
  const r = Math.min(255, Math.round(((hex >> 16) & 255) * f));
  const g = Math.min(255, Math.round(((hex >> 8) & 255) * f));
  const b = Math.min(255, Math.round((hex & 255) * f));
  return (r << 16) | (g << 8) | b;
}

/** Overcast sky tone: pale grey by day, slate blue at night; storms darker. */
function overcastTone(daylight: number, darkness: number): number {
  const day = lerpHex(0xb9c3cc, 0x7f8a96, darkness);
  const night = lerpHex(0x34405a, 0x283246, darkness);
  return lerpHex(night, day, smoothstep(0, 1, daylight));
}

/** Copies every value the rig reads (nested objects are reused, nothing is allocated). */
export function copyEnvironmentState(from: EnvironmentState, to: EnvironmentState): EnvironmentState {
  to.mode = from.mode;
  to.preference = from.preference;
  to.minutesOfDay = from.minutesOfDay;
  to.hour = from.hour;
  to.minute = from.minute;
  to.normalizedTimeOfDay = from.normalizedTimeOfDay;
  to.period = from.period;
  to.periodProgress = from.periodProgress;
  to.daylight = from.daylight;
  to.night = from.night;
  to.sunElevation = from.sunElevation;
  to.moonElevation = from.moonElevation;
  Object.assign(to.sunDirection, from.sunDirection);
  Object.assign(to.moonDirection, from.moonDirection);
  Object.assign(to.moonSkyDirection, from.moonSkyDirection);
  Object.assign(to.transition, from.transition);
  to.keyLight = from.keyLight;
  const { sunDirection, ...lighting } = from.lighting;
  Object.assign(to.lighting, lighting);
  Object.assign(to.lighting.sunDirection, sunDirection);
  to.shadowStrength = from.shadowStrength;
  Object.assign(to.sky, from.sky);
  Object.assign(to.fog, from.fog);
  to.exposure = from.exposure;
  Object.assign(to.clouds, from.clouds);
  Object.assign(to.emissive, from.emissive);
  to.connectionGlow = from.connectionGlow;
  Object.assign(to.water, from.water);
  Object.assign(to.activity, from.activity);
  return to;
}

/**
 * Layers the weather over a time-of-day state, writing into `out` (which may
 * not be `base`). `boardClearance` is the farthest distance from the camera to
 * any puzzle-critical point: fog never starts before it, so islands, ports,
 * empty cells and connections always keep full contrast.
 */
export function composeWeather(base: EnvironmentState, w: WeatherParams, flash: number, boardClearance: number, out: EnvironmentState, sky: WeatherSky = createWeatherSky()): EnvironmentState {
  copyEnvironmentState(base, out);
  const c = clamp01(w.cloudCoverage);
  const d = clamp01(w.cloudDarkness);
  const a = clamp01(w.sunAttenuation);
  const f = clamp01(w.fogDensity);
  const r = clamp01(w.rainIntensity);
  const wet = clamp01(w.wetness);
  const day = base.daylight;
  const fl = clamp01(flash);
  const oc = overcastTone(day, d);

  // ---- Light: clouds block the key light; the sky dome scatters part of it back as soft ambient light.
  const key = out.lighting;
  const blocked = base.lighting.sunIntensity * 0.82 * a;
  key.sunIntensity = base.lighting.sunIntensity - blocked;
  key.sunColor = desaturateHex(base.lighting.sunColor, 0.55 * c);
  const ambient = base.lighting.hemisphereIntensity * w.ambient + blocked * 0.32 + fl * 0.45;
  // Night storms stay readable: never below (almost) the clear-night ambient.
  key.hemisphereIntensity = Math.max(ambient, base.lighting.hemisphereIntensity * NIGHT_AMBIENT_FLOOR);
  key.skyColor = lerpHex(base.lighting.skyColor, lerpHex(oc, 0xdfe6ee, fl), 0.5 * c);
  key.groundColor = scaleHex(base.lighting.groundColor, 1 - 0.12 * wet);
  key.fillColor = desaturateHex(base.lighting.fillColor, 0.4 * c);
  key.fillIntensity = base.lighting.fillIntensity * (1 + 0.25 * a);
  out.shadowStrength = base.shadowStrength * (1 - 0.75 * a);

  // ---- Sky: overcast greys over the time-of-day gradient; warm horizon kept for golden-hour clearing.
  const m = Math.min(0.92, 0.72 * c + 0.12 * d);
  const haze = clamp01(0.75 * f + 0.25 * r);
  const hazeTone = lerpHex(oc, day > 0.3 ? 0xd8dee4 : 0x46506a, 0.55);
  const s = out.sky;
  s.zenith = lerpHex(base.sky.zenith, oc, m);
  s.horizon = lerpHex(lerpHex(base.sky.horizon, lerpHex(oc, 0xe3e8ec, 0.3 * day), m * 0.9), hazeTone, haze * 0.6);
  s.warm = lerpHex(base.sky.warm, oc, m * 0.7);
  s.deep = lerpHex(lerpHex(base.sky.deep, scaleHex(oc, 0.92), m), hazeTone, haze * 0.65);
  s.abyss = lerpHex(lerpHex(base.sky.abyss, scaleHex(oc, 0.78), m), hazeTone, haze * 0.5);
  s.sunGlow = base.sky.sunGlow * (1 - 0.9 * a);
  s.moonGlow = base.sky.moonGlow * (1 - 0.9 * c) * (1 - 0.5 * r);
  s.stars = base.sky.stars * (1 - c) * (1 - c);
  if (fl > 0) {
    s.zenith = lerpHex(s.zenith, 0xc9d3ea, fl * 0.35);
    s.deep = lerpHex(s.deep, 0xb9c4de, fl * 0.3);
  }

  // ---- Fog: thickens the void and the distant scenery, never the board.
  const clearance = Math.max(0, boardClearance) + FOG_BOARD_MARGIN;
  out.fog.color = lerpHex(base.fog.color, s.deep, clamp01(0.6 * c + 0.8 * f));
  out.fog.near = Math.max(clearance, base.fog.near * (1 - 0.55 * f - 0.15 * r));
  out.fog.far = Math.max(out.fog.near + 35, base.fog.far * (1 - 0.6 * f - 0.2 * r));
  out.exposure = base.exposure * (1 - 0.06 * d + 0.03 * f);

  // ---- Winter: cool light, snow-bright ground bounce, pale cold haze. Never darker than the clear-night readability floor.
  const sn = clamp01(0.55 * w.snowIntensity + 0.45 * w.snowCover);
  if (sn > 0) {
    key.sunColor = lerpHex(key.sunColor, 0xd4e3ff, 0.55 * sn);
    key.skyColor = lerpHex(key.skyColor, 0xbcd2ee, 0.4 * sn);
    key.groundColor = lerpHex(key.groundColor, day > 0.3 ? 0xdde8f6 : 0x56688a, 0.55 * w.snowCover);
    key.fillColor = lerpHex(key.fillColor, 0xbcd0ee, 0.35 * sn);
    // Snow throws light back: a little extra ambient at night, so snowfall stays readable then too.
    key.hemisphereIntensity += 0.12 * w.snowCover * (1 - day);
    out.fog.color = lerpHex(out.fog.color, day > 0.3 ? 0xdbe5f1 : 0x3a4968, 0.4 * sn);
    out.water.tint = lerpHex(out.water.tint, 0xa9c8e0, 0.3 * sn);
  }

  // ---- Cloud banks darken in storms; lightning lights them from inside.
  out.clouds.color = lerpHex(base.clouds.color, scaleHex(oc, 0.95), 0.85 * d + 0.2 * c);
  out.clouds.emissive = lerpHex(base.clouds.emissive, 0xdfe6f5, fl);
  out.clouds.emissiveIntensity = base.clouds.emissiveIntensity * (1 - 0.6 * d) + fl * 0.6;

  // ---- Lights come on early under heavy cloud; resource connections stay readable.
  const gloom = a * smoothstep(0.2, 0.8, day);
  for (const group of EMISSIVE_GROUPS) out.emissive[group] = base.emissive[group];
  out.emissive.windows = base.emissive.windows + 0.45 * gloom * c;
  out.emissive.streetlights = base.emissive.streetlights + 0.6 * smoothstep(0.5, 0.8, a) * day;
  out.connectionGlow = base.connectionGlow + 0.25 * a;

  // ---- Water: greyer reflections and duller glints under cloud; moon glitter fades behind it.
  out.water.sky = lerpHex(base.water.sky, oc, 0.7 * c);
  out.water.specular = scaleHex(base.water.specular, 1 - 0.8 * a);
  out.water.tint = desaturateHex(base.water.tint, 0.35 * c);
  out.water.glow = base.water.glow * (1 - 0.35 * c);

  // ---- Activity metadata (Phase 7C/7F): rain quietens birds and outdoor life.
  out.activity.birdsong = base.activity.birdsong * (1 - 0.85 * r) * (1 - 0.7 * sn);
  out.activity.nocturnalWildlife = base.activity.nocturnalWildlife * (1 - 0.7 * r) * (1 - 0.4 * sn);
  out.activity.npcActivity = base.activity.npcActivity * (1 - 0.5 * r);
  out.activity.vehicleActivity = base.activity.vehicleActivity * (1 - 0.2 * r);

  sky.coverage = c;
  sky.darkness = d;
  sky.haze = haze;
  sky.flash = fl;
  // A rainbow needs sunshine behind the viewer and a sun lower than ~40°.
  sky.rainbow = clamp01(w.rainbow) * smoothstep(0.15, 0.45, day) * (1 - smoothstep(0.6, 0.78, Math.sin(base.sunElevation))) * (1 - 0.8 * r) * (1 - a);
  return out;
}
