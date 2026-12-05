import { loadMode } from '../../shared/modes/mode-load';
import type { AchievementId } from '../../shared/stats/achievement-ids';
import { STATS_ENDPOINT, parseStatsResponse, type StatsResponse } from '../../shared/stats/stats';
import { browserFetch } from '../daily/DailyGate';

export type StatsState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading'; readonly previous: StatsResponse | null }
  | { readonly status: 'ready'; readonly data: StatsResponse }
  | { readonly status: 'error'; readonly message: string; readonly previous: StatsResponse | null };

/**
 * Loads the signed-in player's own statistics and achievements from `GET /api/stats`. Guests never call it. The client
 * sends no identity and computes nothing: it shows exactly what the server derived from verified results, and shows
 * nothing when it has nothing (an empty record is shown as empty, not filled in).
 */
export class StatsController {
  private current: StatsState = { status: 'idle' };
  private readonly listeners = new Set<(state: StatsState) => void>();
  private inflight: Promise<void> | null = null;
  private disposed = false;

  constructor(private readonly onUnlocked: (ids: readonly AchievementId[]) => void) {}

  get state(): StatsState {
    return this.current;
  }

  subscribe(listener: (state: StatsState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private previous(): StatsResponse | null {
    return this.current.status === 'ready' ? this.current.data : this.current.status === 'loading' || this.current.status === 'error' ? this.current.previous : null;
  }

  /** Concurrent calls share one request. Older numbers stay on screen while a refresh is in flight. */
  load(): Promise<void> {
    if (this.inflight) return this.inflight;
    this.set({ status: 'loading', previous: this.previous() });
    this.inflight = loadMode({ fetchImpl: browserFetch, url: STATS_ENDPOINT, parse: parseStatsResponse, timeoutMs: 8000, maxAttempts: 2 })
      .then((result) => {
        if (result.ok) {
          this.set({ status: 'ready', data: result.value });
          if (result.value.newlyUnlocked.length > 0) this.onUnlocked(result.value.newlyUnlocked);
        } else {
          this.set({ status: 'error', message: result.failure.kind === 'rate_limited' ? 'Refreshed a lot just now. Try again in a few seconds.' : 'Your statistics couldn’t be loaded right now. Your game is unaffected.', previous: this.previous() });
        }
      })
      .finally(() => {
        this.inflight = null;
      });
    return this.inflight;
  }

  /** Signing out (or a guest session) forgets everything. */
  clear(): void {
    this.set({ status: 'idle' });
  }

  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
  }

  private set(state: StatsState): void {
    if (this.disposed) return;
    this.current = state;
    for (const listener of this.listeners) listener(state);
  }
}
