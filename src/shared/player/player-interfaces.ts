import type { DailyDifficulty } from '../daily/daily-format.ts';
import type { Medal } from '../daily/rating.ts';
import type { GameMode } from '../modes/modes.ts';
import type { PuzzleAction } from '../puzzle-engine.ts';

/**
 * SERVER-ONLY Phase 6B+ seams. TYPES ONLY: nothing here is implemented,
 * stored or ranked yet, and nothing in this file is reachable from an endpoint.
 *
 * Shared rules for every later feature:
 *   - A `Competitor` comes only from `requireCompetitor` (trusted Devvit
 *     context), never from a request body.
 *   - Results are recomputed on the server by replaying actions through the
 *     authoritative engines; client-reported moves, medals or percentages are
 *     never trusted.
 *   - Only daily results rank, build streaks or feed community restoration.
 *     Archive and practice are personal; the tutorial records nothing.
 *   - Public rows show a username, never a Reddit user id.
 *   - Keys follow `player-keys.ts`.
 */

/** A verified Reddit account allowed to submit competitive results. */
export type Competitor = { readonly userId: string };

// ------------------------------------------------------- progress persistence

export type ProgressRecord = {
  readonly mode: GameMode;
  readonly puzzleId: string;
  readonly actions: readonly PuzzleAction[];
  readonly finished: boolean;
  readonly updatedAt: string;
};

/** Redis-backed in 6B: `ws:v1:player:{id}:progress:{mode}:{puzzleId}`. */
export type ProgressStore = {
  load(player: Competitor, mode: GameMode, puzzleId: string): Promise<ProgressRecord | null>;
  save(player: Competitor, record: ProgressRecord): Promise<void>;
};

// ------------------------------------------------- server-validated replay

/** What a client submits: only its actions. The server derives everything else. */
export type ReplaySubmission = {
  readonly mode: GameMode;
  readonly puzzleId: string;
  readonly actions: readonly PuzzleAction[];
};

export type VerifiedResult = {
  readonly mode: GameMode;
  readonly puzzleId: string;
  readonly movesUsed: number;
  readonly restorationPercent: number;
  readonly restored: boolean;
  readonly medal: Medal | null;
};

export type ReplayRejection = { readonly code: 'unknown_puzzle' | 'illegal_action' | 'over_budget' | 'not_restored' | 'duplicate'; readonly message: string };

export type SubmissionVerifier = (player: Competitor, submission: ReplaySubmission) => Promise<{ readonly ok: true; readonly result: VerifiedResult } | { readonly ok: false; readonly rejection: ReplayRejection }>;

// ------------------------------------------------------------ leaderboards

export type LeaderboardPeriod = 'daily' | 'weekly';

/** A public row. Ties on moves are broken by the earlier verified finish. */
export type LeaderboardRow = {
  readonly rank: number;
  readonly username: string;
  readonly movesUsed: number;
  readonly medal: Medal;
};

export type LeaderboardStore = {
  /** Daily results only. */
  record(player: Competitor, username: string, challengeDate: string, result: VerifiedResult): Promise<void>;
  /** `periodKey` is YYYY-MM-DD for daily or YYYY-Www for weekly (see `isoWeekKey`). */
  top(period: LeaderboardPeriod, periodKey: string, limit: number): Promise<readonly LeaderboardRow[]>;
  rankOf(player: Competitor, period: LeaderboardPeriod, periodKey: string): Promise<LeaderboardRow | null>;
};

// ------------------------------------------------- streaks and achievements

export type PlayerStreak = { readonly current: number; readonly best: number; readonly lastDate: string | null };

export type StreakStore = {
  get(player: Competitor): Promise<PlayerStreak>;
  /** Called once per verified daily restoration. */
  recordDaily(player: Competitor, challengeDate: string): Promise<PlayerStreak>;
};

/** Achievement ids are defined in 6B+; none exist yet. */
export type AchievementUnlock = { readonly id: string; readonly unlockedAt: string };

export type AchievementStore = {
  list(player: Competitor): Promise<readonly AchievementUnlock[]>;
  unlock(player: Competitor, id: string, atMs: number): Promise<boolean>;
};

// ---------------------------------------------------- community restoration

export type CommunityProgress = { readonly challengeDate: string; readonly restorations: number; readonly players: number };

export type CommunityStore = {
  contribute(player: Competitor, challengeDate: string): Promise<CommunityProgress>;
  get(challengeDate: string): Promise<CommunityProgress>;
};

// ------------------------------------------------- spoiler-free sharing

/**
 * Everything a share card may contain. No board, no actions, no island
 * positions: nothing that helps someone else solve the puzzle.
 */
export type SpoilerFreeShare = {
  readonly challengeNumber: number;
  readonly difficulty: DailyDifficulty;
  readonly medal: Medal | null;
  readonly movesUsed: number;
  readonly moveBudget: number;
  readonly restorationPercent: number;
};
