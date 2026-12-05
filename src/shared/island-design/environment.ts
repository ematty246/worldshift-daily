/**
 * Environment interfaces prepared in Phase 7A for later subphases. Nothing
 * here animates by itself: Phase 7B (day/night) and 7D (weather) will drive
 * these values; today they hold the existing late-morning look.
 */

/** Lighting rig parameters. The default reproduces the pre-7A lighting exactly. */
export type EnvironmentLighting = {
  readonly sunColor: number;
  readonly sunIntensity: number;
  /** Direction toward the sun (normalised by the renderer). */
  readonly sunDirection: { readonly x: number; readonly y: number; readonly z: number };
  readonly skyColor: number;
  readonly groundColor: number;
  readonly hemisphereIntensity: number;
  readonly fillColor: number;
  readonly fillIntensity: number;
  /** Multiplier applied to every emissive group on top of restoration glow (1 = unchanged). */
  readonly emissiveBoost: number;
};

export const DEFAULT_LIGHTING: EnvironmentLighting = {
  sunColor: 0xffeccc,
  sunIntensity: 2.45,
  sunDirection: { x: 0.6, y: 0.58, z: 0.52 },
  skyColor: 0xd2e2f2,
  groundColor: 0x8d7c66,
  hemisphereIntensity: 1.2,
  fillColor: 0xb4c9ee,
  fillIntensity: 0.4,
  emissiveBoost: 1,
};

/** Surface response to weather; 0 = dry. */
export type SurfaceWeather = { readonly wetness: number; readonly wind: number };

export const CALM_WEATHER: SurfaceWeather = { wetness: 0, wind: 1 };

/** Wet surfaces get glossier and slightly darker. Pure so it can be tested. */
export function wetSurface(roughness: number, wetness: number): { roughness: number; darken: number } {
  const w = Math.min(1, Math.max(0, wetness));
  return { roughness: roughness * (1 - 0.55 * w), darken: 1 - 0.22 * w };
}
