import { presetFor } from './weather-presets.ts';
import { windDirectionAt, WEATHER_SEED, type WeatherClock } from './weather-schedule.ts';
import {
  DEFAULT_WEATHER_MODE,
  DEFAULT_WEATHER_OPTIONS,
  WEATHER_CONDITIONS,
  WEATHER_PARAM_KEYS,
  angleDelta,
  clamp01,
  copyWeatherParams,
  createWeatherParams,
  isWeatherMode,
  smoothstep,
  wrapAngle,
  type WeatherCondition,
  type WeatherMode,
  type WeatherOptions,
  type WeatherParamKey,
  type WeatherParams,
} from './weather-types.ts';

/** A distant thunder clap (Phase 7F audio hook). Emitted in storms whether or not lightning flashes are shown. */
export type ThunderEvent = {
  /** 0‒1 loudness. */
  readonly intensity: number;
  /** 0 near → 1 far. */
  readonly distance: number;
  /** Seconds between the (possible) flash and the sound. */
  readonly delaySeconds: number;
  /** World direction of the strike, radians. */
  readonly direction: number;
};

export type WeatherState = {
  /** Always 'manual': the weather holds the condition the player selected (Clear by default). */
  mode: 'manual';
  preference: WeatherMode;
  /** The condition the displayed weather is closest to (the label to show). */
  condition: WeatherCondition;
  /** The condition being approached. */
  target: WeatherCondition;
  /** Displayed, smoothed parameters: what every renderer reads. */
  params: WeatherParams;
  transition: { active: boolean; progress: number };
  /** Momentary gust, 0‒1 (cosmetic). */
  gust: number;
  /** Unit wind direction (toward) in world XZ. */
  windX: number;
  windZ: number;
  /** Wind speed including the gust, 0‒1.3. */
  effectiveWind: number;
  /** 0‒1 soft lightning brightening (always 0 unless enabled and motion is allowed). */
  flash: number;
  options: WeatherOptions;
  reducedMotion: boolean;
};

export type WeatherOverride = {
  /** Parameters to steer toward (e.g. clear skies for a cinematic restoration). */
  readonly params: Partial<Omit<WeatherParams, 'windDirection'>>;
  /** 0 = no effect, 1 = fully overridden. */
  readonly strength: number;
};

export type WeatherControllerOptions = {
  readonly clock: WeatherClock;
  readonly mode?: WeatherMode;
  readonly options?: Partial<WeatherOptions>;
  readonly reducedMotion?: boolean;
  readonly seed?: string;
  /** How often Automatic re-samples the schedule, seconds. */
  readonly sampleSeconds?: number;
};

/** Time constant (seconds) of the follow toward a new target; ~3τ to settle. */
export const WEATHER_FOLLOW_SECONDS = 3.2;
/** Surfaces soak quickly and dry slowly. */
export const WETTING_SECONDS = 6;
export const DRYING_SECONDS = 38;
/** Snow settles over about a minute and melts away over a little longer (never an abrupt change of surface). */
export const SNOW_SETTLE_SECONDS = 40;
export const SNOW_MELT_SECONDS = 55;
/** Lightning: never more often than this, and one soft pulse per strike (no strobing). */
export const LIGHTNING_MIN_INTERVAL = 14;
export const LIGHTNING_RISE = 0.4;
export const LIGHTNING_DECAY = 1.6;
export const LIGHTNING_PEAK = 0.55;

const SAMPLE_SECONDS = 0.5;
const CHANGE_EPSILON = 1e-4;

/** Small deterministic generator (strike timing); the schedule itself is time-hashed. */
function mulberry(seed: number): () => number {
  let state = seed >>> 0 || 0x6d2b79f5;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Squared distance in the parameters that tell conditions apart (for the label). */
function presetDistance(a: WeatherParams, b: WeatherParams): number {
  const d = (k: WeatherParamKey, w: number): number => (a[k] - b[k]) * (a[k] - b[k]) * w;
  return d('cloudCoverage', 1) + d('cloudDarkness', 1.4) + d('rainIntensity', 2.5) + d('fogDensity', 1.6) + d('wetness', 0.6) + d('rainbow', 0.5) + d('snowIntensity', 2.5) + d('snowCover', 0.5);
}

const presetCache: Readonly<Record<WeatherCondition, WeatherParams>> = {
  clear: presetFor('clear'),
  cloudy: presetFor('cloudy'),
  rain: presetFor('rain'),
  fog: presetFor('fog'),
  storm: presetFor('storm'),
  postrain: presetFor('postrain'),
  snow: presetFor('snow'),
};

export function nearestCondition(params: WeatherParams): WeatherCondition {
  let best: WeatherCondition = 'clear';
  let bestDistance = Infinity;
  for (const condition of WEATHER_CONDITIONS) {
    const distance = presetDistance(params, presetCache[condition]);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = condition;
    }
  }
  return best;
}

/**
 * Owns the displayed weather. Automatic follows the deterministic schedule;
 * a manual choice glides toward its preset. Every parameter moves smoothly
 * (wind direction the short way round); surfaces soak and dry with their own
 * timing. It never reads gameplay state, the puzzle seed or the UTC day.
 */
export class WeatherController {
  readonly state: WeatherState;
  private preference: WeatherMode;
  private readonly clock: WeatherClock;
  private readonly seed: string;
  private readonly sampleSeconds: number;
  private readonly target = createWeatherParams();
  private override: WeatherOverride | null = null;
  private sampleTimer = 0;
  private time = 0;
  private transitionSpan = 0;
  private strikeTimer: number;
  private flashAge = -1;
  private flashPeak = 0;
  private readonly random: () => number;
  private readonly thunderListeners = new Set<(event: ThunderEvent) => void>();
  private readonly listeners = new Set<(state: WeatherState) => void>();
  private lastLabel = '';

  constructor(options: WeatherControllerOptions) {
    this.clock = options.clock;
    this.seed = options.seed ?? WEATHER_SEED;
    this.sampleSeconds = options.sampleSeconds ?? SAMPLE_SECONDS;
    this.preference = options.mode ?? DEFAULT_WEATHER_MODE;
    this.random = mulberry(0x5eed7d);
    this.strikeTimer = LIGHTNING_MIN_INTERVAL;
    this.state = {
      mode: 'manual',
      preference: this.preference,
      condition: 'clear',
      target: 'clear',
      params: createWeatherParams(),
      transition: { active: false, progress: 1 },
      gust: 0,
      windX: 1,
      windZ: 0,
      effectiveWind: 0,
      flash: 0,
      options: { ...DEFAULT_WEATHER_OPTIONS, ...options.options },
      reducedMotion: options.reducedMotion ?? false,
    };
    this.state.options.intensity = clamp01(this.state.options.intensity);
    this.resolveTarget();
    // The right weather is in place from the very first frame (no fade-in on load or refresh).
    this.settle();
  }

  get mode(): WeatherMode {
    return this.preference;
  }

  /** The parameters currently being approached (read-only view). */
  get targetParams(): Readonly<WeatherParams> {
    return this.target;
  }

  setMode(mode: WeatherMode): void {
    if (!isWeatherMode(mode)) return;
    this.preference = mode;
    this.state.preference = mode;
    this.sampleTimer = 0;
    this.resolveTarget();
    this.beginTransition();
    this.notify(true);
  }

  setOptions(options: Partial<WeatherOptions>): void {
    const o = this.state.options;
    if (options.intensity !== undefined && Number.isFinite(options.intensity)) o.intensity = clamp01(options.intensity);
    if (options.particles !== undefined) o.particles = options.particles;
    if (options.lightning !== undefined) o.lightning = options.lightning;
    if (!this.lightningVisible()) this.stopFlash();
  }

  setReducedMotion(reduced: boolean): void {
    this.state.reducedMotion = reduced;
    if (reduced) {
      this.stopFlash();
      this.state.gust = 0;
    }
  }

  /** Phase 7E hook: steer the atmosphere temporarily (cinematic restoration). `null` releases it smoothly. */
  setOverride(override: WeatherOverride | null): void {
    this.override = override;
    this.resolveTarget();
    this.beginTransition();
  }

  /** Re-reads the clock now (tab visible again, page restored). The change then glides. */
  resync(): void {
    this.sampleTimer = 0;
    this.resolveTarget();
    this.beginTransition();
  }

  /** Jumps the displayed weather onto its target (start-up, verification). */
  settle(): void {
    copyWeatherParams(this.target, this.state.params);
    this.transitionSpan = 0;
    this.refreshDerived();
    this.notify(true);
  }

  onThunder(listener: (event: ThunderEvent) => void): () => void {
    this.thunderListeners.add(listener);
    return () => this.thunderListeners.delete(listener);
  }

  /** Notified when the displayed condition, the target or the mode changes. */
  subscribe(listener: (state: WeatherState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Advances the weather. Returns true when any displayed value changed. */
  update(dtSeconds: number): boolean {
    const dt = Math.max(0, Math.min(0.25, dtSeconds));
    this.time += dt;
    // The selected weather never changes by itself; only a cinematic override re-resolves the target over time.
    if (this.override) {
      this.sampleTimer += dt;
      if (this.sampleTimer >= this.sampleSeconds) {
        this.sampleTimer = 0;
        this.resolveTarget();
      }
    }
    let changed = this.follow(dt);
    changed = this.stepGust() || changed;
    changed = this.stepLightning(dt) || changed;
    this.refreshDerived();
    this.notify(false);
    return changed;
  }

  private follow(dt: number): boolean {
    const p = this.state.params;
    const k = 1 - Math.exp(-dt / WEATHER_FOLLOW_SECONDS);
    let moved = 0;
    for (const key of WEATHER_PARAM_KEYS) {
      const from = p[key];
      if (key === 'windDirection') {
        const delta = angleDelta(from, this.target.windDirection);
        p.windDirection = Math.abs(delta) < 1e-5 ? this.target.windDirection : wrapAngle(from + delta * k);
      } else if (key === 'wetness') {
        const goal = this.target.wetness;
        const tau = goal > from ? WETTING_SECONDS : DRYING_SECONDS;
        const next = from + (goal - from) * (1 - Math.exp(-dt / tau));
        p.wetness = Math.abs(goal - next) < 1e-5 ? goal : next;
      } else if (key === 'snowCover') {
        const goal = this.target.snowCover;
        const tau = goal > from ? SNOW_SETTLE_SECONDS : SNOW_MELT_SECONDS;
        const next = from + (goal - from) * (1 - Math.exp(-dt / tau));
        p.snowCover = Math.abs(goal - next) < 1e-5 ? goal : next;
      } else {
        const goal = this.target[key];
        const next = from + (goal - from) * k;
        p[key] = Math.abs(goal - next) < 1e-5 ? goal : next;
      }
      moved = Math.max(moved, Math.abs(p[key] - from));
    }
    const remaining = this.remainingDistance();
    const active = remaining > 0.02;
    if (!active) this.transitionSpan = 0;
    this.state.transition.active = active;
    this.state.transition.progress = active && this.transitionSpan > 0 ? clamp01(1 - remaining / this.transitionSpan) : 1;
    return moved > CHANGE_EPSILON;
  }

  private remainingDistance(): number {
    const p = this.state.params;
    let sum = 0;
    for (const key of WEATHER_PARAM_KEYS) {
      if (key === 'windDirection') continue;
      sum = Math.max(sum, Math.abs(p[key] - this.target[key]));
    }
    return sum;
  }

  private beginTransition(): void {
    this.transitionSpan = Math.max(this.transitionSpan, this.remainingDistance());
  }

  private resolveTarget(): void {
    const now = this.clock();
    presetFor(this.preference, this.target);
    this.target.windDirection = windDirectionAt(now, this.seed);
    this.state.target = this.preference;
    const o = this.override;
    if (o) {
      const s = clamp01(o.strength);
      for (const key of WEATHER_PARAM_KEYS) {
        if (key === 'windDirection') continue;
        const value = o.params[key];
        if (value !== undefined) this.target[key] = this.target[key] + (value - this.target[key]) * s;
      }
    }
  }

  private stepGust(): boolean {
    const before = this.state.gust;
    if (this.state.reducedMotion) {
      this.state.gust = 0;
      return before !== 0;
    }
    const t = this.time;
    const wave = 0.5 + 0.5 * (Math.sin(t * 0.37) * 0.6 + Math.sin(t * 1.13 + 1.3) * 0.3 + Math.sin(t * 2.71 + 0.4) * 0.1);
    this.state.gust = wave * wave * smoothstep(0.15, 0.9, this.state.params.windSpeed);
    return Math.abs(this.state.gust - before) > CHANGE_EPSILON;
  }

  private lightningVisible(): boolean {
    return this.state.options.lightning && !this.state.reducedMotion;
  }

  private stopFlash(): void {
    this.flashAge = -1;
    this.state.flash = 0;
  }

  /** 0‒1: how stormy the displayed weather is (drives strike frequency). */
  stormFactor(): number {
    const p = this.state.params;
    return smoothstep(0.55, 0.92, p.rainIntensity) * smoothstep(0.45, 0.8, p.cloudDarkness);
  }

  private stepLightning(dt: number): boolean {
    const storm = this.stormFactor();
    const before = this.state.flash;
    if (storm > 0.05) {
      this.strikeTimer -= dt;
      if (this.strikeTimer <= 0) {
        const intensity = (0.5 + 0.5 * this.random()) * storm;
        const distance = 0.35 + 0.65 * this.random();
        const direction = this.random() * Math.PI * 2 - Math.PI;
        const event: ThunderEvent = { intensity, distance, delaySeconds: 0.8 + distance * 5.5, direction };
        for (const listener of this.thunderListeners) listener(event);
        if (this.lightningVisible()) {
          this.flashAge = 0;
          this.flashPeak = LIGHTNING_PEAK * intensity * (1 - 0.5 * distance) * this.state.options.intensity;
        }
        this.strikeTimer = (LIGHTNING_MIN_INTERVAL + this.random() * 26) / Math.max(1, 0.4 + storm);
        this.strikeTimer = Math.max(LIGHTNING_MIN_INTERVAL, this.strikeTimer);
      }
    } else {
      this.strikeTimer = Math.max(this.strikeTimer, LIGHTNING_MIN_INTERVAL * 0.5);
    }
    if (this.flashAge >= 0 && this.lightningVisible()) {
      this.flashAge += dt;
      const a = this.flashAge;
      const envelope = a < LIGHTNING_RISE ? smoothstep(0, LIGHTNING_RISE, a) : 1 - smoothstep(0, LIGHTNING_DECAY, a - LIGHTNING_RISE);
      this.state.flash = this.flashPeak * envelope;
      if (a >= LIGHTNING_RISE + LIGHTNING_DECAY) this.stopFlash();
    } else {
      this.state.flash = 0;
    }
    return this.state.flash !== before;
  }

  private refreshDerived(): void {
    const s = this.state;
    s.windX = Math.cos(s.params.windDirection);
    s.windZ = Math.sin(s.params.windDirection);
    s.effectiveWind = s.params.windSpeed * (1 + 0.45 * s.gust);
    s.condition = !s.transition.active ? this.preference : nearestCondition(s.params);
  }

  private notify(force: boolean): void {
    const s = this.state;
    const label = `${s.condition}|${s.target}|${s.preference}`;
    if (!force && label === this.lastLabel) return;
    this.lastLabel = label;
    for (const listener of this.listeners) listener(s);
  }
}
