import { CLUE_INACTIVITY_MS } from './gameplay-hints.ts';

export type TimerSchedule = (callback: () => void, delayMs: number) => number;
export type TimerCancel = (handle: number) => void;

/** Small injectable inactivity timer; each accepted action replaces its pending deadline. */
export class InactivityClueTimer {
  private handle: number | null = null;
  private generation = 0;
  private readonly schedule: TimerSchedule;
  private readonly cancel: TimerCancel;

  constructor(schedule: TimerSchedule, cancel: TimerCancel) {
    this.schedule = schedule;
    this.cancel = cancel;
  }

  get pending(): boolean {
    return this.handle !== null;
  }

  reset(callback: () => void): void {
    this.stop();
    const generation = ++this.generation;
    this.handle = this.schedule(() => {
      if (generation !== this.generation) return;
      this.handle = null;
      callback();
    }, CLUE_INACTIVITY_MS);
  }

  stop(): void {
    this.generation += 1;
    if (this.handle !== null) this.cancel(this.handle);
    this.handle = null;
  }
}
