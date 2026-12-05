import {
  clockFromChallenge,
  msUntilNextChallenge,
  serverNowMs,
  type DailyChallenge,
  type ServerClock,
} from './daily-challenge.ts';

/**
 * The player's current daily challenge and what happens at UTC midnight.
 * Pure state: no timers, no DOM, no network. The client drives it.
 *
 * Rollover never replaces anything by itself. When the day ends the session
 * only *reports* that a new challenge is due; the player decides when to load
 * it, so an active puzzle is never swapped out silently.
 */

export type RolloverState =
  /** The loaded challenge is still today's. */
  | 'current'
  /** Midnight has passed; a newer challenge exists but has not been fetched. */
  | 'due'
  /** The newer challenge has been fetched and is ready to adopt. */
  | 'ready';

export class DailySession {
  private loaded: DailyChallenge;
  private clock: ServerClock;
  private next: DailyChallenge | null = null;
  private rolloverReported = false;

  private readonly clientNow: () => number;

  constructor(challenge: DailyChallenge, clientNow: () => number = () => Date.now()) {
    this.clientNow = clientNow;
    this.loaded = challenge;
    this.clock = clockFromChallenge(challenge, this.clientNow());
  }

  get challenge(): DailyChallenge {
    return this.loaded;
  }

  /** Server time now (UTC), corrected for the device clock. */
  now(): number {
    return serverNowMs(this.clock, this.clientNow());
  }

  msRemaining(): number {
    return msUntilNextChallenge(this.loaded, this.now());
  }

  get rollover(): RolloverState {
    if (this.msRemaining() > 0) return 'current';
    return this.next ? 'ready' : 'due';
  }

  /** True exactly once, the first time midnight is observed for the loaded challenge. */
  takeRolloverEvent(): boolean {
    if (this.rolloverReported || this.msRemaining() > 0) return false;
    this.rolloverReported = true;
    return true;
  }

  /**
   * Stores a freshly fetched challenge as the pending one. Only a strictly
   * newer date is accepted, so a stale or repeated response can never go backwards.
   */
  setPending(challenge: DailyChallenge): boolean {
    if (challenge.date <= this.loaded.date) return false;
    this.next = challenge;
    this.clock = clockFromChallenge(challenge, this.clientNow());
    return true;
  }

  get pending(): DailyChallenge | null {
    return this.next;
  }

  /** Makes the pending challenge the current one. Returns it, or null when nothing is pending. */
  adopt(): DailyChallenge | null {
    if (!this.next) return null;
    this.loaded = this.next;
    this.next = null;
    this.rolloverReported = false;
    this.clock = clockFromChallenge(this.loaded, this.clientNow());
    return this.loaded;
  }
}
