import * as THREE from 'three';

/**
 * Shared uniform objects for every weather-aware shader (Phase 7D). One write
 * here updates every material that references them, so weather costs a few
 * scalar writes per frame no matter how many islands, trees or water bodies
 * there are. No shader is recompiled when values change.
 */
export const WEATHER_UNIFORMS = {
  rooms: { value: Array.from({length:12},()=>new THREE.Vector4()) },
  roomAxes: { value: Array.from({length:12},()=>new THREE.Vector4()) },
  roomCount: { value: 0 },
  /** Unit wind direction (toward) in world XZ. */
  windDir: { value: new THREE.Vector2(1, 0) },
  /** Effective wind strength 0‒~1.3 (gusts included, reduced-motion damped). */
  windStrength: { value: 0.2 },
  /** Accumulated sway phase; advances faster in strong wind (no phase jumps when wind changes). */
  windPhase: { value: 0 },
  /** Accumulated particle clock (slowed under reduced motion). */
  particleTime: { value: 0 },
  /** World-space wind vector scaled by strength, plus gust in y (particles). */
  windVector: { value: new THREE.Vector3(0.2, 0, 0) },
  /** Rainfall 0‒1 as seen on water (rings) and surfaces. */
  rain: { value: 0 },
  /** Snow lying on up-facing surfaces 0‒1 (one shared value: every snow-aware material follows it, no recompile). */
  snowCover: { value: 0 },
  /** A sheltered vertical cylinder in world space (x, z, radius, on): no rain or snow falls inside it (the tower's room and lobby). */
  shelter: { value: new THREE.Vector4(0, 0, 0, 0) },
  /** The shelter's lowest and highest world height. */
  shelterY: { value: new THREE.Vector2(0, 0) },
  /** Water chop 0‒1. */
  chop: { value: 0 },
  /** Water detail 0‒1 from the quality tier (rain-ring layers, chop octave). */
  waterDetail: { value: 1 },
  /** Approximate ambient light colour for unlit particles (smoke, mist, rain). */
  light: { value: new THREE.Color(1, 1, 1) },
  /** Reflected sky colour for puddles (mirrors the water sky). */
  sky: { value: new THREE.Color(0xd4e6f2) },
};

/**
 * CPU-side multipliers read by cosmetic machinery animators. They never touch
 * the resource simulation: turbines spin faster in wind, electricity does not change.
 */
export const WEATHER_FIELD = {
  /** Wind-turbine rotor speed multiplier (≈1 in a light breeze). */
  turbine: 1,
};

/** Maps an effective wind strength to the turbine speed multiplier (cosmetic). */
export function turbineSpeedFor(effectiveWind: number): number {
  return Math.min(2.4, Math.max(0.45, 0.55 + 1.9 * effectiveWind));
}
