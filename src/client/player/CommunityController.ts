import { COMMUNITY_ENDPOINT, parseCommunityResponse, type CommunityResponse } from '../../shared/community/community';
import { loadMode } from '../../shared/modes/mode-load';
import { browserFetch } from '../daily/DailyGate';

export type CommunityState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading'; readonly previous: CommunityResponse | null }
  | { readonly status: 'ready'; readonly data: CommunityResponse }
  | { readonly status: 'error'; readonly message: string; readonly previous: CommunityResponse | null };

/**
 * Loads today's community totals from `GET /api/community`. Public numbers: a guest reads the same ones. The client
 * sends no identity and computes nothing about the totals; it shows what the server counted, and an empty day is shown
 * as empty. Older numbers stay visible while a refresh runs; concurrent calls share one request. There is no timer:
 * the panel loads when opened and after the player's own verified result.
 */
export class CommunityController {
  private current: CommunityState = { status: 'idle' };
  private readonly listeners = new Set<(state: CommunityState) => void>();
  private inflight: Promise<void> | null = null;
  private disposed = false;

  get state(): CommunityState {
    return this.current;
  }

  subscribe(listener: (state: CommunityState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private previous(): CommunityResponse | null {
    return this.current.status === 'ready' ? this.current.data : this.current.status === 'loading' || this.current.status === 'error' ? this.current.previous : null;
  }

  load(): Promise<void> {
    if (this.inflight) return this.inflight;
    this.set({ status: 'loading', previous: this.previous() });
    this.inflight = loadMode({ fetchImpl: browserFetch, url: COMMUNITY_ENDPOINT, parse: parseCommunityResponse, timeoutMs: 8000, maxAttempts: 2 })
      .then((result) => {
        if (result.ok) this.set({ status: 'ready', data: result.value });
        else this.set({ status: 'error', message: result.failure.kind === 'rate_limited' ? 'Refreshed a lot just now. Try again in a few seconds.' : 'Community totals couldn’t be loaded right now. Your game is unaffected.', previous: this.previous() });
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

  private set(state: CommunityState): void {
    if (this.disposed) return;
    this.current = state;
    for (const listener of this.listeners) listener(state);
  }
}
