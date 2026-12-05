import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { weatherActivityFactor } from '../civilization/civil-schedule.ts';
import { weatherMix } from '../audio/audio-mix.ts';
import { createEnvironmentState, updateEnvironmentState } from '../environment/environment-state.ts';
import { PRESET_MINUTES, TIME_PERIODS } from '../environment/time-of-day.ts';
import {
  WEATHER_BUDGETS,
  WEATHER_CAPACITY,
  WEATHER_CONDITIONS,
  WEATHER_LABELS,
  WEATHER_MODES,
  WEATHER_PARAM_RANGES,
  WEATHER_SLOT_MINUTES,
  WeatherController,
  composeWeather,
  conditionForSlot,
  createScheduleSample,
  createWeatherParams,
  createWeatherSky,
  describeWeather,
  nearestCondition,
  presetFor,
  sampleSchedule,
  type WeatherCondition,
} from './index.ts';

const SLOT_MS = WEATHER_SLOT_MINUTES * 60_000;

function source(relative: string): string {
  return readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');
}

function run(controller: WeatherController, seconds: number, step = 1 / 30): void {
  for (let t = 0; t < seconds; t += step) controller.update(step);
}

void describe('snowfall condition', () => {
  void it('is a weather condition and a manual mode with a label and a HUD icon', () => {
    assert.ok(WEATHER_CONDITIONS.includes('snow'));
    assert.ok(WEATHER_MODES.includes('snow'));
    assert.equal(WEATHER_LABELS.snow, 'Snowfall');
    const controller = new WeatherController({ clock: () => 0, mode: 'snow' });
    assert.equal(describeWeather(controller.state).icon, 'snow');
  });

  void it('only the snow preset snows, and it is inside every range and maps back to itself', () => {
    for (const condition of WEATHER_CONDITIONS) {
      const p = presetFor(condition);
      if (condition === 'snow') {
        assert.ok(p.snowIntensity > 0.4 && p.snowCover === 1);
        assert.equal(p.rainIntensity, 0, 'snow is not rain');
        assert.equal(p.wetness, 0, 'snow is dry');
      } else {
        assert.equal(p.snowIntensity, 0, `${condition} has no snowfall`);
        assert.equal(p.snowCover, 0, `${condition} leaves no snow`);
      }
      assert.equal(nearestCondition(p), condition);
      for (const key of ['snowIntensity', 'snowCover'] as const) {
        const [lo, hi] = WEATHER_PARAM_RANGES[key];
        assert.ok(p[key] >= lo && p[key] <= hi);
      }
    }
  });
});

void describe('snowfall schedule', () => {
  void it('appears in Automatic, eased in and out by cloud, never replacing the existing weather elsewhere', () => {
    let snowSlots = 0;
    for (let slot = 0; slot < 4000; slot += 1) {
      const c = conditionForSlot(slot);
      if (c !== 'snow') continue;
      snowSlots += 1;
      assert.ok(['cloudy', 'snow'].includes(conditionForSlot(slot - 1)), 'snow is preceded by cloud');
      assert.ok(['cloudy', 'snow'].includes(conditionForSlot(slot + 1)), 'snow is followed by cloud');
    }
    assert.ok(snowSlots > 40, 'snowfall is scheduled');
    assert.ok(snowSlots < 4000 * 0.15, 'but stays a rare spell');
    const seen = new Set<WeatherCondition>();
    for (let slot = 0; slot < 4000; slot += 1) seen.add(conditionForSlot(slot));
    for (const c of ['clear', 'cloudy', 'rain', 'fog', 'storm', 'postrain'] as const) assert.ok(seen.has(c), `${c} is still scheduled`);
  });

  void it('stays deterministic and continuous through a snow spell', () => {
    let start = -1;
    for (let slot = 0; slot < 4000 && start < 0; slot += 1) if (conditionForSlot(slot) === 'snow') start = slot;
    assert.ok(start >= 0);
    const a = createWeatherParams();
    const b = createWeatherParams();
    const sample = createScheduleSample();
    let previous = createWeatherParams();
    for (let ms = (start - 2) * SLOT_MS; ms < (start + 6) * SLOT_MS; ms += 5_000) {
      sampleSchedule(ms, a, sample);
      sampleSchedule(ms, b, createScheduleSample());
      assert.deepEqual(a, b);
      assert.ok(Math.abs(a.snowIntensity - previous.snowIntensity) < 0.08, 'snowfall changes smoothly');
      assert.ok(Math.abs(a.snowCover - previous.snowCover) < 0.08, 'snow cover changes smoothly');
      previous = { ...a };
    }
  });
});

void describe('snow cover build-up and melt', () => {
  void it('builds gradually, then melts gradually when the snow ends', () => {
    const controller = new WeatherController({ clock: () => 0, mode: 'clear' });
    assert.equal(controller.state.params.snowCover, 0);
    controller.setMode('snow');
    run(controller, 5);
    const early = controller.state.params.snowCover;
    assert.ok(early > 0 && early < 0.3, `cover begins thinly (${early})`);
    assert.ok(controller.state.params.snowIntensity > 0.4, 'flakes arrive well before the ground whitens');
    run(controller, 120);
    const full = controller.state.params.snowCover;
    assert.ok(full > 0.9, `cover is deep after a while (${full})`);

    controller.setMode('clear');
    assert.equal(controller.state.params.snowCover, full, 'no jump when the snow ends');
    run(controller, 6);
    assert.ok(controller.state.params.snowIntensity < 0.2, 'flakes stop first');
    assert.ok(controller.state.params.snowCover > full * 0.8, 'but the ground is still white');
    let previous = controller.state.params.snowCover;
    for (let i = 0; i < 600; i += 1) {
      run(controller, 0.5);
      const now = controller.state.params.snowCover;
      assert.ok(now <= previous + 1e-9, 'the cover only melts');
      assert.ok(previous - now < 0.03, 'in small steps');
      previous = now;
    }
    assert.ok(controller.state.params.snowCover < 0.01, 'and melts away completely');
  });
});

void describe('snowfall lighting', () => {
  void it('is cool, readable and keeps the board clear in every period', () => {
    const base = createEnvironmentState();
    const out = createEnvironmentState();
    const clear = createEnvironmentState();
    for (const period of TIME_PERIODS) {
      updateEnvironmentState(base, PRESET_MINUTES[period]);
      const sky = createWeatherSky();
      composeWeather(base, presetFor('snow'), 0, 30, out, sky);
      composeWeather(base, { ...presetFor('snow'), snowIntensity: 0, snowCover: 0 }, 0, 30, clear);
      const blue = (hex: number): number => (hex & 255) / Math.max(1, (hex >> 16) & 255);
      if (base.daylight > 0.3) assert.ok(blue(out.lighting.sunColor) >= blue(clear.lighting.sunColor), `${period}: the light is cooler under snow`);
      assert.notEqual(out.lighting.groundColor, clear.lighting.groundColor, `${period}: snow-lit ground bounce`);
      assert.ok(out.lighting.hemisphereIntensity >= base.lighting.hemisphereIntensity * 0.98, `${period}: never darker than the clear-night floor`);
      assert.ok(out.fog.near >= 32 - 1e-9, `${period}: fog stays behind the board`);
      if (period === 'night') assert.ok(out.lighting.hemisphereIntensity > clear.lighting.hemisphereIntensity, 'snow brightens the night a little');
    }
  });
});

void describe('snowfall and the civilization', () => {
  void it('heavy snow sends residents indoors like rain; light snow barely matters; essential crews keep working', () => {
    const light = { rain: 0, storm: 0, snow: 0.2 };
    const heavy = { rain: 0, storm: 0, snow: 1 };
    assert.ok(weatherActivityFactor('resident', light) > 0.85);
    assert.ok(weatherActivityFactor('resident', heavy) < 0.5);
    assert.ok(weatherActivityFactor('resident', heavy) >= weatherActivityFactor('resident', { rain: 1, storm: 0 }) - 1e-9, 'never harsher than steady rain');
    assert.equal(weatherActivityFactor('maintenance', heavy), 1);
    assert.equal(weatherActivityFactor('resident', { rain: 0, storm: 0 }), 1, 'absent snow changes nothing');
    let previous = 1;
    for (let s = 0; s <= 1.0001; s += 0.05) {
      const f = weatherActivityFactor('resident', { rain: 0, storm: 0, snow: s });
      assert.ok(f <= previous + 1e-9 && f >= 0, 'smooth and monotone');
      previous = f;
    }
  });
});

void describe('snowfall audio and budgets', () => {
  void it('adds a soft winter wind on the existing wind bed without rain sounds', () => {
    const calm = { rain: 0, wind: 0.34, gust: 0.1, fog: 0.3, wetness: 0 };
    const clear = weatherMix(calm);
    const snow = weatherMix({ ...calm, snow: 0.75 });
    assert.ok(snow.wind > clear.wind && snow.wind <= 1);
    assert.ok(snow.wind - clear.wind < 0.2, 'subtle');
    assert.equal(snow.rain, 0);
    assert.equal(snow.splashes, 0);
    assert.ok(snow.wildlife < clear.wildlife);
    assert.deepEqual(weatherMix({ ...calm, snow: 0 }), clear);
  });

  void it('has a flake budget that grows with quality and a fixed capacity', () => {
    assert.ok(WEATHER_BUDGETS.low.snowFlakes < WEATHER_BUDGETS.medium.snowFlakes);
    assert.ok(WEATHER_BUDGETS.medium.snowFlakes < WEATHER_BUDGETS.high.snowFlakes);
    assert.equal(WEATHER_CAPACITY.snowFlakes, WEATHER_BUDGETS.high.snowFlakes);
    assert.ok(WEATHER_BUDGETS.high.snowFlakes <= 3000, 'a bounded, mobile-safe count');
  });
});

void describe('snowfall renderer structure', () => {
  void it('draws all flakes as one instanced mesh with shared uniforms and no per-flake objects', () => {
    const renderer = source('../../client/weather/SnowRenderer.ts');
    assert.ok(renderer.includes('InstancedBufferGeometry') && renderer.includes('instanceCount'));
    assert.equal((renderer.match(/new THREE\.Mesh\(/g) ?? []).length, 1, 'one mesh');
    assert.ok(renderer.includes('WEATHER_UNIFORMS.particleTime'), 'shares the particle clock (slowed under reduced motion)');
    assert.ok(!/for \([^)]*\)\s*\{[^}]*new THREE\.Mesh/.test(renderer));
  });

  void it('the weather system budgets flakes by tier, particle preference and reduced motion, and the cover is a shared uniform', () => {
    const system = source('../../client/weather/WeatherSystem.ts');
    assert.ok(/snowFlakes \* this\.budgetScale/.test(system));
    assert.ok(/s\.options\.particles \? 1 : 0\) \* \(reduced \? 0\.45 : 1\)/.test(system.slice(system.indexOf('const snowCount'))));
    assert.ok(system.includes('WEATHER_UNIFORMS.snowCover.value'));
    assert.ok(system.includes('this.civil.snow'));
    assert.ok(system.includes('this.snow.setCloseUp'));
  });

  void it('snow cover is a material shader addition that skips glowing materials and covers bridges', () => {
    const pool = source('../../client/utils/MaterialPool.ts');
    assert.ok(pool.includes('export function applySnowCover'));
    assert.ok(pool.includes("spec.emissive === undefined ? (spec.snow ?? 1) : 0"), 'lamps, windows and signals take no snow');
    assert.ok(pool.includes('WEATHER_UNIFORMS.snowCover'));
    const bridges = source('../../client/world/BridgeSystem.ts');
    assert.ok(bridges.includes('applySnowCover(wood'));
  });

  void it('the settings menu lists Snowfall', () => {
    assert.ok(source('../../client/ui/GameHUD.ts').includes("value: 'snow'"));
  });
});
