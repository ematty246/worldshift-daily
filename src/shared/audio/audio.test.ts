import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createDailyPuzzleState } from '../daily/daily-format.ts';
import { generateDailyPuzzle } from '../daily/daily-generator.ts';
import { CivilSimulation } from '../civilization/civil-sim.ts';
import { islandBlueprint } from '../island-design/island-blueprints.ts';
import { ExploreInput, Walker } from '../exploration/explore-controls.ts';
import { buildWalkWorld, walk } from '../exploration/island-walk.ts';
import { islandToBoard } from '../exploration/tours.ts';
import { ISLAND_ARCHETYPES } from '../world-types.ts';
import type { PresentationAudioEvent } from '../cinematic/cinematic-hooks.ts';
import { AUDIO_CLIP_IDS, AUDIO_CLIP_BYTES, LOOPING_CLIPS, totalClipBytes } from './audio-assets.ts';
import { CueLimiter, cuesForAction, cuesForCommit, type CommitInput } from './audio-cues.ts';
import { AudioMixer, EmitterPool, LoopLayer, VoicePool, jump, ramp, type BufferLike, type EmitterRequest, type GraphLike, type NodeLike, type ParamLike } from './audio-graph.ts';
import { AudioLifecycle } from './audio-lifecycle.ts';
import { DISTANT_FLOOR, ONE_SHOT_LIMITS, POSITIONAL_LIMITS, attenuation, loopBounds, restorationAudio, selectEmitters, timeMix, weatherMix, type TimeInput, type WeatherInput } from './audio-mix.ts';
import { AUDIO_STORAGE_KEY, DEFAULT_AUDIO_SETTINGS, effectiveGain, isSilent, loadAudioSettings, parseAudioSettings, saveAudioSettings, withMuted, withVolume } from './audio-settings.ts';
import { CinematicScore, MAX_RESOURCE_CUES, musicForMode } from './cinematic-score.ts';
import { FootstepTracker, MIN_STEP_SPEED, WALK_STRIDE, pickVariation, surfaceAt } from './footsteps.ts';
import { civilSources, islandEmitters, islandOccasionals, nextInterval, residentStepDue, seededRandom } from './soundscape-plan.ts';

// ------------------------------------------------------------ Web Audio mock
class MockParam implements ParamLike {
  value: number;
  target: number;
  constructor(value = 0) {
    this.value = value;
    this.target = value;
  }
  setValueAtTime(value: number): void {
    this.value = value;
    this.target = value;
  }
  setTargetAtTime(value: number): void {
    this.target = value;
  }
  linearRampToValueAtTime(value: number): void {
    this.target = value;
  }
  cancelScheduledValues(): void {}
}

class MockGraph implements GraphLike {
  currentTime = 0;
  created = 0;
  sourcesCreated = 0;
  connections = 0;
  readonly live = new Set<MockSource>();
  readonly destination: NodeLike;
  constructor() {
    this.destination = this.node();
  }
  node(): NodeLike & { connected: number } {
    const n = {
      connected: 0,
      connect: (): void => {
        n.connected += 1;
        this.connections += 1;
      },
      disconnect: (): void => {
        this.connections -= n.connected;
        n.connected = 0;
      },
    };
    return n;
  }
  createGain() {
    this.created += 1;
    return Object.assign(this.node(), { gain: new MockParam(1) });
  }
  createBiquadFilter() {
    this.created += 1;
    return Object.assign(this.node(), { type: 'lowpass' as const, frequency: new MockParam(350), Q: new MockParam(1) });
  }
  createPanner() {
    this.created += 1;
    return Object.assign(this.node(), { panningModel: 'equalpower' as const, distanceModel: 'inverse' as const, refDistance: 1, maxDistance: 10000, rolloffFactor: 1, positionX: new MockParam(), positionY: new MockParam(), positionZ: new MockParam() });
  }
  createBufferSource(): MockSource {
    this.created += 1;
    this.sourcesCreated += 1;
    const s = new MockSource(this);
    this.live.add(s);
    return s;
  }
}

class MockSource {
  buffer: BufferLike | null = null;
  loop = false;
  loopStart = 0;
  loopEnd = 0;
  readonly playbackRate = new MockParam(1);
  onended: (() => void) | null = null;
  started = false;
  stopped = false;
  connected = 0;
  private readonly graph: MockGraph;
  constructor(graph: MockGraph) {
    this.graph = graph;
  }
  connect(): void {
    this.connected += 1;
    this.graph.connections += 1;
  }
  disconnect(): void {
    this.graph.connections -= this.connected;
    this.connected = 0;
  }
  start(): void {
    this.started = true;
  }
  stop(): void {
    this.stopped = true;
    this.graph.live.delete(this);
  }
}

const BUFFER: BufferLike = { duration: 4, sampleRate: 32000, length: 128000 };
const SHORT: BufferLike = { duration: 0.3, sampleRate: 32000, length: 9600 };
const REGION = { start: 0.05, end: 3.95 };

function request(id: string, gain: number, clip = 'clip'): EmitterRequest {
  return { id, clip, buffer: BUFFER, region: REGION, gain, rate: 1, x: 1, y: 0, z: 2, lowpass: 0, highpass: 0 };
}

class MemoryStorage {
  readonly data = new Map<string, string>();
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
  removeItem(key: string): void {
    this.data.delete(key);
  }
}

const DAY: TimeInput = { period: 'afternoon', night: 0, birdsong: 0.8, npcActivity: 0.9, vehicleActivity: 0.8, nocturnalWildlife: 0 };
const NIGHT: TimeInput = { period: 'night', night: 1, birdsong: 0.05, npcActivity: 0.15, vehicleActivity: 0.1, nocturnalWildlife: 0.9 };
const CLEAR: WeatherInput = { rain: 0, wind: 0.2, gust: 0.1, fog: 0, wetness: 0 };

// ------------------------------------------------------------ settings
void describe('audio preferences', () => {
  void it('defaults to the initial mixing targets and round-trips through storage', () => {
    const storage = new MemoryStorage();
    assert.deepEqual(loadAudioSettings(() => storage), DEFAULT_AUDIO_SETTINGS);
    assert.deepEqual(DEFAULT_AUDIO_SETTINGS.volumes, { master: 1, music: 1, sfx: 0.65, ambience: 0.65, exploration: 0.7, cinematic: 0.7 });
    const changed = withMuted(withVolume(withVolume(DEFAULT_AUDIO_SETTINGS, 'music', 0.12), 'sfx', 1.7), true);
    saveAudioSettings(() => storage, changed);
    assert.ok(storage.data.has(AUDIO_STORAGE_KEY));
    const loaded = loadAudioSettings(() => storage);
    assert.equal(loaded.volumes.music, 0.12);
    assert.equal(loaded.volumes.sfx, 1, 'clamped to 0‒1');
    assert.equal(loaded.muted, true, 'mute persists across sessions');
  });

  void it('falls back field by field on corrupt data and survives unavailable storage', () => {
    assert.deepEqual(parseAudioSettings('not json'), DEFAULT_AUDIO_SETTINGS);
    const partial = parseAudioSettings(JSON.stringify({ volumes: { music: 0.5, sfx: 'loud', master: Number.NaN }, muted: 'yes' }));
    assert.equal(partial.volumes.music, 0.5);
    assert.equal(partial.volumes.sfx, DEFAULT_AUDIO_SETTINGS.volumes.sfx);
    assert.equal(partial.volumes.master, DEFAULT_AUDIO_SETTINGS.volumes.master);
    assert.equal(partial.muted, false);
    const broken = (): MemoryStorage => {
      throw new Error('sandboxed');
    };
    assert.deepEqual(loadAudioSettings(broken), DEFAULT_AUDIO_SETTINGS);
    assert.doesNotThrow(() => saveAudioSettings(broken, DEFAULT_AUDIO_SETTINGS));
  });

  void it('computes master × channel gains with a perceptual taper, and mute silences everything', () => {
    const s = DEFAULT_AUDIO_SETTINGS;
    assert.ok(Math.abs(effectiveGain(s, 'music') - 1) < 1e-9, 'master and music default to 100%');
    assert.ok(Math.abs(effectiveGain(s, 'master') - 1) < 1e-9);
    const muted = withMuted(s, true);
    for (const channel of ['master', 'music', 'sfx', 'ambience', 'exploration', 'cinematic'] as const) {
      assert.equal(effectiveGain(muted, channel), 0);
      assert.ok(isSilent(muted, channel));
    }
    assert.ok(isSilent(withVolume(s, 'master', 0), 'cinematic'));
    assert.ok(!isSilent(s, 'cinematic'));
  });

  void it('applies settings to the existing bus gains (ramped, nothing rebuilt)', () => {
    const graph = new MockGraph();
    const mixer = new AudioMixer(graph, DEFAULT_AUDIO_SETTINGS);
    const nodes = graph.created;
    mixer.apply(withVolume(DEFAULT_AUDIO_SETTINGS, 'music', 1));
    assert.equal(graph.created, nodes);
    assert.equal(mixer.buses.music.gain instanceof MockParam && mixer.buses.music.gain.target, 1);
    mixer.apply(withMuted(DEFAULT_AUDIO_SETTINGS, true));
    assert.equal(mixer.master.gain instanceof MockParam && mixer.master.gain.target, 0);
    mixer.dispose();
    assert.equal(graph.connections, 0);
  });
});

// ------------------------------------------------------------ mixing rules
void describe('restoration, time of day and weather mixing', () => {
  void it('keeps dormant machinery silent and grows smoothly with restoration', () => {
    assert.equal(restorationAudio(0).machinery, 0);
    assert.equal(restorationAudio(0).civil, 0);
    assert.ok(restorationAudio(0).nature > 0, 'nature still breathes on a dormant island');
    let previous = -1;
    for (let level = 0; level <= 3; level += 0.05) {
      const m = restorationAudio(level).machinery;
      assert.ok(m >= previous - 1e-9, 'machinery never drops as restoration rises');
      assert.ok(m - previous < 0.06 || previous < 0, 'no jumps between states');
      previous = m;
    }
    assert.equal(restorationAudio(3).richness, 1);
    assert.equal(restorationAudio(Number.NaN).machinery, 0);
  });

  void it('follows the shared environment clock: birds by day, crickets at night', () => {
    const day = timeMix(DAY);
    const night = timeMix(NIGHT);
    assert.ok(day.birds > night.birds * 3);
    assert.ok(night.crickets > 0.6 && day.crickets === 0);
    assert.ok(day.chatter > night.chatter && day.traffic > night.traffic);
    assert.ok(night.machinery > 0.4, 'essential infrastructure keeps running at night');
    // Continuous: a tiny change of time is a tiny change of sound (crossfade, not a switch).
    const dusk = timeMix({ ...DAY, period: 'evening', night: 0.5, birdsong: 0.4 });
    const dusk2 = timeMix({ ...DAY, period: 'evening', night: 0.51, birdsong: 0.4 });
    assert.ok(Math.abs(dusk.crickets - dusk2.crickets) < 0.05);
  });

  void it('responds to all six weather conditions without restarting anything', () => {
    const clear = weatherMix(CLEAR);
    const rain = weatherMix({ rain: 0.7, wind: 0.4, gust: 0.3, fog: 0.1, wetness: 0.7 });
    const storm = weatherMix({ rain: 1, wind: 0.95, gust: 0.9, fog: 0.1, wetness: 1 });
    const fog = weatherMix({ rain: 0, wind: 0.1, gust: 0, fog: 1, wetness: 0.3 });
    const cloudy = weatherMix({ rain: 0, wind: 0.45, gust: 0.3, fog: 0.1, wetness: 0 });
    const post = weatherMix({ rain: 0, wind: 0.2, gust: 0.1, fog: 0.1, wetness: 0.8 });
    assert.equal(clear.rain, 0);
    assert.ok(rain.rain > 0.6 && storm.rain === 1);
    assert.ok(cloudy.wind > clear.wind, 'cloudy is slightly windier');
    assert.ok(storm.gust > rain.gust && storm.wind > rain.wind);
    assert.ok(rain.wildlife < 0.3, 'rain quiets birds');
    assert.ok(post.wildlife === 1 && post.drips > 0.5, 'after rain: dripping and returning birds');
    assert.ok(fog.distance >= 0.5 && fog.distance < clear.distance, 'fog softens the distance but never mutes');
    assert.ok(fog.distantCutoff < clear.distantCutoff);
  });

  void it('attenuates smoothly with distance, exactly 0 at the culling distance', () => {
    assert.equal(attenuation(0.2, 0.5, 10), 1);
    assert.equal(attenuation(10, 0.5, 10), 0);
    let previous = 1;
    for (let d = 0.5; d <= 10; d += 0.1) {
      const a = attenuation(d, 0.5, 10);
      assert.ok(a <= previous + 1e-12);
      previous = a;
    }
    assert.equal(attenuation(Number.NaN, 0.5, 10), 0);
  });

  void it('approaching the Aquafall waterfall makes it louder', () => {
    const fall = islandEmitters('island-water', islandBlueprint('water')).find((e) => e.driver === 'waterfall');
    assert.ok(fall, 'the waterfall has a positional source from its blueprint anchor');
    const levels = [3, 2, 1, 0.5].map((d) => attenuation(d, fall.radius, 6));
    for (let i = 1; i < levels.length; i += 1) assert.ok((levels[i] ?? 0) > (levels[i - 1] ?? 0));
  });

  void it('trims MP3 encoder padding from loop points', () => {
    const samples = [0, 0, 0, 0.0001, 0.2, -0.3, 0.1, 0.05, 0, 0];
    assert.deepEqual(loopBounds(samples), { start: 4, end: 8 });
    assert.deepEqual(loopBounds([0, 0, 0]), { start: 0, end: 3 });
  });
});

// ------------------------------------------------------------ positional sources
void describe('positional sources', () => {
  void it('places every island source in island-local space from the blueprint', () => {
    for (const archetype of ISLAND_ARCHETYPES) {
      const bp = islandBlueprint(archetype);
      const emitters = islandEmitters(`island-${archetype}`, bp);
      assert.ok(emitters.length >= 2, `${archetype} has sources`);
      for (const e of emitters) {
        assert.ok(Math.hypot(e.x, e.z) < 3.4, `${e.id} on or at the edge of its island`);
        assert.ok(e.gain > 0 && e.gain <= 1 && e.radius > 0);
        assert.ok(AUDIO_CLIP_IDS.includes(e.clip));
        assert.ok(LOOPING_CLIPS.has(e.clip), 'positional emitters are loops');
      }
    }
    const forge = islandEmitters('f', islandBlueprint('factory'));
    assert.ok(forge.some((e) => e.driver === 'machinery' && e.clip === 'machine-vent'), 'Forge chimneys ventilate');
    const aqua = islandEmitters('w', islandBlueprint('water'));
    assert.ok(aqua.some((e) => e.clip === 'machine-pump'), 'Aquafall pumping station');
    assert.ok(aqua.some((e) => e.driver === 'water'), 'reservoir and channels');
    const haven = islandEmitters('h', islandBlueprint('residential'));
    assert.ok(haven.some((e) => e.clip === 'water-fountain'));
  });

  void it('follows the island transform after moving or rotating it', () => {
    const fall = islandEmitters('w', islandBlueprint('water')).find((e) => e.driver === 'waterfall');
    assert.ok(fall);
    const a = islandToBoard({ x: fall.x, y: fall.y, z: fall.z }, { row: 0, col: 0 }, 0);
    const b = islandToBoard({ x: fall.x, y: fall.y, z: fall.z }, { row: 2, col: 1 }, 1);
    const c = islandToBoard({ x: fall.x, y: fall.y, z: fall.z }, { row: 2, col: 1 }, 3);
    assert.notDeepEqual(a, b, 'moved island → moved source');
    assert.ok(Math.hypot(b.x - c.x, b.z - c.z) > 0.5, 'rotation moves the source around the island');
    const centre = islandToBoard({ x: 0, y: 0, z: 0 }, { row: 2, col: 1 }, 1);
    const r1 = Math.hypot(b.x - centre.x, b.z - centre.z);
    const r2 = Math.hypot(c.x - centre.x, c.z - centre.z);
    assert.ok(Math.abs(r1 - r2) < 1e-6, 'distance from the island centre is preserved');
  });

  void it('limits simultaneous positional sources per quality tier', () => {
    assert.deepEqual(POSITIONAL_LIMITS, { low: 4, medium: 8, high: 12 });
    assert.ok(ONE_SHOT_LIMITS.low < ONE_SHOT_LIMITS.high);
    const candidates = Array.from({ length: 40 }, (_, i) => ({ id: `e${i}`, gain: (i + 1) / 40 }));
    for (const tier of ['low', 'medium', 'high'] as const) {
      const chosen = selectEmitters(candidates, POSITIONAL_LIMITS[tier], new Set());
      assert.equal(chosen.length, POSITIONAL_LIMITS[tier]);
      assert.equal(chosen[0], 'e39', 'loudest first');
    }
    assert.deepEqual(selectEmitters([{ id: 'x', gain: 0.001 }], 12, new Set()), [], 'inaudible sources are culled');
    // Hysteresis: a playing source is not displaced by a marginally louder one.
    assert.deepEqual(selectEmitters([{ id: 'old', gain: 0.5 }, { id: 'new', gain: 0.55 }], 1, new Set(['old'])), ['old']);

    const graph = new MockGraph();
    const pool = new EmitterPool(graph, graph.destination, POSITIONAL_LIMITS.medium, seededRandom(1));
    pool.update(candidates.map((c) => request(c.id, c.gain)));
    assert.equal(pool.active, 8);
    assert.ok(pool.sources <= 8);
    pool.setLimit(POSITIONAL_LIMITS.low);
    pool.update(candidates.map((c) => request(c.id, c.gain)));
    assert.ok(pool.active <= 4);
  });

  void it('keeps a continuing loop playing instead of restarting it', () => {
    const graph = new MockGraph();
    const pool = new EmitterPool(graph, graph.destination, 12, seededRandom(2));
    pool.update([request('fall', 0.5)]);
    const sources = graph.sourcesCreated;
    for (let i = 0; i < 50; i += 1) {
      graph.currentTime += 0.12;
      pool.update([request('fall', 0.3 + (i % 5) * 0.1)]);
    }
    assert.equal(graph.sourcesCreated, sources, 'gain changes (weather, distance) never restart the loop');
    const layer = new LoopLayer(graph, graph.destination);
    layer.start(BUFFER, REGION);
    layer.start(BUFFER, REGION);
    layer.set(0.4);
    layer.set(0.9);
    assert.equal(graph.sourcesCreated, sources + 1, 'a bed starts once');
    layer.dispose();
    pool.dispose();
  });

  void it('derives vehicle and resident sources only from present, moving civilization entities', () => {
    const sim = new CivilSimulation(ISLAND_ARCHETYPES.map((archetype, i) => ({ id: `island-${archetype}`, archetype, seed: 100 + i })), { quality: 'high', reducedMotion: false });
    const before = JSON.stringify(sim.entities.map((e) => [e.x, e.z, e.presence, e.state]));
    for (let i = 0; i < 600; i += 1) sim.step(1 / 30, { minutesOfDay: 14 * 60, daylight: 1, night: 0 }, () => 3);
    const sources = civilSources(sim.entities);
    for (const s of sources) {
      const e = sim.entities.find((x) => x.spec.id === s.id);
      assert.ok(e && e.presence >= 0.4);
      if (e.spec.kind === 'vehicle') assert.ok(Math.abs(e.speedNow) > 0, 'parked vehicles are silent');
      assert.ok(s.gain > 0 && s.gain <= 0.6);
    }
    assert.ok(sources.some((s) => s.clip === 'engine-diesel' || s.clip === 'engine-car'), 'moving vehicles are heard');
    assert.notEqual(before, JSON.stringify(sim.entities.map((e) => [e.x, e.z, e.presence, e.state])), 'the simulation ran');
    const snapshot = JSON.stringify(sim.entities.map((e) => [e.x, e.z, e.presence, e.state, e.speedNow]));
    civilSources(sim.entities);
    assert.equal(JSON.stringify(sim.entities.map((e) => [e.x, e.z, e.presence, e.state, e.speedNow])), snapshot, 'reading sources never changes entities');
    assert.ok(residentStepDue(3.0, 3.2));
    assert.ok(!residentStepDue(3.2, 3.3));
    assert.ok(!residentStepDue(3.3, 3.2));
  });

  void it('times occasional wildlife and machinery sounds with bounded, irregular intervals', () => {
    const occ = islandOccasionals('island-forest', islandBlueprint('forest'), []);
    const birds = occ.find((o) => o.kind === 'bird');
    assert.ok(birds);
    const random = seededRandom(7);
    const intervals = Array.from({ length: 200 }, () => nextInterval(random(), birds, 1));
    for (const t of intervals) assert.ok(t >= birds.min && t <= birds.max);
    assert.ok(new Set(intervals.map((t) => t.toFixed(2))).size > 100, 'not a fixed rhythm');
    assert.equal(nextInterval(0.5, birds, 0), Infinity, 'inactive: silent');
    assert.ok(nextInterval(0.5, birds, 0.25) > nextInterval(0.5, birds, 1), 'rain or night stretches the gaps');
    assert.ok(!islandOccasionals('island-factory', islandBlueprint('factory'), []).some((o) => o.kind === 'bird'), 'no wildlife forced where there is none');
  });

  void it('keeps the distant floating world faintly audible from the overview', () => {
    assert.ok(DISTANT_FLOOR.overview > DISTANT_FLOOR.explore);
  });
});

// ------------------------------------------------------------ footsteps
void describe('footsteps', () => {
  void it('counts steps along actual movement, faster when running', () => {
    const tracker = new FootstepTracker();
    let walking = 0;
    for (let i = 0; i < 120; i += 1) if (tracker.update(1 / 60, 0.32 / 60, true)) walking += 1;
    const runner = new FootstepTracker();
    let running = 0;
    let ranFlag = false;
    for (let i = 0; i < 120; i += 1) {
      const step = runner.update(1 / 60, 0.62 / 60, true);
      if (step) {
        running += 1;
        ranFlag = step.running;
      }
    }
    assert.ok(walking >= 3 && walking <= 5, `walking cadence ${walking} steps in 2 s`);
    assert.ok(running > walking && ranFlag);
    // Frame-rate independent: the same distance at 20 fps gives the same count (±1).
    const slow = new FootstepTracker();
    let slowSteps = 0;
    for (let i = 0; i < 40; i += 1) if (slow.update(1 / 20, 0.32 / 20, true)) slowSteps += 1;
    assert.ok(Math.abs(slowSteps - walking) <= 1);
  });

  void it('never steps while stationary, blocked, shuffling or carried by a camera blend', () => {
    const tracker = new FootstepTracker();
    for (let i = 0; i < 300; i += 1) assert.equal(tracker.update(1 / 60, 0, true), null);
    for (let i = 0; i < 300; i += 1) assert.equal(tracker.update(1 / 60, (MIN_STEP_SPEED * 0.5) / 60, true), null);
    for (let i = 0; i < 300; i += 1) assert.equal(tracker.update(1 / 60, 0.62 / 60, false), null, 'inactive (overview, aerial blend, frozen entry)');
    // A real collision: walking into Voltspire's substation stops at its wall and the steps stop with it.
    const bp = islandBlueprint('power');
    const world = buildWalkWorld(bp, 5);
    const sub = bp.structures.find((s) => s.id === 'substation');
    assert.ok(sub);
    const p = { x: sub.x, z: sub.z + sub.depth / 2 + 0.12 };
    const steps = new FootstepTracker();
    let afterContact = 0;
    let contact = false;
    for (let i = 0; i < 240; i += 1) {
      const r = walk(world, p, 0, -0.32 / 60);
      if (r.moved < 1e-4) contact = true;
      const step = steps.update(1 / 60, r.moved, true);
      if (contact && step) afterContact += 1;
    }
    assert.ok(contact, 'the wall stopped the walker');
    assert.equal(afterContact, 0, 'no footsteps while pushing against the building');
  });

  void it('steps follow a real walker and read the surface from the road metadata', () => {
    const bp = islandBlueprint('residential');
    const walker = new Walker(buildWalkWorld(bp, 9));
    const input = new ExploreInput();
    input.press('forward');
    const tracker = new FootstepTracker();
    let steps = 0;
    for (let i = 0; i < 180; i += 1) {
      const frame = walker.update(1 / 60, input, true);
      if (tracker.update(1 / 60, frame.stride, true)) steps += 1;
    }
    assert.ok(steps > 0 && steps < 12, `${steps} steps in 3 s`);
    const plaza = bp.roads.find((r) => r.kind === 'plaza' || r.kind === 'road');
    assert.ok(plaza);
    const pt = plaza.points[0];
    assert.ok(pt);
    assert.equal(surfaceAt(bp, pt.x, pt.z), 'stone');
    assert.equal(surfaceAt({ roads: [] }, 0, 0), 'grass');
    assert.equal(surfaceAt({ roads: [{ id: 't', kind: 'trail', points: [{ x: 0, z: 0 }, { x: 1, z: 0 }], width: 0.1, closed: false }] }, 0.5, 0.01), 'dirt');
    assert.ok(WALK_STRIDE > 0.1);
    for (let i = 0; i < 50; i += 1) {
      const v = pickVariation(6, 2, i / 50);
      assert.ok(v !== 2 && v >= 0 && v < 6, 'never the same footstep sample twice in a row');
    }
  });
});

// ------------------------------------------------------------ gameplay cues
void describe('gameplay cues', () => {
  const base: CommitInput = { source: 'action', action: 'MOVE_ISLAND', newlyMatched: [], deactivated: 0, flowsStopped: 0, percentDelta: 0, victory: false, movesExhausted: false, settleDelay: 0.4 };

  void it('maps accepted actions to their own sounds', () => {
    assert.equal(cuesForAction({ type: 'ROTATE_ISLAND', islandId: 'a', direction: 'clockwise' })[0]?.id, 'rotate-cw');
    assert.equal(cuesForAction({ type: 'ROTATE_ISLAND', islandId: 'a', direction: 'anticlockwise' })[0]?.id, 'rotate-ccw');
    assert.equal(cuesForAction({ type: 'MOVE_ISLAND', islandId: 'a', to: { row: 0, col: 0 } })[0]?.id, 'move');
    assert.equal(cuesForAction({ type: 'UNDO' })[0]?.id, 'undo');
    assert.equal(cuesForAction({ type: 'RESET' })[0]?.id, 'reset');
  });

  void it('voices connections per resource, progress, interruptions and exhausted moves at the settle time', () => {
    const cues = cuesForCommit({ ...base, newlyMatched: ['water', 'water', 'electricity', 'food', 'ecology'], percentDelta: 20 });
    const connects = cues.filter((c) => c.id === 'connect');
    assert.deepEqual(connects.map((c) => c.resource), ['water', 'electricity', 'food'], 'one per resource, capped');
    assert.ok(cues.every((c) => c.delay >= 0.4), 'aligned with the island settling');
    assert.ok(cues.some((c) => c.id === 'progress'));
    assert.ok(cuesForCommit({ ...base, deactivated: 1 }).some((c) => c.id === 'disconnect'));
    assert.ok(cuesForCommit({ ...base, movesExhausted: true }).some((c) => c.id === 'exhausted'));
    assert.ok(!cuesForCommit({ ...base, victory: true, percentDelta: 30 }).some((c) => c.id === 'progress' || c.id === 'victory'), 'the victory is voiced by the cinematic');
  });

  void it('makes no sound when progress is loaded or the puzzle is swapped (no duplicates)', () => {
    assert.deepEqual(cuesForCommit({ ...base, source: 'replace', action: null, newlyMatched: ['water'], percentDelta: 100, victory: true }), []);
    assert.deepEqual(cuesForCommit({ ...base, action: 'UNDO', newlyMatched: ['water'] }), []);
  });

  void it('rate-limits rapid interaction', () => {
    const limiter = new CueLimiter();
    assert.ok(limiter.allow('select', 0));
    assert.ok(!limiter.allow('select', 0.02), 'cooldown');
    assert.ok(limiter.allow('select', 0.2));
    assert.ok(limiter.allow('connect', 0.3, 'water'));
    assert.ok(limiter.allow('connect', 0.3, 'food'), 'each resource has its own cooldown');
    assert.ok(!limiter.allow('connect', 0.31, 'water'));
    const burst = new CueLimiter(0.5, 3);
    const allowed = ['move', 'undo', 'reset', 'progress', 'medal'].filter((id, i) => burst.allow(id === 'move' ? 'move' : id === 'undo' ? 'undo' : id === 'reset' ? 'reset' : id === 'progress' ? 'progress' : 'medal', 1 + i * 0.01));
    assert.equal(allowed.length, 3, 'at most three cues start in one burst');
  });

  void it('bounds one-shot voices and steals the oldest', () => {
    const graph = new MockGraph();
    const pool = new VoicePool(graph, graph.destination, ONE_SHOT_LIMITS.medium, false);
    for (let i = 0; i < 40; i += 1) pool.play({ buffer: SHORT, gain: 0.5, rate: 1, delay: 0, position: null, lowpass: 0 });
    assert.equal(pool.size, ONE_SHOT_LIMITS.medium);
    assert.ok(pool.active <= ONE_SHOT_LIMITS.medium);
    assert.ok(graph.live.size <= ONE_SHOT_LIMITS.medium, 'stolen voices are stopped');
    assert.ok(pool.stolen > 0);
    pool.dispose();
    assert.equal(graph.connections, 0, 'every node disconnected');
  });
});

// ------------------------------------------------------------ cinematic
function score(events: readonly PresentationAudioEvent[]): string[] {
  const s = new CinematicScore();
  return events.flatMap((e) => s.handle(e).map((c) => (c.type === 'music' ? `music:${c.state}` : c.type === 'resource' ? `resource:${c.resource}${c.final ? '!' : ''}` : c.type)));
}

const CINEMATIC: PresentationAudioEvent[] = [
  { type: 'cinematic-start', replay: false },
  { type: 'resource-activation', connectionId: 'c1', resource: 'water', final: true },
  { type: 'resource-activation', connectionId: 'c1', resource: 'water', final: true },
  { type: 'resource-activation', connectionId: 'c2', resource: 'electricity', final: false },
  { type: 'island-restored', islandId: 'i1', archetype: 'water' },
  { type: 'cinematic-beat', beat: 'cascade' },
  { type: 'celebration', islands: ['i1'] },
  { type: 'cinematic-beat', beat: 'celebrate' },
  { type: 'cinematic-beat', beat: 'reveal' },
  { type: 'cinematic-beat', beat: 'settle' },
  { type: 'cinematic-end', skipped: false },
];

void describe('cinematic audio', () => {
  void it('follows the director events in order, each bridge once', () => {
    assert.deepEqual(score(CINEMATIC), ['music:victory', 'swell', 'resource:water!', 'resource:electricity', 'bloom', 'celebrate', 'resolve', 'theme', 'music:overview']);
  });

  void it('stops cleanly when skipped, with no theme or late cues', () => {
    const skipped = score([...CINEMATIC.slice(0, 5), { type: 'cinematic-end', skipped: true }, { type: 'resource-activation', connectionId: 'c9', resource: 'food', final: false }]);
    assert.deepEqual(skipped.slice(-2), ['stop', 'music:overview']);
    assert.ok(!skipped.includes('theme'));
  });

  void it('replays identically (cosmetic) and gives reduced motion a short theme', () => {
    const replay = CINEMATIC.map((e) => (e.type === 'cinematic-start' ? { type: 'cinematic-start' as const, replay: true } : e));
    assert.deepEqual(score(replay), score(CINEMATIC));
    const reduced = score([{ type: 'cinematic-start', replay: false }, { type: 'resource-activation', connectionId: 'c1', resource: 'food', final: true }, { type: 'cinematic-end', skipped: false }]);
    assert.deepEqual(reduced, ['music:victory', 'swell', 'resource:food!', 'theme', 'music:overview']);
  });

  void it('ignores stray events outside a cinematic and caps a large network', () => {
    assert.deepEqual(score([{ type: 'resource-activation', connectionId: 'x', resource: 'water', final: true }, { type: 'island-restored', islandId: 'a', archetype: 'farm' }]), []);
    const many: PresentationAudioEvent[] = [{ type: 'cinematic-start', replay: false }, ...Array.from({ length: 20 }, (_, i): PresentationAudioEvent => ({ type: 'resource-activation', connectionId: `c${i}`, resource: 'materials', final: false }))];
    assert.equal(score(many).filter((c) => c.startsWith('resource')).length, MAX_RESOURCE_CUES);
    assert.equal(musicForMode('tour'), 'tour');
    assert.equal(musicForMode('explore'), 'explore');
    assert.equal(musicForMode('inspect'), 'overview');
  });
});

// ------------------------------------------------------------ lifecycle
void describe('audio context lifecycle', () => {
  void it('reconciles an unmute that arrived while the muted context was still being suspended, once', () => {
    const life = new AudioLifecycle(true);
    assert.equal(life.gesture(), 'create');
    // The create (inside the gesture) ran; being muted, the engine suspends it.
    life.settled(true, 'running');
    assert.equal(life.reconcile(), 'suspend');
    // Unmuted from the settings checkbox while that suspend is in flight: the context still reads running.
    assert.equal(life.setMuted(false), 'none');
    life.contextChanged('suspended');
    assert.equal(life.reconcile(), 'resume', 'the completed suspend is undone once');
    assert.equal(life.reconcile(), 'none', 'never a second attempt while one is pending');
    life.settled(true, 'running');
    assert.equal(life.status, 'running');
    assert.equal(life.reconcile(), 'none');
  });

  void it('reconcile never loops on a refused resume and suspends what should be quiet', () => {
    const life = new AudioLifecycle(false);
    life.gesture();
    life.settled(false, 'suspended');
    assert.equal(life.status, 'blocked');
    assert.equal(life.reconcile(), 'none', 'a refusal waits for the next gesture');
    assert.equal(life.gesture(), 'resume');
    life.settled(true, 'running');
    life.setMuted(true);
    life.contextChanged('running');
    assert.equal(life.reconcile(), 'suspend');
    // A context created while muted that never ran can still be resumed by the unmute itself.
    const muted = new AudioLifecycle(true);
    muted.gesture();
    muted.settled(true, 'suspended');
    assert.equal(muted.setMuted(false), 'resume');
  });

  void it('stays silent until a gesture, then creates the context once', () => {
    const life = new AudioLifecycle(false);
    assert.equal(life.status, 'locked');
    assert.ok(life.needsGesture);
    assert.equal(life.visibility(false), 'none', 'never starts without a gesture');
    assert.equal(life.gesture(), 'create');
    assert.equal(life.gesture(), 'none', 'no second attempt while one is pending');
    life.settled(true, 'running');
    assert.equal(life.status, 'running');
    assert.ok(!life.needsGesture);
    assert.equal(life.gesture(), 'none');
  });

  void it('offers Enable Sound when the browser refuses, and handles unavailability', () => {
    const life = new AudioLifecycle(false);
    assert.equal(life.gesture(), 'create');
    life.settled(false, 'suspended');
    assert.equal(life.status, 'blocked');
    assert.ok(life.needsGesture);
    assert.equal(life.gesture(), 'resume');
    life.settled(true, 'running');
    assert.equal(life.status, 'running');
    const none = new AudioLifecycle(false);
    none.markUnavailable();
    assert.equal(none.status, 'unavailable');
    assert.equal(none.gesture(), 'none');
    assert.ok(!none.needsGesture, 'no nagging when the device has no audio');
  });

  void it('suspends when hidden and resumes on return only if allowed', () => {
    const life = new AudioLifecycle(false);
    life.gesture();
    life.settled(true, 'running');
    assert.equal(life.visibility(true), 'suspend');
    life.contextChanged('suspended');
    assert.equal(life.gesture(), 'none', 'no resume while hidden');
    assert.equal(life.visibility(false), 'resume');
    life.settled(true, 'running');
    // Muted while hidden: returning must not override the mute.
    assert.equal(life.visibility(true), 'suspend');
    life.contextChanged('suspended');
    assert.equal(life.setMuted(true), 'none');
    assert.equal(life.visibility(false), 'none');
    assert.equal(life.status, 'paused');
    assert.equal(life.setMuted(false), 'resume');
    life.settled(true, 'running');
    // iOS interruption (a call): resumes on the next gesture, never by itself.
    life.contextChanged('interrupted');
    assert.equal(life.status, 'blocked');
    assert.equal(life.gesture(), 'resume');
  });

  void it('creates the context on a first gesture even while muted, but keeps it quiet', () => {
    const life = new AudioLifecycle(true);
    assert.equal(life.status, 'paused');
    assert.ok(!life.needsGesture);
    assert.equal(life.gesture(), 'create');
    life.settled(true, 'running');
    assert.equal(life.setMuted(true), 'suspend');
  });
});

// ------------------------------------------------------------ cleanup and isolation
void describe('cleanup and isolation', () => {
  void it('repeated exploration visits reuse slots and leave no sources behind', () => {
    const graph = new MockGraph();
    const pool = new EmitterPool(graph, graph.destination, 12, seededRandom(3));
    const voices = new VoicePool(graph, graph.destination, 6);
    let nodesAfterFirst = 0;
    for (let visit = 0; visit < 10; visit += 1) {
      // Enter: sources around the island; footsteps.
      for (let t = 0; t < 20; t += 1) {
        graph.currentTime += 0.12;
        pool.update(Array.from({ length: 8 }, (_, i) => request(`v${visit}-e${i}`, 0.5, `clip${i % 4}`)));
        voices.play({ buffer: SHORT, gain: 0.3, rate: 1, delay: 0, position: { x: 0, y: 0, z: 0 }, lowpass: 0 });
      }
      // Exit: release everything and let the fades finish.
      pool.releaseAll();
      graph.currentTime += 1;
      pool.update([]);
      voices.stopAll();
      graph.currentTime += 1;
      assert.equal(pool.active, 0);
      assert.equal(pool.sources, 0, 'released sources stop once silent');
      if (visit === 0) nodesAfterFirst = pool.nodes;
    }
    assert.equal(pool.nodes, nodesAfterFirst, 'no node growth across visits');
    pool.dispose();
    voices.dispose();
    assert.equal(graph.connections, 0);
  });

  void it('never touches puzzle state: cue mapping and the soundscape plan read only', () => {
    const state = createDailyPuzzleState(generateDailyPuzzle('2026-12-03').puzzle);
    const before = JSON.stringify(state);
    for (const archetype of ISLAND_ARCHETYPES) {
      const bp = islandBlueprint(archetype);
      const bpBefore = JSON.stringify(bp);
      islandEmitters(`island-${archetype}`, bp);
      islandOccasionals(`island-${archetype}`, bp, []);
      assert.equal(JSON.stringify(bp), bpBefore);
    }
    cuesForCommit({ source: 'action', action: 'MOVE_ISLAND', newlyMatched: ['water'], deactivated: 0, flowsStopped: 0, percentDelta: 10, victory: false, movesExhausted: false, settleDelay: 0.3 });
    for (const island of state.islands) cuesForAction({ type: 'ROTATE_ISLAND', islandId: island.id, direction: 'clockwise' });
    assert.equal(JSON.stringify(state), before, 'no moves spent, no island moved');
  });

  void it('bundles a modest, fully counted set of clips', () => {
    assert.equal(AUDIO_CLIP_IDS.length, Object.keys(AUDIO_CLIP_BYTES).length);
    assert.ok(totalClipBytes() < 5 * 1024 * 1024, 'under the 5 MB budget');
    for (const id of LOOPING_CLIPS) assert.ok(AUDIO_CLIP_IDS.includes(id));
  });
});

// ------------------------------------------------------------ steady playback (audio-thread cost)
/** A param that keeps its event list, to check what reaches the audio thread. */
class RecordingParam implements ParamLike {
  value: number;
  readonly events: string[] = [];
  constructor(value = 0) {
    this.value = value;
  }
  setValueAtTime(value: number, time: number): void {
    this.events.push(`set ${value}@${time.toFixed(2)}`);
  }
  setTargetAtTime(value: number, time: number): void {
    this.events.push(`target ${value}@${time.toFixed(2)}`);
  }
  linearRampToValueAtTime(value: number, time: number): void {
    this.events.push(`linear ${value}@${time.toFixed(2)}`);
  }
  cancelScheduledValues(time: number): void {
    this.events.push(`cancel@${time.toFixed(2)}`);
  }
}

void describe('audio-thread cost', () => {
  void it('closes every exponential approach, so a settled parameter is back on the fast path', () => {
    const p = new RecordingParam(0.5);
    ramp(p, 0.2, 1, 0.25);
    const last = p.events[p.events.length - 1];
    assert.equal(last, 'set 0.2@3.00', 'a plain value event after the approach ends the automation (8 time constants)');
    assert.equal(p.events.filter((e) => e.startsWith('target')).length, 1);
  });

  void it('ignores a request for the value a parameter already heads to (no endless re-automation)', () => {
    const p = new RecordingParam(1);
    ramp(p, 0.3, 0, 0.2);
    const sent = p.events.length;
    for (let i = 1; i <= 50; i += 1) ramp(p, 0.3, i * 0.12, 0.2);
    ramp(p, 0.30001, 7, 0.2);
    assert.equal(p.events.length, sent, 'repeated and inaudibly different targets send nothing');
    ramp(p, 0.5, 8, 0.2);
    assert.ok(p.events.length > sent, 'a real change is still applied');
  });

  void it('widens the dead band for filter cutoffs and positions only when asked', () => {
    const f = new RecordingParam(2000);
    ramp(f, 2000, 0, 0.3, 60);
    const sent = f.events.length;
    ramp(f, 2040, 1, 0.3, 60);
    assert.equal(f.events.length, sent, '2 % away is not worth an update');
    ramp(f, 2400, 2, 0.3, 72);
    assert.ok(f.events.length > sent);
  });

  void it('does not skip a ramp to the old target after the parameter was set directly', () => {
    const p = new RecordingParam(0);
    ramp(p, 0, 0, 0.1);
    jump(p, 0.8, 1);
    const sent = p.events.length;
    ramp(p, 0, 2, 0.1);
    assert.ok(p.events.length > sent, 'the jump forgot the earlier target of 0, so the fade out is not skipped');
  });

  void it('starts at most startsPerPass new loops per pass and fills the rest on the next passes', () => {
    const graph = new MockGraph();
    const pool = new EmitterPool(graph, graph.destination, 8, seededRandom(3));
    pool.startsPerPass = 2;
    const wanted = Array.from({ length: 8 }, (_, i) => request(`e${i}`, 0.5, `clip${i}`));
    pool.update(wanted);
    assert.equal(pool.sources, 2, 'only two start at once');
    let passes = 1;
    while (pool.sources < 8 && passes < 10) {
      pool.update(wanted);
      passes += 1;
    }
    assert.equal(pool.sources, 8);
    assert.equal(passes, 4, 'eight loops arrive over four passes (about half a second)');
    assert.equal(pool.started, 8, 'nothing started twice');
  });

  void it('fades a stolen one-shot instead of cutting it', () => {
    const graph = new MockGraph();
    const gains: RecordingParam[] = [];
    const createGain = graph.createGain.bind(graph);
    graph.createGain = () => {
      const gain = createGain();
      const recorded = new RecordingParam(1);
      gains.push(recorded);
      return Object.assign(gain, { gain: recorded });
    };
    const pool = new VoicePool(graph, graph.destination, 1, false);
    pool.play({ buffer: BUFFER, gain: 0.5, rate: 1, delay: 0, position: null, lowpass: 0 });
    graph.currentTime = 0.5;
    pool.play({ buffer: SHORT, gain: 0.5, rate: 1, delay: 0, position: null, lowpass: 0 });
    const events = gains[0]?.events ?? [];
    assert.ok(events.some((e) => e.startsWith('linear 0@0.51')), 'the old sound ramps to silence');
    assert.ok(events.some((e) => e.startsWith('set 0.5@0.51') || e.startsWith('set 0.5@0.52')), 'the new sound starts after the fade');
    assert.equal(pool.stolen, 1);
    pool.dispose();
    assert.equal(graph.connections, 0, 'the faded source is detached too');
  });
});
