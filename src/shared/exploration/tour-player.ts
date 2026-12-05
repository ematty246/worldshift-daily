import { CameraSpline, boundedDt, clamp, easeInOutSine, lerpVec, type MutableShot } from '../cinematic/camera-path.ts';
import type { ResolvedTour, TourStop } from './tours.ts';

/**
 * Phase 7E.1: plays a resolved tour. Pure timing and path sampling in
 * island-local space; the client converts the sampled shot through the
 * island's live transform each frame. With reduced motion the tour becomes a
 * series of stationary viewpoints the player steps through (no automatic
 * camera travel).
 */

export type TourPlayerEvent = { readonly type: 'arrive'; readonly index: number } | { readonly type: 'finish' };

export class TourPlayer {
  readonly tour: ResolvedTour;
  private readonly eyes: CameraSpline;
  private readonly looks: CameraSpline;
  /** Time each stop's rest begins. */
  private readonly arrivals: number[] = [];
  readonly total: number;
  private time = 0;
  private pausedFlag = false;
  private index = 0;
  private done = false;
  private jumps = 0;
  private lastArrived = -1;
  private reduced: boolean;

  constructor(tour: ResolvedTour, reduced = false) {
    this.reduced = reduced;
    if (tour.stops.length === 0) throw new Error('A tour needs at least one stop');
    this.tour = tour;
    this.eyes = new CameraSpline(tour.stops.map((stop) => stop.eye));
    this.looks = new CameraSpline(tour.stops.map((stop) => stop.look));
    let t = 0;
    for (const stop of tour.stops) {
      t += stop.travel;
      this.arrivals.push(t);
      t += stop.hold;
    }
    this.total = t;
  }

  get stops(): readonly TourStop[] {
    return this.tour.stops;
  }

  get paused(): boolean {
    return this.pausedFlag;
  }

  get finished(): boolean {
    return this.done;
  }

  get reducedMotion(): boolean {
    return this.reduced;
  }

  /** Bumped whenever Previous/Next moves the camera discontinuously (the client blends over it). */
  get jumpCount(): number {
    return this.jumps;
  }

  get elapsed(): number {
    return this.time;
  }

  /** Stop being travelled to or rested at (its title is the one shown). */
  get currentIndex(): number {
    return this.index;
  }

  get current(): TourStop {
    const stop = this.tour.stops[this.index];
    if (!stop) throw new Error('tour index out of range');
    return stop;
  }

  /** 0‒1 through the tour. */
  get progress(): number {
    if (this.reduced) return this.tour.stops.length <= 1 ? 1 : this.index / (this.tour.stops.length - 1);
    return this.total > 0 ? clamp(this.time / this.total, 0, 1) : 1;
  }

  arrivalTime(index: number): number {
    return this.arrivals[clamp(index, 0, this.arrivals.length - 1)] ?? 0;
  }

  setReducedMotion(reduced: boolean): void {
    if (reduced === this.reduced) return;
    this.reduced = reduced;
    // Continue from the stop being shown (no jump in the middle of travel).
    this.time = this.arrivalTime(this.index);
    this.jumps += 1;
  }

  pause(): void {
    this.pausedFlag = true;
  }

  resume(): void {
    this.pausedFlag = false;
  }

  togglePause(): boolean {
    this.pausedFlag = !this.pausedFlag;
    return this.pausedFlag;
  }

  restart(): void {
    this.time = 0;
    this.index = 0;
    this.done = false;
    this.lastArrived = -1;
    this.jumps += 1;
  }

  /** Jumps to the next stop. Returns false at the end (the tour is then finished). */
  next(): boolean {
    if (this.index >= this.tour.stops.length - 1) {
      this.done = true;
      return false;
    }
    this.goTo(this.index + 1);
    return true;
  }

  /** Back to the start of the current stop, or to the previous one when already there. */
  previous(): boolean {
    const atStart = this.time - this.arrivalTime(this.index) < 0.6 || this.reduced;
    const target = atStart ? this.index - 1 : this.index;
    if (target < 0) return false;
    this.goTo(target);
    return true;
  }

  private goTo(index: number): void {
    this.index = clamp(index, 0, this.tour.stops.length - 1);
    this.time = this.arrivalTime(this.index);
    this.done = false;
    this.jumps += 1;
  }

  /** Advances the tour by a frame. Returns the events of the frame (arrivals, finish). */
  update(dtIn: number): TourPlayerEvent[] {
    const events: TourPlayerEvent[] = [];
    if (this.done) return events;
    const dt = boundedDt(dtIn);
    if (!this.pausedFlag && !this.reduced) this.time = Math.min(this.total, this.time + dt);
    // Which stop is being approached or rested at.
    let index = 0;
    for (let i = 0; i < this.arrivals.length; i += 1) {
      const travel = this.tour.stops[i]?.travel ?? 0;
      if (this.time >= this.arrivalTime(i) - travel) index = i;
    }
    if (!this.reduced) this.index = index;
    if (this.time >= this.arrivalTime(this.index) && this.lastArrived !== this.index) {
      this.lastArrived = this.index;
      events.push({ type: 'arrive', index: this.index });
    }
    if (!this.reduced && this.time >= this.total) {
      this.done = true;
      events.push({ type: 'finish' });
    }
    return events;
  }

  /** Island-local camera framing at the current time. */
  sample(out: MutableShot): MutableShot {
    const i = this.index;
    const stop = this.current;
    const arrive = this.arrivalTime(i);
    if (this.reduced || i === 0 || this.time >= arrive || stop.travel <= 0) {
      lerpVec(stop.eye, stop.eye, 0, out.eye);
      lerpVec(stop.look, stop.look, 0, out.look);
      out.fov = stop.fov;
      return out;
    }
    const u = easeInOutSine(1 - (arrive - this.time) / stop.travel);
    const from = this.tour.stops[i - 1];
    if (stop.linear && from) {
      lerpVec(from.eye, stop.eye, u, out.eye);
      lerpVec(from.look, stop.look, u, out.look);
    } else {
      this.eyes.sample(i - 1, u, out.eye);
      this.looks.sample(i - 1, u, out.look);
    }
    out.fov = from ? from.fov + (stop.fov - from.fov) * u : stop.fov;
    return out;
  }
}
