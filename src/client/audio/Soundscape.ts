import * as THREE from 'three';
import { FOOTSTEP_CLIPS, SPLASH_CLIPS, type AudioClipId } from '../../shared/audio/audio-assets';
import { LoopLayer, type EmitterRequest } from '../../shared/audio/audio-graph';
import { attenuation, DISTANT_FLOOR, FOCUS_FLOOR, PRIORITY_INTERVAL, restorationAudio, selectEmitters, timeMix, weatherMix, type ListenerMode, type RestorationAudio, type TimeMix, type WeatherMix } from '../../shared/audio/audio-mix';
import { pickVariation, type FootSurface } from '../../shared/audio/footsteps';
import { civilSources, islandEmitters, islandOccasionals, nextInterval, residentStepDue, type EmitterSpec, type OccasionalSpec } from '../../shared/audio/soundscape-plan';
import type { CivilEntity } from '../../shared/civilization/civil-types';
import type { EnvironmentState } from '../../shared/environment/environment-state';
import type { ThunderEvent } from '../../shared/weather/weather-controller';
import type { IslandArchetype } from '../../shared/world-types';
import type { IslandView } from '../islands/IslandView';
import type { FrameInfo, Updatable } from '../systems/AnimationSystem';
import type { WeatherSystem } from '../weather/WeatherSystem';
import type { AudioEngine } from './AudioEngine';

/**
 * Phase 7F: the living soundscape. Global beds (wind, rain, birds,
 * crickets) follow the shared weather and environment states; positional
 * loops sit on real blueprint landmarks and on moving civilization
 * entities, converted through each island's live transform every pass;
 * occasional sounds (birdsong, clanks, steam, splashes) come at bounded,
 * irregular intervals from places that really exist on the island.
 */

export type SoundscapeDeps = {
  readonly engine: AudioEngine;
  readonly views: ReadonlyMap<string, IslandView>;
  readonly camera: () => THREE.Camera;
  readonly environment: () => EnvironmentState;
  readonly weather: WeatherSystem;
  readonly entities: () => readonly CivilEntity[];
  /** Camera mode as the audio hears it, and the island it is on or focused on. */
  readonly listenerMode: () => ListenerMode;
  readonly focusIsland: () => string | null;
};

/** How much nature each archetype carries (birds, leaves). */
const NATURE: Readonly<Record<IslandArchetype, number>> = { residential: 0.8, power: 0.55, water: 0.85, farm: 1, factory: 0.3, forest: 1.25 };

/** Mode weights of the global beds: high above the world the wind dominates; on the ground nature does. */
const BED_WEIGHTS: Readonly<Record<ListenerMode, { wind: number; birds: number; rain: number; crickets: number }>> = {
  overview: { wind: 1, birds: 0.4, rain: 0.72, crickets: 0.45 },
  inspect: { wind: 0.95, birds: 0.5, rain: 0.76, crickets: 0.5 },
  cinematic: { wind: 0.8, birds: 0.5, rain: 0.75, crickets: 0.45 },
  tour: { wind: 0.75, birds: 0.85, rain: 0.95, crickets: 0.85 },
  explore: { wind: 0.6, birds: 1, rain: 1, crickets: 1 },
};

/** Beyond this world distance a loop is only heard through the distant floor. */
const LOOP_REACH = 7;
const ONE_SHOT_REACH = 6;

type Occasional = { readonly spec: OccasionalSpec; due: number };

export class Soundscape implements Updatable {
  private readonly deps: SoundscapeDeps;
  private readonly emitters = new Map<string, readonly EmitterSpec[]>();
  private readonly occasionals: Occasional[] = [];
  private beds: Record<'wind' | 'gust' | 'rain' | 'birds' | 'crickets', LoopLayer> | null = null;
  private readonly bedClips: Readonly<Record<'wind' | 'gust' | 'rain' | 'birds' | 'crickets', AudioClipId>> = { wind: 'amb-wind', gust: 'amb-gust', rain: 'amb-rain', birds: 'amb-birds', crickets: 'amb-crickets' };
  private sinceUpdate = PRIORITY_INTERVAL;
  private clock = 0;
  private teleported = false;
  private readonly listener = new THREE.Vector3();
  private readonly forward = new THREE.Vector3();
  private readonly scratch = new THREE.Vector3();
  private readonly origin = new THREE.Vector3();
  private readonly unitX = new THREE.Vector3();
  private readonly scales = new Map<string, number>();
  private nextDrip = 0;
  private nextSplash = 0;
  private lastThunder = -Infinity;
  private lastStep = 0;
  private readonly residentPhase = new Map<string, number>();
  private mixTime: TimeMix | null = null;
  private mixWeather: WeatherMix | null = null;
  private readonly unsubscribe: () => void;
  /** Rolling mean milliseconds per soundscape pass (diagnostics). */
  updateMs = 0;
  /** Candidates considered on the last pass. */
  candidates = 0;

  constructor(deps: SoundscapeDeps) {
    this.deps = deps;
    for (const view of deps.views.values()) {
      this.emitters.set(view.id, islandEmitters(view.id, view.blueprint));
      const trees = view.trees.map((t) => ({ x: t.x, y: t.top.y, z: t.z }));
      for (const spec of islandOccasionals(view.id, view.blueprint, trees)) this.occasionals.push({ spec, due: 2 + deps.engine.random() * spec.mean });
    }
    this.unsubscribe = deps.weather.onThunder((event) => this.thunder(event));
  }

  private ensureBeds(): void {
    if (this.beds) return;
    const graph = this.deps.engine.graph;
    const ctx = this.deps.engine.context;
    if (!graph || !ctx) return;
    const out = graph.mixer.buses.ambience;
    this.beds = {
      wind: new LoopLayer(ctx, out, 'lowpass', 2400),
      gust: new LoopLayer(ctx, out, 'lowpass', 3200),
      rain: new LoopLayer(ctx, out, 'lowpass', 9000),
      birds: new LoopLayer(ctx, out, 'highpass', 300),
      crickets: new LoopLayer(ctx, out, 'highpass', 500),
    };
  }

  update(frame: FrameInfo): void {
    const engine = this.deps.engine;
    if (!engine.audible) return;
    this.ensureBeds();
    this.clock += frame.dt;
    // The listener follows the camera every frame (cheap); sources are re-prioritised a few times a second.
    const camera = this.deps.camera();
    camera.getWorldPosition(this.listener);
    camera.getWorldDirection(this.forward);
    const jump = engine.setListener(this.listener.x, this.listener.y, this.listener.z, this.forward.x, this.forward.y, this.forward.z);
    if (jump > 3) this.teleported = true;
    this.sinceUpdate += frame.dt;
    if (this.sinceUpdate < PRIORITY_INTERVAL) return;
    const started = performance.now();
    this.sinceUpdate = 0;
    this.pass();
    this.teleported = false;
    this.updateMs = this.updateMs * 0.9 + (performance.now() - started) * 0.1;
  }

  // ------------------------------------------------------------ main pass
  private pass(): void {
    const engine = this.deps.engine;
    const graph = engine.graph;
    if (!graph) return;
    const env = this.deps.environment();
    const weather = this.deps.weather;
    const snapshot = weather.audioSnapshot();
    const params = weather.state.params;
    const time = timeMix({ period: env.period, night: env.night, ...env.activity });
    const mix = weatherMix({ rain: snapshot.rain, snow: snapshot.snow, wind: snapshot.wind, gust: snapshot.gust, fog: params.fogDensity, wetness: params.wetness });
    this.mixTime = time;
    this.mixWeather = mix;
    const mode = this.deps.listenerMode();
    const focus = this.deps.focusIsland();
    const restoration = new Map<string, RestorationAudio>();
    for (const view of this.deps.views.values()) {
      restoration.set(view.id, restorationAudio(view.getLevel()));
      view.toWorld({ x: 0, y: 0, z: 0 }, this.origin);
      view.toWorld({ x: 1, y: 0, z: 0 }, this.unitX);
      this.scales.set(view.id, this.origin.distanceTo(this.unitX));
    }
    this.updateBeds(mode, focus, time, mix, restoration);
    this.updateEmitters(mode, focus, time, mix, restoration, snapshot.waterfalls, snapshot.industry);
    this.updateOccasionals(mode, focus, time, mix, restoration, snapshot.waterfalls);
    if (mode === 'explore' || mode === 'tour') this.nearWeather(mix);
    if (mode === 'explore') this.residentSteps(focus);
    else this.residentPhase.clear();
  }

  private natureAround(mode: ListenerMode, focus: string | null, restoration: ReadonlyMap<string, RestorationAudio>): number {
    const near = focus && (mode === 'explore' || mode === 'tour' || mode === 'inspect') ? this.deps.views.get(focus) : undefined;
    if (near) {
      const r = restoration.get(near.id);
      return r ? NATURE[near.blueprint.archetype] * r.nature * (1 + 0.3 * r.richness) : 0.6;
    }
    let total = 0;
    let n = 0;
    for (const view of this.deps.views.values()) {
      const r = restoration.get(view.id);
      if (!r) continue;
      total += NATURE[view.blueprint.archetype] * r.nature * (1 + 0.3 * r.richness);
      n += 1;
    }
    return n > 0 ? total / n : 0.6;
  }

  private updateBeds(mode: ListenerMode, focus: string | null, time: TimeMix, mix: WeatherMix, restoration: ReadonlyMap<string, RestorationAudio>): void {
    const beds = this.beds;
    if (!beds) return;
    const w = BED_WEIGHTS[mode];
    const nature = this.natureAround(mode, focus, restoration);
    const levels = {
      wind: 0.3 * w.wind * mix.wind * time.wind,
      gust: 0.28 * w.wind * mix.gust,
      rain: 0.42 * w.rain * mix.rain,
      birds: 0.34 * w.birds * time.birds * mix.wildlife * nature,
      crickets: 0.26 * w.crickets * time.crickets * (1 - 0.7 * mix.rain) * Math.min(1.2, nature),
    };
    const tc = this.teleported ? 0.4 : 1.1;
    for (const key of ['wind', 'gust', 'rain', 'birds', 'crickets'] as const) {
      const bed = beds[key];
      const level = levels[key];
      if (!bed.playing) {
        if (level < 0.004) continue;
        const clip = this.deps.engine.clip(this.bedClips[key]);
        if (!clip) continue;
        bed.start(clip.buffer, clip.region, this.deps.engine.random());
      }
      bed.set(level, tc);
    }
    // Stronger wind brightens the bed; close-up rain is crisper than rain heard from above.
    beds.wind.setFilter(1400 + 2600 * mix.wind);
    beds.rain.setFilter(mode === 'explore' || mode === 'tour' ? 9000 : 4200);
  }

  private driverLevel(spec: EmitterSpec, r: RestorationAudio, time: TimeMix, mix: WeatherMix, waterfall: number | undefined, industry: number | undefined, level: number): number {
    switch (spec.driver) {
      case 'machinery':
        return r.machinery * time.machinery;
      case 'civil':
        return r.civil * time.chatter;
      case 'water':
        // Still water laps quietly on a dormant island; flowing water follows restoration.
        return 0.3 + 0.7 * Math.min(1, level / 2);
      case 'waterfall':
        return 0.15 + 0.85 * (waterfall ?? Math.min(1, level / 3));
      case 'turbine':
        return (industry ?? r.machinery) * (0.35 + 0.65 * mix.wind);
      case 'rustle':
        return r.nature * (0.25 + 0.75 * mix.wind) * (0.6 + 0.4 * mix.rain);
      case 'vehicle':
        return time.traffic;
    }
  }

  private distanceGain(islandId: string, world: THREE.Vector3, localRadius: number, reach: number, mode: ListenerMode, focus: string | null, mix: WeatherMix): { gain: number; near: number } {
    const scale = this.scales.get(islandId) ?? 1;
    const d = world.distanceTo(this.listener);
    const near = attenuation(d, Math.max(0.05, localRadius * scale), reach);
    const floor = DISTANT_FLOOR[mode] * mix.distance + (islandId === focus ? FOCUS_FLOOR[mode] : 0) * 0.5;
    return { gain: Math.max(near, floor), near };
  }

  private updateEmitters(mode: ListenerMode, focus: string | null, time: TimeMix, mix: WeatherMix, restoration: ReadonlyMap<string, RestorationAudio>, waterfalls: Readonly<Record<string, number>>, industry: Readonly<Record<string, number>>): void {
    const engine = this.deps.engine;
    const pool = engine.graph?.emitters;
    if (!pool) return;
    const requests = new Map<string, Omit<EmitterRequest, 'buffer' | 'region'> & { readonly clipId: AudioClipId }>();
    const candidates: { id: string; gain: number }[] = [];
    for (const view of this.deps.views.values()) {
      const r = restoration.get(view.id);
      if (!r) continue;
      const level = view.getLevel();
      for (const spec of this.emitters.get(view.id) ?? []) {
        const drive = this.driverLevel(spec, r, time, mix, waterfalls[view.id], industry[view.id], level);
        if (drive <= 0.003) continue;
        const world = view.toWorld({ x: spec.x, y: spec.y, z: spec.z }, this.scratch);
        const { gain, near } = this.distanceGain(view.id, world, spec.radius, LOOP_REACH, mode, focus, mix);
        const g = spec.gain * drive * gain;
        candidates.push({ id: spec.id, gain: g });
        const far = 1 - near;
        const cutoff = Math.min(spec.lowpass > 0 ? spec.lowpass : 20000, 20000 - (20000 - mix.distantCutoff) * far);
        requests.set(spec.id, { id: spec.id, clip: spec.clip, clipId: spec.clip, gain: g, rate: spec.rate, x: world.x, y: world.y, z: world.z, lowpass: cutoff, highpass: spec.highpass });
      }
    }
    // Moving vehicles and chatting residents, from the live simulation.
    for (const source of civilSources(this.deps.entities())) {
      const view = this.deps.views.get(source.islandId);
      if (!view) continue;
      const r = restoration.get(view.id);
      const world = view.toWorld({ x: source.x, y: source.y, z: source.z }, this.scratch);
      const scale = this.scales.get(view.id) ?? 1;
      const near = attenuation(world.distanceTo(this.listener), 0.25 * scale, 5);
      const floor = view.id === focus ? FOCUS_FLOOR[mode] * 0.25 : 0;
      const civil = source.clip === 'amb-chatter' ? time.chatter * (r?.civil ?? 1) : time.traffic * 0.5 + 0.5;
      const g = source.gain * civil * Math.max(near, floor);
      candidates.push({ id: source.id, gain: g });
      requests.set(source.id, { id: source.id, clip: source.clip, clipId: source.clip, gain: g, rate: source.rate, x: world.x, y: world.y, z: world.z, lowpass: 20000 - (20000 - mix.distantCutoff) * (1 - near), highpass: 0 });
    }
    this.candidates = candidates.length;
    const chosen = selectEmitters(candidates, pool.capacity, pool.playingIds());
    const wanted: EmitterRequest[] = [];
    for (const id of chosen) {
      const req = requests.get(id);
      if (!req) continue;
      const clip = engine.clip(req.clipId);
      if (!clip) continue;
      wanted.push({ id: req.id, clip: req.clip, buffer: clip.buffer, region: clip.region, gain: req.gain, rate: req.rate, x: req.x, y: req.y, z: req.z, lowpass: req.lowpass, highpass: req.highpass });
    }
    // A tour jump or a mode change moves the listener far in one step: glide the levels instead of snapping.
    pool.update(wanted, this.teleported ? 0.6 : 0.25);
  }

  // ------------------------------------------------------------ occasional sounds
  private occasionalActivity(spec: OccasionalSpec, r: RestorationAudio, time: TimeMix, mix: WeatherMix, waterfall: number | undefined): number {
    switch (spec.kind) {
      case 'bird':
        return time.birds * mix.wildlife * r.nature * (1 + 0.4 * r.richness);
      case 'insect':
        return time.insects * mix.wildlife * r.nature;
      case 'clank':
      case 'steam':
        return r.machinery * time.machinery;
      case 'splash':
        return 0.25 + 0.75 * (waterfall ?? r.richness);
    }
  }

  private updateOccasionals(mode: ListenerMode, focus: string | null, time: TimeMix, mix: WeatherMix, restoration: ReadonlyMap<string, RestorationAudio>, waterfalls: Readonly<Record<string, number>>): void {
    const engine = this.deps.engine;
    const pool = engine.graph?.world;
    if (!pool) return;
    for (const o of this.occasionals) {
      if (this.clock < o.due) continue;
      const view = this.deps.views.get(o.spec.islandId);
      const r = restoration.get(o.spec.islandId);
      if (!view || !r) continue;
      const activity = this.occasionalActivity(o.spec, r, time, mix, waterfalls[view.id]);
      const interval = nextInterval(engine.random(), o.spec, activity);
      o.due = this.clock + (Number.isFinite(interval) ? interval : 4 + engine.random() * 4);
      if (!Number.isFinite(interval)) continue;
      const point = o.spec.points[Math.floor(engine.random() * o.spec.points.length)];
      const clipId = o.spec.clips[Math.floor(engine.random() * o.spec.clips.length)];
      if (!point || !clipId) continue;
      const world = view.toWorld(point, this.scratch);
      const { gain } = this.distanceGain(view.id, world, 0.3, ONE_SHOT_REACH, mode, focus, mix);
      const g = o.spec.gain * gain * Math.min(1, activity);
      if (g < 0.008) continue;
      const clip = engine.clip(clipId);
      if (!clip) continue;
      const rate = o.spec.kind === 'bird' ? 0.85 + engine.random() * 0.45 : 0.9 + engine.random() * 0.2;
      pool.play({ buffer: clip.buffer, gain: g, rate, delay: 0, position: { x: world.x, y: world.y, z: world.z }, lowpass: o.spec.kind === 'clank' ? 2600 : 0 });
    }
  }

  /** Drips after rain and rain splashes around the listener at ground level. */
  private nearWeather(mix: WeatherMix): void {
    const engine = this.deps.engine;
    const pool = engine.graph?.near;
    if (!pool) return;
    const around = (spread: number): { x: number; y: number; z: number } => {
      const a = engine.random() * Math.PI * 2;
      const d = 0.3 + engine.random() * spread;
      return { x: this.listener.x + Math.cos(a) * d, y: this.listener.y - 0.3, z: this.listener.z + Math.sin(a) * d };
    };
    if (mix.drips > 0.05 && this.clock >= this.nextDrip) {
      this.nextDrip = this.clock + (0.35 + engine.random() * 1.1) / mix.drips;
      const clip = engine.clip(SPLASH_CLIPS[Math.floor(engine.random() * SPLASH_CLIPS.length)] ?? 'splash-a');
      if (clip) pool.play({ buffer: clip.buffer, gain: 0.05 + 0.05 * engine.random(), rate: 2 + engine.random() * 0.7, delay: 0, position: around(1.2), lowpass: 6500 });
    }
    if (mix.splashes > 0.05 && this.clock >= this.nextSplash) {
      this.nextSplash = this.clock + (0.25 + engine.random() * 0.5) / mix.splashes;
      const clip = engine.clip('splash-c');
      if (clip) pool.play({ buffer: clip.buffer, gain: 0.035 * mix.splashes, rate: 1.5 + engine.random() * 0.5, delay: 0, position: around(1.6), lowpass: 5000 });
    }
  }

  /** Residents walking right next to the explorer: their feet, from their own walk cycle. */
  private residentSteps(focus: string | null): void {
    const engine = this.deps.engine;
    const pool = engine.graph?.near;
    const view = focus ? this.deps.views.get(focus) : undefined;
    if (!pool || !view) return;
    const near: { e: CivilEntity; d: number; x: number; y: number; z: number }[] = [];
    for (const e of this.deps.entities()) {
      if (e.spec.islandId !== view.id || e.spec.kind !== 'human' || e.presence < 0.5 || e.walk < 0.5) continue;
      const world = view.toWorld({ x: e.x, y: e.y, z: e.z }, this.scratch);
      const d = world.distanceTo(this.listener);
      if (d < 1.4) near.push({ e, d, x: world.x, y: world.y, z: world.z });
    }
    near.sort((a, b) => a.d - b.d);
    const keep = new Set<string>();
    for (const n of near.slice(0, 3)) {
      keep.add(n.e.spec.id);
      const previous = this.residentPhase.get(n.e.spec.id);
      this.residentPhase.set(n.e.spec.id, n.e.phase);
      if (previous === undefined || !residentStepDue(previous, n.e.phase)) continue;
      const clipId = FOOTSTEP_CLIPS[Math.floor(engine.random() * FOOTSTEP_CLIPS.length)];
      const clip = clipId ? engine.clip(clipId) : null;
      if (clip) pool.play({ buffer: clip.buffer, gain: 0.16 * attenuation(n.d, 0.2, 1.4), rate: 1.05 + engine.random() * 0.15, delay: 0, position: { x: n.x, y: n.y, z: n.z }, lowpass: 3500 });
    }
    for (const id of this.residentPhase.keys()) if (!keep.has(id)) this.residentPhase.delete(id);
  }

  // ------------------------------------------------------------ events
  /** The explorer's own footstep (from accepted movement only; see the director). */
  footstep(surface: FootSurface, wet: boolean, running: boolean): void {
    const engine = this.deps.engine;
    const pool = engine.graph?.near;
    if (!pool || !engine.audible) return;
    this.lastStep = pickVariation(FOOTSTEP_CLIPS.length, this.lastStep, engine.random());
    const clipId = FOOTSTEP_CLIPS[this.lastStep];
    const clip = clipId ? engine.clip(clipId) : null;
    if (!clip) return;
    const shape: Readonly<Record<FootSurface, { rate: number; lowpass: number; gain: number }>> = {
      grass: { rate: 0.88, lowpass: 1700, gain: 0.32 },
      stone: { rate: 1.05, lowpass: 0, gain: 0.4 },
      dirt: { rate: 0.85, lowpass: 1200, gain: 0.34 },
      gravel: { rate: 1.18, lowpass: 0, gain: 0.38 },
      wood: { rate: 0.72, lowpass: 2600, gain: 0.42 },
    };
    const s = shape[surface];
    const jitter = 0.95 + engine.random() * 0.1;
    // Own steps sit just below the camera.
    const position = { x: this.listener.x, y: this.listener.y - 0.15, z: this.listener.z };
    pool.play({ buffer: clip.buffer, gain: s.gain * (running ? 1.25 : 1), rate: s.rate * jitter * (running ? 1.06 : 1), delay: 0, position, lowpass: s.lowpass });
    if (surface === 'gravel') {
      const crunch = engine.clip(FOOTSTEP_CLIPS[(this.lastStep + 3) % FOOTSTEP_CLIPS.length] ?? 'step-1');
      if (crunch) pool.play({ buffer: crunch.buffer, gain: 0.14, rate: 1.6, delay: 0.025, position, lowpass: 0 });
    }
    if (wet) {
      const splash = engine.clip(SPLASH_CLIPS[Math.floor(engine.random() * SPLASH_CLIPS.length)] ?? 'splash-a');
      if (splash) pool.play({ buffer: splash.buffer, gain: 0.09, rate: 2.1 + engine.random() * 0.4, delay: 0.01, position, lowpass: 5200 });
    }
  }

  /** A distant thunder clap, delayed after the (possible) flash; gentle and volume-limited. */
  private thunder(event: ThunderEvent): void {
    const engine = this.deps.engine;
    const pool = engine.graph?.world;
    if (!pool || !engine.audible) return;
    const now = engine.now;
    if (now - this.lastThunder < 4) return;
    this.lastThunder = now;
    const clip = engine.clip('thunder');
    if (!clip) return;
    const weather = this.deps.weather;
    // With lightning effects off the storm stays a distant rumble only.
    const flashes = weather.state.options.lightning;
    const gain = Math.min(0.4, 0.55 * event.intensity * (1 - 0.5 * event.distance)) * (flashes ? 1 : 0.6) * weather.state.options.intensity;
    if (gain < 0.01) return;
    const d = 9;
    pool.play({
      buffer: clip.buffer,
      gain,
      rate: 0.88 + engine.random() * 0.14,
      delay: Math.min(6, event.delaySeconds),
      position: { x: this.listener.x + Math.cos(event.direction) * d, y: this.listener.y + 3, z: this.listener.z + Math.sin(event.direction) * d },
      lowpass: flashes ? 900 + 2400 * (1 - event.distance) : 700,
    });
  }

  /** For diagnostics and tests. */
  get mixes(): { readonly time: TimeMix | null; readonly weather: WeatherMix | null } {
    return { time: this.mixTime, weather: this.mixWeather };
  }

  /** Leaving a mode or hiding the page: fade every positional loop (sources stop once silent). */
  release(): void {
    this.deps.engine.graph?.emitters.releaseAll();
    this.residentPhase.clear();
  }

  dispose(): void {
    this.unsubscribe();
    if (this.beds) for (const bed of Object.values(this.beds)) bed.dispose();
    this.beds = null;
    this.residentPhase.clear();
  }
}
