import { isEmptyPatch, mergePatches, type SettingsPatch } from './settings.ts';

/**
 * Sends setting changes to the server without ever losing the latest choice.
 *
 *  - Changes are collected for a short pause and sent together (a slider drag is one request, not fifty).
 *  - One request is in flight at a time. A change made meanwhile waits and goes next, so an older answer can never
 *    land after a newer one.
 *  - A failed request puts its changes back *under* anything newer, so the newest value of every field wins, and is
 *    retried with a growing delay.
 *  - Changes not yet confirmed can be handed to `onPending` (the client keeps them in local storage), so closing the
 *    game before they arrive does not lose them.
 *  - A guest (`unauthorized`) has no server record: the queue stops and drops its changes.
 */

export type SendResult = 'ok' | 'retry' | 'unauthorized';

export type Scheduler = {
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
};

export type SettingsQueueOptions = {
  readonly send: (patch: SettingsPatch) => Promise<SendResult>;
  readonly scheduler: Scheduler;
  /** Called with everything not yet confirmed, or null when nothing is outstanding. */
  readonly onPending?: (pending: SettingsPatch | null) => void;
  readonly debounceMs?: number;
  readonly retryDelaysMs?: readonly number[];
};

const DEBOUNCE_MS = 400;
const RETRY_DELAYS_MS = [1500, 4000, 10000, 30000] as const;

export class SettingsQueue {
  private readonly send: (patch: SettingsPatch) => Promise<SendResult>;
  private readonly scheduler: Scheduler;
  private readonly onPending: (pending: SettingsPatch | null) => void;
  private readonly debounceMs: number;
  private readonly retryDelays: readonly number[];
  private pending: SettingsPatch = {};
  private timer: unknown = null;
  private inFlight = false;
  private failures = 0;
  private stopped = false;

  constructor(options: SettingsQueueOptions) {
    this.send = options.send;
    this.scheduler = options.scheduler;
    this.onPending = options.onPending ?? (() => undefined);
    this.debounceMs = options.debounceMs ?? DEBOUNCE_MS;
    this.retryDelays = options.retryDelaysMs ?? RETRY_DELAYS_MS;
  }

  /** Something is waiting to be sent, or being sent. */
  get busy(): boolean {
    return this.inFlight || !isEmptyPatch(this.pending);
  }

  /** The changes not yet confirmed by the server. */
  get outstanding(): SettingsPatch {
    return this.pending;
  }

  get isStopped(): boolean {
    return this.stopped;
  }

  /** Changes found from an earlier visit (kept in local storage) are sent again, under anything chosen since. */
  restore(previous: SettingsPatch): void {
    if (this.stopped || isEmptyPatch(previous)) return;
    this.pending = mergePatches(previous, this.pending);
    this.onPending(this.pending);
    this.schedule(this.debounceMs);
  }

  /** The player changed a setting: the newest value of each field is what ends up saved. */
  enqueue(change: SettingsPatch): void {
    if (this.stopped || isEmptyPatch(change)) return;
    this.pending = mergePatches(this.pending, change);
    this.onPending(this.pending);
    // A change made while waiting to retry is sent after the normal pause, not after the long retry delay.
    this.schedule(this.debounceMs);
  }

  /** Sends now (the page is being hidden). */
  flushNow(): void {
    if (this.timer !== null) {
      this.scheduler.clear(this.timer);
      this.timer = null;
    }
    void this.run();
  }

  private schedule(ms: number): void {
    if (this.inFlight) return;
    if (this.timer !== null) this.scheduler.clear(this.timer);
    this.timer = this.scheduler.set(() => {
      this.timer = null;
      void this.run();
    }, ms);
  }

  private async run(): Promise<void> {
    if (this.stopped || this.inFlight || isEmptyPatch(this.pending)) return;
    const batch = this.pending;
    this.pending = {};
    this.inFlight = true;
    let result: SendResult;
    try {
      result = await this.send(batch);
    } catch {
      result = 'retry';
    }
    this.inFlight = false;
    if (result === 'unauthorized') {
      this.stopped = true;
      this.pending = {};
      this.onPending(null);
      return;
    }
    if (result === 'retry') {
      // Whatever was chosen while this request was away is newer, so it goes on top of the failed batch.
      this.pending = mergePatches(batch, this.pending);
      this.failures += 1;
      this.onPending(this.pending);
      this.schedule(this.retryDelays[Math.min(this.failures - 1, this.retryDelays.length - 1)] ?? 30000);
      return;
    }
    this.failures = 0;
    this.onPending(isEmptyPatch(this.pending) ? null : this.pending);
    if (!isEmptyPatch(this.pending)) this.schedule(this.debounceMs);
  }
}
