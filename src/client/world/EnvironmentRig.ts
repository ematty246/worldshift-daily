import * as THREE from 'three';
import { EMISSIVE_GROUPS, type EmissiveGroup } from '../../shared/island-design/blueprint-types';
import { ENVIRONMENT_QUALITY, createEnvironmentState, type EnvironmentQualityPolicy, type EnvironmentState } from '../../shared/environment/environment-state';
import { composeWeather, copyEnvironmentState, createWeatherSky, type WeatherSky } from '../../shared/weather/weather-compose';
import type { WeatherParams } from '../../shared/weather/weather-types';
import { EnvironmentController } from '../../shared/environment/environment-controller';
import { deviceLocalClock, type EnvironmentTimeMode } from '../../shared/environment/time-of-day';
import type { GraphicsQuality } from '../../shared/island-design/detail-levels';
import type { IslandView } from '../islands/IslandView';
import { applyWaterEnvironment } from '../islands/WaterShaders';
import type { FrameInfo, Updatable } from '../systems/AnimationSystem';
import type { SharedMaterials } from '../utils/MaterialPool';
import type { Atmosphere } from './Atmosphere';
import type { WorldLighting } from './WorldLighting';

export type EnvironmentRigTargets = {
  readonly scene: THREE.Scene;
  readonly renderer: THREE.WebGLRenderer;
  readonly lighting: WorldLighting;
  readonly atmosphere: Atmosphere;
  readonly shared: SharedMaterials;
  readonly views: () => Iterable<IslandView>;
};

export type EnvironmentRigOptions = {
  readonly mode: EnvironmentTimeMode;
  readonly reducedMotion: boolean;
  readonly quality: GraphicsQuality;
};

/** Emissive boosts are applied in steps this fine; anything smaller is invisible and not worth a material refresh. */
const BOOST_STEP = 0.01;

/**
 * Applies the time-of-day environment to the scene. It reuses the existing
 * light rig, sky dome, fog, island emissive groups and water uniforms – nothing
 * is created per frame and no shader is recompiled (only uniforms and colours
 * are written). Gameplay never reads this; it is visual only.
 */
export class EnvironmentRig implements Updatable {
  readonly controller: EnvironmentController;
  private policy: EnvironmentQualityPolicy;
  private readonly appliedBoost = new Map<EmissiveGroup, number>();
  private readonly clearColor = new THREE.Color();
  private frameBoost = 0;
  private darkSky = false;
  /** Time of day with the weather layered on (Phase 7D); what is actually applied. */
  private readonly composed: EnvironmentState = createEnvironmentState();
  /** Sky values the time-of-day state has no slot for (coverage, haze, rainbow, flash). */
  readonly weatherSky: WeatherSky = createWeatherSky();
  private weather: { params: WeatherParams; flash: number; clearance: number } | null = null;
  private readonly lightColor = new THREE.Color();

  constructor(
    private readonly targets: EnvironmentRigTargets,
    options: EnvironmentRigOptions,
  ) {
    this.policy = ENVIRONMENT_QUALITY[options.quality];
    this.controller = new EnvironmentController({ clock: () => deviceLocalClock(), mode: options.mode, reducedMotion: options.reducedMotion });
    this.apply();
  }

  /** The time-of-day state (local clock). Weather-independent. */
  get state(): EnvironmentState {
    return this.controller.state;
  }

  /** The environment as displayed: time of day with the current weather composed on top. */
  get composedState(): EnvironmentState {
    return this.composed;
  }

  /**
   * Phase 7D: layers weather over the time of day. `clearance` is the farthest
   * camera-to-board distance; fog never starts before it. Re-applies at once.
   */
  setWeather(params: WeatherParams, flash: number, clearance: number): void {
    this.weather = { params, flash, clearance };
    this.apply();
  }

  /** Approximate ambient light colour of the displayed environment (for unlit particles). */
  ambientLight(target: THREE.Color): THREE.Color {
    const l = this.composed.lighting;
    target.setHex(l.skyColor).multiplyScalar(l.hemisphereIntensity * 0.55);
    this.lightColor.setHex(l.sunColor).multiplyScalar(l.sunIntensity * 0.2);
    target.add(this.lightColor);
    // Mostly neutral: particles take the scene's brightness and only a hint of its tint.
    const lum = target.r * 0.2126 + target.g * 0.7152 + target.b * 0.0722;
    target.lerp(this.lightColor.setRGB(lum, lum, lum), 0.65);
    const max = Math.max(target.r, target.g, target.b);
    if (max > 1.15) target.multiplyScalar(1.15 / max);
    return target;
  }

  setMode(mode: EnvironmentTimeMode): void {
    this.controller.setMode(mode);
    this.apply();
  }

  /**
   * Phase 7E.1: camera-local readability aid for ground-level views at night
   * (a gentle exposure lift). It never changes the time of day, the sky
   * state, lighting or saved preferences, and returns to 1 when the camera
   * leaves the island.
   */
  private viewAssist = 1;

  setViewAssist(boost: number): void {
    const next = Math.min(1.6, Math.max(1, boost));
    if (Math.abs(next - this.viewAssist) < 1e-3) return;
    this.viewAssist = next;
    this.targets.renderer.toneMappingExposure = this.composed.exposure * next;
  }

  /** Darkness of the current scene (0 day → 1 night), for the view assist. */
  get night(): number {
    return this.composed.night;
  }

  setReducedMotion(reduced: boolean): void {
    this.controller.setReducedMotion(reduced);
    this.apply();
  }

  setQuality(quality: GraphicsQuality): void {
    this.policy = ENVIRONMENT_QUALITY[quality];
    this.apply();
  }

  /** Tab visible again, window focused, page restored, or islands rebuilt: re-read the device clock now. */
  resync(): void {
    this.controller.resync();
    this.apply();
  }

  update(frame: FrameInfo): void {
    if (this.controller.update(frame.dt)) this.apply();
  }

  /** Writes the current state into every target. Safe to call at any time. */
  apply(): void {
    const { scene, renderer, lighting, atmosphere, shared, views } = this.targets;
    const base = this.controller.state;
    const state = this.weather ? composeWeather(base, this.weather.params, this.weather.flash, this.weather.clearance, this.composed, this.weatherSky) : copyEnvironmentState(base, this.composed);
    lighting.applyEnvironment(state.lighting, state.shadowStrength, this.policy.nightLift * state.night);
    this.clearColor.setHex(state.fog.color);
    renderer.setClearColor(this.clearColor, 1);
    renderer.toneMappingExposure = state.exposure * this.viewAssist;
    if (scene.fog instanceof THREE.Fog) {
      scene.fog.color.copy(this.clearColor);
      scene.fog.near = state.fog.near;
      scene.fog.far = state.fog.far;
    }
    atmosphere.applyEnvironment(state, this.policy.starDensity);
    applyWaterEnvironment({ ...state.water, lightDirection: state.lighting.sunDirection });
    shared.setGlowScale(state.connectionGlow);
    // Text drawn straight onto the sky switches to a light treatment after dusk (with hysteresis, so it never flickers).
    const dark = this.darkSky ? state.night > 0.25 : state.night > 0.4;
    if (dark !== this.darkSky) {
      this.darkSky = dark;
      document.documentElement.dataset['sky'] = dark ? 'dark' : 'light';
    }
    for (const group of EMISSIVE_GROUPS) {
      const boost = Math.round(state.emissive[group] / BOOST_STEP) * BOOST_STEP;
      if (this.appliedBoost.get(group) === boost) continue;
      this.appliedBoost.set(group, boost);
      for (const view of views()) view.setEmissiveBoost(group, boost);
    }
    this.frameBoost += 1;
  }

  dispose(): void {
    delete document.documentElement.dataset['sky'];
  }

  /** Number of times the environment was applied (verification and profiling). */
  get applyCount(): number {
    return this.frameBoost;
  }
}
