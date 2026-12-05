import * as THREE from 'three';
import type { CivilWeather } from '../../shared/civilization/civil-schedule';
import type { GraphicsQuality } from '../../shared/island-design/detail-levels';
import { WeatherController, type ThunderEvent, type WeatherOverride, type WeatherState } from '../../shared/weather/weather-controller';
import { effectStrengths, type EffectConditions } from '../../shared/weather/weather-effects';
import { describeWeather, type CinematicAtmosphereHooks, type EnvironmentalAudioHooks, type EnvironmentalAudioSnapshot, type WeatherDiagnostics, type WeatherIndicator } from '../../shared/weather/weather-hooks';
import { WEATHER_BUDGETS, type WeatherBudget } from '../../shared/weather/weather-presets';
import type { WeatherClock } from '../../shared/weather/weather-schedule';
import { smoothstep, type WeatherMode, type WeatherOptions } from '../../shared/weather/weather-types';
import type { IslandView } from '../islands/IslandView';
import type { FrameInfo, Updatable } from '../systems/AnimationSystem';
import type { Atmosphere } from '../world/Atmosphere';
import type { EnvironmentRig } from '../world/EnvironmentRig';
import { IslandEffects } from './IslandEffects';
import { MistLayer } from './MistLayer';
import { RainRenderer } from './RainRenderer';
import { SnowRenderer } from './SnowRenderer';
import { WEATHER_FIELD, WEATHER_UNIFORMS, turbineSpeedFor } from './WeatherUniforms';

export type WeatherSystemTargets = {
  readonly scene: THREE.Scene;
  readonly rig: EnvironmentRig;
  readonly atmosphere: Atmosphere;
  readonly views: ReadonlyMap<string, IslandView>;
  readonly camera: () => THREE.Camera;
};

export type WeatherSystemOptions = {
  readonly mode: WeatherMode;
  readonly options: WeatherOptions;
  readonly quality: GraphicsQuality;
  readonly reducedMotion: boolean;
  /** Epoch milliseconds; injected so verification can drive the schedule. */
  readonly clock?: WeatherClock;
};

/** Horizontal reach of the board from the world centre plus its tallest point: fog starts beyond camera distance + this. */
const BOARD_REACH = 14;
/** Rig re-application rate while the weather is changing (the change itself is smooth). */
const APPLY_INTERVAL = 1 / 12;
const WIND_STEP = 0.05;
const WET_STEP = 0.02;

type IslandEntry = { view: IslandView; effects: IslandEffects; wind: number; wet: number; far: boolean; tick: number };

/**
 * Phase 7D dynamic weather. Owns the weather controller and drives every
 * weather-aware part of the scene through shared uniforms and a handful of
 * meshes (rain, below-board mist, one effects mesh per island). Entirely
 * cosmetic: nothing here is read by puzzles, scores, restoration, deadlines or
 * leaderboards, and resource production never changes.
 */
export class WeatherSystem implements Updatable, CinematicAtmosphereHooks, EnvironmentalAudioHooks {
  readonly controller: WeatherController;
  private readonly rain = new RainRenderer();
  private readonly snow = new SnowRenderer();
  private readonly mist = new MistLayer();
  private readonly islands: IslandEntry[] = [];
  private budget: WeatherBudget;
  private tier: GraphicsQuality;
  /** Phase 7H: adaptive scale applied to particle budgets (1 = full budget). */
  private budgetScale = 1;
  private applyTimer = 0;
  private lastClearance = -1;
  private dirty = true;
  private updateMs = 0;
  private readonly light = new THREE.Color(1, 1, 1);
  private readonly mistColor = new THREE.Color();
  private readonly civil: { rain: number; storm: number; snow: number } = { rain: 0, storm: 0, snow: 0 };
  private readonly audio: EnvironmentalAudioSnapshot = { rain: 0, snow: 0, wind: 0, gust: 0, waterfalls: {}, industry: {}, period: 'afternoon', night: 0 };
  private readonly conditions: { -readonly [K in keyof EffectConditions]: EffectConditions[K] } = {
    archetype: 'residential',
    level: 0,
    daylight: 1,
    night: 0,
    rain: 0,
    wind: 0,
    wetness: 0,
    fog: 0,
    intensity: 1,
    particles: true,
    decorative: true,
    reducedMotion: false,
  };

  constructor(
    private readonly targets: WeatherSystemTargets,
    options: WeatherSystemOptions,
  ) {
    this.controller = new WeatherController({ clock: options.clock ?? (() => Date.now()), mode: options.mode, options: options.options, reducedMotion: options.reducedMotion });
    this.tier = options.quality;
    this.budget = WEATHER_BUDGETS[options.quality];
    targets.scene.add(this.rain.mesh, this.snow.mesh, this.mist.mesh);
    for (const view of targets.views.values()) {
      const effects = new IslandEffects(view.blueprint, view.trees, view.state.seed);
      view.float.add(effects.mesh);
      this.islands.push({ view, effects, wind: -1, wet: -1, far: false, tick: 0 });
    }
    this.setQuality(options.quality);
    this.push(true);
  }

  get state(): WeatherState {
    return this.controller.state;
  }

  setMode(mode: WeatherMode): void {
    this.controller.setMode(mode);
    this.dirty = true;
  }

  setOptions(options: Partial<WeatherOptions>): void {
    this.controller.setOptions(options);
    this.dirty = true;
  }

  setReducedMotion(reduced: boolean): void {
    this.controller.setReducedMotion(reduced);
    this.dirty = true;
  }

  setQuality(quality: GraphicsQuality): void {
    this.tier = quality;
    this.budget = WEATHER_BUDGETS[quality];
    WEATHER_UNIFORMS.waterDetail.value = this.budget.waterDetail;
    this.dirty = true;
  }

  /** Phase 7H: scales particle budgets (0.25‒1) without touching weather itself. */
  setBudgetScale(scale: number): void {
    this.budgetScale = Math.min(1, Math.max(0.25, scale));
    this.dirty = true;
  }

  /** Tab visible again or page restored: re-read the schedule; any change glides. */
  resync(): void {
    this.controller.resync();
  }

  /** Jumps straight to the target weather (start-up and verification). */
  settle(): void {
    this.controller.settle();
    this.push(true);
  }

  setAtmosphereOverride(override: WeatherOverride | null): void {
    this.controller.setOverride(override);
  }

  onThunder(listener: (event: ThunderEvent) => void): () => void {
    return this.controller.onThunder(listener);
  }

  subscribe(listener: (state: WeatherState) => void): () => void {
    return this.controller.subscribe(listener);
  }

  indicator(): WeatherIndicator {
    return describeWeather(this.controller.state);
  }

  /** Rain and storm levels for the civilization's cosmetic shelter behaviour. */
  civilWeather(): CivilWeather {
    return this.civil;
  }

  audioSnapshot(): Readonly<EnvironmentalAudioSnapshot> {
    const s = this.controller.state;
    const env = this.targets.rig.composedState;
    this.audio.rain = s.params.rainIntensity;
    this.audio.snow = s.params.snowIntensity;
    this.audio.wind = s.params.windSpeed;
    this.audio.gust = s.gust;
    this.audio.period = env.period;
    this.audio.night = env.night;
    for (const { view } of this.islands) {
      const level = view.getLevel();
      if (view.state.archetype === 'water' || view.state.archetype === 'forest') this.audio.waterfalls[view.id] = smoothstep(0, 3, level);
      if (view.state.archetype === 'factory' || view.state.archetype === 'power') this.audio.industry[view.id] = smoothstep(0.6, 2.4, level);
    }
    return this.audio;
  }

  /** Phase 7E.1: switches rain to the close, human-scale volume while the camera is at ground level. */
  setCloseUp(closeUp: boolean): void {
    this.rain.setCloseUp(closeUp);
    this.snow.setCloseUp(closeUp);
  }

  /**
   * Roofs over a vertical cylinder of the world (Haven's observation room and lobby): no rain or snow falls inside it, while
   * the weather outside stays visible through the windows. Pass null to take the shelter away.
   */
  setShelter(shelter: { readonly x: number; readonly z: number; readonly radius: number; readonly minY: number; readonly maxY: number } | null): void {
    if (shelter) {
      WEATHER_UNIFORMS.shelter.value.set(shelter.x, shelter.z, shelter.radius, 1);
      WEATHER_UNIFORMS.shelterY.value.set(shelter.minY, shelter.maxY);
    } else {
      WEATHER_UNIFORMS.shelter.value.w = 0;
    }
  }

  update(frame: FrameInfo): void {
    const start = performance.now();
    const changed = this.controller.update(frame.dt);
    const s = this.controller.state;
    const p = s.params;
    const reduced = s.reducedMotion;
    const intensity = s.options.intensity;

    // ---- Shared uniforms: one write each, every material follows.
    const wind = s.effectiveWind;
    WEATHER_UNIFORMS.windDir.value.set(s.windX, s.windZ);
    WEATHER_UNIFORMS.windStrength.value = wind * (0.35 + 0.65 * intensity) * (reduced ? 0.5 : 1);
    WEATHER_UNIFORMS.windPhase.value += frame.dt * (0.55 + 1.5 * wind) * (reduced ? 0.25 : 1);
    WEATHER_UNIFORMS.particleTime.value += frame.dt * (reduced ? 0.3 : 1);
    WEATHER_UNIFORMS.windVector.value.set(s.windX * wind * 0.9, s.gust, s.windZ * wind * 0.9);
    WEATHER_UNIFORMS.rain.value = p.rainIntensity * (0.3 + 0.7 * intensity);
    // Snow cover grows and melts through the controller's slow follow; the intensity setting scales how deep it lies.
    WEATHER_UNIFORMS.snowCover.value = p.snowCover * (0.4 + 0.6 * intensity);
    WEATHER_UNIFORMS.chop.value = Math.min(1, p.waterDisturbance * (0.4 + 0.6 * intensity) * (reduced ? 0.4 : 1) + s.gust * 0.08);
    WEATHER_FIELD.turbine = turbineSpeedFor(wind);

    // ---- Lighting/sky composition (throttled while changing; every frame during a lightning glow).
    const camera = this.targets.camera();
    const clearance = camera.position.length() + BOARD_REACH;
    this.applyTimer += frame.dt;
    const clearanceMoved = Math.abs(clearance - this.lastClearance) > 1;
    if (this.dirty || s.flash > 0 || clearanceMoved || (changed && this.applyTimer >= APPLY_INTERVAL)) this.push(false, clearance);

    // ---- Islands: wind sway and wetness on materials (quantised), effect strengths per frame (far islands less often).
    this.civil.rain = p.rainIntensity;
    this.civil.storm = this.controller.stormFactor();
    this.civil.snow = p.snowIntensity;
    const env = this.targets.rig.composedState;
    const c = this.conditions;
    c.daylight = env.daylight;
    c.night = env.night;
    c.rain = p.rainIntensity;
    c.wind = wind;
    c.wetness = p.wetness;
    c.fog = p.fogDensity;
    c.intensity = intensity;
    c.particles = s.options.particles;
    c.decorative = this.budget.decorative;
    c.reducedMotion = reduced;
    const windScale = (0.55 + 1.6 * wind) * (0.4 + 0.6 * intensity) * (reduced ? 0.3 : 1);
    const qWind = Math.round(windScale / WIND_STEP) * WIND_STEP;
    const qWet = Math.round(p.wetness / WET_STEP) * WET_STEP;
    const tierIndex = this.tier === 'low' ? 0 : this.tier === 'medium' ? 1 : 2;
    const eye = camera.position;
    for (const entry of this.islands) {
      const { view, effects } = entry;
      if (entry.wind !== qWind || entry.wet !== qWet) {
        entry.wind = qWind;
        entry.wet = qWet;
        view.setWeather(qWind, qWet);
      }
      const far = eye.distanceTo(view.root.position) > this.budget.detailDistance;
      entry.tick += 1;
      if (far && entry.far && !this.dirty && entry.tick % 3 !== 0) continue;
      entry.far = far;
      const full = effects.tierCounts[tierIndex] ?? 0;
      const near = Math.round(full * (0.4 + 0.6 * this.budgetScale));
      effects.setDrawCount(far ? Math.min(near, effects.tierCounts[0]) : near);
      c.archetype = view.state.archetype;
      c.level = view.getLevel();
      effectStrengths(c, effects.levels);
      effects.refreshVisibility();
    }

    // ---- Rain and below-board mist.
    const rainCount = this.budget.rainDrops * this.budgetScale * p.rainIntensity * intensity * (s.options.particles ? 1 : 0) * (reduced ? 0.45 : 1);
    this.rain.update(camera, rainCount, p.rainIntensity, s.windX, s.windZ, wind, this.light);
    // Snow: one instanced draw. Same budget rules as rain: quality tier, adaptive scale, particle preference, reduced motion.
    const snowCount = this.budget.snowFlakes * this.budgetScale * p.snowIntensity * (0.35 + 0.65 * intensity) * (s.options.particles ? 1 : 0) * (reduced ? 0.45 : 1);
    this.snow.update(camera, snowCount, p.snowIntensity, s.windX, s.windZ, wind, this.light);
    const mistOpacity = Math.min(0.75, 0.05 * p.cloudCoverage + 0.6 * p.fogDensity + 0.16 * p.rainIntensity + 0.12 * p.wetness * (1 - p.rainIntensity));
    this.mistColor.setHex(env.fog.color);
    this.mist.update(frame.dt, this.budget.mistBanks, mistOpacity * (0.5 + 0.5 * intensity), this.mistColor, reduced);

    this.dirty = false;
    const elapsed = performance.now() - start;
    this.updateMs = this.updateMs === 0 ? elapsed : this.updateMs * 0.95 + elapsed * 0.05;
  }

  /** Writes the weather into the environment rig, the sky and the shared light colours. */
  private push(force: boolean, clearance = this.targets.camera().position.length() + BOARD_REACH): void {
    const s = this.controller.state;
    const rig = this.targets.rig;
    rig.setWeather(s.params, s.flash, clearance);
    this.lastClearance = clearance;
    this.applyTimer = 0;
    rig.ambientLight(this.light);
    WEATHER_UNIFORMS.light.value.copy(this.light);
    WEATHER_UNIFORMS.sky.value.setHex(rig.composedState.water.sky);
    this.targets.atmosphere.applyWeather(rig.weatherSky, s.windX, s.windZ, s.effectiveWind, this.budget.skyClouds);
    if (force) for (const entry of this.islands) entry.wind = -1;
  }

  /** Phase 7H diagnostics. */
  stats(): WeatherDiagnostics & { condition: string; target: string; mode: string; flash: number; rainVisible: boolean } {
    let particles = 0;
    let marks = 0;
    let drawCalls = 0;
    for (const { effects } of this.islands) {
      particles += effects.drawCount;
      marks += effects.marks;
      if (effects.mesh.visible) drawCalls += 1;
    }
    if (this.rain.mesh.visible) drawCalls += 1;
    if (this.snow.mesh.visible) drawCalls += 1;
    if (this.mist.mesh.visible) drawCalls += 1;
    const s = this.controller.state;
    return {
      tier: this.tier,
      rainDrops: this.rain.mesh.visible ? this.rain.drawCount : 0,
      islandParticles: particles,
      surfaceMarks: marks,
      mistBanks: this.mist.mesh.visible ? this.mist.mesh.count : 0,
      drawCalls,
      updateMs: +this.updateMs.toFixed(3),
      condition: s.condition,
      target: s.target,
      mode: s.preference,
      flash: s.flash,
      rainVisible: this.rain.mesh.visible,
    };
  }

  /** Mean CPU time of the weather update over the next `frames` frames (verification). */
  profile(frames: number): Promise<{ meanMs: number; frames: number }> {
    const samples: number[] = [];
    return new Promise((resolve) => {
      const tick = (): void => {
        samples.push(this.updateMs);
        if (samples.length >= frames) resolve({ meanMs: +(samples.reduce((a, b) => a + b, 0) / samples.length).toFixed(3), frames });
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  }

  dispose(): void {
    this.rain.dispose();
    this.snow.dispose();
    this.mist.dispose();
    for (const entry of this.islands) entry.effects.dispose();
    this.islands.length = 0;
  }
}
