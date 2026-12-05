import { DEFAULT_LAUNCH_DATE, resolveLaunchDate } from '../daily/daily-challenge.ts';
import type { DailyDate } from '../daily/daily-format.ts';
import { addDays, dateKeyAt } from '../leaderboard/leaderboard.ts';
import { playerKeys } from '../player/player-keys.ts';
import { readEntry } from '../progress/competitive-record.ts';
import type { KvPlan, ProgressKV } from '../progress/progress-store.ts';
import type { AchievementId, DayStat, StatsResponse } from './stats.ts';
import { SYNC_VERSION, mergeDays, readStatsRecord, serializeStatsRecord, statsView, unlockEarned, type StatsRecord } from './stats-records.ts';

/**
 * SERVER-ONLY statistics service (Phase 6E).
 *
 * Live updates are not made here: `ProgressService.save` folds each created or improved competitive entry into the
 * player's stats record inside the same transaction as the entry, the board rows and the week. This service reads the
 * record and *catches up* results from before Phase 6E.
 *
 * Catch-up is bounded and never scans. Redis cannot list keys, so it reads the player's own competitive entries by
 * explicit date key, at most `WINDOW_DAYS` (the days from launch to today, newest first) in `mGet` chunks of 100, once
 * (a marker stops it repeating). A day that is Gold may match a puzzle's proven minimum, which needs the puzzle's
 * rating; at most `RATING_BUDGET` such days are checked per pass and the rest are checked on later passes, so catching
 * up never costs more than a few puzzle generations at a time.
 */

export const WINDOW_DAYS = 400;
export const RATING_BUDGET = 4;
const CHUNK = 100;
const TRANSACTION_ATTEMPTS = 3;

/** The rating facts needed to tell whether moves match a proven minimum; null when the day cannot be looked up. */
export type RatingFacts = { readonly gold: number; readonly provenOptimal: boolean };
export type RatingLookup = (date: string) => Promise<RatingFacts | null>;

export type StatsServiceOptions = {
  readonly kv: ProgressKV;
  readonly ratings: RatingLookup;
  readonly now?: () => number;
  readonly launchDate?: string | null;
  readonly log?: (line: string) => void;
};

export type CatchUp = { readonly newlyUnlocked: readonly AchievementId[] };

export class StatsService {
  private readonly kv: ProgressKV;
  private readonly ratings: RatingLookup;
  private readonly now: () => number;
  private readonly launch: DailyDate;
  private readonly log: (line: string) => void;

  constructor(options: StatsServiceOptions) {
    this.kv = options.kv;
    this.ratings = options.ratings;
    this.now = options.now ?? (() => Date.now());
    this.launch = resolveLaunchDate(options.launchDate ?? DEFAULT_LAUNCH_DATE);
    this.log = options.log ?? ((line) => console.info(line));
  }

  /** The player's statistics and achievements, after catching up anything from before Phase 6E. */
  async get(userId: string): Promise<StatsResponse> {
    const caught = await this.catchUp(userId);
    const record = readStatsRecord(await this.kv.get(playerKeys.stats(userId)));
    return statsView(record, this.now(), caught.newlyUnlocked);
  }

  /** Called before an on-time completion so its update lands on a record that already holds the earlier days. */
  async ensureSynced(userId: string): Promise<CatchUp> {
    const record = readStatsRecord(await this.kv.get(playerKeys.stats(userId)));
    if (record.sync === SYNC_VERSION) return { newlyUnlocked: [] };
    return this.catchUp(userId);
  }

  private candidateDates(): string[] {
    const today = dateKeyAt(this.now());
    const dates: string[] = [];
    for (let back = 0; back < WINDOW_DAYS; back += 1) {
      const date = addDays(today, -back);
      if (date < this.launch.key) break;
      dates.push(date);
    }
    return dates;
  }

  /** The player's own competitive entries, read by explicit key in bounded chunks. */
  private async scanEntries(userId: string): Promise<Record<string, DayStat>> {
    const dates = this.candidateDates();
    const found: Record<string, DayStat> = {};
    for (let start = 0; start < dates.length; start += CHUNK) {
      const chunk = dates.slice(start, start + CHUNK);
      const raws = await this.kv.mGet(chunk.map((date) => playerKeys.competitive(userId, date)));
      chunk.forEach((date, i) => {
        const entry = readEntry(raws[i] ?? null, date);
        // Only a Gold result can equal a proven minimum (Gold is the benchmark), so other days are known not to.
        if (entry) found[date] = { medal: entry.bestMedal, moves: entry.bestMovesUsed, perfect: entry.bestMedal === 'gold' ? 2 : 0 };
      });
    }
    return found;
  }

  /** Resolves up to RATING_BUDGET unknown "perfect" flags, newest first. */
  private async resolveUnknown(days: Readonly<Record<string, DayStat>>): Promise<Record<string, { moves: number; perfect: 0 | 1 }>> {
    const unknown = Object.keys(days)
      .filter((date) => days[date]?.perfect === 2)
      .sort()
      .reverse()
      .slice(0, RATING_BUDGET);
    const resolved: Record<string, { moves: number; perfect: 0 | 1 }> = {};
    for (const date of unknown) {
      const day = days[date];
      if (!day) continue;
      const facts = await this.ratings(date).catch((): RatingFacts | null => null);
      if (facts) resolved[date] = { moves: day.moves, perfect: facts.provenOptimal && day.moves <= facts.gold ? 1 : 0 };
    }
    return resolved;
  }

  /**
   * Folds earlier results into the record (once), resolves a few unknown flags per pass, and unlocks what that earns.
   * Idempotent and safe against a concurrent live update: it merges with "never worse" and runs in a transaction that
   * watches the record, so it can neither undo an improvement nor unlock anything twice.
   */
  async catchUp(userId: string): Promise<CatchUp> {
    const key = playerKeys.stats(userId);
    const before = readStatsRecord(await this.kv.get(key));
    const found = before.sync === SYNC_VERSION ? null : await this.scanEntries(userId);
    const resolved = await this.resolveUnknown(found ? mergeDays(before, found).days : before.days);
    if (found === null && Object.keys(resolved).length === 0) return { newlyUnlocked: [] };

    for (let attempt = 1; attempt <= TRANSACTION_ATTEMPTS; attempt += 1) {
      const fresh: AchievementId[] = [];
      const outcome = await this.kv.transact([key], ([raw]): KvPlan => {
        const current = readStatsRecord(raw ?? null);
        let days: Record<string, DayStat> = { ...(found ? mergeDays(current, found).days : current.days) };
        for (const [date, facts] of Object.entries(resolved)) {
          const day = days[date];
          // A flag is only valid for the exact moves it was computed for; a later improvement is checked again.
          if (day && day.perfect === 2 && day.moves === facts.moves) days = { ...days, [date]: { ...day, perfect: facts.perfect } };
        }
        const merged: StatsRecord = { days, unlocked: current.unlocked, sync: found ? SYNC_VERSION : current.sync };
        const unlocked = unlockEarned(merged, this.now());
        if (serializeStatsRecord(unlocked.record) === serializeStatsRecord(current)) return null;
        fresh.length = 0;
        fresh.push(...unlocked.newlyUnlocked);
        return { writes: [{ key, value: serializeStatsRecord(unlocked.record), ttlSeconds: null }] };
      });
      if (outcome === 'conflict') continue;
      if (outcome === 'committed') this.log(`[stats] caught up days=${found ? Object.keys(found).length : 0} resolved=${Object.keys(resolved).length} unlocked=${fresh.length}`);
      return { newlyUnlocked: outcome === 'committed' ? [...fresh] : [] };
    }
    this.log('[stats] catch-up gave up after racing transactions');
    return { newlyUnlocked: [] };
  }
}
