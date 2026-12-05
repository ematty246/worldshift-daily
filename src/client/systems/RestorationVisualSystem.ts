import type { RestorationState } from '../../shared/world-types';
import { restorationLevel, type IslandView } from '../islands/IslandView';
import type { WorldStore } from '../world/WorldStore';
import type { FrameInfo, Updatable } from './AnimationSystem';

/** Peak levels per second while transitioning between restoration states. */
const MAX_RATE = 0.85;
/** Slowest rate, so the final approach still completes promptly. */
const MIN_RATE = 0.18;
/** Acceleration (levels/s²) so changes ease in instead of starting abruptly. */
const ACCELERATION = 1.6;

/**
 * Drives every island's continuous restoration level toward its logical state.
 * Materials, instanced growth and machinery all read that level, so a state
 * change never rebuilds geometry.
 */
export class RestorationVisualSystem implements Updatable {
  private readonly targets = new Map<string, number>();
  private readonly velocity = new Map<string, number>();
  /** Visual changes waiting for their cascade wave: island id -> level and seconds remaining. */
  private readonly pending = new Map<string, { level: number; wait: number }>();
  private readonly unsubscribe: () => void;
  private reducedMotion = false;

  constructor(
    private readonly store: WorldStore,
    private readonly views: ReadonlyMap<string, IslandView>,
  ) {
    for (const island of store.islands) this.targets.set(island.id, restorationLevel(island.restoration));
    this.unsubscribe = store.subscribe((event) => {
      if (event.type !== 'restoration') return;
      const level = restorationLevel(event.state);
      const view = this.views.get(event.islandId);
      if (event.immediate || this.reducedMotion) {
        this.pending.delete(event.islandId);
        this.targets.set(event.islandId, level);
        view?.applyLevel(level);
        return;
      }
      const wait = event.delay ?? 0;
      // A newer change always replaces a wave that has not started yet (e.g. a quick undo).
      if (wait > 0) this.pending.set(event.islandId, { level, wait });
      else {
        this.pending.delete(event.islandId);
        this.targets.set(event.islandId, level);
      }
    });
  }

  /** Public API for later phases: request a visual state change for one island. */
  setState(islandId: string, state: RestorationState, immediate = false): void {
    this.store.setRestoration(islandId, state, immediate);
  }

  /** Average restoration across the world, 0‒1. */
  progress(): number {
    let total = 0;
    for (const view of this.views.values()) total += view.getLevel() / 3;
    return this.views.size === 0 ? 0 : total / this.views.size;
  }

  /** True while a cascade wave is still waiting to start. */
  hasPendingWaves(): boolean {
    return this.pending.size > 0;
  }

  update(frame: FrameInfo): void {
    this.reducedMotion = frame.reducedMotion;
    for (const [id, entry] of this.pending) {
      entry.wait -= frame.dt;
      if (entry.wait > 0 && !frame.reducedMotion) continue;
      this.pending.delete(id);
      this.targets.set(id, entry.level);
    }
    for (const [id, view] of this.views) {
      const target = this.targets.get(id) ?? 0;
      const current = view.getLevel();
      if (current === target) {
        this.velocity.set(id, 0);
        continue;
      }
      // Ease in (accelerate) and ease out (rate shrinks with remaining distance).
      const remaining = Math.abs(target - current);
      const accelerated = (this.velocity.get(id) ?? 0) + ACCELERATION * frame.dt;
      const rate = Math.max(MIN_RATE, Math.min(MAX_RATE, accelerated, remaining * 1.8));
      this.velocity.set(id, rate);
      const step = rate * frame.dt;
      const next = remaining <= step ? target : current + Math.sign(target - current) * step;
      view.applyLevel(next);
      if (next === 3 && current < 3) view.playBloom();
    }
  }

  dispose(): void {
    this.unsubscribe();
  }
}
