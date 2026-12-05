import { replayActions, type PuzzleAction } from '../puzzle-engine.ts';
import { evaluateBoard, type PuzzleOutcome } from '../resource-engine.ts';
import { DEFAULT_RESOURCE_CONFIGURATION } from '../resource-model.ts';
import { createDailyPuzzleState, type DailyPuzzle } from './daily-format.ts';

/**
 * Phase 6 seams. Nothing here stores anything or talks to Reddit: these are the
 * shapes the Reddit identity, Redis persistence and server-side validation work
 * will plug into, plus one pure implementation (`validateDailyReplay`) that is
 * already correct and tested. Phase 5.2 does NOT save progress.
 */

/** Who is playing. Phase 6 fills this from Reddit; until then there is no identity. */
export type PlayerIdentity = { readonly userId: string; readonly username: string };

/** What a player did on one daily challenge. */
export type DailyAttempt = {
  readonly puzzleId: string;
  readonly date: string;
  readonly actions: readonly PuzzleAction[];
};

/** Phase 6: persistent per-player progress (e.g. backed by Redis). Not implemented yet. */
export type DailyProgressStore = {
  load(player: PlayerIdentity, date: string): Promise<DailyAttempt | null>;
  save(player: PlayerIdentity, attempt: DailyAttempt): Promise<void>;
};

export type ReplayVerdict =
  | { readonly valid: true; readonly outcome: PuzzleOutcome; readonly movesUsed: number; readonly restorationPercent: number }
  | { readonly valid: false; readonly reason: string; readonly failedAt: number | null };

/** Phase 6: server-side validation of a submitted attempt. */
export type ReplayValidator = (puzzle: DailyPuzzle, actions: readonly PuzzleAction[]) => ReplayVerdict;

/**
 * Replays a submitted attempt through the authoritative puzzle and resource
 * engines. Rejects illegal actions and anything over the move budget.
 */
export const validateDailyReplay: ReplayValidator = (puzzle, actions) => {
  let start;
  try {
    start = createDailyPuzzleState(puzzle);
  } catch (error) {
    return { valid: false, reason: error instanceof Error ? error.message : 'invalid puzzle', failedAt: null };
  }
  const replay = replayActions(start, actions);
  if (!replay.ok) return { valid: false, reason: replay.rejection.message, failedAt: replay.failedAt };
  const evaluation = evaluateBoard(replay.state, DEFAULT_RESOURCE_CONFIGURATION);
  return {
    valid: true,
    outcome: evaluation.outcome,
    movesUsed: replay.state.history.length,
    restorationPercent: evaluation.simulation.restorationPercent,
  };
};
