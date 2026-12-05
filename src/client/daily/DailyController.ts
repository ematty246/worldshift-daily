import { createDailyPuzzleState } from '../../shared/daily/daily-format';
import type { DailyChallenge } from '../../shared/daily/daily-challenge';
import { loadDailyChallenge } from '../../shared/daily/daily-load';
import { DailySession } from '../../shared/daily/daily-session';
import type { TutorialController } from '../game/TutorialController';
import type { WorldStore } from '../world/WorldStore';
import { browserFetch } from './DailyGate';

export type NoticeState =
  /** Nothing to announce. */
  | 'hidden'
  /** Midnight passed; a new challenge exists. Waiting for the player. */
  | 'available'
  | 'loading'
  | 'error';

export type DailyEvent =
  | { readonly type: 'tick' }
  | { readonly type: 'notice'; readonly state: NoticeState; readonly message: string }
  | { readonly type: 'switched'; readonly challenge: DailyChallenge };

/**
 * Runs the daily challenge in the client: the one-second countdown, midnight
 * detection, and the player-controlled switch to the next challenge. It never
 * replaces the board by itself; only `loadNext` does, when the player asks.
 *
 * Nothing here saves progress. Persistence is Phase 6.
 */
export class DailyController {
  readonly session: DailySession;
  private readonly listeners = new Set<(event: DailyEvent) => void>();
  private readonly store: WorldStore;
  private readonly tutorial: TutorialController;
  private readonly clearSelection: () => void;
  private timer = 0;
  private notice: NoticeState = 'hidden';
  private loading = false;
  /** Whether Today's Challenge is the mode being played; the midnight notice is shown only then. */
  private active = true;
  private readonly onVisible = (): void => {
    if (!document.hidden) this.tick();
  };

  constructor(initial: DailyChallenge, deps: { store: WorldStore; tutorial: TutorialController; clearSelection: () => void }) {
    this.session = new DailySession(initial);
    this.store = deps.store;
    this.tutorial = deps.tutorial;
    this.clearSelection = deps.clearSelection;
  }

  /** The mode controller tells us when the player is on (or away from) Today's Challenge. */
  setActive(active: boolean): void {
    this.active = active;
    if (!active && this.notice !== 'hidden' && !this.loading) this.setNotice('hidden', '');
  }

  start(): void {
    window.clearInterval(this.timer);
    this.timer = window.setInterval(() => this.tick(), 1000);
    document.addEventListener('visibilitychange', this.onVisible);
  }

  dispose(): void {
    window.clearInterval(this.timer);
    document.removeEventListener('visibilitychange', this.onVisible);
    this.listeners.clear();
  }

  subscribe(listener: (event: DailyEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get noticeState(): NoticeState {
    return this.notice;
  }

  /** True once the loaded challenge's day has ended. */
  get rolloverDue(): boolean {
    return this.session.msRemaining() <= 0;
  }

  /** The number of the challenge waiting after midnight (best known; the server decides on load). */
  get nextNumber(): number {
    return this.session.challenge.challengeNumber + 1;
  }

  private emit(event: DailyEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  private setNotice(state: NoticeState, message: string): void {
    this.notice = state;
    this.emit({ type: 'notice', state, message });
  }

  private tick(): void {
    if (this.session.takeRolloverEvent() && this.active) {
      this.setNotice('available', `Daily #${this.nextNumber} is live. Loading it starts a fresh board; progress on this one isn’t saved yet.`);
    }
    this.emit({ type: 'tick' });
  }

  /** Shows the notice again after the player dismissed it. */
  reopenNotice(): void {
    if (this.rolloverDue && !this.loading && this.active) {
      this.setNotice('available', `Daily #${this.nextNumber} is live. Loading it starts a fresh board; progress on this one isn’t saved yet.`);
    }
  }

  dismissNotice(): void {
    if (!this.loading) this.setNotice('hidden', '');
  }

  /**
   * Fetches the newest challenge and makes it the session's current one, without touching the board.
   * Used when the player chooses to move to a newer day (the notice button or returning to Today's Challenge).
   */
  async fetchLatest(): Promise<{ readonly ok: true; readonly challenge: DailyChallenge } | { readonly ok: false; readonly message: string }> {
    const result = await loadDailyChallenge({ fetchImpl: browserFetch, maxAttempts: 2 });
    if (!result.ok) return { ok: false, message: result.failure.message };
    if (!this.session.setPending(result.challenge)) return { ok: false, message: 'The new challenge is not ready yet. Please try again in a moment.' };
    const challenge = this.session.adopt();
    return challenge ? { ok: true, challenge } : { ok: false, message: 'The new challenge could not be loaded.' };
  }

  /** Hides the midnight notice (the player has moved to the new day another way). */
  clearNotice(): void {
    if (!this.loading && this.notice !== 'hidden') this.setNotice('hidden', '');
  }

  /** Fetches the new day's challenge and swaps it in. Called only when the player chooses to. */
  async loadNext(): Promise<boolean> {
    if (this.loading) return false;
    this.loading = true;
    this.setNotice('loading', 'Loading the new challenge…');
    try {
      const latest = await this.fetchLatest();
      if (!latest.ok) {
        this.setNotice('error', latest.message);
        return false;
      }
      const challenge = latest.challenge;
      // The practice board never survives a switch; the real puzzle is replaced exactly once, here.
      this.tutorial.stop();
      this.clearSelection();
      this.store.replacePuzzle(createDailyPuzzleState(challenge.puzzle));
      this.setNotice('hidden', '');
      this.emit({ type: 'switched', challenge });
      return true;
    } catch (error) {
      console.error('Switching challenge failed:', error);
      this.setNotice('error', 'Something went wrong loading the new challenge. Please try again.');
      return false;
    } finally {
      this.loading = false;
    }
  }
}
