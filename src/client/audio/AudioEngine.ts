import { clipUrl, LOOPING_CLIPS, type AudioClipId } from '../../shared/audio/audio-assets';
import { AudioMixer, EmitterPool, VoicePool, ramp, type LoopRegion } from '../../shared/audio/audio-graph';
import { describePlatform, levelDb } from '../../shared/audio/audio-activation';
import type { AudioClock, AudioRuntimeReport, TestSoundResult } from '../../shared/audio/audio-hooks';
import { ATTEMPT_TIMEOUT_MS, AudioLifecycle, type AudioStatus, type ContextState, type LifecycleAction } from '../../shared/audio/audio-lifecycle';
import { loopBounds, ONE_SHOT_LIMITS, POSITIONAL_LIMITS, type AudioQuality } from '../../shared/audio/audio-mix';
import { seededRandom } from '../../shared/audio/soundscape-plan';
import { effectiveGain, masterGain, type AudioSettings } from '../../shared/audio/audio-settings';
import { errorName, MediaFallback, playMediaClip } from './MediaFallback';
import { Synth } from './Synth';

/**
 * Phase 7F: the one AudioContext of the game, created on the first user
 * gesture (never by autoplay), plus the shared graph every sound goes
 * through. If Web Audio is missing or refuses to start, the engine stays
 * silent and the game is unaffected.
 */

export type LoadedClip = { readonly buffer: AudioBuffer; readonly region: LoopRegion };

type Pools = {
  readonly mixer: AudioMixer<GainNode>;
  readonly synth: Synth;
  /** Positional loops (machinery, water, vehicles…) on the ambience bus. */
  readonly emitters: EmitterPool;
  /** Positional one-shots in the world (birds, clanks, splashes, thunder) on the ambience bus. */
  readonly world: VoicePool;
  /** Close one-shots while exploring (footsteps, drips, residents) on the exploration bus. */
  readonly near: VoicePool;
  /** Cinematic one-shots (crowd swell) on the cinematic bus. */
  readonly cinematic: VoicePool;
  readonly musicReverb: { readonly input: ConvolverNode; readonly wet: GainNode } | null;
  readonly cinematicReverb: { readonly input: ConvolverNode; readonly wet: GainNode } | null;
  readonly limiter: DynamicsCompressorNode;
  /** Phase 7F.1: output meter (after the limiter and focus duck) for diagnostics and the test sound. */
  readonly meter: AnalyserNode;
  /** The test sound's own input: straight into the limiter, so channel sliders cannot hide it. */
  readonly test: GainNode;
};

const UNFOCUSED_LEVEL = 0.55;
/** The mixer's mute ramp settles well inside this. */
const MUTE_SUSPEND_MS = 400;
/** A running, visible context whose clock has not moved for this long counts as stalled. */
const STALL_MS = 4000;
const MAX_ERRORS = 6;
/** The listener follows the camera at most this often (seconds of audio time), gliding between updates. */
const LISTENER_INTERVAL = 1 / 30;
const LISTENER_GLIDE = 0.05;
/** World units / unit-vector length below which a camera change is not worth an update. */
const LISTENER_MOVE_EPSILON = 0.002;
const LISTENER_TURN_EPSILON = 0.002;
/** New positional loops one soundscape pass may start (see EmitterPool.startsPerPass). */
const MAX_LOOP_STARTS_PER_PASS = 2;
/** Clips fetched and decoded at once: decoding competes with the audio thread and the renderer for CPU and memory. */
const MAX_CONCURRENT_DECODES = 2;

/** iOS 17+ (Safari) exposes navigator.audioSession; `playback` lets Web Audio sound with the ringer switch on silent. */
function audioSession(): object | null {
  if (typeof navigator === 'undefined') return null;
  const session: unknown = Reflect.get(navigator, 'audioSession');
  return typeof session === 'object' && session !== null ? session : null;
}

function audioSessionType(): string | null {
  const session = audioSession();
  if (!session) return null;
  const type: unknown = Reflect.get(session, 'type');
  return typeof type === 'string' ? type : null;
}

function isEmbedded(): boolean {
  try {
    return window.self !== window.top;
  } catch {
    // Reading `top` across origins can throw in some browsers: that also means a frame.
    return true;
  }
}

/** Moves a listener parameter to `value` over a short straight line, then leaves it settled. */
function glide(param: AudioParam, value: number, now: number): void {
  param.cancelScheduledValues(now);
  param.setValueAtTime(param.value, now);
  param.linearRampToValueAtTime(value, now + LISTENER_GLIDE);
}

function pushBounded(list: string[], entry: string): void {
  list.push(entry);
  if (list.length > MAX_ERRORS) list.shift();
}

function audioContextConstructor(): (new (options?: AudioContextOptions) => AudioContext) | null {
  if (typeof window === 'undefined') return null;
  if (typeof window.AudioContext === 'function') return window.AudioContext;
  // Older Safari only exposes the prefixed constructor.
  const legacy: unknown = Reflect.get(window, 'webkitAudioContext');
  return isContextConstructor(legacy) ? legacy : null;
}

function isContextConstructor(value: unknown): value is new (options?: AudioContextOptions) => AudioContext {
  return typeof value === 'function';
}

function contextState(ctx: AudioContext | null): ContextState {
  if (!ctx) return 'none';
  const state: string = ctx.state;
  return state === 'running' || state === 'suspended' || state === 'closed' || state === 'interrupted' ? state : 'suspended';
}

/** A soft, generated room for the music and the cinematic (no impulse file to download). */
/** A short generated room (no file): one impulse buffer shared by the per-bus convolvers. */
function makeImpulse(ctx: AudioContext): AudioBuffer | null {
  try {
    // A shorter tail than before: convolution cost grows with the impulse length, and the music bus
    // runs it continuously. Two seconds still reads as a soft room.
    const seconds = 2;
    const length = Math.floor(ctx.sampleRate * seconds);
    const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
    let seed = 0x2468ace;
    for (let c = 0; c < 2; c += 1) {
      const data = impulse.getChannelData(c);
      let envelope = 0.5;
      for (let i = 0; i < length; i += 1) {
        seed = (seed * 1103515245 + 12345) >>> 0;
        // The decay curve changes slowly: one pow() per 32 samples instead of per sample (this runs on the first tap).
        if ((i & 31) === 0) envelope = Math.pow(1 - i / length, 2.4) * 0.5;
        data[i] = (seed / 2147483648 - 1) * envelope;
      }
    }
    return impulse;
  } catch {
    return null;
  }
}

/** A reverb whose tail returns to `bus`, so that channel's volume and mute also govern the tail. */
function makeReverb(ctx: AudioContext, impulse: AudioBuffer | null, bus: AudioNode, wetLevel: number): { input: ConvolverNode; wet: GainNode } | null {
  if (!impulse) return null;
  try {
    const input = ctx.createConvolver();
    input.buffer = impulse;
    const wet = ctx.createGain();
    wet.gain.value = wetLevel;
    input.connect(wet);
    wet.connect(bus);
    return { input, wet };
  } catch {
    return null;
  }
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private pools: Pools | null = null;
  private duck: GainNode | null = null;
  private focused = true;
  private muteTimer = 0;
  private clockObs: { wall: number; t: number } | null = null;
  private readonly attemptTimers = new Set<number>();
  private clockState: AudioClock = 'unknown';
  private meterData: Float32Array<ArrayBuffer> | null = null;
  private fallback: MediaFallback | null = null;
  private fallbackState: 'off' | 'active' | 'failed' = 'off';
  private lastGesture: string | null = null;
  private readonly resumeErrors: string[] = [];
  private readonly assetErrors: string[] = [];
  /** The current cinematic synth layer; a skip fades it out and retires it (see cutCinematicLayer). */
  private layer: { readonly gain: GainNode; readonly send: GainNode } | null = null;
  readonly lifecycle: AudioLifecycle;
  private settings: AudioSettings;
  private quality: AudioQuality;
  private readonly baseUrl: string;
  private readonly clips = new Map<AudioClipId, LoadedClip>();
  private readonly loading = new Map<AudioClipId, Promise<LoadedClip | null>>();
  private readonly failed = new Set<AudioClipId>();
  private readonly statusListeners = new Set<(status: AudioStatus) => void>();
  private readonly readyListeners = new Set<() => void>();
  readonly random = seededRandom(0x7f7f);
  /** Compressed bytes fetched so far. */
  downloadedBytes = 0;

  constructor(settings: AudioSettings, quality: AudioQuality, baseUrl: string = import.meta.env.BASE_URL) {
    this.settings = settings;
    this.quality = quality;
    this.baseUrl = baseUrl;
    this.lifecycle = new AudioLifecycle(settings.muted, typeof document !== 'undefined' && document.hidden);
    if (!audioContextConstructor()) this.lifecycle.markUnavailable();
  }

  get context(): AudioContext | null {
    return this.ctx;
  }

  get graph(): Pools | null {
    return this.pools;
  }

  get status(): AudioStatus {
    return this.lifecycle.status;
  }

  get clock(): AudioClock {
    return this.clockState;
  }

  /** What produces sound now. */
  get engineKind(): 'webaudio' | 'fallback' | 'none' {
    if (this.ctx && this.ctx.state === 'running') return 'webaudio';
    return this.fallback?.active ? 'fallback' : 'none';
  }

  /** True while sound is actually running (context running and not muted). */
  get audible(): boolean {
    return this.ctx !== null && this.ctx.state === 'running' && !this.settings.muted;
  }

  onStatus(listener: (status: AudioStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  /** Called once the graph exists (first successful gesture). */
  onReady(listener: () => void): () => void {
    this.readyListeners.add(listener);
    if (this.pools) listener();
    return () => this.readyListeners.delete(listener);
  }

  private publish(): void {
    const status = this.lifecycle.status;
    for (const l of this.statusListeners) l(status);
  }

  // ------------------------------------------------------------ lifecycle
  /**
   * Must be called synchronously inside a user gesture handler (browsers only
   * unlock audio there). `activated` is false for events that carry no user
   * activation (a touch pointerdown): those never create or resume audio.
   */
  gesture(activated = true, source: string | null = null): void {
    if (source) this.lastGesture = activated ? source : `${source} (no activation)`;
    if (!activated) return;
    // An embedded or prerendered page may have missed a visibility event: trust the document now.
    if (typeof document !== 'undefined' && document.hidden !== this.lifecycle.isHidden) this.visibility(document.hidden);
    const before = this.lifecycle.status;
    this.run(this.lifecycle.gesture(true));
    this.maybeFallback();
    if (this.lifecycle.status !== before) this.publish();
  }

  visibility(hidden: boolean): void {
    this.run(this.lifecycle.visibility(hidden));
    if (hidden) this.fallback?.pause();
    else if (!this.settings.muted) this.fallback?.resume();
    this.publish();
  }

  /** Window regained focus or the page came back from the back/forward cache: one reconciling step. */
  refresh(): void {
    if (typeof document !== 'undefined' && document.hidden !== this.lifecycle.isHidden) this.visibility(document.hidden);
    this.run(this.lifecycle.reconcile());
    this.publish();
  }

  /**
   * Web Audio is missing, or real taps keep failing to start it: offer the
   * simplified media-element sound. Runs only inside a gesture (from `gesture`).
   */
  private maybeFallback(): void {
    if (this.settings.muted || this.fallback?.active) return;
    const unavailable = this.lifecycle.status === 'unavailable';
    if (!unavailable && this.lifecycle.failedAttempts < 2) return;
    this.fallback ??= new MediaFallback(this.baseUrl);
    void this.fallback.start(effectiveGain(this.settings, 'ambience')).then((result) => {
      this.fallbackState = result.ok ? 'active' : 'failed';
      if (!result.ok) pushBounded(this.resumeErrors, `fallback: ${result.error}`);
      this.publish();
    });
  }

  private stopFallback(): void {
    if (!this.fallback) return;
    this.fallback.stop();
    this.fallback = null;
    this.fallbackState = 'off';
  }

  /** Ask iOS to treat this as media playback (sounds even with the silent switch on). Only after an explicit tap on Enable/Test sound. */
  preferPlayback(): void {
    const session = audioSession();
    if (!session) return;
    try {
      Reflect.set(session, 'type', 'playback');
    } catch {
      // Not settable in this browser: nothing else to do.
    }
  }

  private run(action: LifecycleAction): void {
    if (action === 'none') return;
    if (action === 'create') this.create();
    else if (action === 'resume') this.resume();
    else this.suspend();
  }

  private create(): void {
    const Ctor = audioContextConstructor();
    if (!Ctor) {
      this.lifecycle.markUnavailable();
      this.publish();
      return;
    }
    try {
      // Nothing here needs sub-10 ms response (feedback cues are scheduled ahead on the audio clock), but a
      // phone shares its CPU between the renderer and the audio thread: 'interactive' asks for the smallest
      // device buffer, which the first busy frame then underruns. 'playback' lets the platform choose a
      // buffer that rides those spikes out (and spends less power doing it).
      const ctx = new Ctor({ latencyHint: 'playback' });
      this.ctx = ctx;
      this.lifecycle.created(contextState(ctx));
      this.build(ctx);
      ctx.addEventListener('statechange', this.onStateChange);
      // iOS unlocks output only after something plays inside the gesture: a one-sample silent buffer.
      const silent = ctx.createBufferSource();
      silent.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
      silent.connect(ctx.destination);
      silent.start(0);
      silent.onended = () => silent.disconnect();
      this.settle(ctx.state === 'running' ? Promise.resolve() : ctx.resume());
      for (const l of this.readyListeners) l();
    } catch (error) {
      console.warn('WorldShift: audio is unavailable', error);
      pushBounded(this.resumeErrors, `create: ${errorName(error)}`);
      this.ctx = null;
      this.pools = null;
      this.lifecycle.markUnavailable();
      this.publish();
    }
  }

  private resume(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    this.settle(ctx.resume());
  }

  private suspend(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    void ctx
      .suspend()
      .catch(() => undefined)
      .then(() => {
        this.lifecycle.contextChanged(contextState(ctx));
        // Unmuted or shown again while suspending: resume once (no loop; see reconcile).
        this.run(this.lifecycle.reconcile());
        this.publish();
      });
  }

  private settle(attempt: Promise<void>): void {
    const ctx = this.ctx;
    const id = this.lifecycle.currentAttempt;
    // A resume the browser does not allow may never answer: after a while it counts as refused.
    const timer = window.setTimeout(() => {
      this.attemptTimers.delete(timer);
      const before = this.lifecycle.status;
      this.lifecycle.attemptExpired(id, contextState(ctx));
      if (before === 'starting' && this.lifecycle.status === 'blocked') pushBounded(this.resumeErrors, `attempt ${id}: no answer after ${ATTEMPT_TIMEOUT_MS} ms (state ${contextState(ctx)})`);
      this.publish();
    }, ATTEMPT_TIMEOUT_MS);
    this.attemptTimers.add(timer);
    void attempt
      .then(
        () => this.lifecycle.settled(contextState(ctx) === 'running', contextState(ctx), id),
        (error: unknown) => {
          pushBounded(this.resumeErrors, `attempt ${id}: ${errorName(error)}`);
          this.lifecycle.settled(false, contextState(ctx), id);
        },
      )
      .then(() => {
        window.clearTimeout(timer);
        this.attemptTimers.delete(timer);

        // A first gesture while muted still creates the context; it then rests suspended. Settings
        // or visibility may also have changed while the attempt was in flight: one reconciling step.
        this.run(this.lifecycle.reconcile());
        this.publish();
      });
  }

  private readonly onStateChange = (): void => {
    const state = contextState(this.ctx);
    this.lifecycle.contextChanged(state);
    // A new run of the clock: observe it afresh.
    this.clockObs = null;
    this.clockState = 'unknown';
    this.publish();
  };

  // ------------------------------------------------------------ graph
  private build(ctx: AudioContext): void {
    // A gentle safety limiter: no sudden loud peaks whatever plays together.
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -10;
    limiter.knee.value = 8;
    limiter.ratio.value = 6;
    limiter.attack.value = 0.004;
    limiter.release.value = 0.25;
    // Focus duck: a little quieter while the window is in the background (page still visible).
    const duck = ctx.createGain();
    limiter.connect(duck);
    duck.connect(ctx.destination);
    this.duck = duck;
    const meter = ctx.createAnalyser();
    meter.fftSize = 1024;
    duck.connect(meter);
    this.meterData = new Float32Array(meter.fftSize);
    const test = ctx.createGain();
    test.connect(limiter);
    const mixer = new AudioMixer(ctx, this.settings, limiter);
    const impulse = makeImpulse(ctx);
    const musicReverb = makeReverb(ctx, impulse, mixer.buses.music, 0.35);
    const cinematicReverb = makeReverb(ctx, impulse, mixer.buses.cinematic, 0.35);
    if (!this.focused) duck.gain.value = UNFOCUSED_LEVEL;
    const shots = ONE_SHOT_LIMITS[this.quality];
    this.pools = {
      mixer,
      synth: new Synth(ctx),
      emitters: this.makeEmitters(ctx, mixer.buses.ambience),
      world: new VoicePool(ctx, mixer.buses.ambience, shots),
      near: new VoicePool(ctx, mixer.buses.exploration, shots),
      cinematic: new VoicePool(ctx, mixer.buses.cinematic, 3, false),
      musicReverb,
      cinematicReverb,
      limiter,
      meter,
      test,
    };
    this.layer = this.makeLayer(ctx, mixer.buses.cinematic, cinematicReverb?.input ?? null);
  }

  private makeEmitters(ctx: AudioContext, bus: AudioNode): EmitterPool {
    const pool = new EmitterPool(ctx, bus, POSITIONAL_LIMITS[this.quality], this.random);
    pool.startsPerPass = MAX_LOOP_STARTS_PER_PASS;
    return pool;
  }

  applySettings(settings: AudioSettings): void {
    const wasMuted = this.settings.muted;
    this.settings = settings;
    this.pools?.mixer.apply(settings);
    this.fallback?.setGain(effectiveGain(settings, 'ambience'));
    if (settings.muted) this.fallback?.pause();
    else if (wasMuted) this.fallback?.resume();
    if (wasMuted !== settings.muted) {
      const action = this.lifecycle.setMuted(settings.muted);
      window.clearTimeout(this.muteTimer);
      // Let the master fade reach silence before suspending (a suspend mid-ramp can click).
      if (action === 'suspend') this.muteTimer = window.setTimeout(() => this.suspend(), MUTE_SUSPEND_MS);
      else this.run(action);
    }
    this.publish();
  }

  /** Where cinematic synth voices play now (null before audio starts). */
  get cinematicLayer(): GainNode | null {
    return this.layer?.gain ?? null;
  }

  /** The music bus's reverb input (its tail returns to the music bus). */
  get musicReverb(): AudioNode | null {
    return this.pools?.musicReverb?.input ?? null;
  }

  /**
   * Skipping: fade the current cinematic layer to silence and retire it, so
   * voices already scheduled on it (bells, long tones) can never sound again;
   * the next cinematic gets a fresh layer at once.
   */
  cutCinematicLayer(fade: number): void {
    const ctx = this.ctx;
    const pools = this.pools;
    const old = this.layer;
    if (!ctx || !pools || !old) return;
    const now = ctx.currentTime;
    old.gain.gain.cancelScheduledValues(now);
    old.gain.gain.setValueAtTime(old.gain.gain.value, now);
    old.gain.gain.setTargetAtTime(0, now, Math.max(0.01, fade / 3));
    pools.cinematic.stopAll(fade);
    window.setTimeout(() => {
      old.gain.disconnect();
      old.send.disconnect();
    }, (fade + 0.3) * 1000);
    this.layer = this.makeLayer(ctx, pools.mixer.buses.cinematic, pools.cinematicReverb?.input ?? null);
  }

  private makeLayer(ctx: AudioContext, bus: AudioNode, reverb: AudioNode | null): { gain: GainNode; send: GainNode } {
    const gain = ctx.createGain();
    gain.connect(bus);
    const send = ctx.createGain();
    send.gain.value = 0.4;
    gain.connect(send);
    if (reverb) send.connect(reverb);
    return { gain, send };
  }

  /** Window focus changes duck the whole mix softly (hidden pages are suspended instead). */
  setFocused(focused: boolean): void {
    this.focused = focused;
    const duck = this.duck;
    const ctx = this.ctx;
    if (!duck || !ctx) return;
    ramp(duck.gain, focused ? 1 : UNFOCUSED_LEVEL, ctx.currentTime, 0.4);
  }

  setQuality(quality: AudioQuality): void {
    this.quality = quality;
    if (!this.pools) return;
    this.pools.emitters.setLimit(POSITIONAL_LIMITS[quality]);
    this.pools.world.setLimit(ONE_SHOT_LIMITS[quality]);
    this.pools.near.setLimit(ONE_SHOT_LIMITS[quality]);
  }

  get positionalLimit(): number {
    return POSITIONAL_LIMITS[this.quality];
  }

  get oneShotLimit(): number {
    return ONE_SHOT_LIMITS[this.quality];
  }

  // ------------------------------------------------------------ clips
  /** A decoded clip, or null while it loads (loading starts on first request, never at startup). */
  clip(id: AudioClipId): LoadedClip | null {
    const ready = this.clips.get(id);
    if (ready) return ready;
    if (!this.failed.has(id)) void this.load(id);
    return null;
  }

  load(id: AudioClipId): Promise<LoadedClip | null> {
    const ctx = this.ctx;
    const ready = this.clips.get(id);
    if (ready) return Promise.resolve(ready);
    if (!ctx) return Promise.resolve(null);
    const pending = this.loading.get(id);
    if (pending) return pending;
    // One clip at a time per slot: the first soundscape pass asks for a dozen clips at once, and
    // decoding them together is a burst of CPU and memory right when the loops are starting.
    const promise = this.takeDecodeSlot()
      .then(() => fetch(clipUrl(this.baseUrl, id)))
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.arrayBuffer();
      })
      .then((bytes) => {
        this.downloadedBytes += bytes.byteLength;
        // The callback form works on older Safari too.
        return new Promise<AudioBuffer>((resolve, reject) => {
          void ctx.decodeAudioData(bytes, resolve, reject);
        });
      })
      .then((buffer) => {
        const region = LOOPING_CLIPS.has(id) ? this.region(buffer) : { start: 0, end: buffer.duration };
        const loaded = { buffer, region };
        this.clips.set(id, loaded);
        return loaded;
      })
      .catch((error: unknown) => {
        console.warn(`WorldShift: audio clip ${id} unavailable`, error);
        pushBounded(this.assetErrors, `${id}: ${errorName(error)}`);
        this.failed.add(id);
        return null;
      })
      .finally(() => {
        this.loading.delete(id);
        this.releaseDecodeSlot();
      });
    this.loading.set(id, promise);
    return promise;
  }

  private activeDecodes = 0;
  private readonly decodeQueue: (() => void)[] = [];

  private takeDecodeSlot(): Promise<void> {
    if (this.activeDecodes < MAX_CONCURRENT_DECODES) {
      this.activeDecodes += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => this.decodeQueue.push(resolve));
  }

  private releaseDecodeSlot(): void {
    const next = this.decodeQueue.shift();
    if (next) next();
    else this.activeDecodes = Math.max(0, this.activeDecodes - 1);
  }

  /** Loop points without the encoder's leading and trailing padding. */
  private region(buffer: AudioBuffer): LoopRegion {
    const data = buffer.getChannelData(0);
    const { start, end } = loopBounds(data);
    return { start: start / buffer.sampleRate, end: end / buffer.sampleRate };
  }

  /** Decoded audio held in memory (bytes, 32-bit float per sample). */
  get decodedBytes(): number {
    let total = 0;
    for (const c of this.clips.values()) total += c.buffer.length * c.buffer.numberOfChannels * 4;
    return total;
  }

  loadStatus(): { readonly loaded: number; readonly loading: number; readonly failed: number } {
    return { loaded: this.clips.size, loading: this.loading.size, failed: this.failed.size };
  }

  // ------------------------------------------------------------ listener
  private readonly lastListener = { x: Number.NaN, y: 0, z: 0 };
  /** What the audio listener was last given, and when (context seconds). */
  private readonly appliedListener = { x: Number.NaN, y: 0, z: 0, fx: 0, fy: 0, fz: 0, at: -1 };

  /**
   * Places the listener at the camera. Returns how far it jumped since the last call (world units).
   *
   * Called every frame, but the audio listener is only touched when the camera really moved, at most
   * LISTENER_INTERVAL apart, and with a short linear glide that ends by itself. Automating the six
   * listener parameters on every frame (as an endless `setTargetAtTime` chain) keeps every panner in
   * the graph on its per-sample path for the whole session, and buries the audio thread in events.
   */
  setListener(x: number, y: number, z: number, fx: number, fy: number, fz: number): number {
    const ctx = this.ctx;
    if (!ctx) return 0;
    const jump = Number.isNaN(this.lastListener.x) ? 0 : Math.hypot(x - this.lastListener.x, y - this.lastListener.y, z - this.lastListener.z);
    this.lastListener.x = x;
    this.lastListener.y = y;
    this.lastListener.z = z;
    const a = this.appliedListener;
    const t = ctx.currentTime;
    const first = Number.isNaN(a.x);
    if (!first) {
      if (t - a.at < LISTENER_INTERVAL) return jump;
      const moved = Math.hypot(x - a.x, y - a.y, z - a.z) > LISTENER_MOVE_EPSILON;
      const turned = Math.hypot(fx - a.fx, fy - a.fy, fz - a.fz) > LISTENER_TURN_EPSILON;
      if (!moved && !turned) return jump;
    }
    const l = ctx.listener;
    if (l.positionX) {
      if (first) {
        l.positionX.value = x;
        l.positionY.value = y;
        l.positionZ.value = z;
        l.forwardX.value = fx;
        l.forwardY.value = fy;
        l.forwardZ.value = fz;
        l.upX.value = 0;
        l.upY.value = 1;
        l.upZ.value = 0;
      } else {
        glide(l.positionX, x, t);
        glide(l.positionY, y, t);
        glide(l.positionZ, z, t);
        glide(l.forwardX, fx, t);
        glide(l.forwardY, fy, t);
        glide(l.forwardZ, fz, t);
      }
    } else {
      // Older Safari: the deprecated setters are the only option.
      l.setPosition(x, y, z);
      l.setOrientation(fx, fy, fz, 0, 1, 0);
    }
    a.x = x;
    a.y = y;
    a.z = z;
    a.fx = fx;
    a.fy = fy;
    a.fz = fz;
    a.at = t;
    return jump;
  }

  // ------------------------------------------------------------ verification (Phase 7F.1)
  /**
   * Is the running context's clock actually moving? Called from the frame
   * hook (and diagnostics), acting at most every 500 ms: no timers, no nodes.
   * Output devices can take seconds to open (Bluetooth), so "stalled" needs
   * STALL_MS without movement, and any later movement corrects it.
   */
  observeClock(wallMs: number): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || (typeof document !== 'undefined' && document.hidden)) {
      this.clockObs = null;
      return;
    }
    const obs = this.clockObs;
    if (!obs) {
      this.clockObs = { wall: wallMs, t: ctx.currentTime };
      return;
    }
    const dWall = wallMs - obs.wall;
    if (dWall < 500) return;
    let next = this.clockState;
    if (ctx.currentTime - obs.t > 0.1) {
      next = 'advancing';
      this.clockObs = { wall: wallMs, t: ctx.currentTime };
    } else if (dWall > STALL_MS) next = 'stalled';
    if (next === this.clockState) return;
    this.clockState = next;
    // Full audio works: the simplified fallback is no longer needed.
    if (next === 'advancing' && this.fallback) this.stopFallback();
    this.publish();
  }

  /** RMS of what leaves the graph right now (0 before audio starts). */
  outputLevel(): number {
    const meter = this.pools?.meter;
    const data = this.meterData;
    if (!meter || !data) return 0;
    meter.getFloatTimeDomainData(data);
    let sum = 0;
    for (const v of data) sum += v * v;
    return Math.sqrt(sum / data.length);
  }

  /**
   * Plays a short two-note chime. Call synchronously from a click: it unlocks
   * audio first (inside the same trusted gesture). Goes straight to the
   * limiter at a fixed, moderate level so channel sliders cannot hide it;
   * mute is respected. If Web Audio is not running at the moment of the
   * click, a media-element clip is played too, through the browser's other
   * audio path. "signal" means sound reached the output — only a listener can
   * confirm the speaker.
   */
  testSound(): Promise<TestSoundResult> {
    this.preferPlayback();
    this.gesture(true, 'test sound');
    if (this.settings.muted) return Promise.resolve({ path: 'none', signal: false, levelDb: null, detail: 'Sound is muted. Unmute to test.' });
    const ctx = this.ctx;
    const pools = this.pools;
    const runningNow = ctx !== null && ctx.state === 'running';
    const media = runningNow ? null : playMediaClip(this.baseUrl, 'bird-call', 0.6);
    if (!ctx || !pools) {
      if (!media) return Promise.resolve({ path: 'none', signal: false, levelDb: null, detail: 'Audio is not available.' });
      return media.then((r) => ({ path: 'media', signal: r.ok, levelDb: null, detail: r.ok ? 'Played through a media element (Web Audio unavailable).' : `Media playback refused: ${r.error}` }));
    }
    const at = ctx.currentTime + 0.06;
    pools.test.gain.setValueAtTime(0.5 * Math.max(0.35, masterGain(this.settings)), at);
    pools.synth.bell(pools.test, at, 880, 0.5, 0.7);
    pools.synth.bell(pools.test, at + 0.22, 1318.5, 0.45, 0.9);
    return new Promise((resolve) => {
      let peak = 0;
      let samples = 0;
      const poll = window.setInterval(() => {
        samples += 1;
        this.observeClock(performance.now());
        peak = Math.max(peak, this.outputLevel());
        if (samples < 20) return;
        window.clearInterval(poll);
        const state = ctx.state;
        const signal = peak > 0.003;
        const db = Math.round(levelDb(peak));
        const finish = (mediaNote: string): void =>
          resolve({
            path: signal ? 'webaudio' : media ? 'media' : 'webaudio',
            signal: signal || mediaNote.startsWith('played'),
            levelDb: signal ? db : null,
            detail: signal
              ? `Web Audio output measured at ${db} dB.${mediaNote ? ` Media element ${mediaNote}.` : ''}`
              : `No Web Audio output (context ${state}${this.clockState === 'stalled' ? ', clock stalled' : ''}).${mediaNote ? ` Media element ${mediaNote}.` : ''}`,
          });
        if (media) void media.then((r) => finish(r.ok ? 'played' : `refused (${r.error})`));
        else finish('');
      }, 50);
    });
  }

  /** Everything the diagnostics panel shows. Read-only. */
  report(): AudioRuntimeReport {
    this.observeClock(performance.now());
    const ctx = this.ctx;
    const pools = this.pools;
    const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
    const activationApi = typeof navigator !== 'undefined' && 'userActivation' in navigator ? navigator.userActivation : null;
    const gain = (node: GainNode | undefined): number => (node ? +node.gain.value.toFixed(3) : 0);
    const buses = pools?.mixer.buses;
    let active = 0;
    if (pools) active = pools.emitters.sources + pools.world.active + pools.near.active + pools.cinematic.active;
    const baseLatency: unknown = ctx ? Reflect.get(ctx, 'baseLatency') : null;
    return {
      platform: describePlatform(ua, typeof navigator === 'undefined' ? 0 : navigator.maxTouchPoints),
      userAgent: ua,
      embedded: isEmbedded(),
      contextState: ctx ? ctx.state : this.lifecycle.status === 'unavailable' ? 'unavailable' : 'not created',
      sampleRate: ctx ? ctx.sampleRate : null,
      baseLatency: typeof baseLatency === 'number' ? +baseLatency.toFixed(4) : null,
      currentTime: ctx ? +ctx.currentTime.toFixed(3) : null,
      clock: this.clockState,
      activation: { supported: activationApi !== null, isActive: activationApi?.isActive ?? false, hasBeenActive: activationApi?.hasBeenActive ?? false },
      lastGesture: this.lastGesture,
      attempts: this.lifecycle.currentAttempt,
      failedAttempts: this.lifecycle.failedAttempts,
      buffers: this.loadStatus(),
      activeSources: active,
      gains: {
        master: gain(pools?.mixer.master),
        music: gain(buses?.music),
        sfx: gain(buses?.sfx),
        ambience: gain(buses?.ambience),
        exploration: gain(buses?.exploration),
        cinematic: gain(buses?.cinematic),
      },
      outputDb: pools ? Math.round(levelDb(this.outputLevel())) : null,
      assetErrors: [...this.assetErrors],
      resumeErrors: [...this.resumeErrors],
      visibility: typeof document === 'undefined' ? 'unknown' : document.visibilityState,
      focused: this.focused,
      fallback: this.fallbackState === 'failed' ? 'failed' : this.fallback?.active ? 'active' : 'off',
      audioSession: audioSessionType(),
    };
  }

  /** Context time, or 0 before the context exists. */
  get now(): number {
    return this.ctx?.currentTime ?? 0;
  }

  dispose(): void {
    window.clearTimeout(this.muteTimer);
    for (const t of this.attemptTimers) window.clearTimeout(t);
    this.attemptTimers.clear();
    this.stopFallback();
    this.pools?.meter.disconnect();
    this.pools?.test.disconnect();
    const ctx = this.ctx;
    if (this.pools) {
      this.pools.emitters.dispose();
      this.pools.world.dispose();
      this.pools.near.dispose();
      this.pools.cinematic.dispose();
      this.layer?.gain.disconnect();
      this.layer?.send.disconnect();
      for (const r of [this.pools.musicReverb, this.pools.cinematicReverb]) {
        r?.input.disconnect();
        r?.wet.disconnect();
      }
      this.pools.mixer.dispose();
      this.pools.limiter.disconnect();
      this.duck?.disconnect();
    }
    this.duck = null;
    this.layer = null;
    this.pools = null;
    if (ctx) {
      ctx.removeEventListener('statechange', this.onStateChange);
      void ctx.close().catch(() => undefined);
    }
    this.ctx = null;
    this.clips.clear();
    this.statusListeners.clear();
    this.readyListeners.clear();
  }
}
