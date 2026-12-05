import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { BELOW_BOARD_CEILING } from '../atmosphere-layout.ts';
import { activityLevel, weatherActivityFactor } from '../civilization/civil-schedule.ts';
import type { KeyValueStorage } from '../environment/environment-preference.ts';
import { createEnvironmentState, updateEnvironmentState } from '../environment/environment-state.ts';
import { PRESET_MINUTES, TIME_PERIODS } from '../environment/time-of-day.ts';
import { islandBlueprint } from '../island-design/island-blueprints.ts';
import { ISLAND_ARCHETYPES } from '../world-types.ts';
import {
  DEFAULT_WEATHER_OPTIONS,
  DRYING_SECONDS,
  EFFECT_KINDS,
  EFFECT_KIND_COUNT,
  FOG_BOARD_MARGIN,
  LIGHTNING_MIN_INTERVAL,
  NIGHT_AMBIENT_FLOOR,
  SURFACE_LIFT,
  WEATHER_BLOCK_SLOTS,
  WEATHER_BUDGETS,
  WEATHER_CAPACITY,
  WEATHER_CONDITIONS,
  DEFAULT_WEATHER_MODE,
  WEATHER_MODES,
  WEATHER_PARAM_KEYS,
  WEATHER_PARAM_RANGES,
  WEATHER_SLOT_MINUTES,
  WEATHER_STORAGE_KEYS,
  WeatherController,
  composeWeather,
  conditionForSlot,
  createScheduleSample,
  createWeatherParams,
  createWeatherSky,
  describeWeather,
  effectKindIndex,
  effectStrengths,
  lerpWeatherParams,
  loadWeatherPreferences,
  mistBankPlacements,
  nearestCondition,
  parseIntensity,
  parseWeatherMode,
  planFlags,
  planIslandParticles,
  planSurfaceMarks,
  presetFor,
  sampleSchedule,
  saveWeatherMode,
  saveWeatherOptions,
  slotOf,
  type EffectConditions,
  type ThunderEvent,
  type WeatherCondition,
  type WeatherParams,
} from './index.ts';

const SLOT_MS = WEATHER_SLOT_MINUTES * 60_000;
const BASE_TIME = Date.UTC(2026, 11, 3, 12, 0, 0);

function memoryStorage(): KeyValueStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

function fixedClock(start = BASE_TIME): { read: () => number; advance: (ms: number) => void; set: (ms: number) => void } {
  let now = start;
  return {
    read: () => now,
    advance: (ms) => {
      now += ms;
    },
    set: (ms) => {
      now = ms;
    },
  };
}

function assertInRanges(params: WeatherParams, label: string): void {
  for (const key of WEATHER_PARAM_KEYS) {
    const [lo, hi] = WEATHER_PARAM_RANGES[key];
    const v = params[key];
    assert.ok(Number.isFinite(v), `${label}: ${key} is finite`);
    assert.ok(v >= lo - 1e-9 && v <= hi + 1e-9, `${label}: ${key}=${v} outside [${lo}, ${hi}]`);
  }
}

function run(controller: WeatherController, seconds: number, step = 1 / 30): void {
  for (let t = 0; t < seconds; t += step) controller.update(step);
}

void describe('weather schedule', () => {
  void it('is deterministic for a given time and seed', () => {
    const a = createWeatherParams();
    const b = createWeatherParams();
    for (let i = 0; i < 200; i += 1) {
      const t = BASE_TIME + i * 7_919_000;
      const sa = sampleSchedule(t, a);
      const sb = sampleSchedule(t, b);
      assert.deepEqual(a, b);
      assert.equal(sa.condition, sb.condition);
    }
  });

  void it('changes with the seed', () => {
    let differences = 0;
    for (let slot = 0; slot < 300; slot += 1) if (conditionForSlot(slot, 'seed-a') !== conditionForSlot(slot, 'seed-b')) differences += 1;
    assert.ok(differences > 20);
  });

  void it('never jumps between neighbouring instants (continuous across slot boundaries)', () => {
    const prev = createWeatherParams();
    const next = createWeatherParams();
    sampleSchedule(BASE_TIME, prev);
    const step = 5_000;
    for (let t = BASE_TIME + step; t < BASE_TIME + 3 * 24 * 3_600_000; t += step) {
      sampleSchedule(t, next);
      for (const key of WEATHER_PARAM_KEYS) {
        if (key === 'windDirection') continue;
        assert.ok(Math.abs(next[key] - prev[key]) < 0.035, `${key} jumped at ${new Date(t).toISOString()}`);
      }
      Object.assign(prev, next);
    }
  });

  void it('keeps every sampled parameter inside its documented range', () => {
    const p = createWeatherParams();
    for (let i = 0; i < 2000; i += 1) {
      sampleSchedule(BASE_TIME + i * 1_234_567, p);
      assertInRanges(p, `sample ${i}`);
    }
  });

  void it('visits every condition and always follows rain with post-rain', () => {
    const seen = new Set<WeatherCondition>();
    for (let slot = 0; slot < WEATHER_BLOCK_SLOTS * 400; slot += 1) {
      const c = conditionForSlot(slot);
      seen.add(c);
      if (c === 'rain' || c === 'storm') {
        const after = conditionForSlot(slot + 1);
        assert.ok(after === 'rain' || after === 'storm' || after === 'postrain', `slot ${slot}: ${c} then ${after}`);
      }
    }
    for (const c of WEATHER_CONDITIONS) assert.ok(seen.has(c), `${c} never scheduled`);
  });

  void it('dries the ground through post-rain', () => {
    // Find a post-rain slot and compare its start and end wetness.
    let slot = 0;
    while (conditionForSlot(slot) !== 'postrain') slot += 1;
    const early = createWeatherParams();
    const late = createWeatherParams();
    sampleSchedule((slot + 0.5) * SLOT_MS, early);
    sampleSchedule((slot + 0.99) * SLOT_MS, late);
    assert.ok(late.wetness < early.wetness);
    assert.equal(slotOf((slot + 0.5) * SLOT_MS), slot);
  });

  void it('labels the dominant condition', () => {
    const p = createWeatherParams();
    const sample = createScheduleSample();
    sampleSchedule(BASE_TIME, p, sample);
    assert.ok(WEATHER_CONDITIONS.includes(sample.condition));
    assert.ok(sample.blend >= 0 && sample.blend <= 1);
  });
});

void describe('weather parameters and presets', () => {
  void it('every preset is inside the documented ranges and maps back to itself', () => {
    for (const c of WEATHER_CONDITIONS) {
      const p = presetFor(c);
      assertInRanges(p, c);
      assert.equal(nearestCondition(p), c);
    }
  });

  void it('interpolates linearly and wraps the wind direction the short way', () => {
    const a = presetFor('clear');
    const b = presetFor('storm');
    a.windDirection = Math.PI - 0.1;
    b.windDirection = -Math.PI + 0.1;
    const mid = lerpWeatherParams(a, b, 0.5, createWeatherParams());
    assert.ok(Math.abs(mid.rainIntensity - (a.rainIntensity + b.rainIntensity) / 2) < 1e-9);
    assert.ok(Math.abs(Math.abs(mid.windDirection) - Math.PI) < 1e-6, `got ${mid.windDirection}`);
    assert.deepEqual(lerpWeatherParams(a, b, 0, createWeatherParams()), a);
  });

  void it('parses modes defensively', () => {
    for (const mode of WEATHER_MODES) assert.equal(parseWeatherMode(mode), mode);
    assert.equal(parseWeatherMode('hail'), 'clear');
    assert.equal(parseWeatherMode(null), 'clear');
    assert.equal(parseWeatherMode(undefined), 'clear');
  });

  void it('has no Automatic mode: the retired "auto" value migrates to Clear and is not a selectable mode', () => {
    assert.equal(parseWeatherMode('auto'), 'clear');
    assert.ok(!(WEATHER_MODES as readonly string[]).includes('auto'));
    assert.deepEqual([...WEATHER_MODES], ['clear', 'cloudy', 'rain', 'fog', 'storm', 'postrain', 'snow']);
    assert.equal(DEFAULT_WEATHER_MODE, 'clear');
  });
});

void describe('weather controller', () => {
  void it('starts settled on Clear (no fade-in on load or refresh) and never changes by itself', () => {
    const clock = fixedClock();
    const a = new WeatherController({ clock: clock.read });
    const b = new WeatherController({ clock: clock.read });
    assert.deepEqual(a.state.params, b.state.params);
    assert.equal(a.state.preference, 'clear');
    assert.equal(a.state.condition, 'clear');
    assert.equal(a.state.transition.active, false);
    const settled = a.state.params.cloudCoverage;
    // Days of simulated time: a schedule would have moved the weather through rain, fog and storms by now.
    for (let day = 0; day < 3; day += 1) {
      for (let step = 0; step < 48; step += 1) {
        clock.advance(30 * 60 * 1000);
        a.update(0.05);
        assert.equal(a.state.condition, 'clear');
        assert.equal(a.state.target, 'clear');
        assert.equal(a.state.transition.active, false);
      }
    }
    assert.equal(a.state.params.cloudCoverage, settled);
  });

  void it('holds a manually selected weather for days without drifting to another condition', () => {
    const clock = fixedClock();
    const controller = new WeatherController({ clock: clock.read, mode: 'snow' });
    for (let step = 0; step < 96; step += 1) {
      clock.advance(30 * 60 * 1000);
      controller.update(0.05);
      assert.equal(controller.state.condition, 'snow');
      assert.equal(controller.state.target, 'snow');
    }
  });

  void it('glides smoothly from one manual weather to another without snapping', () => {
    const clock = fixedClock();
    const controller = new WeatherController({ clock: clock.read, mode: 'clear' });
    controller.setMode('storm');
    assert.equal(controller.state.mode, 'manual');
    const before = controller.state.params.rainIntensity;
    controller.update(1 / 30);
    const after = controller.state.params.rainIntensity;
    assert.ok(after > before && after < 0.2, 'rain eases in rather than snapping');
    assert.equal(controller.state.transition.active, true);
    run(controller, 30);
    assert.ok(Math.abs(controller.state.params.rainIntensity - presetFor('storm').rainIntensity) < 0.01);
    assert.equal(controller.state.condition, 'storm');
    const stormRain = controller.state.params.rainIntensity;
    controller.setMode('clear');
    assert.equal(controller.state.mode, 'manual');
    controller.update(1 / 30);
    assert.ok(Math.abs(controller.state.params.rainIntensity - stormRain) < 0.05, 'the change back to Clear is a glide, not a snap');
    assert.equal(controller.state.transition.active, true);
  });

  void it('keeps all displayed values in range through arbitrary mode switching', () => {
    const clock = fixedClock();
    const controller = new WeatherController({ clock: clock.read });
    const modes = [...WEATHER_MODES, 'storm', 'clear', 'rain'] as const;
    for (const mode of modes) {
      controller.setMode(mode);
      for (let i = 0; i < 40; i += 1) {
        clock.advance(500);
        controller.update(0.05);
        assertInRanges(controller.state.params, mode);
      }
    }
  });

  void it('wets quickly and dries gradually', () => {
    const clock = fixedClock();
    const controller = new WeatherController({ clock: clock.read, mode: 'clear' });
    controller.setMode('rain');
    run(controller, 6);
    const wetAfter6 = controller.state.params.wetness;
    assert.ok(wetAfter6 > 0.5, `wet after 6 s: ${wetAfter6}`);
    run(controller, 30);
    const soaked = controller.state.params.wetness;
    controller.setMode('clear');
    run(controller, 6);
    const dryAfter6 = controller.state.params.wetness;
    assert.ok(dryAfter6 > soaked * 0.75, `drying is gradual (${soaked} → ${dryAfter6})`);
    run(controller, DRYING_SECONDS * 5);
    assert.ok(controller.state.params.wetness < 0.02);
  });

  void it('applies the effect intensity option and clamps it', () => {
    const controller = new WeatherController({ clock: fixedClock().read, options: { intensity: 4 } });
    assert.equal(controller.state.options.intensity, 1);
    controller.setOptions({ intensity: -1 });
    assert.equal(controller.state.options.intensity, 0);
    controller.setOptions({ intensity: Number.NaN });
    assert.equal(controller.state.options.intensity, 0);
  });

  void it('defaults lightning off: storms never flash unless enabled', () => {
    assert.equal(DEFAULT_WEATHER_OPTIONS.lightning, false);
    const controller = new WeatherController({ clock: fixedClock().read, mode: 'storm' });
    let peak = 0;
    for (let i = 0; i < 30 * 120; i += 1) {
      controller.update(1 / 30);
      peak = Math.max(peak, controller.state.flash);
    }
    assert.equal(peak, 0);
  });

  void it('flashes gently and never faster than the minimum interval when enabled', () => {
    const controller = new WeatherController({ clock: fixedClock().read, mode: 'storm', options: { lightning: true } });
    let peak = 0;
    let rising = false;
    let last = controller.state.flash;
    const starts: number[] = [];
    const dt = 1 / 30;
    for (let i = 0; i < 30 * 300; i += 1) {
      controller.update(dt);
      const f = controller.state.flash;
      peak = Math.max(peak, f);
      if (f > last && !rising) {
        starts.push(i * dt);
        rising = true;
      } else if (f < last) rising = false;
      last = f;
    }
    assert.ok(starts.length >= 2, 'storm produces flashes');
    assert.ok(peak <= 0.6, `peak ${peak}`);
    for (let i = 1; i < starts.length; i += 1) assert.ok((starts[i] ?? 0) - (starts[i - 1] ?? 0) >= LIGHTNING_MIN_INTERVAL - 0.1);
  });

  void it('disables flashes and gusts under reduced motion but keeps thunder hooks', () => {
    const controller = new WeatherController({ clock: fixedClock().read, mode: 'storm', options: { lightning: true }, reducedMotion: true });
    const thunder: ThunderEvent[] = [];
    controller.onThunder((e) => thunder.push(e));
    let peak = 0;
    let gust = 0;
    for (let i = 0; i < 30 * 120; i += 1) {
      controller.update(1 / 30);
      peak = Math.max(peak, controller.state.flash);
      gust = Math.max(gust, controller.state.gust);
    }
    assert.equal(peak, 0);
    assert.equal(gust, 0);
    assert.ok(thunder.length > 0, 'thunder events still reach the audio hooks');
    for (const e of thunder) {
      assert.ok(e.intensity >= 0 && e.intensity <= 1);
      assert.ok(e.delaySeconds >= 0);
    }
  });

  void it('turning reduced motion on mid-flash stops the flash immediately', () => {
    const controller = new WeatherController({ clock: fixedClock().read, mode: 'storm', options: { lightning: true } });
    for (let i = 0; i < 30 * 120 && controller.state.flash === 0; i += 1) controller.update(1 / 30);
    controller.setReducedMotion(true);
    assert.equal(controller.state.flash, 0);
  });

  void it('resyncing after a long hidden period keeps the selected weather (no schedule to catch up with)', () => {
    const clock = fixedClock();
    const controller = new WeatherController({ clock: clock.read, mode: 'rain' });
    clock.advance(5 * 3_600_000);
    controller.resync();
    run(controller, 30);
    assert.equal(controller.state.condition, 'rain');
    assert.ok(Math.abs(controller.state.params.rainIntensity - presetFor('rain').rainIntensity) < 0.01);
  });

  void it('supports a temporary atmosphere override (Phase 7E hook) that releases smoothly', () => {
    const controller = new WeatherController({ clock: fixedClock().read, mode: 'storm' });
    controller.setOverride({ params: { rainIntensity: 0, cloudCoverage: 0.1 }, strength: 1 });
    run(controller, 20);
    assert.ok(controller.state.params.rainIntensity < 0.02);
    controller.setOverride(null);
    controller.update(1 / 30);
    assert.ok(controller.state.params.rainIntensity < 0.1, 'release glides');
    run(controller, 30);
    assert.ok(controller.state.params.rainIntensity > 0.9);
  });

  void it('notifies subscribers and stops after unsubscribe', () => {
    const controller = new WeatherController({ clock: fixedClock().read, mode: 'clear' });
    let calls = 0;
    const off = controller.subscribe(() => {
      calls += 1;
    });
    controller.setMode('fog');
    assert.ok(calls > 0);
    off();
    const seen = calls;
    controller.setMode('rain');
    run(controller, 5);
    assert.equal(calls, seen);
  });

  void it('describes the weather for the HUD indicator', () => {
    const controller = new WeatherController({ clock: fixedClock().read, mode: 'rain' });
    const indicator = describeWeather(controller.state);
    assert.equal(indicator.condition, 'rain');
    assert.ok(indicator.label.length > 0);
  });
});

void describe('weather × time of day composition', () => {
  const base = createEnvironmentState();
  const out = createEnvironmentState();

  for (const period of TIME_PERIODS) {
    for (const condition of WEATHER_CONDITIONS) {
      void it(`${condition} at ${period} keeps the board readable`, () => {
        updateEnvironmentState(base, PRESET_MINUTES[period]);
        const params = presetFor(condition);
        const sky = createWeatherSky();
        const clearance = 30;
        composeWeather(base, params, 0, clearance, out, sky);
        // Never darker than (almost) the clear-weather ambient light at the same time.
        assert.ok(out.lighting.hemisphereIntensity >= base.lighting.hemisphereIntensity * NIGHT_AMBIENT_FLOOR - 1e-9);
        // Fog never starts in front of the board.
        assert.ok(out.fog.near >= clearance + FOG_BOARD_MARGIN - 1e-9);
        assert.ok(out.fog.far > out.fog.near);
        assert.ok(out.lighting.sunIntensity >= 0 && out.lighting.sunIntensity <= base.lighting.sunIntensity + 1e-9);
        assert.ok(out.exposure > base.exposure * 0.9);
        for (const v of [sky.coverage, sky.darkness, sky.haze, sky.rainbow, sky.flash]) assert.ok(v >= 0 && v <= 1);
        // The base state is not mutated.
        assert.equal(base.period, period);
        if (condition !== 'postrain') assert.equal(sky.rainbow, 0);
        if (period === 'night') assert.equal(sky.rainbow, 0);
      });
    }
  }

  void it('a lightning flash brightens without exceeding readable limits', () => {
    updateEnvironmentState(base, PRESET_MINUTES.night);
    composeWeather(base, presetFor('storm'), 0, 20, out);
    const dark = out.lighting.hemisphereIntensity;
    composeWeather(base, presetFor('storm'), 0.55, 20, out);
    assert.ok(out.lighting.hemisphereIntensity > dark);
    assert.ok(out.lighting.hemisphereIntensity - dark <= 0.3);
  });

  void it('clear weather leaves the time-of-day lighting untouched', () => {
    updateEnvironmentState(base, PRESET_MINUTES.afternoon);
    composeWeather(base, presetFor('clear'), 0, 0, out);
    assert.equal(out.lighting.sunIntensity, base.lighting.sunIntensity);
    assert.equal(out.lighting.hemisphereIntensity, base.lighting.hemisphereIntensity);
    assert.equal(out.shadowStrength, base.shadowStrength);
    assert.equal(out.emissive.windows, base.emissive.windows);
  });
});

void describe('weather preferences', () => {
  void it('defaults to Clear, 100 %, particles on, lightning off', () => {
    const storage = memoryStorage();
    assert.deepEqual(loadWeatherPreferences(() => storage), { mode: 'clear', intensity: 1, particles: true, lightning: false });
  });

  void it('round-trips every setting and stores defaults as absence', () => {
    const storage = memoryStorage();
    saveWeatherMode(() => storage, 'fog');
    saveWeatherOptions(() => storage, { intensity: 0.4, particles: false, lightning: true });
    assert.deepEqual(loadWeatherPreferences(() => storage), { mode: 'fog', intensity: 0.4, particles: false, lightning: true });
    saveWeatherMode(() => storage, 'clear');
    saveWeatherOptions(() => storage, { intensity: 1, particles: true, lightning: false });
    assert.equal(storage.data.size, 0);
    for (const key of Object.values(WEATHER_STORAGE_KEYS)) assert.ok(key.startsWith('worldshift:'));
  });

  void it('falls back safely on corrupt or unavailable storage', () => {
    const storage = memoryStorage();
    storage.setItem(WEATHER_STORAGE_KEYS.mode, 'blizzard');
    storage.setItem(WEATHER_STORAGE_KEYS.intensity, 'loud');
    assert.deepEqual(loadWeatherPreferences(() => storage), { mode: 'clear', intensity: 1, particles: true, lightning: false });
    const broken = (): KeyValueStorage => {
      throw new Error('denied');
    };
    assert.equal(loadWeatherPreferences(broken).mode, 'clear');
    // An old saved "auto" (Automatic) preference migrates to Clear; every other valid choice is kept.
    storage.setItem(WEATHER_STORAGE_KEYS.mode, 'auto');
    assert.equal(loadWeatherPreferences(() => storage).mode, 'clear');
    for (const kept of ['cloudy', 'rain', 'fog', 'storm', 'postrain', 'snow'] as const) {
      storage.setItem(WEATHER_STORAGE_KEYS.mode, kept);
      assert.equal(loadWeatherPreferences(() => storage).mode, kept);
    }
    assert.doesNotThrow(() => saveWeatherMode(broken, 'rain'));
    assert.equal(parseIntensity('250'), 1);
    assert.equal(parseIntensity('-3'), 0);
    assert.equal(parseIntensity('35'), 0.35);
  });
});

void describe('weather budgets', () => {
  void it('grow monotonically from low to high, and capacity equals high', () => {
    const tiers = [WEATHER_BUDGETS.low, WEATHER_BUDGETS.medium, WEATHER_BUDGETS.high];
    for (let i = 1; i < tiers.length; i += 1) {
      const a = tiers[i - 1];
      const b = tiers[i];
      assert.ok(a && b);
      assert.ok(b.rainDrops >= a.rainDrops);
      assert.ok(b.particlesPerIsland >= a.particlesPerIsland);
      assert.ok(b.splashesPerIsland >= a.splashesPerIsland);
      assert.ok(b.puddlesPerIsland >= a.puddlesPerIsland);
      assert.ok(b.mistBanks >= a.mistBanks);
    }
    assert.deepEqual(WEATHER_CAPACITY, WEATHER_BUDGETS.high);
    assert.equal(WEATHER_BUDGETS.low.decorative, false);
    assert.ok(WEATHER_BUDGETS.high.rainDrops <= 3000);
  });
});

void describe('island weather effects', () => {
  const plans = ISLAND_ARCHETYPES.map((archetype) => {
    const blueprint = islandBlueprint(archetype);
    const trees = blueprint.structures.slice(0, 3).map((s) => ({ x: s.x, z: s.z, top: { x: s.x, y: s.y + 0.6, z: s.z }, radius: 0.2 }));
    return { archetype, blueprint, plan: planIslandParticles(blueprint, trees, 7) };
  });

  void it('plans deterministically and within the per-tier budgets', () => {
    for (const { archetype, blueprint, plan } of plans) {
      const again = planIslandParticles(blueprint, [], 7);
      assert.deepEqual(planIslandParticles(blueprint, [], 7), again, archetype);
      const [low, medium, high] = plan.tierCounts;
      assert.ok(low <= WEATHER_BUDGETS.low.particlesPerIsland);
      assert.ok(medium <= WEATHER_BUDGETS.medium.particlesPerIsland && medium >= low);
      assert.ok(high <= WEATHER_BUDGETS.high.particlesPerIsland && high >= medium);
      assert.equal(plan.particles.length, high);
      assert.equal(plan.farCount, low);
      for (let i = 1; i < plan.particles.length; i += 1) assert.ok((plan.particles[i]?.tier ?? 0) >= (plan.particles[i - 1]?.tier ?? 0), 'tier-sorted');
    }
  });

  void it('keeps every emitter, mark and flag in island-local space inside the effect bounds', () => {
    for (const { archetype, blueprint, plan } of plans) {
      const r = blueprint.effectBounds.radius;
      for (const p of plan.particles) assert.ok(Math.hypot(p.origin.x, p.origin.z) <= r + 0.05, `${archetype} ${p.kind}`);
      const marks = planSurfaceMarks(blueprint, 7);
      const puddles = marks.filter((m) => m.kind === 'puddle').length;
      const splashes = marks.filter((m) => m.kind === 'splash').length;
      assert.ok(puddles <= WEATHER_CAPACITY.puddlesPerIsland);
      assert.ok(splashes <= WEATHER_CAPACITY.splashesPerIsland);
      for (const m of marks) assert.ok(Math.hypot(m.x, m.z) <= r + 0.05);
      for (const f of planFlags(blueprint)) assert.ok(Math.hypot(f.x, f.z) <= r);
    }
    assert.ok(SURFACE_LIFT > 0.02, 'marks sit above road and plaza paving');
  });

  void it('gives each island its characteristic emitters', () => {
    const kinds = (archetype: string): Set<string> => new Set(plans.find((p) => p.archetype === archetype)?.plan.particles.map((p) => p.kind));
    assert.ok(kinds('factory').has('steam') || kinds('factory').has('exhaust'));
    assert.ok(kinds('water').has('spray') || kinds('water').has('mist'));
    assert.ok(kinds('forest').has('fireflies'));
    assert.ok(kinds('farm').has('dust'));
    assert.ok(kinds('residential').has('smoke'));
    assert.equal(planFlags(islandBlueprint('forest')).length, 0);
    assert.equal(EFFECT_KIND_COUNT, EFFECT_KINDS.length);
    EFFECT_KINDS.forEach((kind, i) => assert.equal(effectKindIndex(kind), i));
  });

  const conditions = (overrides: Partial<EffectConditions>): EffectConditions => ({
    archetype: 'factory',
    level: 3,
    daylight: 1,
    night: 0,
    rain: 0,
    wind: 0.3,
    wetness: 0,
    fog: 0,
    intensity: 1,
    particles: true,
    decorative: true,
    reducedMotion: false,
    ...overrides,
  });
  const strengths = (c: EffectConditions): Float32Array => effectStrengths(c, new Float32Array(EFFECT_KIND_COUNT));
  const at = (s: Float32Array, kind: (typeof EFFECT_KINDS)[number]): number => s[effectKindIndex(kind)] ?? 0;

  void it('a dormant factory never looks operational', () => {
    const dormant = strengths(conditions({ level: 0 }));
    for (const kind of ['steam', 'sparks', 'exhaust'] as const) assert.equal(at(dormant, kind), 0, kind);
    const working = strengths(conditions({ level: 3 }));
    for (const kind of ['steam', 'sparks', 'exhaust'] as const) assert.ok(at(working, kind) > 0.5, kind);
  });

  void it('restoration, weather and time shape the strengths', () => {
    const dryFarm = strengths(conditions({ archetype: 'farm', wind: 0.8 }));
    const wetFarm = strengths(conditions({ archetype: 'farm', wind: 0.8, wetness: 0.9, rain: 0.8 }));
    assert.ok(at(dryFarm, 'dust') > 0 && at(wetFarm, 'dust') < at(dryFarm, 'dust') * 0.1, 'dust only when dry');
    const nightForest = strengths(conditions({ archetype: 'forest', daylight: 0, night: 1, wind: 0.1 }));
    assert.ok(at(nightForest, 'fireflies') > 0.5);
    assert.equal(at(strengths(conditions({ archetype: 'forest', daylight: 1, night: 0 })), 'fireflies'), 0);
    assert.equal(at(strengths(conditions({ archetype: 'forest', night: 1, decorative: false })), 'fireflies'), 0, 'decorative budget respected');
    assert.ok(at(strengths(conditions({ archetype: 'water', fog: 1 })), 'mist') > at(strengths(conditions({ archetype: 'water' })), 'mist'));
    assert.ok(at(strengths(conditions({ rain: 1, wetness: 1 })), 'puddle') > 0);
    assert.equal(at(strengths(conditions({ wetness: 0 })), 'puddle'), 0);
  });

  void it('particles off and reduced motion quieten the effects', () => {
    const off = strengths(conditions({ particles: false, rain: 1 }));
    for (const kind of ['smoke', 'steam', 'mist', 'dust', 'leaves', 'spray', 'sparks', 'fireflies', 'pollen', 'exhaust', 'splash'] as const) assert.equal(at(off, kind), 0, kind);
    const reduced = strengths(conditions({ reducedMotion: true }));
    assert.equal(at(reduced, 'sparks'), 0);
    assert.ok(at(reduced, 'leaves') < at(strengths(conditions({})), 'leaves'));
  });

  void it('mist banks always stay below the board', () => {
    const banks = mistBankPlacements(WEATHER_CAPACITY.mistBanks);
    assert.equal(banks.length, WEATHER_CAPACITY.mistBanks);
    for (const b of banks) assert.ok(b.y < BELOW_BOARD_CEILING);
    assert.deepEqual(mistBankPlacements(4), mistBankPlacements(4));
  });
});

void describe('civilization weather response', () => {
  const clock = { minutesOfDay: 13 * 60, daylight: 1, night: 0 };

  void it('rain sends residents home but leaves essential maintenance at work', () => {
    const rain = { rain: 1, storm: 0 };
    assert.equal(weatherActivityFactor('resident', undefined), 1);
    assert.ok(weatherActivityFactor('resident', rain) <= 0.5);
    assert.equal(weatherActivityFactor('maintenance', { rain: 1, storm: 1 }), 1);
    assert.equal(weatherActivityFactor('maintenance-vehicle', { rain: 1, storm: 1 }), 1);
    assert.equal(weatherActivityFactor('industry', rain), 1, 'industry works through plain rain');
    assert.ok(weatherActivityFactor('industry', { rain: 1, storm: 1 }) < 1);
  });

  void it('keeps every factor within 0‒1 and scales the activity level smoothly', () => {
    const categories = ['resident', 'farm', 'industry', 'maintenance', 'caretaker', 'traffic', 'farm-vehicle', 'industrial-vehicle', 'maintenance-vehicle', 'bird', 'deer', 'butterfly'] as const;
    for (const category of categories) {
      let prev = 1;
      for (let r = 0; r <= 1.0001; r += 0.1) {
        const f = weatherActivityFactor(category, { rain: r, storm: 0 });
        assert.ok(f >= 0 && f <= 1, category);
        assert.ok(f <= prev + 1e-9, `${category} does not increase with rain`);
        prev = f;
      }
      const dry = activityLevel(category, clock, 3);
      const wet = activityLevel(category, { ...clock, weather: { rain: 1, storm: 1 } }, 3);
      assert.ok(wet <= dry + 1e-9);
    }
  });
});

void describe('weather independence from gameplay', () => {
  const here = fileURLToPath(new URL('.', import.meta.url));
  const sources = readdirSync(here).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));

  void it('shared weather never reads puzzle, scoring, restoration or UTC-deadline state', () => {
    for (const file of sources) {
      const text = readFileSync(join(here, file), 'utf8');
      for (const banned of ['/daily', '/leaderboard', '/puzzle', '/stats', '/scoring', 'restoration-state', '/community']) assert.ok(!text.includes(banned), `${file} imports ${banned}`);
      assert.ok(!/getUTC|Date\.now|new Date\(/.test(text), `${file} reads the clock directly`);
      assert.ok(!/fetch\(|navigator\.geolocation|XMLHttpRequest/.test(text), `${file} uses the network or location`);
    }
  });

  void it('client weather code never writes gameplay state', () => {
    const client = join(here, '../../client/weather');
    for (const file of readdirSync(client).filter((f) => f.endsWith('.ts'))) {
      const text = readFileSync(join(client, file), 'utf8');
      assert.ok(!/store\.(set|apply|commit|reset|connect|place)/.test(text), `${file} mutates the game store`);
      assert.ok(!/fetch\(|trpc|navigator\.geolocation/.test(text), `${file} uses the network or location`);
    }
  });

  void it('the weather system disposes everything it owns and is tracked by the scene', () => {
    const system = readFileSync(join(here, '../../client/weather/WeatherSystem.ts'), 'utf8');
    for (const owned of ['this.rain.dispose()', 'this.mist.dispose()', 'entry.effects.dispose()']) assert.ok(system.includes(owned), owned);
    for (const file of ['RainRenderer.ts', 'MistLayer.ts', 'IslandEffects.ts']) {
      const text = readFileSync(join(here, '../../client/weather', file), 'utf8');
      assert.ok(text.includes('this.geometry.dispose()') && text.includes('this.material.dispose()'), file);
    }
    const scene = readFileSync(join(here, '../../client/world/WorldScene.ts'), 'utf8');
    assert.ok(scene.includes('this.disposal.track(this.weather)'));
  });

  void it('turbine speed is cosmetic: the power model never reads the weather', () => {
    const power = readFileSync(join(here, '../../client/islands/PowerIsland.ts'), 'utf8');
    assert.ok(power.includes('WEATHER_FIELD.turbine'));
    const shared = readdirSync(join(here, '..'), { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && !f.includes('weather') && !f.endsWith('.test.ts'));
    for (const file of shared) {
      const text = readFileSync(join(here, '..', file), 'utf8');
      if (file.includes('civil')) continue;
      // Player settings only store and validate which weather the player chose; they are not part of any gameplay rule.
      if (file.replaceAll('\\', '/').startsWith('settings/')) continue;
      assert.ok(!text.includes("from '../weather") && !text.includes("from './weather"), `${file} depends on weather`);
    }
  });
});
