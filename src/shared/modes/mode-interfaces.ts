import type { Medal } from '../daily/rating.ts';
import type { GameMode, ModeResult } from './modes.ts';

/**
 * Phase 6 seams (types only; nothing here is implemented or persisted yet).
 * Every record carries its mode, so daily, archive and practice results can
 * never be mixed by a store, a leaderboard, a streak or an achievement.
 */

export type ResultSink = {
  /** Called once per finished attempt. A Phase 6 implementation would persist it server-side. */
  submit(result: ModeResult): void;
};

/** Reddit identity and per-player records, per mode. */
export type ModeResultStore = {
  load(userId: string, mode: GameMode, puzzleId: string): Promise<readonly ModeResult[]>;
  save(userId: string, result: ModeResult): Promise<void>;
};

/** Only competitive daily results may rank; archive and practice are never ranked. */
export type LeaderboardEntry = {
  readonly userId: string;
  readonly challengeNumber: number;
  readonly movesUsed: number;
  readonly medal: Medal;
};

export type StreakState = { readonly current: number; readonly best: number; readonly lastChallengeNumber: number };

/** Community restoration would aggregate daily restorations only. */
export type CommunityContribution = { readonly challengeNumber: number; readonly restorations: number };
