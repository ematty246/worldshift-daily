import { SHARED_TIME } from '../utils/MaterialPool';

export type FrameInfo = {
  /** Seconds since the previous frame, clamped to avoid jumps after stalls. */
  readonly dt: number;
  /** Accumulated animation time in seconds (pauses while hidden). */
  readonly time: number;
  readonly reducedMotion: boolean;
};

export type Updatable = { update(frame: FrameInfo): void };

/**
 * Owns the single requestAnimationFrame loop. Every animated system registers
 * here; the loop pauses automatically while the document is hidden.
 */
export class AnimationSystem {
  private readonly items: Updatable[] = [];
  private frameHandle = 0;
  private running = false;
  private last = 0;
  private time = 0;
  reducedMotion = false;

  constructor(private readonly render: (frame: FrameInfo) => void) {}

  add(item: Updatable): () => void {
    this.items.push(item);
    return () => {
      const index = this.items.indexOf(item);
      if (index >= 0) this.items.splice(index, 1);
    };
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    this.frameHandle = requestAnimationFrame(this.tick);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.frameHandle);
  }

  isRunning(): boolean {
    return this.running;
  }

  private readonly tick = (now: number): void => {
    if (!this.running) return;
    this.frameHandle = requestAnimationFrame(this.tick);
    const dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    this.time += dt;
    SHARED_TIME.value = this.time;
    const frame: FrameInfo = { dt, time: this.time, reducedMotion: this.reducedMotion };
    for (const item of this.items) item.update(frame);
    this.render(frame);
  };
}
