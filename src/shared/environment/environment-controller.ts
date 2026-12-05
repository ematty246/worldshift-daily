import { createEnvironmentState, updateEnvironmentState, type EnvironmentState } from './environment-state.ts';
import {
  DEFAULT_ENVIRONMENT_MODE,
  PRESET_MINUTES,
  circularDelta,
  isEnvironmentTimeMode,
  normalizeMinutes,
  readClockMinutes,
  type EnvironmentTimeMode,
  type LocalClock,
} from './time-of-day.ts';

export type EnvironmentControllerOptions = {
  /** The local wall clock. Injected so tests never touch the real one. */
  readonly clock: LocalClock;
  readonly mode?: EnvironmentTimeMode;
  readonly reducedMotion?: boolean;
  /** How often the clock is re-read while Automatic, in seconds. */
  readonly sampleSeconds?: number;
  /** Fastest the displayed time may glide toward a distant target (minutes of day per second). */
  readonly maxGlideSpeed?: number;
};

const SAMPLE_SECONDS = 0.5;
const MAX_GLIDE_SPEED = 240;
/** Responsiveness of the follow (per second); the steady-state lag behind real time is a fraction of a second. */
const FOLLOW_RATE = 3;
/** Differences below this many minutes are ordinary clock drift, not a transition. */
const TRANSITION_THRESHOLD = 1.5;
/** State is recomputed when the displayed time moved by at least this many minutes. */
const RECOMPUTE_EPSILON = 0.02;

/**
 * Owns the displayed environment time. Follows the device's local clock in
 * Automatic mode or holds a preset in manual mode; any jump (mode change,
 * timezone or clock change, resuming from a background tab) glides smoothly
 * along the shortest way round the 24-hour circle – or snaps when reduced
 * motion is requested. It never reads the UTC puzzle day and gameplay never
 * reads it.
 */
export class EnvironmentController {
  readonly state: EnvironmentState = createEnvironmentState();
  private preference: EnvironmentTimeMode;
  private displayed: number;
  private target: number;
  private reducedMotion: boolean;
  private sampleTimer = 0;
  private transitionSpan = 0;
  private lastNotified = { minute: -1, period: '', mode: '' };
  private readonly listeners = new Set<(state: EnvironmentState) => void>();
  private readonly clock: LocalClock;
  private readonly sampleSeconds: number;
  private readonly maxGlideSpeed: number;

  constructor(options: EnvironmentControllerOptions) {
    this.clock = options.clock;
    this.sampleSeconds = options.sampleSeconds ?? SAMPLE_SECONDS;
    this.maxGlideSpeed = options.maxGlideSpeed ?? MAX_GLIDE_SPEED;
    this.reducedMotion = options.reducedMotion ?? false;
    this.preference = options.mode ?? DEFAULT_ENVIRONMENT_MODE;
    this.target = this.resolveTarget();
    // The correct environment is in place from the very first frame.
    this.displayed = this.target;
    this.recompute();
    this.markNotified();
  }

  get mode(): EnvironmentTimeMode {
    return this.preference;
  }

  /** Local minutes the environment is heading for (the device time in Automatic). */
  get targetMinutes(): number {
    return this.target;
  }

  setMode(mode: EnvironmentTimeMode): void {
    if (!isEnvironmentTimeMode(mode)) return;
    this.preference = mode;
    // Returning to Automatic synchronises with the device clock immediately.
    this.target = this.resolveTarget();
    this.sampleTimer = 0;
    this.settleOrGlide();
  }

  setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
    if (reduced) this.settleOrGlide();
  }

  /** Re-reads the clock now: call when the tab becomes visible, the window regains focus or the page is restored. */
  resync(): void {
    this.target = this.resolveTarget();
    this.sampleTimer = 0;
    this.settleOrGlide();
  }

  subscribe(listener: (state: EnvironmentState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Advances the glide. Returns true when the environment state changed and needs applying. */
  update(dtSeconds: number): boolean {
    if (this.preference === 'auto') {
      this.sampleTimer += dtSeconds;
      if (this.sampleTimer >= this.sampleSeconds) {
        this.sampleTimer = 0;
        this.target = readClockMinutes(this.clock);
      }
    }
    const delta = circularDelta(this.displayed, this.target);
    // Below the epsilon the change is invisible; skip all work (steady-state Automatic costs nothing per frame).
    if (Math.abs(delta) < RECOMPUTE_EPSILON) return false;
    let step: number;
    if (this.reducedMotion) {
      step = delta;
    } else {
      const follow = delta * (1 - Math.exp(-FOLLOW_RATE * dtSeconds));
      const cap = this.maxGlideSpeed * dtSeconds;
      step = Math.abs(follow) > cap ? Math.sign(follow) * cap : follow;
    }
    this.displayed = normalizeMinutes(this.displayed + step);
    this.recompute();
    this.notifyIfLabelChanged();
    return true;
  }

  private resolveTarget(): number {
    return this.preference === 'auto' ? readClockMinutes(this.clock) : PRESET_MINUTES[this.preference];
  }

  private settleOrGlide(): void {
    const delta = Math.abs(circularDelta(this.displayed, this.target));
    if (this.reducedMotion || delta < 1e-6) this.displayed = this.target;
    else this.transitionSpan = Math.max(this.transitionSpan, delta);
    this.recompute();
    this.notifyIfLabelChanged(true);
  }

  private recompute(): void {
    updateEnvironmentState(this.state, this.displayed);
    const remaining = Math.abs(circularDelta(this.displayed, this.target));
    const active = remaining > TRANSITION_THRESHOLD;
    if (!active) this.transitionSpan = 0;
    else this.transitionSpan = Math.max(this.transitionSpan, remaining);
    this.state.mode = this.preference === 'auto' ? 'auto' : 'manual';
    this.state.preference = this.preference;
    this.state.transition.active = active;
    this.state.transition.targetMinutes = this.target;
    this.state.transition.progress = active && this.transitionSpan > 0 ? 1 - remaining / this.transitionSpan : 1;
  }

  private markNotified(): void {
    this.lastNotified = { minute: Math.floor(this.displayed), period: this.state.period, mode: this.preference };
  }

  private notifyIfLabelChanged(force = false): void {
    const minute = Math.floor(this.displayed);
    const changed = force || minute !== this.lastNotified.minute || this.state.period !== this.lastNotified.period || this.preference !== this.lastNotified.mode;
    if (!changed) return;
    this.markNotified();
    for (const listener of this.listeners) listener(this.state);
  }
}
