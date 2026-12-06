import type { PuzzleAction, PuzzleState } from '../../shared/puzzle-engine';
import { createPrototypePuzzle, createRestorationPuzzle } from '../../shared/puzzles';
import { QUICK_START_DEMO_ACTIONS, QUICK_START_STEPS, TUTORIAL_STEPS, actionMatches, isActionAllowed, type TutorialStep } from '../../shared/tutorial-script';
import type { WorldStore } from '../world/WorldStore';
import type { GameController } from './GameController';

export type TutorialSnapshot = {
  readonly index: number;
  readonly total: number;
  readonly step: TutorialStep;
  readonly complete?: boolean;
} | null;

/** How a tutorial run ended: it was played to the end, dismissed with Skip, or left (another mode was chosen). */
export type TutorialEnd = 'completed' | 'skipped' | 'left';
export type TutorialVariant = 'quick' | 'full';

const BLOCKED_MESSAGE = 'Follow the highlighted step, or skip the tutorial.';

/**
 * Runs the onboarding on a practice board. The real puzzle state is set aside
 * when the tutorial starts and put back when it ends, so practice never costs
 * a real move, however the tutorial is left (finish, skip or replay).
 */
export class TutorialController {
  private saved: PuzzleState | null = null;
  private index = -1;
  private variant: TutorialVariant = 'full';
  private demoTimer = 0;
  private quickDemoComplete = false;
  /** The script of the run in progress (phones and desktop have different ones). */
  private steps: readonly TutorialStep[] = TUTORIAL_STEPS;
  private readonly listeners = new Set<(snapshot: TutorialSnapshot) => void>();
  private readonly endListeners = new Set<(end: TutorialEnd, variant: TutorialVariant) => void>();

  /** `stepsFor` picks the script when a run starts, so a rotation or a change of input never swaps it mid-run. */
  constructor(
    private readonly store: WorldStore,
    private readonly game: GameController,
    private readonly stepsFor: () => readonly TutorialStep[] = () => TUTORIAL_STEPS,
    private readonly selectIsland: (islandId: string) => void = () => undefined,
  ) {
    this.game.onAccepted((action) => this.onAction(action));
  }

  get active(): boolean {
    return this.index >= 0;
  }

  /** The real puzzle set aside while the tutorial runs (null when it is not running). */
  get savedState(): PuzzleState | null {
    return this.active ? this.saved : null;
  }

  snapshot(): TutorialSnapshot {
    const step = this.steps[this.index];
    return step ? { index: this.index, total: this.steps.length, step, ...(this.variant === 'quick' && this.quickDemoComplete ? { complete: true } : {}) } : null;
  }

  subscribe(listener: (snapshot: TutorialSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Called once when a run ends, however it ended. Onboarding persistence listens here. */
  onEnd(listener: (end: TutorialEnd, variant: TutorialVariant) => void): () => void {
    this.endListeners.add(listener);
    return () => this.endListeners.delete(listener);
  }

  start(variant: TutorialVariant = 'full'): void {
    if (this.active) return;
    this.variant = variant;
    this.quickDemoComplete = false;
    this.steps = variant === 'quick' ? QUICK_START_STEPS : this.stepsFor();
    this.saved = this.store.puzzle;
    this.store.replacePuzzle(createPrototypePuzzle());
    this.index = 0;
    this.game.setGuard((action) => (isActionAllowed(this.steps[this.index], action) ? null : BLOCKED_MESSAGE));
    this.emit();
  }

  /**
   * Ends the tutorial and restores the real puzzle exactly as it was: the guard, the practice board and every
   * highlight (the HUD clears them when it sees the empty snapshot). `end` says why: Skip passes 'skipped'.
   */
  stop(end: TutorialEnd = 'left'): void {
    if (!this.active) return;
    window.clearTimeout(this.demoTimer);
    this.index = -1;
    this.game.setGuard(null);
    if (this.saved) this.store.replacePuzzle(this.saved);
    this.saved = null;
    this.emit();
    for (const listener of this.endListeners) listener(end, this.variant);
  }

  next(): void {
    const step = this.steps[this.index];
    if (!step || step.advance !== 'next') return;
    this.advance();
  }

  onSelection(islandId: string | null): void {
    const step = this.steps[this.index];
    if (step?.advance === 'select' && islandId !== null && islandId === step.island) this.advance();
    // Steps that need their island selected return to the matching selection step when it is lost.
    else if (step?.reselect !== undefined && step.island !== undefined && islandId !== step.island) {
      this.goTo(step.reselect);
    }
  }

  private goTo(id: string): void {
    const target = this.steps.findIndex((candidate) => candidate.id === id);
    if (target < 0) return;
    this.index = target;
    this.emit();
  }

  /** The island's information page opened (floating info icon). */
  onInfoOpened(): void {
    if (this.steps[this.index]?.advance === 'info') this.advance();
  }

  /** The player came back from the information page with the back arrow. */
  onInfoClosed(): void {
    if (this.steps[this.index]?.advance === 'back') this.advance();
  }

  private onAction(action: PuzzleAction): void {
    const step = this.steps[this.index];
    if (step?.advance === 'action' && step.expected && actionMatches(step.expected, action)) this.advance();
  }

  private advance(): void {
    if (this.index >= this.steps.length - 1) {
      this.stop('completed');
      return;
    }
    this.index += 1;
    if (this.variant === 'quick' && this.index === 3) {
      const target = this.steps[this.index]?.island;
      if (target) this.selectIsland(target);
    }
    this.emit();
    if (this.variant === 'quick' && this.index === 7) this.runQuickDemo(0);
  }

  private runQuickDemo(actionIndex: number): void {
    if (!this.active || this.variant !== 'quick' || this.index !== 3) return;
    if (actionIndex === 0) {
      this.store.replacePuzzle(createRestorationPuzzle());
      this.selectIsland('');
      this.game.setGuard(null);
    }
    const action = QUICK_START_DEMO_ACTIONS[actionIndex];
    if (!action) {
      this.quickDemoComplete = true;
      this.game.setGuard((next) => (isActionAllowed(this.steps[this.index], next) ? null : BLOCKED_MESSAGE));
      this.emit();
      return;
    }
    const result = this.game.perform(action);
    if (!result.ok && result.reason === 'busy') {
      this.demoTimer = window.setTimeout(() => this.runQuickDemo(actionIndex), 180);
      return;
    }
    this.demoTimer = window.setTimeout(() => this.runQuickDemo(actionIndex + 1), 300);
  }

  private emit(): void {
    const snapshot = this.snapshot();
    for (const listener of this.listeners) listener(snapshot);
  }
}
