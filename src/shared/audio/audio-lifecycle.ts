/**
 * Phase 7F: when the single AudioContext may be created, resumed or
 * suspended. Browsers (and Reddit's embedded webview) only allow audio to
 * start from a user gesture, so nothing here ever tries on its own: every
 * action answers an event (a gesture, the page being shown or hidden, the
 * mute switch, a resume result), never a frame.
 */

export type ContextState = 'none' | 'running' | 'suspended' | 'interrupted' | 'closed';

/**
 * What the HUD shows. `starting`: an attempt is in flight (no button yet);
 * an "Enable sound" action appears only for `locked` and `blocked`.
 */
export type AudioStatus = 'locked' | 'starting' | 'running' | 'paused' | 'blocked' | 'unavailable';

/** How long a create/resume may stay unanswered before it counts as refused (Phase 7F.1). */
export const ATTEMPT_TIMEOUT_MS = 1500;

export type LifecycleAction = 'create' | 'resume' | 'suspend' | 'none';

export class AudioLifecycle {
  private context: ContextState = 'none';
  private unavailable = false;
  private hidden = false;
  private muted: boolean;
  /** A gesture has started audio at least once this visit. */
  private unlocked = false;
  /** The page has received a user gesture (browsers then allow resume from it and its handlers). */
  private gestured = false;
  /** The last resume was refused (needs a fresh gesture). */
  private refused = false;
  private pending = false;
  /** Pending attempt is the creation itself (the context object does not exist yet). */
  private creating = false;
  /** Numbers attempts, so a late answer to an expired attempt is not counted twice. */
  private attempt = 0;
  /** Attempts made with user activation that still ended without running audio. */
  private failures = 0;

  constructor(muted: boolean, hidden = false) {
    this.muted = muted;
    this.hidden = hidden;
  }

  get status(): AudioStatus {
    if (this.unavailable) return 'unavailable';
    if (this.context === 'running') return 'running';
    if (this.pending && !this.muted && !this.hidden) return 'starting';
    if (this.refused || this.context === 'interrupted') return this.muted ? 'paused' : 'blocked';
    if (!this.unlocked) return this.muted ? 'paused' : 'locked';
    return 'paused';
  }

  /** True when an "Enable sound" action should be offered. */
  get needsGesture(): boolean {
    const s = this.status;
    return s === 'locked' || s === 'blocked';
  }

  get isUnlocked(): boolean {
    return this.unlocked;
  }

  get isHidden(): boolean {
    return this.hidden;
  }

  /** The number of the attempt in flight (or of the last one). */
  get currentAttempt(): number {
    return this.attempt;
  }

  /** Activated attempts that did not get audio running (reset when it runs). */
  get failedAttempts(): number {
    return this.failures;
  }

  /**
   * A gesture reached the page. `activated` is false for events that carry no
   * user activation (a touch pointerdown): they never create or resume audio,
   * because the browser would leave such an attempt pending indefinitely.
   */
  gesture(activated = true): LifecycleAction {
    if (!activated) return 'none';
    this.gestured = true;
    if (this.unavailable || this.hidden) return 'none';
    if (this.context === 'none' || this.context === 'closed') {
      // Create on the first gesture even while muted, so unmuting later works without another tap.
      if (this.creating) return 'none';
      this.creating = true;
      return this.begin('create', true);
    }
    if (this.muted || this.context === 'running') return 'none';
    // Every activated gesture may try again, even while an earlier attempt is unanswered: an
    // attempt the browser did not allow can stay pending forever, and must not hold this one back.
    // Bounded by real user input, never by frames.
    return this.begin('resume', true);
  }

  /** The engine constructed the context (synchronously inside the creating gesture). */
  created(state: ContextState): void {
    this.creating = false;
    this.contextChanged(state);
  }

  /**
   * The attempt got no answer within ATTEMPT_TIMEOUT_MS and audio is not
   * running: treat it as refused so "Enable sound" appears again.
   */
  attemptExpired(attempt: number, state: ContextState): void {
    if (attempt !== this.attempt || !this.pending) return;
    this.pending = false;
    this.creating = false;
    this.contextChanged(state);
    if (state === 'running') return;
    this.refused = !this.muted && !this.hidden;
    if (this.refused) this.failures += 1;
  }

  visibility(hidden: boolean): LifecycleAction {
    this.hidden = hidden;
    if (this.context === 'none' || this.unavailable) return 'none';
    if (hidden) return this.context === 'running' ? 'suspend' : 'none';
    // Back in view: resume only what the player had running (never against mute, never before a first gesture).
    if (this.muted || !this.mayResume || this.context === 'running') return 'none';
    return this.begin('resume');
  }

  setMuted(muted: boolean): LifecycleAction {
    this.muted = muted;
    if (this.context === 'none' || this.unavailable) return 'none';
    if (muted) return this.context === 'running' ? 'suspend' : 'none';
    if (this.hidden || !this.mayResume || this.context === 'running') return 'none';
    return this.begin('resume');
  }

  /**
   * After an attempt settles (or a suspend completes), the one step that brings
   * the context to what the player wants now — e.g. unmuted while a muted
   * create was still in flight. It never retries a resume the browser refused,
   * so it cannot loop: a refusal waits for the next gesture.
   */
  reconcile(): LifecycleAction {
    if (this.unavailable || this.pending || this.context === 'none' || this.context === 'closed') return 'none';
    const wanted = !this.muted && !this.hidden;
    if (!wanted) return this.context === 'running' ? 'suspend' : 'none';
    if (this.context === 'running' || this.refused || !this.mayResume) return 'none';
    return this.begin('resume');
  }

  /** Resuming is allowed once audio has run, or a gesture reached the page (a context created muted never ran). */
  private get mayResume(): boolean {
    return this.unlocked || this.gestured;
  }

  /** The browser reported a context state change (including iOS interruptions such as a call). */
  contextChanged(state: ContextState): void {
    this.context = state;
    if (state === 'running') {
      this.unlocked = true;
      this.refused = false;
      this.pending = false;
      this.failures = 0;
    }
  }

  /**
   * Result of a create/resume attempt. `attempt` (when given) identifies it:
   * a late failure of an attempt that was already superseded or expired only
   * updates the context state.
   */
  settled(ok: boolean, state: ContextState, attempt: number = this.attempt): void {
    if (attempt !== this.attempt && state !== 'running') {
      this.contextChanged(state);
      return;
    }
    const wasPending = this.pending;
    this.pending = false;
    this.creating = false;
    this.contextChanged(state);
    if (ok && state === 'running') return;
    this.refused = !this.muted && !this.hidden;
    if (this.refused && wasPending) this.failures += 1;
  }

  /** Web Audio is missing or the context could not be created: the game stays silent and fully playable. */
  markUnavailable(): void {
    this.unavailable = true;
    this.pending = false;
  }

  private begin(action: 'create' | 'resume', fromGesture = false): LifecycleAction {
    if (this.pending && !fromGesture) return 'none';
    this.pending = true;
    this.attempt += 1;
    return action;
  }
}
