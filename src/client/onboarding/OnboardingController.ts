import { accountFetch } from '../player/account-fetch';
import { loadMode } from '../../shared/modes/mode-load';
import { ONBOARDING_ENDPOINT, outcomeForEnd, parseOnboardingResponse, shouldAutoStartTutorial, type AutoStartInput, type OnboardingResponse, type TutorialMode, type TutorialOutcome } from '../../shared/onboarding/onboarding';
import type { TutorialEnd } from '../game/TutorialController';
import { browserFetch } from '../daily/DailyGate';
import type { PlayerController, PlayerState } from '../player/PlayerController';

export type OnboardingPrefs = {
  readonly tutorialSeen: boolean;
  markTutorialSeen(): void;
};

/** How long the first-time decision may wait for the server before the device record decides alone. */
const PLAYER_WAIT_MS = 3500;
const ONBOARDING_WAIT_MS = 3500;
const SAVE_TIMEOUT_MS = 6000;
const SAVE_RETRY_MS = 2500;
const GUEST_STATE_KEY = 'worldshift:onboarding-v2';

export type OnboardingLaunch = { readonly welcome: boolean; readonly resume: TutorialMode | null };

/**
 * Decides whether the tutorial starts by itself, and remembers that it was completed or dismissed.
 *
 * Guests: this device's local storage. Signed-in players: the server as well (keyed by the trusted Reddit identity,
 * never sent from here), so the answer follows them to another device. Nothing here ever clears the record: replaying
 * the tutorial from Help records the same fact again and changes nothing.
 */
export class OnboardingController {
  constructor(
    private readonly prefs: OnboardingPrefs,
    private readonly player: PlayerController,
  ) {}

  /** True when the tutorial should start by itself: a first-time player only. Never rejects. */
  async shouldAutoStart(): Promise<boolean> {
    if (this.prefs.tutorialSeen) return false;
    const state = await this.settledPlayer();
    const signedIn = state.status === 'ready' && state.current.canCompete;
    const identity: AutoStartInput['identity'] = state.status === 'ready' ? (signedIn ? 'authenticated' : 'guest') : 'unknown';
    let server: AutoStartInput['server'] = 'unavailable';
    if (signedIn) server = (await this.fetchServerState())?.tutorial ?? 'unavailable';
    const start = shouldAutoStartTutorial({ seenOnThisDevice: this.prefs.tutorialSeen, identity, server });
    // A finished tutorial on the account is remembered here too, so the next launch needs no request.
    if (!start && server !== 'unavailable') this.prefs.markTutorialSeen();
    return start;
  }

  async launchState(): Promise<OnboardingLaunch> {
    const state = await this.settledPlayer();
    const signedIn = state.status === 'ready' && state.current.canCompete;
    if (signedIn) {
      const response = await this.fetchServerState();
      if (!response && this.prefs.tutorialSeen) return { welcome: false, resume: null };
      if (response?.tutorial === 'completed' || response?.tutorial === 'skipped') return { welcome: false, resume: null };
      if (response?.inProgress && response.mode) return { welcome: false, resume: response.mode };
      return { welcome: true, resume: null };
    }
    const local = this.readGuestState();
    if (local?.complete || this.prefs.tutorialSeen) return { welcome: false, resume: null };
    if (local?.mode) return { welcome: false, resume: local.mode };
    return { welcome: true, resume: null };
  }

  async selectMode(mode: TutorialMode): Promise<void> {
    this.writeGuestState({ mode, complete: false });
    if (this.player.state.status === 'ready' && this.player.state.current.canCompete) {
      await this.postUpdate({ action: 'start', mode });
    }
  }

  async skipFromWelcome(): Promise<void> {
    this.prefs.markTutorialSeen();
    this.writeGuestState({ mode: null, complete: true });
    if (this.player.state.status === 'ready' && this.player.state.current.canCompete) await this.postUpdate({ outcome: 'skipped' });
  }

  /** Only explicit completion or Skip is remembered locally and, for signed-in players, on the server. */
  recordEnd(end: TutorialEnd, mode: TutorialMode = 'full', persist = true): void {
    const outcome = outcomeForEnd(end);
    // Merely opening the tutorial, refreshing, or leaving for another mode is not completion.
    if (outcome === null) return;
    if (!persist) return;
    this.prefs.markTutorialSeen();
    this.writeGuestState({ mode, complete: true });
    void this.persist(outcome, mode);
  }

  private settledPlayer(): Promise<PlayerState> {
    const current = this.player.state;
    if (current.status !== 'loading') return Promise.resolve(current);
    return new Promise((resolve) => {
      let finished = false;
      const done = (state: PlayerState): void => {
        if (finished) return;
        finished = true;
        window.clearTimeout(timer);
        unsubscribe();
        resolve(state);
      };
      const unsubscribe = this.player.subscribe((state) => {
        if (state.status !== 'loading') done(state);
      });
      const timer = window.setTimeout(() => done({ status: 'error', message: 'Player lookup took too long.' }), PLAYER_WAIT_MS);
    });
  }

  private async fetchServerState(): Promise<OnboardingResponse | null> {
    const result = await loadMode({ fetchImpl: browserFetch, url: ONBOARDING_ENDPOINT, parse: parseOnboardingResponse, timeoutMs: ONBOARDING_WAIT_MS, maxAttempts: 1 });
    return result.ok ? result.value : null;
  }

  private async persist(outcome: TutorialOutcome, mode: TutorialMode): Promise<void> {
    const state = this.player.state.status === 'loading' ? await this.settledPlayer() : this.player.state;
    if (state.status !== 'ready' || !state.current.canCompete) return;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (await this.postUpdate({ outcome, mode })) return;
      await new Promise<void>((resolve) => window.setTimeout(resolve, SAVE_RETRY_MS));
    }
  }

  private async postUpdate(update: { readonly outcome: TutorialOutcome; readonly mode?: TutorialMode } | { readonly action: 'start'; readonly mode: TutorialMode }): Promise<boolean> {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), SAVE_TIMEOUT_MS);
    try {
      const response = await accountFetch(ONBOARDING_ENDPOINT, {
        method: 'POST',
        cache: 'no-store',
        signal: controller.signal,
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(update),
      });
      return response.ok;
    } catch {
      return false;
    } finally {
      window.clearTimeout(timer);
    }
  }

  private readGuestState(): { readonly mode: TutorialMode | null; readonly complete: boolean } | null {
    try {
      const raw: unknown = JSON.parse(window.localStorage.getItem(GUEST_STATE_KEY) ?? 'null');
      if (!raw || typeof raw !== 'object') return null;
      const record = Object.fromEntries(Object.entries(raw));
      return { mode: record['mode'] === 'quick' || record['mode'] === 'full' ? record['mode'] : null, complete: record['complete'] === true };
    } catch {
      return null;
    }
  }

  private writeGuestState(state: { readonly mode: TutorialMode | null; readonly complete: boolean }): void {
    try { window.localStorage.setItem(GUEST_STATE_KEY, JSON.stringify(state)); } catch { /* guest state is best effort */ }
  }
}
