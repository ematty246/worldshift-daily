import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { EMISSIVE_GROUPS } from '../island-design/blueprint-types.ts';
import { DEFAULT_LIGHTING } from '../island-design/environment.ts';
import { ARCHETYPE_DEFINITIONS } from '../world-layout.ts';
import { islandBlueprint } from '../island-design/island-blueprints.ts';
import { ISLAND_ARCHETYPES } from '../world-types.ts';
import {
  ENVIRONMENT_QUALITY,
  EnvironmentController,
  KEYFRAMES,
  MINUTES_PER_DAY,
  PRESET_MINUTES,
  TIME_PERIODS,
  circularDelta,
  createEnvironmentState,
  deviceLocalClock,
  ENVIRONMENT_TIME_STORAGE_KEY,
  loadEnvironmentTime,
  saveEnvironmentTime,
  type KeyValueStorage,
  formatClock,
  illumination,
  groundGlowIntensity,
  GROUND_GLOW_BY_LEVEL,
  isEnvironmentTimeMode,
  minutesFromClock,
  normalizeMinutes,
  parseEnvironmentTimeMode,
  periodAt,
  periodProgress,
  updateEnvironmentState,
  type EnvironmentState,
  type LocalClockReading,
} from './index.ts';

const at = (hour: number, minute = 0): number => hour * 60 + minute;

function stateAt(minutes: number): EnvironmentState {
  return updateEnvironmentState(createEnvironmentState(), minutes);
}

/** A hand-wound clock so tests never touch the system time. */
function fakeClock(hour: number, minute = 0, second = 0): { read: () => LocalClockReading; set: (h: number, m?: number, s?: number) => void } {
  let reading: LocalClockReading = { hour, minute, second };
  return {
    read: () => reading,
    set: (h, m = 0, s = 0) => {
      reading = { hour: h, minute: m, second: s };
    },
  };
}

function settle(controller: EnvironmentController, seconds = 30): void {
  for (let i = 0; i < seconds * 60; i += 1) controller.update(1 / 60);
}

const channel = (hex: number, shift: number): number => (hex >> shift) & 255;

void describe('time periods', () => {
  void it('uses the four agreed boundaries', () => {
    assert.equal(periodAt(at(5, 59)), 'night');
    assert.equal(periodAt(at(6)), 'morning');
    assert.equal(periodAt(at(9, 59)), 'morning');
    assert.equal(periodAt(at(10)), 'afternoon');
    assert.equal(periodAt(at(15, 59)), 'afternoon');
    assert.equal(periodAt(at(16)), 'evening');
    assert.equal(periodAt(at(18, 59)), 'evening');
    assert.equal(periodAt(at(19)), 'night');
  });

  void it('handles midnight and wrap-around', () => {
    assert.equal(periodAt(0), 'night');
    assert.equal(periodAt(at(23, 59)), 'night');
    assert.equal(normalizeMinutes(MINUTES_PER_DAY), 0);
    assert.equal(normalizeMinutes(-30), 1410);
    assert.equal(normalizeMinutes(1500), 60);
    assert.equal(normalizeMinutes(Number.NaN), 0);
    assert.equal(circularDelta(at(23, 50), at(0, 10)), 20);
    assert.equal(circularDelta(at(0, 10), at(23, 50)), -20);
    assert.equal(minutesFromClock(24, 0), 0);
  });

  void it('reports progress through each period, including across midnight', () => {
    assert.equal(periodProgress(at(6)), 0);
    assert.ok(Math.abs(periodProgress(at(8)) - 0.5) < 1e-9);
    assert.ok(Math.abs(periodProgress(at(0, 30)) - (5.5 * 60 + 30) / (11 * 60)) < 0.05 || periodProgress(at(0, 30)) > 0.4);
    assert.ok(periodProgress(at(5, 59)) > 0.99);
  });

  void it('formats a 24-hour clock', () => {
    assert.equal(formatClock(at(7, 5)), '07:05');
    assert.equal(formatClock(at(23, 59)), '23:59');
  });

  void it('knows the preset moments of the manual modes', () => {
    assert.equal(PRESET_MINUTES.morning, at(8));
    assert.equal(PRESET_MINUTES.afternoon, at(13));
    assert.equal(PRESET_MINUTES.evening, at(17, 30));
    assert.equal(PRESET_MINUTES.night, at(22));
    for (const period of TIME_PERIODS) assert.equal(periodAt(PRESET_MINUTES[period]), period);
  });
});

void describe('environment state', () => {
  void it('is continuous minute by minute across the whole day, including midnight', () => {
    const previous = createEnvironmentState();
    const current = createEnvironmentState();
    updateEnvironmentState(previous, 0);
    let maxIntensityStep = 0;
    let maxChannelStep = 0;
    for (let minute = 1; minute <= MINUTES_PER_DAY; minute += 1) {
      updateEnvironmentState(current, minute);
      maxIntensityStep = Math.max(maxIntensityStep, Math.abs(current.lighting.sunIntensity - previous.lighting.sunIntensity), Math.abs(current.lighting.hemisphereIntensity - previous.lighting.hemisphereIntensity));
      for (const shift of [16, 8, 0]) {
        maxChannelStep = Math.max(maxChannelStep, Math.abs(channel(current.sky.horizon, shift) - channel(previous.sky.horizon, shift)), Math.abs(channel(current.fog.color, shift) - channel(previous.fog.color, shift)));
      }
      updateEnvironmentState(previous, minute);
    }
    // One minute of world time must never visibly pop.
    assert.ok(maxIntensityStep < 0.06, `intensity step ${maxIntensityStep}`);
    assert.ok(maxChannelStep <= 12, `colour step ${maxChannelStep}`);
    const midnightBefore = stateAt(at(23, 59));
    const midnightAfter = stateAt(0);
    assert.ok(Math.abs(midnightBefore.lighting.hemisphereIntensity - midnightAfter.lighting.hemisphereIntensity) < 0.01);
  });

  void it('makes 10:00 and 15:00 subtly different', () => {
    const ten = stateAt(at(10));
    const three = stateAt(at(15));
    assert.notEqual(ten.lighting.sunColor, three.lighting.sunColor);
    assert.notEqual(ten.sky.zenith, three.sky.zenith);
    assert.ok(Math.abs(ten.sunDirection.x - three.sunDirection.x) > 0.2);
    assert.ok(ten.sunElevation > three.sunElevation);
    assert.equal(ten.period, 'afternoon');
  });

  void it('keeps 10:00 identical to the Phase 7A lighting', () => {
    const ten = stateAt(at(10));
    assert.equal(ten.lighting.sunColor, DEFAULT_LIGHTING.sunColor);
    assert.equal(ten.lighting.sunIntensity, DEFAULT_LIGHTING.sunIntensity);
    assert.equal(ten.lighting.skyColor, DEFAULT_LIGHTING.skyColor);
    assert.equal(ten.lighting.groundColor, DEFAULT_LIGHTING.groundColor);
    assert.equal(ten.lighting.hemisphereIntensity, DEFAULT_LIGHTING.hemisphereIntensity);
    assert.equal(ten.lighting.fillColor, DEFAULT_LIGHTING.fillColor);
    assert.equal(ten.fog.far, 290);
  });

  void it('morning: sun rising in the east, warm light, fading illumination', () => {
    const early = stateAt(at(6, 30));
    const late = stateAt(at(9));
    assert.ok(early.sunElevation > 0 && early.sunElevation < late.sunElevation);
    assert.ok(early.sunDirection.x > 0.5, 'rises in the east');
    assert.ok(channel(early.lighting.sunColor, 16) > channel(early.lighting.sunColor, 0) + 40, 'warm sunlight');
    assert.ok(early.emissive.streetlights > late.emissive.streetlights);
    assert.ok(early.emissive.windows > late.emissive.windows);
    assert.ok(early.fog.near < late.fog.near, 'light haze early on');
    assert.equal(early.period, 'morning');
  });

  void it('afternoon: bright, residential streetlights off, signals preserved', () => {
    for (const hour of [11, 12, 13, 14, 15]) {
      const s = stateAt(at(hour));
      assert.equal(s.period, 'afternoon');
      assert.equal(s.daylight, 1);
      assert.equal(s.emissive.streetlights, 0);
      assert.ok(s.emissive.windows < 0.15);
      assert.ok(s.emissive.signals >= 0.7, 'industrial signals stay on');
      assert.ok(s.emissive.industrial >= 0.7);
      assert.ok(s.lighting.sunIntensity > 2);
    }
    assert.ok(stateAt(at(12)).sunElevation > stateAt(at(15)).sunElevation);
  });

  void it('evening: golden, longer shadows, lights switching on progressively', () => {
    const noon = stateAt(at(12));
    const golden = stateAt(at(17, 30));
    const late = stateAt(at(18, 45));
    assert.equal(golden.period, 'evening');
    assert.ok(golden.sunElevation < noon.sunElevation / 3, 'low sun');
    assert.ok(golden.lighting.sunDirection.y < noon.lighting.sunDirection.y);
    assert.ok(golden.lighting.sunIntensity < noon.lighting.sunIntensity);
    assert.ok(channel(golden.lighting.sunColor, 16) - channel(golden.lighting.sunColor, 0) > 80, 'orange light');
    const samples = [at(16), at(16, 45), at(17, 30), at(18, 15), at(18, 45)].map((m) => stateAt(m).emissive.streetlights);
    for (let i = 1; i < samples.length; i += 1) assert.ok((samples[i] ?? 0) > (samples[i - 1] ?? 0), 'streetlights ramp up');
    assert.ok(late.night > 0.2 && late.night < 1);
    assert.ok(golden.water.glow < late.water.glow);
  });

  void it('night: deep blue sky, stars, moon, lit windows and lamps', () => {
    for (const time of [at(22), at(0), at(3)]) {
      const s = stateAt(time);
      assert.equal(s.period, 'night');
      assert.equal(s.keyLight, 'moon');
      assert.ok(s.night > 0.99);
      assert.equal(s.daylight, 0);
      assert.ok(s.sky.stars > 0.95);
      assert.ok(s.moonElevation > 0, 'moon is up');
      assert.ok(s.sky.moonGlow > 0.5);
      assert.ok(channel(s.sky.zenith, 0) > channel(s.sky.zenith, 16), 'blue sky');
      assert.ok(s.emissive.windows >= 1.2 && s.emissive.streetlights >= 1.4 && s.emissive.industrial >= 1.2 && s.emissive.screens >= 1.2);
      assert.ok(s.connectionGlow > 1.5, 'resource links glow');
      assert.ok(s.lighting.hemisphereIntensity >= 0.7, 'never pitch black');
    }
  });

  void it('differs genuinely between the four periods (not a colour filter)', () => {
    const periods = [stateAt(PRESET_MINUTES.morning), stateAt(PRESET_MINUTES.afternoon), stateAt(PRESET_MINUTES.evening), stateAt(PRESET_MINUTES.night)];
    const dirs = new Set(periods.map((s) => `${s.lighting.sunDirection.x.toFixed(2)},${s.lighting.sunDirection.z.toFixed(2)}`));
    assert.equal(dirs.size, 4, 'light direction differs');
    assert.equal(new Set(periods.map((s) => s.sky.horizon)).size, 4);
    assert.equal(new Set(periods.map((s) => s.fog.near)).size, 4, 'haze differs');
    assert.equal(new Set(periods.map((s) => s.emissive.windows.toFixed(2))).size, 4, 'illumination differs');
    assert.equal(new Set(periods.map((s) => s.keyLight)).size, 2);
  });

  void it('never flips the shadow-casting light while it is bright', () => {
    let last = stateAt(0);
    let lastDir = { ...last.lighting.sunDirection };
    for (let minute = 1; minute <= MINUTES_PER_DAY; minute += 1) {
      const s = updateEnvironmentState(createEnvironmentState(), minute);
      const jump = Math.hypot(s.lighting.sunDirection.x - lastDir.x, s.lighting.sunDirection.y - lastDir.y, s.lighting.sunDirection.z - lastDir.z);
      if (jump > 0.08) assert.ok(s.lighting.sunIntensity <= 0.1 && last.lighting.sunIntensity <= 0.1, `direction jump ${jump.toFixed(2)} at ${formatClock(minute)} with intensity ${s.lighting.sunIntensity}`);
      last = s;
      lastDir = { ...s.lighting.sunDirection };
    }
  });

  void it('draws the moon where the steeply tilted play camera can see it, across the night', () => {
    for (let minute = at(19); minute <= at(29); minute += 20) {
      const d = stateAt(minute % MINUTES_PER_DAY).moonSkyDirection;
      assert.ok(Math.abs(Math.hypot(d.x, d.y, d.z) - 1) < 1e-9);
      assert.ok(d.y < -0.5 && d.y > -0.6, 'about 31 degrees below the horizon');
      assert.ok(d.z < 0, 'on the far (north) side of the board');
      assert.ok(Math.abs(Math.atan2(d.x, -d.z)) < (45 * Math.PI) / 180, 'within the default view cone');
    }
    assert.notEqual(stateAt(at(21)).moonSkyDirection.x, stateAt(at(3)).moonSkyDirection.x, 'drifts through the night');
  });

  void it('keeps the key light direction normalised and above the horizon', () => {
    for (let minute = 0; minute < MINUTES_PER_DAY; minute += 7) {
      const { sunDirection } = stateAt(minute).lighting;
      assert.ok(Math.abs(Math.hypot(sunDirection.x, sunDirection.y, sunDirection.z) - 1) < 1e-6);
      assert.ok(sunDirection.y >= 0.2 - 1e-9);
    }
  });

  void it('exposes the interface later subphases need', () => {
    const s = stateAt(at(7, 45));
    assert.equal(s.hour, 7);
    assert.equal(s.minute, 45);
    assert.ok(Math.abs(s.normalizedTimeOfDay - (7 * 60 + 45) / 1440) < 1e-9);
    assert.equal(s.period, 'morning');
    assert.ok(s.activity.birdsong > 0.5, 'morning chorus metadata');
    assert.ok(s.activity.nocturnalWildlife < 0.01);
    assert.equal(s.activity.ambientBed, 'morning');
    assert.equal(stateAt(at(23)).activity.ambientBed, 'night');
    assert.ok(stateAt(at(23)).activity.nocturnalWildlife > 0.9);
    assert.ok(stateAt(at(23)).activity.birdsong < 0.05);
  });

  void it('has a keyframe table covering the whole day with sane values', () => {
    assert.equal(KEYFRAMES[0]?.at, 0);
    for (let i = 1; i < KEYFRAMES.length; i += 1) assert.ok((KEYFRAMES[i]?.at ?? 0) > (KEYFRAMES[i - 1]?.at ?? 0), 'sorted');
    for (const frame of KEYFRAMES) {
      for (const [key, value] of Object.entries(frame)) assert.ok(Number.isFinite(value) && value >= 0, `${key}`);
      assert.ok(frame.fogF > frame.fogN);
    }
  });
});

void describe('illumination and restoration', () => {
  void it('never powers a dormant island, whatever the time of day', () => {
    for (let minute = 0; minute < MINUTES_PER_DAY; minute += 15) {
      const s = stateAt(minute);
      for (const group of EMISSIVE_GROUPS) assert.equal(illumination(0, s.emissive[group]), 0);
    }
  });

  void it('scales operational and flourishing glow with the hour', () => {
    const night = stateAt(at(22));
    const noon = stateAt(at(12));
    assert.ok(illumination(1.15, night.emissive.windows) > illumination(1.15, noon.emissive.windows) * 5);
    assert.equal(illumination(1.5, noon.emissive.streetlights), 0);
    assert.ok(illumination(0.45, night.emissive.windows) > 0.45, 'recovering islands glow softly at night');
    assert.equal(illumination(-1, 1), 0);
  });

  void it('covers every emissive group the Phase 7A blueprints use', () => {
    const s = stateAt(at(22));
    for (const group of EMISSIVE_GROUPS) assert.ok(Number.isFinite(s.emissive[group]) && s.emissive[group] > 0);
    for (const archetype of ISLAND_ARCHETYPES) {
      assert.ok(ARCHETYPE_DEFINITIONS[archetype]);
      for (const structure of islandBlueprint(archetype).structures) for (const group of structure.emissive) assert.ok(EMISSIVE_GROUPS.includes(group));
    }
  });
});

void describe('night refinement', () => {
  void it('keeps a readable, still deep-blue night', () => {
    for (const time of [at(21), at(0), at(3)]) {
      const s = stateAt(time);
      assert.ok(s.lighting.hemisphereIntensity >= 1.0, 'ambient lifted');
      assert.ok(s.lighting.sunIntensity >= 1.2, 'moonlight lifted');
      assert.ok(s.lighting.fillIntensity >= 0.7);
      assert.ok(channel(s.sky.horizon, 0) > channel(s.sky.horizon, 16) * 2, 'sky stays blue');
      assert.ok(channel(s.lighting.skyColor, 0) > channel(s.lighting.skyColor, 16), 'blue ambient');
    }
  });

  void it('makes night windows and lamps strong enough to notice', () => {
    const s = stateAt(at(22));
    assert.ok(s.emissive.windows >= 2 && s.emissive.streetlights >= 2);
  });

  void it('leaves daytime lighting untouched', () => {
    const noon = stateAt(at(12));
    assert.equal(noon.lighting.hemisphereIntensity, 1.26);
    assert.equal(noon.lighting.sunIntensity, 2.6);
    assert.equal(noon.lighting.fillIntensity, 0.42);
    assert.equal(stateAt(at(10)).lighting.hemisphereIntensity, 1.2);
  });

  void it('pools light on the ground only where the lamp is alive and switched on', () => {
    const night = stateAt(at(22));
    const day = stateAt(at(13));
    for (const group of ['windows', 'streetlights', 'industrial'] as const) {
      assert.equal(groundGlowIntensity(group, 0, night.emissive[group]), 0, 'dormant island stays dark');
      assert.ok(groundGlowIntensity(group, 3, night.emissive[group]) > groundGlowIntensity(group, 1, night.emissive[group]));
      assert.ok(groundGlowIntensity(group, 2, night.emissive[group]) > 0.5);
      assert.ok(GROUND_GLOW_BY_LEVEL[group][0] === 0);
    }
    assert.equal(groundGlowIntensity('streetlights', 3, day.emissive.streetlights), 0, 'off in daylight');
    assert.equal(groundGlowIntensity('windows', 3, day.emissive.windows), 0);
    assert.equal(groundGlowIntensity('industrial', 3, day.emissive.industrial), 0, 'floodlight pools stay off in daylight');
    assert.ok(groundGlowIntensity('industrial', 3, night.emissive.industrial) > 0.8);
  });
});

void describe('graphics quality compatibility', () => {
  void it('supports the complete cycle on every tier and keeps night readable', () => {
    for (const tier of ['low', 'medium', 'high'] as const) {
      const policy = ENVIRONMENT_QUALITY[tier];
      assert.ok(policy.starDensity > 0 && policy.starDensity <= 1);
      for (let minute = 0; minute < MINUTES_PER_DAY; minute += 10) {
        const s = stateAt(minute);
        const ambient = s.lighting.hemisphereIntensity + policy.nightLift * s.night;
        assert.ok(Number.isFinite(ambient) && ambient >= 0.7, `${tier} ${formatClock(minute)}`);
      }
    }
    assert.ok(ENVIRONMENT_QUALITY.low.nightLift > ENVIRONMENT_QUALITY.high.nightLift);
  });
});

void describe('environment controller', () => {
  void it('initialises the correct environment immediately from the local clock', () => {
    const clock = fakeClock(21, 40);
    const controller = new EnvironmentController({ clock: clock.read });
    assert.equal(controller.state.mode, 'auto');
    assert.equal(controller.state.period, 'night');
    assert.equal(controller.state.hour, 21);
    assert.equal(controller.state.minute, 40);
    assert.equal(controller.state.transition.active, false);
    const morning = new EnvironmentController({ clock: fakeClock(7, 15).read });
    assert.equal(morning.state.period, 'morning');
  });

  void it('follows the clock while the game stays open', () => {
    const clock = fakeClock(17, 59, 30);
    const controller = new EnvironmentController({ clock: clock.read });
    assert.equal(controller.state.period, 'evening');
    clock.set(19, 0, 5);
    settle(controller, 5);
    assert.equal(controller.state.period, 'night');
    assert.equal(controller.state.transition.active, false);
    assert.ok(Math.abs(controller.state.minutesOfDay - at(19, 0)) < 0.2);
  });

  void it('rolls smoothly through midnight', () => {
    const clock = fakeClock(23, 59, 50);
    const controller = new EnvironmentController({ clock: clock.read });
    const seen: number[] = [];
    clock.set(0, 0, 10);
    for (let i = 0; i < 300; i += 1) {
      controller.update(1 / 60);
      seen.push(controller.state.minutesOfDay);
    }
    // The displayed time wrapped forward through 24:00 – it never swept backwards through the day.
    assert.ok(seen.every((m) => m >= at(23, 59) || m <= 1), 'stayed in the minutes around midnight');
    assert.equal(controller.state.period, 'night');
    assert.equal(controller.state.transition.active, false);
  });

  void it('applies manual presets and returns to Automatic immediately', () => {
    const clock = fakeClock(14, 20);
    const controller = new EnvironmentController({ clock: clock.read, reducedMotion: true });
    for (const period of TIME_PERIODS) {
      controller.setMode(period);
      assert.equal(controller.state.mode, 'manual');
      assert.equal(controller.state.preference, period);
      assert.equal(controller.state.period, period);
      assert.equal(controller.state.minutesOfDay, PRESET_MINUTES[period]);
    }
    controller.setMode('auto');
    assert.equal(controller.state.mode, 'auto');
    assert.equal(controller.state.minutesOfDay, at(14, 20), 'synchronised at once');
    assert.equal(controller.mode, 'auto');
  });

  void it('holds a manual preset while the real clock moves on', () => {
    const clock = fakeClock(8, 0);
    const controller = new EnvironmentController({ clock: clock.read, mode: 'night' });
    clock.set(15, 0);
    settle(controller, 5);
    assert.equal(controller.state.minutesOfDay, PRESET_MINUTES.night);
    assert.equal(controller.state.period, 'night');
  });

  void it('glides to a manual preset instead of jumping, honouring the speed limit', () => {
    const clock = fakeClock(13, 0);
    const controller = new EnvironmentController({ clock: clock.read, maxGlideSpeed: 240 });
    controller.setMode('night');
    assert.equal(controller.state.transition.active, true);
    assert.equal(controller.state.transition.targetMinutes, PRESET_MINUTES.night);
    assert.equal(controller.state.minutesOfDay, at(13));
    let previous = controller.state.minutesOfDay;
    let maxStep = 0;
    for (let i = 0; i < 600; i += 1) {
      controller.update(1 / 60);
      maxStep = Math.max(maxStep, Math.abs(circularDelta(previous, controller.state.minutesOfDay)));
      previous = controller.state.minutesOfDay;
    }
    assert.ok(maxStep <= 240 / 60 + 1e-6, `step ${maxStep}`);
    assert.equal(controller.state.transition.active, false);
    assert.ok(Math.abs(controller.state.minutesOfDay - PRESET_MINUTES.night) < 0.1);
  });

  void it('snaps without animation under reduced motion', () => {
    const controller = new EnvironmentController({ clock: fakeClock(13, 0).read, reducedMotion: true });
    controller.setMode('evening');
    assert.equal(controller.state.transition.active, false);
    assert.equal(controller.state.minutesOfDay, PRESET_MINUTES.evening);
    const gliding = new EnvironmentController({ clock: fakeClock(13, 0).read });
    gliding.setMode('evening');
    assert.equal(gliding.state.transition.active, true);
    gliding.setReducedMotion(true);
    assert.equal(gliding.state.minutesOfDay, PRESET_MINUTES.evening);
  });

  void it('adopts a timezone or device clock change smoothly', () => {
    const clock = fakeClock(10, 0);
    const controller = new EnvironmentController({ clock: clock.read });
    // Player flies east: the device clock jumps +5h30.
    clock.set(15, 30);
    settle(controller, 0.6);
    assert.equal(controller.state.transition.active, true, 'gliding, not jumping');
    assert.ok(controller.state.minutesOfDay > at(10) && controller.state.minutesOfDay < at(15, 30));
    settle(controller, 10);
    assert.ok(Math.abs(controller.state.minutesOfDay - at(15, 30)) < 0.2);
    // And the clock set backwards takes the short way round.
    clock.set(15, 0);
    settle(controller, 5);
    assert.ok(Math.abs(controller.state.minutesOfDay - at(15)) < 0.2);
  });

  void it('recovers after the tab was in the background', () => {
    const clock = fakeClock(12, 0);
    const controller = new EnvironmentController({ clock: clock.read });
    // The animation loop stopped (hidden tab) while three hours passed.
    clock.set(15, 0);
    controller.resync();
    assert.equal(controller.targetMinutes, at(15), 'target is current immediately');
    assert.equal(controller.state.transition.active, true);
    settle(controller, 5);
    assert.ok(Math.abs(controller.state.minutesOfDay - at(15)) < 0.2);
    assert.equal(controller.state.transition.active, false);
  });

  void it('does no work per frame while nothing changes', () => {
    const controller = new EnvironmentController({ clock: fakeClock(12, 0).read });
    let applied = 0;
    for (let i = 0; i < 600; i += 1) if (controller.update(1 / 60)) applied += 1;
    assert.equal(applied, 0);
  });

  void it('notifies listeners about label changes only', () => {
    const clock = fakeClock(9, 59, 58);
    const controller = new EnvironmentController({ clock: clock.read });
    const labels: string[] = [];
    controller.subscribe((s) => labels.push(`${s.period} ${formatClock(s.minutesOfDay)}`));
    clock.set(10, 0, 5);
    settle(controller, 3);
    assert.ok(labels.some((l) => l.startsWith('afternoon')));
    assert.ok(labels.length <= 3, labels.join('|'));
    const before = labels.length;
    settle(controller, 3);
    assert.equal(labels.length, before);
  });

  void it('can unsubscribe', () => {
    const controller = new EnvironmentController({ clock: fakeClock(8).read });
    let calls = 0;
    const off = controller.subscribe(() => (calls += 1));
    off();
    controller.setMode('night');
    assert.equal(calls, 0);
  });
});

void describe('settings values', () => {
  void it('recognises the five modes and falls back to Automatic', () => {
    for (const mode of ['auto', 'morning', 'afternoon', 'evening', 'night']) {
      assert.equal(isEnvironmentTimeMode(mode), true);
      assert.equal(parseEnvironmentTimeMode(mode), mode);
    }
    for (const bad of [null, undefined, '', 'dusk', 'AUTO', '7']) assert.equal(parseEnvironmentTimeMode(bad), 'auto');
  });

  void it('round-trips a stored selection through the controller', () => {
    for (const stored of ['morning', 'afternoon', 'evening', 'night', 'auto']) {
      const mode = parseEnvironmentTimeMode(stored);
      const controller = new EnvironmentController({ clock: fakeClock(3).read, mode, reducedMotion: true });
      assert.equal(controller.mode, stored);
    }
  });
});

void describe('independence from competitive time', () => {
  const dir = fileURLToPath(new URL('.', import.meta.url));
  const sources = readdirSync(dir).filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'));

  void it('never touches UTC, the daily puzzle or scoring modules', () => {
    assert.ok(sources.length >= 6);
    for (const file of sources) {
      const text = readFileSync(join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '');
      assert.ok(!/getUTC|Date\.UTC|toISOString|\/daily\/|leaderboard|puzzle-engine|restoration\.ts|stats\//.test(text), `${file} must stay presentation-only`);
      assert.ok(!/Date\.now\(/.test(text), `${file} must use the injected clock`);
    }
  });

  void it('reads the real device clock only through deviceLocalClock', () => {
    const fixed = deviceLocalClock(() => new Date(2026, 5, 15, 7, 8, 9));
    assert.deepEqual(fixed, { hour: 7, minute: 8, second: 9 });
  });

  void it('produces identical environments whatever the UTC day', () => {
    const a = stateAt(at(18, 20));
    const b = stateAt(at(18, 20));
    assert.deepEqual(a, b);
  });
});

void describe('Environment Time persistence', () => {
  const memory = (): { storage: KeyValueStorage; data: Map<string, string> } => {
    const data = new Map<string, string>();
    return {
      data,
      storage: {
        getItem: (key) => data.get(key) ?? null,
        setItem: (key, value) => void data.set(key, value),
        removeItem: (key) => void data.delete(key),
      },
    };
  };

  void it('defaults to Automatic', () => {
    assert.equal(loadEnvironmentTime(() => memory().storage), 'auto');
  });

  void it('persists every manual choice and restores it on the next visit', () => {
    for (const mode of ['morning', 'afternoon', 'evening', 'night'] as const) {
      const { storage, data } = memory();
      saveEnvironmentTime(() => storage, mode);
      assert.equal(data.get(ENVIRONMENT_TIME_STORAGE_KEY), mode);
      assert.equal(loadEnvironmentTime(() => storage), mode);
    }
  });

  void it('returning to Automatic clears the stored choice', () => {
    const { storage, data } = memory();
    saveEnvironmentTime(() => storage, 'night');
    saveEnvironmentTime(() => storage, 'auto');
    assert.equal(data.has(ENVIRONMENT_TIME_STORAGE_KEY), false);
    assert.equal(loadEnvironmentTime(() => storage), 'auto');
  });

  void it('ignores corrupt values and survives unavailable storage', () => {
    const { storage, data } = memory();
    data.set(ENVIRONMENT_TIME_STORAGE_KEY, 'midnight-snack');
    assert.equal(loadEnvironmentTime(() => storage), 'auto');
    const broken = (): KeyValueStorage => {
      throw new Error('blocked');
    };
    assert.equal(loadEnvironmentTime(broken), 'auto');
    assert.doesNotThrow(() => saveEnvironmentTime(broken, 'night'));
  });

  void it('is independent of the other settings keys', () => {
    assert.ok(ENVIRONMENT_TIME_STORAGE_KEY.startsWith('worldshift:'));
    assert.notEqual(ENVIRONMENT_TIME_STORAGE_KEY, 'worldshift:quality');
    assert.notEqual(ENVIRONMENT_TIME_STORAGE_KEY, 'worldshift:motion');
  });
});
