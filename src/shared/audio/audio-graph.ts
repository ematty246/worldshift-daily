import { AUDIO_BUSES, busGain, masterGain, type AudioBus, type AudioSettings } from './audio-settings.ts';

/**
 * Phase 7F: the reusable parts of the audio graph, written against the
 * small slice of the Web Audio API they use. A real AudioContext satisfies
 * these types in the browser; the unit tests drive them with a mock.
 *
 * Nodes are created once (buses, emitter slots, voice chains) and reused:
 * the only nodes made later are AudioBufferSourceNodes, which Web Audio
 * requires per playback, and those are bounded by the pools.
 */

export type ParamLike = {
  value: number;
  setValueAtTime(value: number, time: number): unknown;
  setTargetAtTime(value: number, time: number, timeConstant: number): unknown;
  linearRampToValueAtTime(value: number, time: number): unknown;
  cancelScheduledValues(time: number): unknown;
};

export type NodeLike = {
  connect(destination: NodeLike): unknown;
  disconnect(): void;
};

export type GainLike = NodeLike & { readonly gain: ParamLike };
export type FilterLike = NodeLike & { type: 'lowpass' | 'highpass' | 'bandpass' | 'peaking' | 'lowshelf' | 'highshelf' | 'notch' | 'allpass'; readonly frequency: ParamLike; readonly Q: ParamLike };
export type PannerLike = NodeLike & {
  panningModel: 'equalpower' | 'HRTF';
  distanceModel: 'linear' | 'inverse' | 'exponential';
  refDistance: number;
  maxDistance: number;
  rolloffFactor: number;
  readonly positionX: ParamLike;
  readonly positionY: ParamLike;
  readonly positionZ: ParamLike;
};
export type BufferLike = { readonly duration: number; readonly sampleRate: number; readonly length: number };
export type SourceLike = NodeLike & {
  buffer: BufferLike | null;
  loop: boolean;
  loopStart: number;
  loopEnd: number;
  readonly playbackRate: ParamLike;
  onended: ((event: Event) => unknown) | null;
  start(when?: number, offset?: number): void;
  stop(when?: number): void;
};

export type GraphLike = {
  readonly currentTime: number;
  readonly destination: NodeLike;
  createGain(): GainLike;
  createBiquadFilter(): FilterLike;
  createPanner(): PannerLike;
  createBufferSource(): SourceLike;
};

/** A loop's playable region (encoder padding trimmed), in seconds. */
export type LoopRegion = { readonly start: number; readonly end: number };

/** Exponential approach is treated as finished after this many time constants (e^-8 ≈ 0.03 % left). */
const SETTLE_TC = 8;

/** A cutoff within 3 % of where it already sits is not audibly different. */
const FILTER_TOLERANCE = 0.03;
/** World units: a source this much closer or farther does not move its pan audibly. */
const POSITION_TOLERANCE = 0.01;

/** The target each param was last ramped to; a request inside the dead band changes nothing. */
const lastTargets = new WeakMap<object, number>();

function withinDeadBand(last: number, next: number, tolerance: number): boolean {
  return Math.abs(last - next) <= 1e-4 + 1e-3 * Math.abs(next) + tolerance;
}

/**
 * Ramps a parameter toward a value without clicks (exponential approach).
 *
 * Two things keep this cheap on the audio thread, where an unfinished
 * automation event is expensive: browsers process a parameter that still has
 * an active curve per sample instead of per block (a PannerNode then does its
 * trigonometry per sample, a BiquadFilterNode recomputes its coefficients per
 * sample), and `setTargetAtTime` never finishes by itself. So (1) a request that
 * lands on the previous target is ignored, leaving the settled value alone,
 * and (2) the approach is closed with a `setValueAtTime` once it has converged,
 * which returns the parameter to the fast path. `tolerance` widens the dead
 * band for parameters whose small changes are inaudible (filter cutoffs, positions).
 */
export function ramp(param: ParamLike, value: number, now: number, timeConstant: number, tolerance = 0): void {
  const last = lastTargets.get(param);
  if (last !== undefined && withinDeadBand(last, value, tolerance)) return;
  const tc = Math.max(0.005, timeConstant);
  param.cancelScheduledValues(now);
  param.setValueAtTime(param.value, now);
  param.setTargetAtTime(value, now, tc);
  param.setValueAtTime(value, now + tc * SETTLE_TC);
  lastTargets.set(param, value);
}

/** The param was written some other way: the next `ramp` must not be skipped as a repeat. */
export function untrack(param: ParamLike): void {
  lastTargets.delete(param);
}

/** Sets a value at once (a slot being reassigned): drops pending automation so nothing pulls it back. */
export function jump(param: ParamLike, value: number, now: number): void {
  param.cancelScheduledValues(now);
  param.setValueAtTime(value, now);
  lastTargets.set(param, value);
}

function safeStop(source: SourceLike, when: number): void {
  try {
    source.stop(when);
  } catch {
    // Already stopped.
  }
}

// ------------------------------------------------------------ buses
export type MixerGraph<G extends GainLike> = { readonly currentTime: number; readonly destination: NodeLike; createGain(): G };

/**
 * Master and the five channel buses. Settings changes ramp the existing
 * gains; nothing is rebuilt. Generic over the node type so the browser gets
 * real GainNodes back (other nodes connect into them).
 */
export class AudioMixer<G extends GainLike = GainLike> {
  readonly master: G;
  readonly buses: Readonly<Record<AudioBus, G>>;
  private readonly graph: MixerGraph<G>;

  constructor(graph: MixerGraph<G>, settings: AudioSettings, output: NodeLike = graph.destination) {
    this.graph = graph;
    this.master = graph.createGain();
    this.master.gain.value = masterGain(settings);
    this.master.connect(output);
    const make = (bus: AudioBus): G => {
      const node = graph.createGain();
      node.gain.value = busGain(settings, bus);
      node.connect(this.master);
      return node;
    };
    this.buses = { music: make('music'), sfx: make('sfx'), ambience: make('ambience'), exploration: make('exploration'), cinematic: make('cinematic') };
  }

  /** Applies new settings with short ramps (no clicks), immediately audible. */
  apply(settings: AudioSettings, timeConstant = 0.06): void {
    const now = this.graph.currentTime;
    ramp(this.master.gain, masterGain(settings), now, timeConstant);
    for (const bus of AUDIO_BUSES) ramp(this.buses[bus].gain, busGain(settings, bus), now, timeConstant);
  }

  dispose(): void {
    for (const bus of AUDIO_BUSES) this.buses[bus].disconnect();
    this.master.disconnect();
  }
}

// ------------------------------------------------------------ looping layers (non-positional)
/** One continuously looping bed (wind, rain, birds…). Started once; only its gain and filter move. */
export class LoopLayer {
  readonly gain: GainLike;
  readonly filter: FilterLike;
  private source: SourceLike | null = null;
  private readonly graph: GraphLike;

  constructor(graph: GraphLike, output: NodeLike, filterType: 'lowpass' | 'highpass' = 'lowpass', frequency = 20000) {
    this.graph = graph;
    this.gain = graph.createGain();
    this.gain.gain.value = 0;
    this.filter = graph.createBiquadFilter();
    this.filter.type = filterType;
    this.filter.frequency.value = frequency;
    this.filter.connect(this.gain);
    this.gain.connect(output);
  }

  get playing(): boolean {
    return this.source !== null;
  }

  /** Starts the loop once its buffer is ready (later calls do nothing: loops never restart). */
  start(buffer: BufferLike, region: LoopRegion, offsetFraction = 0, rate = 1): void {
    if (this.source) return;
    const source = this.graph.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.loopStart = region.start;
    source.loopEnd = region.end;
    source.playbackRate.value = rate;
    source.connect(this.filter);
    const span = Math.max(0.01, region.end - region.start);
    source.start(this.graph.currentTime, region.start + span * Math.min(0.999, Math.max(0, offsetFraction)));
    this.source = source;
  }

  set(level: number, timeConstant = 0.8): void {
    ramp(this.gain.gain, Math.max(0, level), this.graph.currentTime, timeConstant);
  }

  setRate(rate: number, timeConstant = 0.5): void {
    if (this.source) ramp(this.source.playbackRate, rate, this.graph.currentTime, timeConstant);
  }

  setFilter(frequency: number, timeConstant = 0.6): void {
    ramp(this.filter.frequency, frequency, this.graph.currentTime, timeConstant, frequency * FILTER_TOLERANCE);
  }

  dispose(): void {
    if (this.source) {
      safeStop(this.source, this.graph.currentTime);
      this.source.disconnect();
      this.source = null;
    }
    this.filter.disconnect();
    this.gain.disconnect();
  }
}

// ------------------------------------------------------------ positional emitters
export type EmitterRequest = {
  readonly id: string;
  /** Clip identity (a slot keeps its playing source while the clip is unchanged). */
  readonly clip: string;
  readonly buffer: BufferLike;
  readonly region: LoopRegion;
  readonly gain: number;
  readonly rate: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly lowpass: number;
  readonly highpass: number;
};

type Slot = {
  readonly gain: GainLike;
  readonly lowpass: FilterLike;
  readonly highpass: FilterLike;
  readonly panner: PannerLike;
  source: SourceLike | null;
  clip: string | null;
  id: string | null;
  /** Context time after which a released slot is silent and reusable. */
  freeAt: number;
};

/** Seconds a stolen one-shot voice takes to fade before its replacement starts. */
const STEAL_FADE = 0.012;
const RELEASE_TC = 0.15;
const RELEASE_SECONDS = 0.7;

/**
 * A bounded pool of positional loop players. Each pass the soundscape hands
 * it the emitters that should play; slots keep their source when the same
 * emitter (or clip) continues, fade out what is no longer wanted, and never
 * exceed the limit. Distance attenuation is applied by the caller through
 * the gain (the panner only places the sound), so it is identical on every
 * browser.
 */
export class EmitterPool {
  private readonly slots: Slot[] = [];
  private limit: number;
  private readonly graph: GraphLike;
  private readonly output: NodeLike;
  private readonly random: () => number;
  /** Sources started since creation (diagnostics). */
  started = 0;
  /**
   * New loop sources one pass may start. Starting is the costly moment (node
   * creation, buffer hand-over, a new voice for the mixer): after a camera jump
   * a dozen at once can starve the audio thread, so the rest follow on the next
   * passes (a tenth of a second later each), which no listener can tell.
   */
  startsPerPass = Number.POSITIVE_INFINITY;

  constructor(graph: GraphLike, output: NodeLike, limit: number, random: () => number = Math.random) {
    this.graph = graph;
    this.output = output;
    this.limit = limit;
    this.random = random;
  }

  setLimit(limit: number): void {
    this.limit = Math.max(0, limit);
  }

  get capacity(): number {
    return this.limit;
  }

  /** Emitters currently assigned (audible or fading in). */
  get active(): number {
    let n = 0;
    for (const s of this.slots) if (s.id !== null) n += 1;
    return n;
  }

  /** Buffer sources alive (assigned plus those still fading out). */
  get sources(): number {
    let n = 0;
    for (const s of this.slots) if (s.source) n += 1;
    return n;
  }

  get nodes(): number {
    return this.slots.length * 4;
  }

  playingIds(): Set<string> {
    const ids = new Set<string>();
    for (const s of this.slots) if (s.id !== null) ids.add(s.id);
    return ids;
  }

  private makeSlot(): Slot {
    const g = this.graph;
    const gain = g.createGain();
    gain.gain.value = 0;
    const lowpass = g.createBiquadFilter();
    lowpass.type = 'lowpass';
    lowpass.frequency.value = 20000;
    const highpass = g.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = 10;
    const panner = g.createPanner();
    panner.panningModel = 'equalpower';
    // Placement only: distance is handled by the gain (see class note).
    panner.distanceModel = 'inverse';
    panner.refDistance = 1;
    panner.maxDistance = 10000;
    panner.rolloffFactor = 0;
    highpass.connect(lowpass);
    lowpass.connect(gain);
    gain.connect(panner);
    panner.connect(this.output);
    return { gain, lowpass, highpass, panner, source: null, clip: null, id: null, freeAt: 0 };
  }

  /** One prioritisation pass. `wanted` is already limited and ordered by the caller. */
  update(wanted: readonly EmitterRequest[], timeConstant = 0.25): void {
    const now = this.graph.currentTime;
    const want = new Map<string, EmitterRequest>();
    for (const w of wanted.slice(0, this.limit)) want.set(w.id, w);
    // Release slots whose emitter is no longer wanted; reap finished fades.
    for (const s of this.slots) {
      if (s.id !== null && !want.has(s.id)) {
        ramp(s.gain.gain, 0, now, RELEASE_TC);
        s.id = null;
        s.freeAt = now + RELEASE_SECONDS;
      }
      if (s.id === null && s.source && now >= s.freeAt) this.stopSource(s, now);
    }
    // Keep continuing emitters in their slot.
    for (const s of this.slots) {
      if (s.id === null) continue;
      const w = want.get(s.id);
      if (!w) continue;
      want.delete(s.id);
      this.apply(s, w, now, timeConstant);
    }
    // New emitters: an idle slot with the same clip (no restart), any idle slot, or a new slot below the limit.
    let starts = 0;
    for (const w of want.values()) {
      let slot = this.slots.find((s) => s.id === null && s.clip === w.clip && s.source !== null) ?? this.slots.find((s) => s.id === null && now >= s.freeAt) ?? null;
      if (!slot) {
        if (this.slots.length >= this.limit) continue;
        slot = this.makeSlot();
        this.slots.push(slot);
      }
      const restart = slot.clip !== w.clip || !slot.source;
      // Over this pass's budget: the slot stays idle and the emitter is requested again next pass.
      if (restart && starts >= this.startsPerPass) continue;
      slot.id = w.id;
      if (restart) {
        starts += 1;
        if (slot.source) this.stopSource(slot, now);
        const source = this.graph.createBufferSource();
        source.buffer = w.buffer;
        source.loop = true;
        source.loopStart = w.region.start;
        source.loopEnd = w.region.end;
        source.playbackRate.value = w.rate;
        source.connect(slot.highpass);
        const span = Math.max(0.01, w.region.end - w.region.start);
        source.start(now, w.region.start + span * this.random());
        this.started += 1;
        slot.source = source;
        slot.clip = w.clip;
        // Place it before it becomes audible, so it never sweeps in from the origin.
        jump(slot.panner.positionX, w.x, now);
        jump(slot.panner.positionY, w.y, now);
        jump(slot.panner.positionZ, w.z, now);
        jump(slot.gain.gain, 0, now);
      }
      this.apply(slot, w, now, Math.max(timeConstant, 0.35));
    }
    // Shrinking the limit (quality change) releases the excess.
    let assigned = 0;
    for (const s of this.slots) {
      if (s.id === null) continue;
      assigned += 1;
      if (assigned > this.limit) {
        ramp(s.gain.gain, 0, now, RELEASE_TC);
        s.id = null;
        s.freeAt = now + RELEASE_SECONDS;
      }
    }
  }

  private apply(s: Slot, w: EmitterRequest, now: number, tc: number): void {
    ramp(s.gain.gain, Math.max(0, w.gain), now, tc);
    if (s.source) ramp(s.source.playbackRate, w.rate, now, 0.3, 0.005);
    ramp(s.panner.positionX, w.x, now, 0.06, POSITION_TOLERANCE);
    ramp(s.panner.positionY, w.y, now, 0.06, POSITION_TOLERANCE);
    ramp(s.panner.positionZ, w.z, now, 0.06, POSITION_TOLERANCE);
    const lowpass = w.lowpass > 0 ? w.lowpass : 20000;
    const highpass = w.highpass > 0 ? w.highpass : 10;
    ramp(s.lowpass.frequency, lowpass, now, 0.3, lowpass * FILTER_TOLERANCE);
    ramp(s.highpass.frequency, highpass, now, 0.3, highpass * FILTER_TOLERANCE);
  }

  private stopSource(s: Slot, now: number): void {
    if (!s.source) return;
    safeStop(s.source, now);
    s.source.disconnect();
    s.source = null;
    s.clip = null;
  }

  /** Fades everything out (leaving a mode); sources stop once silent. */
  releaseAll(): void {
    this.update([]);
  }

  /** Stops every source immediately and disconnects every node. */
  dispose(): void {
    const now = this.graph.currentTime;
    for (const s of this.slots) {
      this.stopSource(s, now);
      s.highpass.disconnect();
      s.lowpass.disconnect();
      s.gain.disconnect();
      s.panner.disconnect();
    }
    this.slots.length = 0;
  }
}

// ------------------------------------------------------------ one-shots
export type OneShotRequest = {
  readonly buffer: BufferLike;
  readonly gain: number;
  readonly rate: number;
  /** Seconds from now (scheduled on the audio clock). */
  readonly delay: number;
  /** World position (positional pools only); null plays at the voice's last placement or centred. */
  readonly position: { readonly x: number; readonly y: number; readonly z: number } | null;
  readonly lowpass: number;
  /** Play only a slice of a long clip (seconds), with soft edges. */
  readonly offset?: number;
  readonly duration?: number;
};

type Voice = {
  readonly gain: GainLike;
  readonly lowpass: FilterLike;
  /** Null for a non-positional pool (interface sounds, music cues). */
  readonly panner: PannerLike | null;
  source: SourceLike | null;
  endsAt: number;
  startedAt: number;
};

/**
 * Bounded one-shot voices. A new sound takes an idle voice or steals the
 * oldest one, so rapid events can never pile up sources.
 */
export class VoicePool {
  private readonly voices: Voice[] = [];
  /** Stolen sources fading out: detached after their fade. */
  private readonly retiring: { readonly source: SourceLike; readonly until: number }[] = [];
  private limit: number;
  private readonly graph: GraphLike;
  private readonly output: NodeLike;
  private readonly positional: boolean;
  played = 0;
  stolen = 0;

  constructor(graph: GraphLike, output: NodeLike, limit: number, positional = true) {
    this.graph = graph;
    this.output = output;
    this.limit = limit;
    this.positional = positional;
  }

  setLimit(limit: number): void {
    this.limit = Math.max(1, limit);
  }

  get active(): number {
    const now = this.graph.currentTime;
    let n = 0;
    for (const v of this.voices) if (v.source && now < v.endsAt) n += 1;
    return n;
  }

  get size(): number {
    return this.voices.length;
  }

  play(request: OneShotRequest): boolean {
    const now = this.graph.currentTime;
    this.reap(now);
    let voice = this.voices.find((v) => !v.source || now >= v.endsAt) ?? null;
    if (!voice && this.voices.length < this.limit) {
      const gain = this.graph.createGain();
      const lowpass = this.graph.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.value = 20000;
      let panner: PannerLike | null = null;
      lowpass.connect(gain);
      if (this.positional) {
        panner = this.graph.createPanner();
        panner.panningModel = 'equalpower';
        panner.distanceModel = 'inverse';
        panner.refDistance = 1;
        panner.maxDistance = 10000;
        panner.rolloffFactor = 0;
        gain.connect(panner);
        panner.connect(this.output);
      } else {
        gain.connect(this.output);
      }
      voice = { gain, lowpass, panner, source: null, endsAt: 0, startedAt: 0 };
      this.voices.push(voice);
    }
    if (!voice) {
      // Steal the oldest voice.
      voice = this.voices.reduce((a, b) => (a.startedAt <= b.startedAt ? a : b));
      this.stolen += 1;
    }
    // A voice still sounding is cut (stolen). Stopping it on the spot clicks, so it fades over a few
    // milliseconds and the new sound starts as that ends.
    const cut = voice.source !== null && now < voice.endsAt;
    let at = now + Math.max(0, request.delay);
    if (voice.source) {
      if (cut) {
        at = Math.max(at, now + STEAL_FADE + 0.002);
        voice.gain.gain.cancelScheduledValues(now);
        voice.gain.gain.setValueAtTime(voice.gain.gain.value, now);
        voice.gain.gain.linearRampToValueAtTime(0, now + STEAL_FADE);
        safeStop(voice.source, now + STEAL_FADE);
        // Detached once the fade has run (its own onended, or the next play / dispose, whichever is first).
        const old = voice.source;
        old.onended = () => old.disconnect();
        this.retiring.push({ source: old, until: now + STEAL_FADE });
      } else {
        safeStop(voice.source, now);
        voice.source.disconnect();
      }
    }
    const source = this.graph.createBufferSource();
    source.buffer = request.buffer;
    source.playbackRate.value = request.rate;
    source.connect(voice.lowpass);
    const level = Math.max(0, request.gain);
    const rate = Math.max(0.05, request.rate);
    if (!cut) voice.gain.gain.cancelScheduledValues(now);
    untrack(voice.gain.gain);
    const slice = request.duration !== undefined && request.duration > 0 ? request.duration : 0;
    if (slice > 0) {
      // A slice of a long clip: fade in, hold, fade out, then stop.
      const edge = Math.min(0.6, slice / 3);
      voice.gain.gain.setValueAtTime(0, at);
      voice.gain.gain.setTargetAtTime(level, at, edge / 3);
      voice.gain.gain.setTargetAtTime(0, at + slice - edge, edge / 3);
    } else {
      voice.gain.gain.setValueAtTime(level, at);
    }
    voice.lowpass.frequency.setValueAtTime(request.lowpass > 0 ? request.lowpass : 20000, at);
    const p = request.position;
    if (voice.panner && p) {
      voice.panner.positionX.setValueAtTime(p.x, at);
      voice.panner.positionY.setValueAtTime(p.y, at);
      voice.panner.positionZ.setValueAtTime(p.z, at);
    }
    if (slice > 0) {
      source.start(at, Math.max(0, request.offset ?? 0));
      source.stop(at + slice + 0.1);
      voice.endsAt = at + slice + 0.15;
    } else {
      source.start(at);
      voice.endsAt = at + request.buffer.duration / rate + 0.05;
    }
    voice.source = source;
    voice.startedAt = at;
    const own = source;
    source.onended = () => {
      if (voice.source === own) {
        own.disconnect();
        voice.source = null;
      }
    };
    this.played += 1;
    return true;
  }

  private reap(now: number): void {
    for (let i = this.retiring.length - 1; i >= 0; i -= 1) {
      const r = this.retiring[i];
      if (!r || now < r.until) continue;
      r.source.disconnect();
      this.retiring.splice(i, 1);
    }
  }

  /** Stops every voice (fade) — used when skipping the cinematic or leaving a mode. */
  stopAll(fade = 0.08): void {
    const now = this.graph.currentTime;
    for (const v of this.voices) {
      if (!v.source) continue;
      ramp(v.gain.gain, 0, now, fade / 3);
      safeStop(v.source, now + fade);
      v.endsAt = Math.min(v.endsAt, now + fade);
    }
  }

  dispose(): void {
    const now = this.graph.currentTime;
    for (const r of this.retiring.splice(0)) r.source.disconnect();
    for (const v of this.voices) {
      if (v.source) {
        safeStop(v.source, now);
        v.source.disconnect();
        v.source = null;
      }
      v.lowpass.disconnect();
      v.gain.disconnect();
      v.panner?.disconnect();
    }
    this.voices.length = 0;
  }
}
