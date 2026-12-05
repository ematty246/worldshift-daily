import { createDailyPuzzleState } from '../../shared/daily/daily-format';
import type { DailyChallenge } from '../../shared/daily/daily-challenge';
import { loadMode, type ModeLoadResult } from '../../shared/modes/mode-load';
import {
  ARCHIVE_ENDPOINT,
  PRACTICE_ENDPOINT,
  ResultLedger,
  archiveIdentity,
  buildResult,
  dailyIdentity,
  discardMessage,
  identityTitle,
  isUnfinished,
  parseArchiveChallenge,
  parseArchivePage,
  parsePracticeChallenge,
  practiceIdentity,
  type ArchivePage,
  type ModeResult,
  type PlayIdentity,
  type SwitchTarget,
} from '../../shared/modes/modes';
import { PROGRESS_MEDALS_ENDPOINT, parseMedalsResponse, type EarnedMedal } from '../../shared/progress/progress';
import { evaluateBoard } from '../../shared/resource-engine';
import type { DailyDifficulty } from '../../shared/daily/daily-format';
import type { DailyController } from '../daily/DailyController';
import { browserFetch } from '../daily/DailyGate';
import type { TutorialController } from '../game/TutorialController';
import type { WorldStore } from '../world/WorldStore';

export type ModeEvent =
  /** The puzzle being played changed identity (a switch, or Today's Challenge rolling over). */
  | { readonly type: 'mode'; readonly identity: PlayIdentity; readonly announce: boolean }
  /** A switch started or finished loading. */
  | { readonly type: 'busy'; readonly busy: boolean };

export type EnterResult = { readonly ok: true } | { readonly ok: false; readonly cancelled: boolean; readonly message: string };

export type ConfirmDiscard = (message: string) => Promise<boolean>;

/** Phase 6B: saved progress makes leaving a puzzle safe, and lets practice reopen an unfinished puzzle. */
export type ProgressHooks = {
  /** True when everything on the board is saved to the player's account. */
  readonly isSafe: () => boolean;
  /** The code of this difficulty's unfinished saved practice puzzle, if any. */
  readonly resumeCode: (difficulty: DailyDifficulty) => Promise<string | null>;
};

/**
 * Owns which mode the player is in and moves between them. Every change of
 * puzzle goes through `enter`, which:
 *   1. asks for confirmation when the current puzzle has moves in progress,
 *   2. loads and validates the new puzzle *before* touching the board, so a
 *      failure leaves the current game exactly as it was,
 *   3. ends any tutorial, clears the selection and swaps the puzzle once.
 *
 * Results are kept per mode in memory (`ResultLedger`) for the result card; signed-in players' progress and
 * completed results are saved on the server by `ProgressSync` (Phase 6B).
 */
export class ModeController {
  readonly ledger = new ResultLedger();
  private current: PlayIdentity;
  private busy = false;
  private progress: ProgressHooks | null = null;
  private readonly listeners = new Set<(event: ModeEvent) => void>();
  private readonly cleanups: (() => void)[] = [];

  constructor(
    initial: DailyChallenge,
    private readonly deps: {
      readonly store: WorldStore;
      readonly tutorial: TutorialController;
      readonly daily: DailyController;
      readonly clearSelection: () => void;
    },
  ) {
    this.current = dailyIdentity(initial);
    // Today's Challenge can replace its own puzzle at midnight, only when the player asks (DailyController).
    this.cleanups.push(
      deps.daily.subscribe((event) => {
        if (event.type !== 'switched') return;
        this.current = dailyIdentity(event.challenge);
        this.emit({ type: 'mode', identity: this.current, announce: false });
      }),
    );
  }

  dispose(): void {
    for (const cleanup of this.cleanups) cleanup();
    this.listeners.clear();
  }

  attachProgress(hooks: ProgressHooks | null): void {
    this.progress = hooks;
  }

  get identity(): PlayIdentity {
    return this.current;
  }

  get isBusy(): boolean {
    return this.busy;
  }

  subscribe(listener: (event: ModeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: ModeEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  /** True when leaving now would discard moves the player has not finished. */
  hasUnfinished(): boolean {
    const { store, tutorial } = this.deps;
    // While the tutorial runs, the board in the store is the practice board; the real one is set aside.
    const saved = tutorial.savedState;
    if (saved) return isUnfinished(saved, evaluateBoard(saved, store.resources).outcome);
    return isUnfinished(store.puzzle, store.evaluation.outcome);
  }

  listArchive(page: number): Promise<ModeLoadResult<ArchivePage>> {
    return loadMode({ fetchImpl: browserFetch, url: `${ARCHIVE_ENDPOINT}?page=${page}`, parse: parseArchivePage });
  }

  /** Every medal the player has earned for these archive days, from their saved completion records (signed-in players). */
  async listMedals(dates: readonly string[]): Promise<readonly EarnedMedal[]> {
    if (dates.length === 0) return [];
    const result = await loadMode({ fetchImpl: browserFetch, url: `${PROGRESS_MEDALS_ENDPOINT}?dates=${dates.join(',')}`, parse: parseMedalsResponse, maxAttempts: 1 });
    return result.ok ? result.value.medals : [];
  }

  /** The short sentence the HUD shows when a switch completes. */
  describe(identity: PlayIdentity): string {
    const { title, detail } = identityTitle(identity);
    return `${title} ${detail}`.trim();
  }

  /** Moves to another mode or puzzle. `confirm` is asked only when moves would be lost. */
  async enter(target: SwitchTarget, confirm: ConfirmDiscard): Promise<EnterResult> {
    if (this.busy) return { ok: false, cancelled: true, message: 'Still loading. One moment.' };
    // Choosing the archive puzzle already on the board changes nothing.
    if (target.mode === 'archive' && this.current.mode === 'archive' && this.current.date === target.date && !this.hasUnfinished()) return { ok: true };
    // Saved progress is not lost by leaving: it resumes when the player comes back.
    const safe = this.progress?.isSafe() ?? false;
    if (this.hasUnfinished() && !safe && !(await confirm(discardMessage(this.current, target)))) {
      return { ok: false, cancelled: true, message: 'Switch cancelled.' };
    }
    this.busy = true;
    this.emit({ type: 'busy', busy: true });
    try {
      return await this.load(target);
    } catch (error) {
      console.error('Switching mode failed:', error);
      return { ok: false, cancelled: false, message: 'Something went wrong loading that puzzle. Please try again.' };
    } finally {
      this.busy = false;
      this.emit({ type: 'busy', busy: false });
    }
  }

  private async load(target: SwitchTarget): Promise<EnterResult> {
    const { store, daily } = this.deps;
    if (target.mode === 'daily') {
      let challenge = daily.session.challenge;
      if (daily.rolloverDue) {
        const latest = await daily.fetchLatest();
        if (!latest.ok) return { ok: false, cancelled: false, message: latest.message };
        challenge = latest.challenge;
      }
      this.apply(dailyIdentity(challenge), () => store.replacePuzzle(createDailyPuzzleState(challenge.puzzle)));
      daily.clearNotice();
      return { ok: true };
    }
    if (target.mode === 'archive') {
      const result = await loadMode({ fetchImpl: browserFetch, url: `${ARCHIVE_ENDPOINT}/${encodeURIComponent(target.date)}`, parse: parseArchiveChallenge });
      if (!result.ok) return { ok: false, cancelled: false, message: result.failure.message };
      const challenge = result.value;
      if (challenge.date !== target.date) return { ok: false, cancelled: false, message: 'The server sent a different challenge than the one requested.' };
      this.apply(archiveIdentity(challenge), () => store.replacePuzzle(createDailyPuzzleState(challenge.puzzle)));
      return { ok: true };
    }
    let code = target.code ?? null;
    if (code === null && target.resume === true && this.progress) code = await this.progress.resumeCode(target.difficulty).catch(() => null);
    const query = code === null ? '' : `&code=${encodeURIComponent(code)}`;
    const result = await loadMode({ fetchImpl: browserFetch, url: `${PRACTICE_ENDPOINT}?difficulty=${target.difficulty}${query}`, parse: parsePracticeChallenge });
    if (!result.ok) return { ok: false, cancelled: false, message: result.failure.message };
    const challenge = result.value;
    if (challenge.puzzle.difficulty !== target.difficulty) return { ok: false, cancelled: false, message: 'The server sent a different difficulty than the one requested.' };
    if (code !== null && challenge.code !== code) return { ok: false, cancelled: false, message: 'The server sent a different practice puzzle than the one requested.' };
    this.apply(practiceIdentity(challenge), () => store.replacePuzzle(createDailyPuzzleState(challenge.puzzle)));
    return { ok: true };
  }

  /** The single place the board changes: tutorial ends, selection clears, the puzzle is replaced once. */
  private apply(identity: PlayIdentity, replace: () => void): void {
    this.deps.tutorial.stop();
    this.deps.clearSelection();
    this.current = identity;
    this.deps.daily.setActive(identity.mode === 'daily');
    replace();
    this.emit({ type: 'mode', identity, announce: true });
  }

  /**
   * Records a finished attempt in its own mode's bucket and returns the result
   * (with the medal). Returns null while the tutorial runs: practice-board
   * results never count anywhere.
   */
  recordOutcome(outcome: 'restored' | 'moves_exhausted', movesUsed: number, moveBudget: number, percent: number): ModeResult | null {
    if (this.deps.tutorial.active) return null;
    const result = buildResult(this.current, outcome, movesUsed, moveBudget, percent);
    return this.ledger.record(result) ? result : null;
  }
}
