import { accountFetch } from '../player/account-fetch';
import type { PlayIdentity } from '../../shared/modes/modes';
import type { AchievementId } from '../../shared/stats/achievement-ids';
import {
  PROGRESS_ENDPOINT,
  PROGRESS_RESUME_ENDPOINT,
  historyToActions,
  newOpId,
  parseProgressResponse,
  parseResumeResponse,
  parseSaveConflict,
  parseSaveResponse,
  sameActions,
  type CompetitiveView,
  type ProgressSnapshot,
  type ResumeTarget,
  type SavedAction,
} from '../../shared/progress/progress';
import { replayActions, resetPuzzle, type PuzzleState } from '../../shared/puzzle-engine';
import type { GameController } from '../game/GameController';
import type { TutorialController } from '../game/TutorialController';
import type { ModeController } from '../modes/ModeController';
import type { WorldStore } from '../world/WorldStore';

/**
 * Automatic save and resume (Phase 6B), client side.
 *
 * - Saves after every accepted move, rotation, undo and reset (the server
 *   replays the actions; the client never reports its board or score).
 * - Never saves the tutorial (its board has its own id and runs while
 *   `tutorial.active`) or camera movement (not an action).
 * - Rapid changes coalesce: one save in flight at a time, then the latest.
 * - A retried save reuses its opId, so the server applies it at most once.
 * - A save based on an old revision comes back as a conflict; the player
 *   chooses between the saved version and this board.
 * - Guests (no Reddit account) are never saved: `setEnabled(false)`.
 */

export type SaveStatus =
  | { readonly kind: 'off' }
  | { readonly kind: 'idle' }
  | { readonly kind: 'saving' }
  | { readonly kind: 'saved' }
  | { readonly kind: 'load-failed'; readonly message: string }
  | { readonly kind: 'failed'; readonly message: string; readonly retrying: boolean }
  | { readonly kind: 'conflict'; readonly server: ProgressSnapshot | null };

type Context = { readonly mode: PlayIdentity['mode']; readonly puzzleId: string; revision: number; loaded: boolean };
type Pending = { readonly actions: SavedAction[]; readonly opId: string };

export type ProgressSyncDeps = {
  readonly store: WorldStore;
  readonly game: GameController;
  readonly tutorial: TutorialController;
  readonly modes: ModeController;
  readonly toast: (message: string, tone: 'info' | 'good' | 'warn') => void;
  /** Phase 6E: achievements a verified save unlocked (the unlock notification). */
  readonly achievements?: (ids: readonly AchievementId[]) => void;
};

const RETRY_DELAYS_MS = [1000, 3000, 8000] as const;
const REQUEST_TIMEOUT_MS = 8000;
/** A last puzzle saved this recently is reopened after a refresh; older ones wait in the menu. */
export const AUTO_RESUME_WINDOW_MS = 30 * 60 * 1000;

type HttpResult = { readonly ok: true; readonly status: number; readonly body: unknown } | { readonly ok: false; readonly network: true };

async function request(url: string, init: { method: 'GET' | 'POST'; body?: string }): Promise<HttpResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await accountFetch(url, {
      method: init.method,
      cache: 'no-store',
      signal: controller.signal,
      // keepalive lets a save started just before a refresh or tab close still reach the server.
      keepalive: init.method === 'POST',
      ...(init.body === undefined ? {} : { body: init.body, headers: { 'Content-Type': 'application/json' } }),
    });
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return { ok: true, status: response.status, body };
  } catch {
    return { ok: false, network: true };
  } finally {
    clearTimeout(timer);
  }
}

function messageOf(body: unknown, fallback: string): string {
  if (typeof body === 'object' && body !== null && 'message' in body && typeof body.message === 'string' && body.message.length <= 200) return body.message;
  return fallback;
}

export class ProgressSync {
  private enabled = false;
  private current: SaveStatus = { kind: 'off' };
  private context: Context | null = null;
  private pending: Pending | null = null;
  private inflight = false;
  private retryTimer = 0;
  private retries = 0;
  private deferred: ProgressSnapshot | null = null;
  /** Phase 6C: the latest competitive view the server returned for the current puzzle. */
  private competitive: CompetitiveView | null = null;
  private generation = 0;
  private readonly listeners = new Set<(status: SaveStatus) => void>();
  private readonly cleanups: (() => void)[] = [];
  private readonly deps: ProgressSyncDeps;

  constructor(deps: ProgressSyncDeps) {
    this.deps = deps;
    this.cleanups.push(deps.game.onAccepted(() => this.onAccepted()));
    this.cleanups.push(
      deps.modes.subscribe((event) => {
        if (event.type === 'mode') void this.enterPuzzle(event.identity);
      }),
    );
    this.cleanups.push(
      deps.tutorial.subscribe((snapshot) => {
        // A restore that arrived during the tutorial is applied when the real board comes back.
        if (snapshot === null && this.deferred) {
          const server = this.deferred;
          this.deferred = null;
          this.reconcile(server);
        }
      }),
    );
    const online = (): void => {
      if (this.current.kind === 'failed') this.retry();
    };
    window.addEventListener('online', online);
    this.cleanups.push(() => window.removeEventListener('online', online));
  }

  get status(): SaveStatus {
    return this.current;
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  /** The server's competitive view for this puzzle (null outside Today's Challenge or before an answer). */
  competitiveFor(puzzleId: string): CompetitiveView | null {
    return this.context && this.context.puzzleId === puzzleId ? this.competitive : null;
  }

  /** The failure message while the status is "failed". */
  get failureMessage(): string | null {
    return this.current.kind === 'failed' ? this.current.message : null;
  }

  /** True when leaving this puzzle loses nothing: everything on the board is saved. */
  isSafe(): boolean {
    const context = this.context;
    if (!this.enabled || !context || this.pending || this.inflight) return false;
    if (this.current.kind !== 'saved' && this.current.kind !== 'idle') return false;
    return context.puzzleId === this.deps.modes.identity.puzzleId;
  }

  subscribe(listener: (status: SaveStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  dispose(): void {
    window.clearTimeout(this.retryTimer);
    for (const cleanup of this.cleanups) cleanup();
    this.listeners.clear();
  }

  /** Signed-in Reddit players save; guests do not. Enabling loads the current puzzle's saved progress. */
  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    if (!enabled) {
      this.generation += 1;
      this.pending = null;
      this.context = null;
      window.clearTimeout(this.retryTimer);
      this.set({ kind: 'off' });
      return;
    }
    void this.enterPuzzle(this.deps.modes.identity);
  }

  /** The most recent unfinished archive or practice puzzle (overall, or of one practice difficulty). */
  async findResume(difficulty: 'easy' | 'medium' | 'hard' | null): Promise<(ResumeTarget & { readonly recent: boolean }) | null> {
    if (!this.enabled) return null;
    const result = await request(difficulty ? `${PROGRESS_RESUME_ENDPOINT}?difficulty=${difficulty}` : PROGRESS_RESUME_ENDPOINT, { method: 'GET' });
    if (!result.ok || result.status !== 200) return null;
    const parsed = parseResumeResponse(result.body);
    if (!parsed.ok || !parsed.value.target) return null;
    const age = Date.parse(parsed.value.serverTime) - Date.parse(parsed.value.target.updatedAt);
    return { ...parsed.value.target, recent: age >= 0 && age <= AUTO_RESUME_WINDOW_MS };
  }

  /** Save failed: try again now with the same change. */
  retry(): void {
    window.clearTimeout(this.retryTimer);
    this.retries = 0;
    if (this.pending) void this.flush();
    else if (this.context && !this.context.loaded) void this.enterPuzzle(this.deps.modes.identity);
  }

  /** Conflict: replace this board with the saved version. */
  useSaved(): void {
    if (this.current.kind !== 'conflict') return;
    const server = this.current.server;
    this.pending = null;
    if (!this.context) return;
    if (server) {
      this.context.revision = server.revision;
      this.applyToBoard(server);
    }
    this.set({ kind: 'saved' });
  }

  /** Conflict: keep this board and save it over the other version. */
  keepMine(): void {
    if (this.current.kind !== 'conflict' || !this.context) return;
    this.context.revision = this.current.server?.revision ?? 0;
    this.queue();
  }

  // ------------------------------------------------------------ internals

  private set(status: SaveStatus): void {
    this.current = status;
    for (const listener of this.listeners) listener(status);
  }

  /** The real puzzle: the board, or the one set aside while the tutorial runs. */
  private realState(): PuzzleState {
    return this.deps.tutorial.savedState ?? this.deps.store.puzzle;
  }

  private async enterPuzzle(identity: PlayIdentity): Promise<void> {
    if (!this.enabled) return;
    window.clearTimeout(this.retryTimer);
    this.generation += 1;
    const generation = this.generation;
    this.pending = null;
    this.deferred = null;
    this.competitive = null;
    this.context = { mode: identity.mode, puzzleId: identity.puzzleId, revision: 0, loaded: false };
    this.set({ kind: 'idle' });
    const url = `${PROGRESS_ENDPOINT}?mode=${identity.mode}&puzzleId=${encodeURIComponent(identity.puzzleId)}`;
    const result = await request(url, { method: 'GET' });
    if (generation !== this.generation || !this.context) return;
    if (!result.ok || result.status !== 200) {
      if (result.ok && result.status === 401) return this.setEnabled(false);
      this.set({ kind: 'load-failed', message: 'Saved progress could not be loaded.' });
      return;
    }
    const parsed = parseProgressResponse(result.body);
    if (!parsed.ok) {
      this.set({ kind: 'load-failed', message: 'Saved progress could not be read.' });
      return;
    }
    this.context.loaded = true;
    this.competitive = parsed.value.competitive;
    const server = parsed.value.progress;
    if (server && server.puzzleId !== identity.puzzleId) return;
    if (this.deps.tutorial.active && server) {
      this.context.revision = server.revision;
      this.deferred = server;
      this.set({ kind: 'saved' });
      return;
    }
    this.reconcile(server);
  }

  /** Brings the board and the saved attempt together after a load. */
  private reconcile(server: ProgressSnapshot | null): void {
    const context = this.context;
    if (!context) return;
    const state = this.realState();
    if (state.puzzleId !== context.puzzleId) return;
    const local = historyToActions(state.history);
    if (!server) {
      context.revision = 0;
      if (local.length > 0) this.queue();
      else this.set({ kind: 'idle' });
      return;
    }
    if (sameActions(local, server.actions)) {
      context.revision = server.revision;
      this.set({ kind: 'saved' });
      return;
    }
    if (local.length === 0) {
      context.revision = server.revision;
      this.applyToBoard(server);
      this.set({ kind: 'saved' });
      if (server.movesUsed > 0) this.deps.toast(`Progress restored · ${server.movesUsed} ${server.movesUsed === 1 ? 'move' : 'moves'} played`, 'good');
      return;
    }
    // Moves were made here before the saved version arrived: let the player choose.
    this.set({ kind: 'conflict', server });
  }

  /** Rebuilds the board from saved actions through the same engine the server used. */
  private applyToBoard(server: ProgressSnapshot): void {
    const { store, tutorial } = this.deps;
    if (tutorial.active) {
      this.deferred = server;
      return;
    }
    if (store.puzzle.puzzleId !== server.puzzleId) return;
    const replay = replayActions(resetPuzzle(store.puzzle), server.actions);
    if (!replay.ok) {
      console.warn('[WorldShift] Saved progress did not replay on this board; keeping the current board.');
      return;
    }
    store.replacePuzzle(replay.state);
  }

  private onAccepted(): void {
    if (!this.enabled || this.deps.tutorial.active || !this.context) return;
    // A move accepted while the initial GET is in flight must not POST against revision 0.
    // reconcile() observes the finished board after the load and queues it if needed.
    if (this.deps.store.puzzle.puzzleId !== this.context.puzzleId) return;
    if (!this.context.loaded) return;
    if (this.current.kind === 'conflict') {
      // Keep the latest board for "Keep this board"; nothing is sent until the player decides.
      return;
    }
    this.queue();
  }

  private queue(): void {
    this.pending = { actions: historyToActions(this.realState().history), opId: newOpId() };
    this.retries = 0;
    if (!this.inflight) void this.flush();
  }

  private async flush(): Promise<void> {
    const context = this.context;
    const pending = this.pending;
    if (!context || !pending || this.inflight || !this.enabled) return;
    this.inflight = true;
    const generation = this.generation;
    this.set({ kind: 'saving' });
    const body = JSON.stringify({ mode: context.mode, puzzleId: context.puzzleId, baseRevision: context.revision, opId: pending.opId, actions: pending.actions });
    const result = await request(PROGRESS_ENDPOINT, { method: 'POST', body });
    this.inflight = false;
    if (generation !== this.generation) return;

    if (result.ok && result.status === 200) {
      const parsed = parseSaveResponse(result.body);
      if (!parsed.ok) {
        this.fail('The server answered a save in a form this version cannot read.', false);
        return;
      }
      context.revision = parsed.value.progress.revision;
      if (parsed.value.competitive) this.competitive = parsed.value.competitive;
      this.retries = 0;
      if (this.pending === pending) this.pending = null;
      const change = parsed.value.competitive?.change;
      if (change === 'created') this.deps.toast('Verified daily result recorded', 'good');
      else if (change === 'improved') this.deps.toast('Verified result improved', 'good');
      else if (parsed.value.completedNow) this.deps.toast('Result saved to your profile', 'good');
      if (parsed.value.unlocked.length > 0) this.deps.achievements?.(parsed.value.unlocked);
      if (this.pending) void this.flush();
      else this.set({ kind: 'saved' });
      return;
    }
    if (result.ok && result.status === 409) {
      const conflict = parseSaveConflict(result.body);
      this.set({ kind: 'conflict', server: conflict.ok ? conflict.value.progress : null });
      return;
    }
    if (result.ok && result.status === 401) {
      this.setEnabled(false);
      return;
    }
    if (result.ok && result.status >= 400 && result.status < 500 && result.status !== 429) {
      // The server refused this save outright (closed daily, invalid moves...): retrying cannot help.
      if (this.pending === pending) this.pending = null;
      this.fail(messageOf(result.body, 'This change could not be saved.'), false);
      return;
    }
    // Network trouble, rate limit or storage hiccup: retry the same opId with backoff.
    const delay = RETRY_DELAYS_MS[this.retries];
    if (delay === undefined) {
      this.fail('Save failed. Your board is safe here; try again when you are back online.', false);
      return;
    }
    this.retries += 1;
    this.fail('Save failed. Retrying…', true);
    this.retryTimer = window.setTimeout(() => void this.flush(), delay);
  }

  private fail(message: string, retrying: boolean): void {
    this.set({ kind: 'failed', message, retrying });
  }
}
