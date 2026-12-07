import {
  detectGeometricConnections,
  getRemainingMoves,
  type ActionResult,
  type GeometricConnection,
  type PuzzleAction,
  type PuzzleState,
  type TurnDirection,
} from '../../shared/puzzle-engine';
import { canMakeMoves } from '../../shared/restoration-presentation';
import type { PortDirection } from '../../shared/resource-types';
import { RESOURCE_INFO } from '../../shared/resource-types';
import type { GridCell } from '../../shared/world-types';
import type { WorldStore } from '../world/WorldStore';

export type Feedback = { readonly tone: 'info' | 'good' | 'warn'; readonly message: string };

export type PerformResult =
  | ActionResult
  /** Ignored because an island is still gliding (no feedback, no move spent). */
  | { readonly ok: false; readonly reason: 'busy'; readonly message: string }
  /** Refused by the tutorial guard. */
  | { readonly ok: false; readonly reason: 'blocked'; readonly message: string };

export type ActionGuard = (action: PuzzleAction) => string | null;

const DIRECTION_WORDS: Readonly<Record<PortDirection, string>> = { north: 'up', east: 'right', south: 'down', west: 'left' };

function stepDirection(from: GridCell, to: GridCell): PortDirection {
  if (to.row < from.row) return 'north';
  if (to.row > from.row) return 'south';
  return to.col > from.col ? 'east' : 'west';
}

/**
 * The only door through which the UI changes the puzzle. It serialises input
 * while islands are animating (so rapid taps cannot stack actions), lets the
 * tutorial restrict what is allowed, runs the engine through the store, and
 * turns the outcome into one concise piece of feedback.
 */
export class GameController {
  private readonly feedbackListeners = new Set<(feedback: Feedback) => void>();
  private readonly acceptedListeners = new Set<(action: PuzzleAction) => void>();
  private readonly rejectedListeners = new Set<(action: PuzzleAction) => void>();
  private guard: ActionGuard | null = null;
  private readonly additionalGuards = new Set<ActionGuard>();

  constructor(
    private readonly store: WorldStore,
    private readonly isBusy: () => boolean,
  ) {}

  get state(): PuzzleState {
    return this.store.puzzle;
  }

  setGuard(guard: ActionGuard | null): void {
    this.guard = guard;
  }

  addGuard(guard: ActionGuard): () => void {
    this.additionalGuards.add(guard);
    return () => this.additionalGuards.delete(guard);
  }

  onFeedback(listener: (feedback: Feedback) => void): () => void {
    this.feedbackListeners.add(listener);
    return () => this.feedbackListeners.delete(listener);
  }

  /** Fires after an accepted action (the tutorial watches this to advance). */
  /** Phase 7F: an action the puzzle (or the tutorial guard) refused; 'busy' (islands still gliding) is not reported. */
  onRejected(listener: (action: PuzzleAction) => void): () => void {
    this.rejectedListeners.add(listener);
    return () => this.rejectedListeners.delete(listener);
  }

  onAccepted(listener: (action: PuzzleAction) => void): () => void {
    this.acceptedListeners.add(listener);
    return () => this.acceptedListeners.delete(listener);
  }

  /** Movement and rotation available: moves remain and the world is not yet restored. */
  canAct(): boolean {
    return canMakeMoves(this.store.puzzle, this.store.evaluation.outcome);
  }

  isRestored(): boolean {
    return this.store.evaluation.outcome === 'restored';
  }

  /** Reset asks for confirmation once there is something to lose. */
  needsResetConfirmation(): boolean {
    return this.store.puzzle.history.length > 0;
  }

  move(islandId: string, to: GridCell): PerformResult {
    return this.perform({ type: 'MOVE_ISLAND', islandId, to });
  }

  rotate(islandId: string, direction: TurnDirection): PerformResult {
    return this.perform({ type: 'ROTATE_ISLAND', islandId, direction });
  }

  undo(): PerformResult {
    return this.perform({ type: 'UNDO' });
  }

  reset(): PerformResult {
    return this.perform({ type: 'RESET' });
  }

  perform(action: PuzzleAction): PerformResult {
    if (this.isBusy()) return { ok: false, reason: 'busy', message: 'Islands are still moving.' };
    // Once restored, the board is final until the player undoes or resets.
    if ((action.type === 'MOVE_ISLAND' || action.type === 'ROTATE_ISLAND') && this.store.evaluation.outcome === 'restored') {
      const message = 'The world is restored. Undo or reset to play again.';
      this.say({ tone: 'info', message });
      this.reject(action);
      return { ok: false, reason: 'blocked', message };
    }
    const blocked = this.guard?.(action) ?? [...this.additionalGuards].map((check) => check(action)).find((message) => message !== null) ?? null;
    if (blocked !== null) {
      this.say({ tone: 'warn', message: blocked });
      this.reject(action);
      return { ok: false, reason: 'blocked', message: blocked };
    }
    const before = this.store.puzzle;
    const result = this.store.dispatch(action);
    if (!result.ok) {
      this.say({ tone: 'warn', message: result.message });
      this.reject(action);
      return result;
    }
    this.say(this.describe(action, before, result.state));
    for (const listener of this.acceptedListeners) listener(action);
    return result;
  }

  private name(islandId: string): string {
    return this.store.getIsland(islandId)?.name ?? 'Island';
  }

  private describe(action: PuzzleAction, before: PuzzleState, after: PuzzleState): Feedback {
    if (action.type === 'RESET') return { tone: 'info', message: `Puzzle reset · ${getRemainingMoves(after)} moves` };
    if (action.type === 'UNDO') return { tone: 'info', message: `Undone · move refunded · ${this.store.evaluation.simulation.restorationPercent}%` };

    const previous = new Map(detectGeometricConnections(before).map((connection) => [connection.id, connection.kind]));
    const now = detectGeometricConnections(after);
    const linked = now.filter((c) => c.kind === 'matched' && previous.get(c.id) !== 'matched');
    const clashes = now.filter((c) => c.kind !== 'matched' && previous.get(c.id) !== c.kind);

    // Resource outcomes first: they are what the player is working towards.
    const transition = this.store.transition;
    if (transition?.victoryAchieved) return { tone: 'good', message: 'Civilisation restored · 100%' };
    if (getRemainingMoves(after) === 0) {
      return { tone: 'warn', message: 'No moves left · undo or reset to keep playing' };
    }
    if (transition && transition.activated.length > 1) {
      const order = transition.activationStages.flat().map((id) => this.name(id));
      return { tone: 'good', message: `Cascade · ${order.join(' → ')} restored · ${transition.percentAfter}%` };
    }
    const one = transition?.activated[0];
    if (one) return { tone: 'good', message: `${this.name(one)} is working again · ${transition.percentAfter}%` };
    if (transition && transition.deactivated.length > 0) {
      const names = transition.deactivated.map((id) => this.name(id));
      return { tone: 'warn', message: `${names.join(', ')} lost supply · ${transition.percentAfter}%` };
    }
    const first = linked[0];
    if (first) {
      const extra = linked.length > 1 ? ` (+${linked.length - 1} more)` : '';
      return { tone: 'good', message: `${RESOURCE_INFO[first.a.resource].label} linked · ${this.name(first.a.islandId)} ↔ ${this.name(first.b.islandId)}${extra}` };
    }
    const clash = clashes[0];
    if (clash) return { tone: 'warn', message: this.describeClash(clash) };
    if (action.type === 'MOVE_ISLAND') {
      const island = before.islands.find((candidate) => candidate.id === action.islandId);
      const word = island ? DIRECTION_WORDS[stepDirection(island.cell, action.to)] : '';
      return { tone: 'info', message: `${this.name(action.islandId)} moved ${word}` };
    }
    return { tone: 'info', message: `${this.name(action.islandId)} turned ${action.direction}` };
  }

  private describeClash(connection: GeometricConnection): string {
    const a = RESOURCE_INFO[connection.a.resource].label;
    const b = RESOURCE_INFO[connection.b.resource].label;
    if (connection.kind === 'resource_mismatch') return `${a} meets ${b} · ports do not match`;
    const role = connection.a.flow === 'input' ? 'inputs' : 'outputs';
    return `${a}: two ${role} face each other`;
  }

  private reject(action: PuzzleAction): void {
    for (const listener of this.rejectedListeners) listener(action);
  }

  private say(feedback: Feedback): void {
    for (const listener of this.feedbackListeners) listener(feedback);
  }
}
