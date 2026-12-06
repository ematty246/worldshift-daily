import { createDailyPuzzleState, type PlayablePuzzle } from '../daily/daily-format.ts';
import { awardMedal, type Medal, type PerformanceRating } from '../daily/rating.ts';
import type { GameMode } from '../modes/modes.ts';
import { RateLimiter } from '../modes/rate-limit.ts';
import type { PlayerDisplay } from '../player/identity.ts';
import { playerKeys } from '../player/player-keys.ts';
import { boardOps, readWeekRecord } from '../leaderboard/leaderboard-records.ts';
import { contributionChange, readMarker, serializeMarker } from '../community/community-records.ts';
import type { CommunityService } from '../community/community-service.ts';
import type { AchievementId } from '../stats/achievement-ids.ts';
import { applyCompetitiveDay, readStatsRecord, serializeStatsRecord } from '../stats/stats-records.ts';
import type { StatsService } from '../stats/stats-service.ts';
import type { LeaderboardService } from '../leaderboard/leaderboard-service.ts';
import { weekKeyOf } from '../leaderboard/leaderboard.ts';
import { SCORE_MOVE_WEIGHT, competitiveScore, publicEntry, readEntry, type StoredEntry } from './competitive-record.ts';
import { replayActions } from '../puzzle-engine.ts';
import { evaluateBoard, type PuzzleOutcome } from '../resource-engine.ts';
import { DEFAULT_RESOURCE_CONFIGURATION } from '../resource-model.ts';
import {
  parsePuzzleRef,
  parseSavedAction,
  type CompetitiveView,
  type CompletedResult,
  type ProgressSnapshot,
  type PuzzleRef,
  type ResumeTarget,
  type SaveRequest,
  type SavedAction,
} from './progress.ts';
import type { KvHIncr, KvHSet, KvWrite, KvZAdd, ProgressKV } from './progress-store.ts';

/**
 * SERVER-ONLY save/resume service (Phase 6B).
 *
 * Storage per player (all keys from `player-keys.ts`, so per installation):
 *   attempt  ws:v1:player:{id}:progress:{mode}:{puzzleId}  JSON  actions + revision + last opId
 *   result   ws:v1:player:{id}:result:{mode}:{puzzleId}    JSON  first completion, best, count
 *   index    ws:v1:player:{id}:practice-index              ZSET  practice puzzles by last save
 *   session  ws:v1:player:{id}:session                     HASH  resume pointers
 *
 * Authority: the saved actions are replayed through the puzzle and resource
 * engines on every save and every load. The client's board, move count,
 * percentage and medal are never read. The user id always comes from the
 * trusted request context (the caller), never from the request body.
 *
 * Concurrency: each attempt has a revision. A save names the revision it
 * builds on; if another tab or device saved since, the save is refused as a
 * conflict (409) and the client chooses. Attempt and result are written in
 * one optimistic transaction (WATCH/MULTI/EXEC), retried on a race.
 *
 * Idempotency: a save carries a random opId; repeating the last applied opId
 * returns the stored state without writing again, so a retried request never
 * advances the revision or counts a completion twice.
 */

export const PRACTICE_KEEP = 20;
export const DAY_SECONDS = 86_400;
/** Unfinished practice attempts and practice results expire after 30 days without a save. */
export const PRACTICE_TTL_SECONDS = 30 * DAY_SECONDS;
/** Daily and archive attempts expire after 400 days without a save; their results are kept (Phase 6C). */
export const DATED_ATTEMPT_TTL_SECONDS = 400 * DAY_SECONDS;
const TRANSACTION_ATTEMPTS = 3;
const DAY_MS = DAY_SECONDS * 1000;
/** Score = moves * this + the server time (ms) the best was achieved: moves dominate, time breaks ties. */
export { SCORE_MOVE_WEIGHT, competitiveScore };

/**
 * Phase 6C competition rules (see docs/phase-6c-competitive.md):
 *   - only Today's Challenge (mode 'daily'), only signed-in players (the caller's trusted id);
 *   - only completions verified by replay with a genuinely 100% restored world;
 *   - on time = the server's UTC clock is before the end of the challenge's UTC day;
 *   - one entry per player per day: the first on-time completion is kept, the best on-time completion
 *     (strictly fewer moves) replaces the best, never creating a second entry.
 */
export function competitionDeadline(dateKey: string): number {
  return Date.parse(`${dateKey}T00:00:00Z`) + DAY_MS;
}

/** Competitive completions are rare: per player a burst of 6, then one a minute; overall 120, then 20/s. */
export function defaultCompetitiveLimiter(now: () => number): RateLimiter {
  return new RateLimiter({ capacity: 6, refillPerSecond: 1 / 60, maxKeys: 4000, now }, { capacity: 120, refillPerSecond: 20, now });
}
const SCHEMA = 1;

export type PuzzleLookup =
  | { readonly ok: true; readonly puzzle: PlayablePuzzle; readonly rating: PerformanceRating }
  | { readonly ok: false; readonly status: 400 | 403 | 404 | 409; readonly code: string; readonly message: string };

/** Finds the canonical puzzle (server-generated) for a mode and id, and decides whether it may be saved now. */
export type PuzzleSource = {
  resolve(mode: GameMode, ref: PuzzleRef, puzzleId: string, purpose: 'load' | 'save', nowMs: number): Promise<PuzzleLookup>;
};

type StoredAttempt = {
  readonly schema: typeof SCHEMA;
  readonly mode: GameMode;
  readonly puzzleId: string;
  readonly actions: readonly SavedAction[];
  readonly revision: number;
  readonly lastOpId: string;
  readonly updatedAt: string;
  readonly outcome: PuzzleOutcome;
};

/** `solution`: the verified actions of the best completion, kept so a finished puzzle can be shown solved again after Play again or Reset changed the attempt. */
type StoredResult = CompletedResult & { readonly schema: typeof SCHEMA; readonly solution?: readonly SavedAction[] };

export type SaveOutcome =
  | {
      readonly ok: true;
      readonly status: 'saved' | 'duplicate';
      readonly progress: ProgressSnapshot;
      readonly result: CompletedResult | null;
      readonly completedNow: boolean;
      readonly competitive: CompetitiveView | null;
      /** Phase 6E: achievements unlocked by this save, for the unlock notification. */
      readonly unlocked: readonly AchievementId[];
    }
  | { readonly ok: false; readonly status: 409; readonly code: 'conflict'; readonly message: string; readonly progress: ProgressSnapshot | null }
  | { readonly ok: false; readonly status: 400 | 403 | 404 | 409 | 422 | 429 | 503; readonly code: string; readonly message: string; readonly retryAfterSeconds?: number };

export type LoadOutcome =
  | { readonly ok: true; readonly progress: ProgressSnapshot | null; readonly result: CompletedResult | null; readonly competitive: CompetitiveView | null }
  | { readonly ok: false; readonly status: 400 | 403 | 404 | 409 | 503; readonly code: string; readonly message: string };

type Replay =
  | { readonly ok: true; readonly outcome: PuzzleOutcome; readonly movesUsed: number; readonly movesRemaining: number; readonly restorationPercent: number }
  | { readonly ok: false; readonly reason: string };

/** The authoritative evaluation of a list of actions on the canonical puzzle. */
export function replaySaved(puzzle: PlayablePuzzle, actions: readonly SavedAction[]): Replay {
  let start;
  try {
    start = createDailyPuzzleState(puzzle);
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'invalid puzzle' };
  }
  const replay = replayActions(start, actions);
  if (!replay.ok) return { ok: false, reason: `action ${replay.failedAt + 1}: ${replay.rejection.message}` };
  const evaluation = evaluateBoard(replay.state, DEFAULT_RESOURCE_CONFIGURATION);
  // Once restored the board is final: a client may not keep playing a finished puzzle without undo or reset.
  for (let length = 1; length < actions.length; length += 1) {
    const prefix = replayActions(start, actions.slice(0, length));
    if (prefix.ok && evaluateBoard(prefix.state, DEFAULT_RESOURCE_CONFIGURATION).outcome === 'restored') {
      return { ok: false, reason: `action ${length + 1}: the world was already restored` };
    }
  }
  const movesUsed = replay.state.history.length;
  return {
    ok: true,
    outcome: evaluation.outcome,
    movesUsed,
    movesRemaining: Math.max(0, replay.state.moveBudget - movesUsed),
    restorationPercent: Math.round(evaluation.simulation.restorationPercent),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJson(raw: string | null): unknown {
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** Reads a stored attempt defensively: anything unexpected is treated as no attempt (and logged by the caller). */
function readAttempt(raw: string | null, mode: GameMode, puzzleId: string): StoredAttempt | null {
  const data = parseJson(raw);
  if (!isRecord(data) || data['schema'] !== SCHEMA || data['mode'] !== mode || data['puzzleId'] !== puzzleId) return null;
  const { revision, lastOpId, updatedAt, outcome } = data;
  const list = data['actions'];
  if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 1 || typeof lastOpId !== 'string' || typeof updatedAt !== 'string' || !Array.isArray(list)) return null;
  if (outcome !== 'playing' && outcome !== 'restored' && outcome !== 'moves_exhausted') return null;
  const actions: SavedAction[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const parsed = parseSavedAction(list[i], i);
    if (!parsed.ok) return null;
    actions.push(parsed.value);
  }
  return { schema: SCHEMA, mode, puzzleId, actions, revision, lastOpId, updatedAt, outcome };
}

function isMedal(value: unknown): value is Medal {
  return value === 'gold' || value === 'silver' || value === 'bronze';
}

function readResult(raw: string | null, mode: GameMode, puzzleId: string): StoredResult | null {
  const data = parseJson(raw);
  if (!isRecord(data) || data['schema'] !== SCHEMA || data['mode'] !== mode || data['puzzleId'] !== puzzleId) return null;
  const { medal, movesUsed, restorationPercent, completedAt, completions, bestMovesUsed, bestMedal } = data;
  if (!isMedal(medal) || !isMedal(bestMedal)) return null;
  if (typeof movesUsed !== 'number' || typeof restorationPercent !== 'number' || typeof completedAt !== 'string' || typeof completions !== 'number' || typeof bestMovesUsed !== 'number') return null;
  const solution = readSolution(data['solution']);
  return { schema: SCHEMA, mode, puzzleId, medal, movesUsed, restorationPercent, completedAt, completions, bestMovesUsed, bestMedal, ...(solution ? { solution } : {}) };
}

function readSolution(list: unknown): SavedAction[] | null {
  if (!Array.isArray(list) || list.length === 0) return null;
  const actions: SavedAction[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const parsed = parseSavedAction(list[i], i);
    if (!parsed.ok) return null;
    actions.push(parsed.value);
  }
  return actions;
}

function competitiveView(date: string, nowMs: number, entry: StoredEntry | null, change: CompetitiveView['change']): CompetitiveView {
  const deadline = competitionDeadline(date);
  return { deadline: new Date(deadline).toISOString(), open: nowMs < deadline, entry: publicEntry(entry), change };
}

function publicResult(stored: StoredResult | null): CompletedResult | null {
  if (!stored) return null;
  const { mode, puzzleId, medal, movesUsed, restorationPercent, completedAt, completions, bestMovesUsed, bestMedal } = stored;
  return { mode, puzzleId, medal, movesUsed, restorationPercent, completedAt, completions, bestMovesUsed, bestMedal };
}

function snapshot(attempt: StoredAttempt, replay: Extract<Replay, { ok: true }>): ProgressSnapshot {
  return {
    mode: attempt.mode,
    puzzleId: attempt.puzzleId,
    actions: attempt.actions,
    revision: attempt.revision,
    movesUsed: replay.movesUsed,
    movesRemaining: replay.movesRemaining,
    restorationPercent: replay.restorationPercent,
    outcome: replay.outcome,
    updatedAt: attempt.updatedAt,
  };
}

const UNAVAILABLE = { ok: false, status: 503, code: 'storage_unavailable', message: 'Progress could not be saved right now. Your game is safe on this device; we will retry.' } as const;

export type ProgressServiceOptions = {
  readonly kv: ProgressKV;
  readonly puzzles: PuzzleSource;
  readonly now?: () => number;
  readonly practiceKeep?: number;
  readonly log?: (line: string) => void;
  /** Phase 6C: bounds competitive completions per player. */
  readonly competitiveLimiter?: RateLimiter;
  /** Phase 6D: when present, keeps earlier weeks complete and drops stale board pages after a competitive write. */
  readonly leaderboard?: LeaderboardService;
  /** Phase 6E: when present, earlier results are folded into the player's statistics before a new completion. */
  readonly stats?: StatsService;
  /** Phase 6F: when present, its cached community totals are dropped after a save changes them, and older results are caught up. */
  readonly community?: CommunityService;
};

export class ProgressService {
  private readonly kv: ProgressKV;
  private readonly puzzles: PuzzleSource;
  private readonly now: () => number;
  private readonly practiceKeep: number;
  private readonly log: (line: string) => void;
  private readonly competitiveLimiter: RateLimiter;
  private readonly leaderboard: LeaderboardService | null;
  private readonly stats: StatsService | null;
  private readonly community: CommunityService | null;

  constructor(options: ProgressServiceOptions) {
    this.leaderboard = options.leaderboard ?? null;
    this.stats = options.stats ?? null;
    this.community = options.community ?? null;
    this.kv = options.kv;
    this.puzzles = options.puzzles;
    this.now = options.now ?? (() => Date.now());
    this.practiceKeep = Math.max(1, options.practiceKeep ?? PRACTICE_KEEP);
    this.log = options.log ?? ((line) => console.info(line));
    this.competitiveLimiter = options.competitiveLimiter ?? defaultCompetitiveLimiter(this.now);
  }

  /** The saved attempt (replayed and re-validated) and the completed result for one puzzle. */
  async load(userId: string, mode: GameMode, puzzleId: string, display: PlayerDisplay | null = null): Promise<LoadOutcome> {
    const ref = parsePuzzleRef(mode, puzzleId);
    if (!ref) return { ok: false, status: 400, code: 'invalid_puzzle', message: 'That puzzle id does not belong to this mode.' };
    const lookup = await this.puzzles.resolve(mode, ref, puzzleId, 'load', this.now());
    if (!lookup.ok) return lookup;
    const dated = mode === 'daily' && ref.kind === 'dated' ? ref.date : null;
    let rawAttempt: string | null;
    let rawResult: string | null;
    let rawEntry: string | null;
    try {
      [rawAttempt, rawResult, rawEntry] = await Promise.all([
        this.kv.get(playerKeys.progress(userId, mode, puzzleId)),
        this.kv.get(playerKeys.result(userId, mode, puzzleId)),
        dated ? this.kv.get(playerKeys.competitive(userId, dated)) : Promise.resolve(null),
      ]);
    } catch {
      return UNAVAILABLE;
    }
    const attempt = readAttempt(rawAttempt, mode, puzzleId);
    if (rawAttempt !== null && !attempt) this.log(`[progress] unreadable attempt ignored mode=${mode}`);
    let progress: ProgressSnapshot | null = null;
    if (attempt) {
      const replay = replaySaved(lookup.puzzle, attempt.actions);
      if (replay.ok) progress = snapshot(attempt, replay);
      else this.log(`[progress] stored attempt no longer replays mode=${mode}; ignored`);
    }
    // A finished archive puzzle opens solved. Play again and Reset only change the attempt, never the finished record, so
    // when the attempt is empty (or gone) the best verified solution is replayed. Unfinished attempts resume as saved.
    if (mode === 'archive' && (!progress || progress.movesUsed === 0)) {
      const solved = await this.solvedBoard(userId, puzzleId, lookup.puzzle, readResult(rawResult, mode, puzzleId), attempt);
      if (solved) progress = solved;
    }
    // Phase 6F: likewise for the community totals (bounded: one marker read, and only if it is missing, two more).
    if (dated && this.community) {
      await this.community.reconcile(userId, dated, { attempt: rawAttempt, entry: rawEntry }).catch(() => {
        this.log('[community] reconcile on load skipped');
        return false;
      });
    }
    // Phase 6D: a result from before the leaderboards existed joins the board the next time its owner opens the game.
    if (dated && rawEntry !== null && this.leaderboard) {
      await this.leaderboard.reconcileDay(userId, dated, display, rawEntry).catch(() => {
        this.log('[leaderboard] reconcile on load skipped');
        return false;
      });
    }
    const competitive = dated ? competitiveView(dated, this.now(), readEntry(rawEntry, dated), 'none') : null;
    return { ok: true, progress, result: publicResult(readResult(rawResult, mode, puzzleId)), competitive };
  }

  /**
   * The verified solved board for a finished archive puzzle: its own best solution, or, for a day that was completed as
   * Today's Challenge before moving into the archive, the saved daily attempt. Nothing is invented: the actions are
   * replayed on the canonical puzzle and shown only if they really restore the world. Read-only (the daily record,
   * leaderboards and statistics are never touched).
   */
  private async solvedBoard(userId: string, puzzleId: string, puzzle: PlayablePuzzle, result: StoredResult | null, attempt: StoredAttempt | null): Promise<ProgressSnapshot | null> {
    let actions: readonly SavedAction[] | null = result?.solution ?? null;
    let at = result?.completedAt ?? null;
    if (!actions) {
      try {
        const daily = readAttempt(await this.kv.get(playerKeys.progress(userId, 'daily', puzzleId)), 'daily', puzzleId);
        if (daily && daily.outcome === 'restored') {
          actions = daily.actions;
          at = daily.updatedAt;
        }
      } catch {
        return null;
      }
    }
    if (!actions || actions.length === 0 || at === null) return null;
    const replay = replaySaved(puzzle, actions);
    if (!replay.ok || replay.outcome !== 'restored') return null;
    // The revision stays the stored attempt's, so a later Play again saves on top of it without a conflict.
    const base: StoredAttempt = { schema: SCHEMA, mode: 'archive', puzzleId, actions: [...actions], revision: attempt?.revision ?? 0, lastOpId: attempt?.lastOpId ?? 'solved', updatedAt: at, outcome: 'restored' };
    return snapshot(base, replay);
  }

  /**
   * Earned medals for archive days, from the finished-puzzle records that already exist: the archive replay's best and,
   * for a day completed as Today's Challenge, the daily result. Read-only; unfinished days have no entry.
   */
  async medals(userId: string, dates: readonly string[]): Promise<readonly { readonly date: string; readonly medal: Medal }[] | null> {
    const rank: readonly Medal[] = ['gold', 'silver', 'bronze'];
    try {
      const rows = await Promise.all(
        dates.map(async (date) => {
          const puzzleId = `daily-${date}`;
          const [archive, daily] = await Promise.all([this.kv.get(playerKeys.result(userId, 'archive', puzzleId)), this.kv.get(playerKeys.result(userId, 'daily', puzzleId))]);
          const found = [readResult(archive, 'archive', puzzleId)?.bestMedal, readResult(daily, 'daily', puzzleId)?.bestMedal].filter((m): m is Medal => m !== undefined);
          found.sort((a, b) => rank.indexOf(a) - rank.indexOf(b));
          const best = found[0];
          return best ? { date, medal: best } : null;
        }),
      );
      return rows.filter((row): row is { date: string; medal: Medal } => row !== null);
    } catch {
      return null;
    }
  }

  async save(userId: string, request: SaveRequest, display: PlayerDisplay | null = null): Promise<SaveOutcome> {
    const { mode, puzzleId } = request;
    const ref = parsePuzzleRef(mode, puzzleId);
    if (!ref) return { ok: false, status: 400, code: 'invalid_puzzle', message: 'That puzzle id does not belong to this mode.' };
    const nowMs = this.now();
    const lookup = await this.puzzles.resolve(mode, ref, puzzleId, 'save', nowMs);
    if (!lookup.ok) return lookup;
    const replay = replaySaved(lookup.puzzle, request.actions);
    if (!replay.ok) return { ok: false, status: 422, code: 'invalid_actions', message: `Those moves are not valid on this puzzle (${replay.reason}).` };

    const attemptKey = playerKeys.progress(userId, mode, puzzleId);
    const resultKey = playerKeys.result(userId, mode, puzzleId);
    // Phase 6C: only Today's Challenge competes. Archive and practice use other modes (other keys); the tutorial
    // has no valid puzzle id at all.
    const dated = mode === 'daily' && ref.kind === 'dated' ? ref.date : null;
    const entryKey = dated ? playerKeys.competitive(userId, dated) : null;
    const genuine = replay.outcome === 'restored' && replay.restorationPercent === 100;
    if (replay.outcome === 'restored' && !genuine) this.log(`[competitive] restored outcome without 100% restoration ignored mode=${mode}`);
    const onTime = dated !== null && nowMs < competitionDeadline(dated);
    const week = dated ? weekKeyOf(dated) : null;
    const weekKey = week ? playerKeys.week(userId, week) : null;
    const statsKey = dated ? playerKeys.stats(userId) : null;
    // Phase 6F: the player's own community marker is watched too, so participation and medal changes commit (or not)
    // together with the attempt, the entry, the boards and the statistics.
    const markerKey = dated ? playerKeys.communityMarker(userId, dated) : null;
    const watched = entryKey && weekKey && statsKey && markerKey ? [attemptKey, resultKey, entryKey, weekKey, statsKey, markerKey] : [attemptKey, resultKey];
    let early: readonly AchievementId[] = [];
    // Phase 6D: before an on-time completion adds a day to the week, make sure the week record already holds the
    // player's earlier days (results from before the leaderboards existed), so none is lost.
    if (dated && replay.outcome === 'restored' && nowMs < competitionDeadline(dated) && this.leaderboard) {
      try {
        await this.leaderboard.ensureWeek(userId, dated, display);
      } catch {
        this.log('[leaderboard] week could not be prepared');
        return UNAVAILABLE;
      }
    }
    // Phase 6E: likewise for the statistics, so streaks and counts include results from before the update.
    if (dated && replay.outcome === 'restored' && nowMs < competitionDeadline(dated) && this.stats) {
      try {
        early = (await this.stats.ensureSynced(userId)).newlyUnlocked;
      } catch {
        this.log('[stats] statistics could not be prepared');
        return UNAVAILABLE;
      }
    }
    const practice = mode === 'practice';
    const attemptTtl = practice ? PRACTICE_TTL_SECONDS : DATED_ATTEMPT_TTL_SECONDS;
    const resultTtl = practice ? PRACTICE_TTL_SECONDS : null;

    for (let attemptNo = 1; attemptNo <= TRANSACTION_ATTEMPTS; attemptNo += 1) {
      const box: { decision: SaveOutcome | null; communityChanged: boolean } = { decision: null, communityChanged: false };
      let outcome;
      try {
        outcome = await this.kv.transact(watched, ([rawAttempt, rawResult, rawEntry, rawWeek, rawStats, rawMarker]) => {
          const current = readAttempt(rawAttempt ?? null, mode, puzzleId);
          const existing = readResult(rawResult ?? null, mode, puzzleId);
          const entry = dated ? readEntry(rawEntry ?? null, dated) : null;
          const currentReplay = current ? replaySaved(lookup.puzzle, current.actions) : null;
          const currentSnapshot = current && currentReplay?.ok ? snapshot(current, currentReplay) : null;
          // A retry of the save that produced the stored revision: report it, change nothing.
          if (current && currentSnapshot && current.lastOpId === request.opId) {
            box.decision = { ok: true, status: 'duplicate', progress: currentSnapshot, result: publicResult(existing), completedNow: false, competitive: dated ? competitiveView(dated, nowMs, entry, 'none') : null, unlocked: [] };
            return null;
          }
          const currentRevision = current?.revision ?? 0;
          if (request.baseRevision !== currentRevision) {
            box.decision = { ok: false, status: 409, code: 'conflict', message: 'This puzzle was saved from another tab or device.', progress: currentSnapshot };
            return null;
          }
          const next: StoredAttempt = {
            schema: SCHEMA,
            mode,
            puzzleId,
            actions: request.actions,
            revision: currentRevision + 1,
            lastOpId: request.opId,
            updatedAt: new Date(nowMs).toISOString(),
            outcome: replay.outcome,
          };
          const writes: KvWrite[] = [{ key: attemptKey, value: JSON.stringify(next), ttlSeconds: attemptTtl }];
          const zadds: KvZAdd[] = practice ? [{ key: playerKeys.practiceIndex(userId), member: puzzleId, score: nowMs }] : [];
          const hsets: KvHSet[] = [];
          const hincrs: KvHIncr[] = [];
          // A completion is the step from an unfinished attempt to a restored one. Reset and Play Again only
          // change the attempt; the result is a separate record that they never touch.
          const completedNow = replay.outcome === 'restored' && current?.outcome !== 'restored';
          // Phase 6C: an on-time competitive completion spends a rate-limit token. It is charged here, after the
          // duplicate and revision checks and after storage answered, so retries and outages cost nothing.
          if (dated && completedNow && genuine && onTime) {
            const limit = this.competitiveLimiter.take({ key: `user:${userId}`, anonymous: false });
            if (!limit.ok) {
              box.decision = { ok: false, status: 429, code: 'rate_limited', message: 'Too many competitive submissions. Please wait a moment.', retryAfterSeconds: Math.max(1, Math.ceil(limit.retryAfterMs / 1000)) };
              return null;
            }
          }
          let result: StoredResult | null = existing;
          if (completedNow) {
            const medal = awardMedal(lookup.rating, replay.movesUsed);
            const completedAt = new Date(nowMs).toISOString();
            result = existing
              ? {
                  ...existing,
                  completions: existing.completions + 1,
                  bestMovesUsed: Math.min(existing.bestMovesUsed, replay.movesUsed),
                  bestMedal: awardMedal(lookup.rating, Math.min(existing.bestMovesUsed, replay.movesUsed)),
                  // Keep the best verified board; replaying never erases it.
                  ...(!existing.solution || replay.movesUsed < existing.bestMovesUsed ? { solution: request.actions } : {}),
                }
              : { schema: SCHEMA, mode, puzzleId, medal, movesUsed: replay.movesUsed, restorationPercent: replay.restorationPercent, completedAt, completions: 1, bestMovesUsed: replay.movesUsed, bestMedal: medal, solution: request.actions };
            writes.push({ key: resultKey, value: JSON.stringify(result), ttlSeconds: resultTtl });
          }
          // Phase 6C: the competitive entry changes in the same transaction, or not at all.
          let nextEntry: StoredEntry | null = entry;
          let change: CompetitiveView['change'] = 'none';
          let unlockedNow: readonly AchievementId[] = [];
          if (dated && completedNow && genuine) {
            const medal = awardMedal(lookup.rating, replay.movesUsed);
            const at = new Date(nowMs).toISOString();
            if (!onTime) change = 'late';
            else if (!entry) {
              change = 'created';
              nextEntry = { schema: SCHEMA, date: dated, puzzleId, firstMovesUsed: replay.movesUsed, firstMedal: medal, firstCompletedAt: at, bestMovesUsed: replay.movesUsed, bestMedal: medal, bestAchievedAt: at, improvements: 0, score: competitiveScore(replay.movesUsed, nowMs) };
            } else if (replay.movesUsed < entry.bestMovesUsed) {
              change = 'improved';
              nextEntry = { ...entry, bestMovesUsed: replay.movesUsed, bestMedal: medal, bestAchievedAt: at, improvements: entry.improvements + 1, score: competitiveScore(replay.movesUsed, nowMs) };
            } else change = 'unchanged';
            if (entryKey && nextEntry && (change === 'created' || change === 'improved')) {
              writes.push({ key: entryKey, value: JSON.stringify(nextEntry), ttlSeconds: null });
              // Phase 6D: the leaderboard rows change in the same transaction as the entry that justifies them,
              // replacing (never adding to) this day's earlier contribution to the player's week.
              const ops = boardOps(userId, nextEntry, readWeekRecord(rawWeek ?? null, week ?? weekKeyOf(dated)), display);
              writes.push(...ops.writes);
              zadds.push(...ops.zadds);
              hsets.push(...ops.hsets);
              // Phase 6E: the day replaces its earlier fact in the player's statistics (so a better medal swaps the
              // old one out), and whatever that earns is unlocked once, in the same transaction.
              const perfect = lookup.rating.provenOptimal && replay.movesUsed <= lookup.rating.gold ? 1 : 0;
              const applied = applyCompetitiveDay(readStatsRecord(rawStats ?? null), dated, { medal, moves: replay.movesUsed, perfect }, nowMs);
              if (statsKey) writes.push({ key: statsKey, value: serializeStatsRecord(applied.record), ttlSeconds: null });
              unlockedNow = applied.newlyUnlocked;
            }
          }
          // Phase 6F: community totals. A valid on-time daily action makes the player a participant; their best verified
          // medal (from the entry just written, or the one already stored) is their restoration. The marker holds what
          // they have already contributed, so only the difference is added: no retry, race or improvement can inflate it.
          box.communityChanged = false;
          if (dated && markerKey) {
            const contribution = contributionChange(dated, readMarker(rawMarker ?? null), { participates: onTime && request.actions.length > 0, medal: nextEntry ? nextEntry.bestMedal : null });
            if (contribution) {
              writes.push({ key: markerKey, value: serializeMarker(contribution.marker), ttlSeconds: null });
              hincrs.push(...contribution.hincrs);
              box.communityChanged = true;
            }
          }
          box.decision = { ok: true, status: 'saved', progress: snapshot(next, replay), result: publicResult(result), completedNow, competitive: dated ? competitiveView(dated, nowMs, nextEntry, change) : null, unlocked: unlockedNow };
          return { writes, zadds, hsets, hincrs };
        });
      } catch {
        this.log(`[progress] storage error on save mode=${mode} try=${attemptNo}`);
        return UNAVAILABLE;
      }
      if (outcome === 'conflict') continue; // someone wrote between our read and commit: re-read and decide again
      const settled = box.decision;
      if (!settled) return UNAVAILABLE;
      if (!settled.ok && settled.status === 429) this.log('[competitive] rate_limited');
      if (outcome === 'committed' && settled.ok) {
        const view = settled.competitive;
        if (view && (view.change === 'created' || view.change === 'improved') && dated && week) this.leaderboard?.invalidate(dated, week);
        if (box.communityChanged && dated) this.community?.invalidate(dated);
        if (view && view.change !== 'none') this.log(`[competitive] date=${view.entry?.date ?? dated ?? '?'} change=${view.change} moves=${replay.movesUsed} best=${view.entry?.bestMovesUsed ?? '-'} medal=${view.entry?.bestMedal ?? '-'}`);
        await this.afterSave(userId, mode, puzzleId, ref);
        if (early.length > 0) return { ...settled, unlocked: [...new Set([...early, ...settled.unlocked])] };
      }
      return settled;
    }
    this.log(`[progress] save gave up after ${TRANSACTION_ATTEMPTS} racing transactions mode=${mode}`);
    return { ok: false, status: 503, code: 'busy', message: 'This puzzle is being saved from several places at once. Please try again.' };
  }

  /** Resume pointers and the practice bound. Best effort: a failure here never fails the save. */
  private async afterSave(userId: string, mode: GameMode, puzzleId: string, ref: PuzzleRef): Promise<void> {
    try {
      const pointers: Record<string, string> = { last: `${mode}|${puzzleId}` };
      if (ref.kind === 'practice') pointers[`practice:${ref.difficulty}`] = puzzleId;
      await this.kv.hSet(playerKeys.session(userId), pointers);
      if (ref.kind !== 'practice') return;
      const index = playerKeys.practiceIndex(userId);
      await this.kv.expire(index, PRACTICE_TTL_SECONDS);
      const members = await this.kv.zMembers(index);
      const evicted = members.slice(0, Math.max(0, members.length - this.practiceKeep));
      if (evicted.length === 0) return;
      await this.kv.del(evicted.flatMap((id) => [playerKeys.progress(userId, 'practice', id), playerKeys.result(userId, 'practice', id)]));
      await this.kv.zRem(index, evicted);
    } catch {
      this.log('[progress] resume pointer or practice bound could not be updated');
    }
  }

  /**
   * The unfinished archive or practice puzzle to reopen: the most recent overall, or the most recent of one
   * practice difficulty. Daily needs no pointer (Today's Challenge always loads its own progress).
   */
  async resume(userId: string, practiceDifficulty: 'easy' | 'medium' | 'hard' | null): Promise<ResumeTarget | null> {
    let pointer: string | null;
    try {
      const field = practiceDifficulty ? `practice:${practiceDifficulty}` : 'last';
      pointer = await this.kv.hGet(playerKeys.session(userId), field);
    } catch {
      return null;
    }
    if (!pointer) return null;
    const [mode, puzzleId] = practiceDifficulty ? ['practice', pointer] : pointer.split('|');
    if ((mode !== 'archive' && mode !== 'practice') || !puzzleId) return null;
    const ref = parsePuzzleRef(mode, puzzleId);
    if (!ref) return null;
    const loaded = await this.load(userId, mode, puzzleId);
    if (!loaded.ok || !loaded.progress || loaded.progress.outcome !== 'playing' || loaded.progress.movesUsed === 0) return null;
    const { updatedAt } = loaded.progress;
    if (mode === 'archive' && ref.kind === 'dated') return { mode, date: ref.date, puzzleId, updatedAt };
    if (mode === 'practice' && ref.kind === 'practice') return { mode, difficulty: ref.difficulty, code: ref.code, puzzleId, updatedAt };
    return null;
  }
}
