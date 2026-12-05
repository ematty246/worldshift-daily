import { loadMode } from '../../shared/modes/mode-load';
import { parseCurrentPlayer, profileFailureMessage, type CurrentPlayer } from '../../shared/player/player';
import { browserFetch } from '../daily/DailyGate';
import { watchImagePolicy } from './avatar-diagnostics';

export const PLAYER_ENDPOINT = '/api/player';

export type PlayerState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly current: CurrentPlayer }
  | { readonly status: 'error'; readonly message: string };

/**
 * Loads who is playing from `GET /api/player`. The client never decides or
 * sends an identity: it only displays what the server derived from Reddit.
 * Loading is independent of the game, which plays the same whether this
 * succeeds, fails or is still in flight.
 */
export class PlayerController {
  private current: PlayerState = { status: 'loading' };
  private readonly listeners = new Set<(state: PlayerState) => void>();
  private inflight: Promise<void> | null = null;
  private disposed = false;

  constructor() {
    // Before any avatar image is created, so a policy refusal is never missed.
    watchImagePolicy();
  }

  get state(): PlayerState {
    return this.current;
  }

  subscribe(listener: (state: PlayerState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Starts (or restarts after an error) a load; concurrent calls share one request. */
  load(): Promise<void> {
    if (this.inflight) return this.inflight;
    this.set({ status: 'loading' });
    this.inflight = loadMode({ fetchImpl: browserFetch, url: PLAYER_ENDPOINT, parse: parseCurrentPlayer, timeoutMs: 8000, maxAttempts: 2 })
      .then((result) => {
        if (result.ok) this.set({ status: 'ready', current: result.value });
        else this.set({ status: 'error', message: profileFailureMessage(result.failure.kind) });
      })
      .finally(() => {
        this.inflight = null;
      });
    return this.inflight;
  }

  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
  }

  private set(state: PlayerState): void {
    if (this.disposed) return;
    this.current = state;
    for (const listener of this.listeners) listener(state);
  }
}
