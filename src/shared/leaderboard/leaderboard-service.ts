import { DEFAULT_LAUNCH_DATE, resolveLaunchDate } from '../daily/daily-challenge.ts';
import type { DailyDate } from '../daily/daily-format.ts';
import { MEDALS, type Medal } from '../daily/rating.ts';
import type { PlayerDisplay } from '../player/identity.ts';
import { playerKeys } from '../player/player-keys.ts';
import { readEntry, movesOfScore, type StoredEntry } from '../progress/competitive-record.ts';
import type { KvPlan, ProgressKV } from '../progress/progress-store.ts';
import {
  LEADERBOARD_API_VERSION,
  LEADERBOARD_PAGE_SIZE,
  MAX_LEADERBOARD_PAGE,
  addDays,
  dateKeyAt,
  decodeWeeklyScore,
  isRealDate,
  nextWeekKey,
  previousWeekKey,
  weekDates,
  weekKeyOf,
  weekTotals,
  weeklyScore,
  type BoardPeriod,
  type BoardRow,
  type LeaderboardKind,
  type LeaderboardResponse,
  type YouSummary,
} from './leaderboard.ts';
import { buildWeekRecord, dailyOps, parsePerson, peopleValue, readWeekRecord, sameWeek, weeklyOps } from './leaderboard-records.ts';

/**
 * SERVER-ONLY leaderboard reads and reconciliation (Phase 6D).
 *
 * Reads: a board is one Redis sorted set per day or week. A page is a rank window (`zRange`, at most 20 members),
 * plus one batched read of those members' names. Nothing scans, and no request costs more than a handful of
 * commands however many players there are. Pages are cached briefly in memory (bounded), so a busy post costs
 * Redis one read per period page every few seconds, not one per player.
 *
 * Writes: a board row is written in the same transaction as the competitive entry that justifies it
 * (`ProgressService.save`). This service only *repairs* rows from the entries, which makes results from before
 * Phase 6D appear (see `reconcileRecent`).
 *
 * Privacy: members are account ids and exist only inside Redis. Rows carry a display name and avatar from the
 * trusted Devvit context, never an id, an action list or a solution.
 */

export type LeaderboardServiceOptions = {
  readonly kv: ProgressKV;
  readonly now?: () => number;
  readonly launchDate?: string | null;
  readonly cacheCapacity?: number;
  /** Cache lifetime of a period that can still change (default 5 s) and of a closed one (default 10 min). */
  readonly openTtlMs?: number;
  readonly closedTtlMs?: number;
  readonly log?: (line: string) => void;
};

export type Viewer = { readonly userId: string; readonly display: PlayerDisplay | null };

export type ViewRequest = { readonly kind: LeaderboardKind; readonly key: string | null; readonly page: number };

export type ViewOutcome =
  | { readonly ok: true; readonly response: LeaderboardResponse }
  | { readonly ok: false; readonly status: 400 | 403 | 404; readonly code: string; readonly message: string };

type PeriodOutcome = { readonly ok: true; readonly period: BoardPeriod } | Extract<ViewOutcome, { ok: false }>;

type Snapshot = {
  readonly total: number;
  readonly members: readonly string[];
  readonly scores: readonly number[];
  readonly medals: readonly (Medal | null)[];
  readonly people: readonly PlayerDisplay[];
};

type CacheEntry = { readonly at: number; readonly ttl: number; readonly snapshot: Snapshot };

const RECENT_DAYS = 14;
const SYNC_FIELD = 'lbSync';
const SYNC_VERSION = 'v1';
const TRANSACTION_ATTEMPTS = 3;

function isMedal(value: unknown): value is Medal {
  return MEDALS.some((medal) => medal === value);
}

export class LeaderboardService {
  private readonly kv: ProgressKV;
  private readonly now: () => number;
  private readonly launch: DailyDate;
  private readonly capacity: number;
  private readonly openTtl: number;
  private readonly closedTtl: number;
  private readonly log: (line: string) => void;
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inflight = new Map<string, Promise<Snapshot>>();
  private reads = 0;

  constructor(options: LeaderboardServiceOptions) {
    this.kv = options.kv;
    this.now = options.now ?? (() => Date.now());
    this.launch = resolveLaunchDate(options.launchDate ?? DEFAULT_LAUNCH_DATE);
    this.capacity = Math.max(0, options.cacheCapacity ?? 64);
    this.openTtl = options.openTtlMs ?? 5000;
    this.closedTtl = options.closedTtlMs ?? 600_000;
    this.log = options.log ?? ((line) => console.info(line));
  }

  /** Snapshot reads that reached Redis (cache hits are not counted): lets tests assert bounded cost. */
  get snapshotReads(): number {
    return this.reads;
  }

  get cacheSize(): number {
    return this.cache.size;
  }

  /** Called after a competitive write so this instance serves the new ranking immediately. */
  invalidate(date: string, week: string): void {
    for (const key of [...this.cache.keys()]) {
      if (key.startsWith(`daily|${date}|`) || key.startsWith(`weekly|${week}|`)) this.cache.delete(key);
    }
  }

  // ------------------------------------------------------------- periods

  /** Which periods exist: from the launch date (or the week containing it) to today, nothing in the future. */
  resolvePeriod(kind: LeaderboardKind, requested: string | null): PeriodOutcome {
    const nowMs = this.now();
    const today = dateKeyAt(nowMs);
    const launch = this.launch.key;
    if (kind === 'daily') {
      const key = requested ?? today;
      if (!isRealDate(key)) return { ok: false, status: 400, code: 'invalid_period', message: 'That is not a valid date.' };
      if (key > today) return { ok: false, status: 403, code: 'future_period', message: 'That day has not started yet.' };
      if (key < launch) return { ok: false, status: 404, code: 'before_launch', message: 'There was no challenge on that date.' };
      const end = Date.parse(`${addDays(key, 1)}T00:00:00Z`);
      return {
        ok: true,
        period: {
          key,
          start: `${key}T00:00:00.000Z`,
          end: new Date(end).toISOString(),
          open: nowMs < end,
          current: key === today,
          previous: key > launch ? addDays(key, -1) : null,
          next: key < today ? addDays(key, 1) : null,
        },
      };
    }
    const currentWeek = weekKeyOf(today);
    const key = requested ?? currentWeek;
    const dates = weekDates(key);
    const monday = dates?.[0];
    const sunday = dates?.[6];
    if (!dates || !monday || !sunday) return { ok: false, status: 400, code: 'invalid_period', message: 'That is not a valid week.' };
    if (monday > today) return { ok: false, status: 403, code: 'future_period', message: 'That week has not started yet.' };
    if (sunday < launch) return { ok: false, status: 404, code: 'before_launch', message: 'There was no challenge that week.' };
    const end = Date.parse(`${addDays(sunday, 1)}T00:00:00Z`);
    const previous = previousWeekKey(key);
    const previousSunday = previous ? weekDates(previous)?.[6] : undefined;
    return {
      ok: true,
      period: {
        key,
        start: `${monday}T00:00:00.000Z`,
        end: new Date(end).toISOString(),
        open: nowMs < end,
        current: key === currentWeek,
        previous: previous && previousSunday && previousSunday >= launch ? previous : null,
        next: key < currentWeek ? nextWeekKey(key) : null,
      },
    };
  }

  // ------------------------------------------------------------ reading

  async view(request: ViewRequest, viewer: Viewer | null): Promise<ViewOutcome> {
    if (!Number.isInteger(request.page) || request.page < 0 || request.page > MAX_LEADERBOARD_PAGE) {
      return { ok: false, status: 400, code: 'invalid_page', message: 'That page number is not valid.' };
    }
    const resolved = this.resolvePeriod(request.kind, request.key);
    if (!resolved.ok) return resolved;
    const { period } = resolved;
    if (viewer) await this.reconcileForView(viewer, request.kind, period.key);
    const snapshot = await this.snapshot(request.kind, period, request.page);
    const rows = snapshot.members.map((member, i): BoardRow => this.row(request.kind, request.page * LEADERBOARD_PAGE_SIZE + i + 1, snapshot, i, viewer?.userId === member));
    const you = viewer ? await this.you(request.kind, period.key, viewer) : null;
    return {
      ok: true,
      response: {
        apiVersion: LEADERBOARD_API_VERSION,
        kind: request.kind,
        period,
        total: snapshot.total,
        page: request.page,
        pageSize: LEADERBOARD_PAGE_SIZE,
        rows,
        viewer: viewer ? 'signed_in' : 'guest',
        you,
        serverTime: new Date(this.now()).toISOString(),
      },
    };
  }

  private boardKey(kind: LeaderboardKind, key: string): string {
    return kind === 'daily' ? playerKeys.dailyLeaderboard(key) : playerKeys.weeklyLeaderboard(key);
  }

  private row(kind: LeaderboardKind, rank: number, snapshot: Snapshot, index: number, you: boolean): BoardRow {
    const score = snapshot.scores[index] ?? 0;
    const person = snapshot.people[index] ?? { username: null, avatarUrl: null };
    if (kind === 'daily') {
      // Every completion is at least a Bronze (within the move budget), so that is the honest fallback.
      return { rank, username: person.username, avatarUrl: person.avatarUrl, medal: snapshot.medals[index] ?? 'bronze', moves: movesOfScore(score), points: null, days: null, totalMoves: null, you };
    }
    const decoded = decodeWeeklyScore(score);
    return { rank, username: person.username, avatarUrl: person.avatarUrl, medal: null, moves: null, points: decoded.points, days: decoded.days, totalMoves: decoded.totalMoves, you };
  }

  private async snapshot(kind: LeaderboardKind, period: BoardPeriod, page: number): Promise<Snapshot> {
    const cacheKey = `${kind}|${period.key}|${page}`;
    const hit = this.cache.get(cacheKey);
    // A cached page is fresh only while its age is within [0, ttl): a clock that moves backwards must never make an old page look new.
    const age = hit ? this.now() - hit.at : -1;
    if (hit && age >= 0 && age < hit.ttl) {
      this.cache.delete(cacheKey);
      this.cache.set(cacheKey, hit);
      return hit.snapshot;
    }
    const running = this.inflight.get(cacheKey);
    if (running) return running;
    const promise = this.readSnapshot(kind, period, page)
      .then((snapshot) => {
        this.cache.set(cacheKey, { at: this.now(), ttl: period.open ? this.openTtl : this.closedTtl, snapshot });
        while (this.cache.size > this.capacity) {
          const oldest = this.cache.keys().next();
          if (oldest.done) break;
          this.cache.delete(oldest.value);
        }
        return snapshot;
      })
      .finally(() => {
        this.inflight.delete(cacheKey);
      });
    this.inflight.set(cacheKey, promise);
    return promise;
  }

  private async readSnapshot(kind: LeaderboardKind, period: BoardPeriod, page: number): Promise<Snapshot> {
    this.reads += 1;
    const board = this.boardKey(kind, period.key);
    const total = await this.kv.zCard(board);
    const start = page * LEADERBOARD_PAGE_SIZE;
    if (start >= total) return { total, members: [], scores: [], medals: [], people: [] };
    const ranked = await this.kv.zRangeByRank(board, start, start + LEADERBOARD_PAGE_SIZE - 1);
    const members = ranked.map((entry) => entry.member);
    const [people, medals] = await Promise.all([
      this.kv.hMGet(playerKeys.people(), members),
      kind === 'daily' ? this.kv.hMGet(playerKeys.dailyMedals(period.key), members) : Promise.resolve(members.map(() => null)),
    ]);
    return {
      total,
      members,
      scores: ranked.map((entry) => entry.score),
      medals: medals.map((value) => (isMedal(value) ? value : null)),
      people: people.map((raw) => parsePerson(raw)),
    };
  }

  /** The viewer's own place, read fresh (a few commands), so it is right even before the page cache expires. */
  private async you(kind: LeaderboardKind, key: string, viewer: Viewer): Promise<YouSummary> {
    const board = this.boardKey(kind, key);
    const [score, rank] = await Promise.all([this.kv.zScore(board, viewer.userId), this.kv.zRank(board, viewer.userId)]);
    if (score === null || rank === null) return { rank: null, row: null };
    const [stored, medal] = await Promise.all([this.kv.hMGet(playerKeys.people(), [viewer.userId]), kind === 'daily' ? this.kv.hGet(playerKeys.dailyMedals(key), viewer.userId) : Promise.resolve(null)]);
    const person = viewer.display && (viewer.display.username || viewer.display.avatarUrl) ? viewer.display : parsePerson(stored[0] ?? null);
    if (viewer.display && peopleValue(viewer.display) !== null && peopleValue(viewer.display) !== (stored[0] ?? null)) {
      // The trusted context is the freshest source: keep the board's name for this player current.
      await this.kv.hSet(playerKeys.people(), { [viewer.userId]: peopleValue(viewer.display) ?? '' }).catch(() => undefined);
    }
    const snapshot: Snapshot = { total: 0, members: [viewer.userId], scores: [score], medals: [isMedal(medal) ? medal : null], people: [person] };
    return { rank: rank + 1, row: this.row(kind, rank + 1, snapshot, 0, true) };
  }

  // --------------------------------------------------------- reconciliation

  private async reconcileForView(viewer: Viewer, kind: LeaderboardKind, key: string): Promise<void> {
    try {
      await this.reconcileRecent(viewer.userId, viewer.display);
      if (kind === 'daily') await this.reconcileDay(viewer.userId, key, viewer.display);
      else await this.reconcileWeek(viewer.userId, key, viewer.display);
    } catch {
      this.log('[leaderboard] reconcile skipped (storage unavailable)');
    }
  }

  /**
   * Puts a day's board row back in line with the player's competitive entry (the source of truth). Idempotent: a
   * consistent row costs two reads and no write. The repair is a transaction watching the entry, so a concurrent
   * improvement can never be overwritten by an older score.
   */
  async reconcileDay(userId: string, date: string, display: PlayerDisplay | null, prefetched?: string | null): Promise<boolean> {
    const entryKey = playerKeys.competitive(userId, date);
    const raw = prefetched === undefined ? await this.kv.get(entryKey) : prefetched;
    const entry = readEntry(raw, date);
    if (!entry) return false;
    const [score, medal] = await Promise.all([this.kv.zScore(playerKeys.dailyLeaderboard(date), userId), this.kv.hGet(playerKeys.dailyMedals(date), userId)]);
    if (score === entry.score && medal === entry.bestMedal) return false;
    return this.repair(userId, date, display);
  }

  private async repair(userId: string, date: string, display: PlayerDisplay | null): Promise<boolean> {
    const week = weekKeyOf(date);
    const entryKey = playerKeys.competitive(userId, date);
    for (let attempt = 1; attempt <= TRANSACTION_ATTEMPTS; attempt += 1) {
      const outcome = await this.kv.transact([entryKey], ([rawEntry]): KvPlan => {
        const entry = readEntry(rawEntry ?? null, date);
        return entry ? { writes: [], ...dailyOps(userId, entry, display) } : null;
      });
      if (outcome === 'conflict') continue;
      this.invalidate(date, week);
      this.log(`[leaderboard] repaired date=${date} result=${outcome}`);
      return outcome === 'committed';
    }
    return false;
  }

  /** Rebuilds a player's weekly row from their (up to seven) daily entries when it differs. */
  async reconcileWeek(userId: string, week: string, display: PlayerDisplay | null): Promise<boolean> {
    const dates = weekDates(week);
    if (!dates) return false;
    const entryKeys = dates.map((date) => playerKeys.competitive(userId, date));
    const weekKey = playerKeys.week(userId, week);
    const [rawEntries, rawWeek, score] = await Promise.all([this.kv.mGet(entryKeys), this.kv.get(weekKey), this.kv.zScore(playerKeys.weeklyLeaderboard(week), userId)]);
    const built = buildWeekRecord(week, dates.map((date, i) => readEntry(rawEntries[i] ?? null, date)));
    if (!built) return false;
    const stored = readWeekRecord(rawWeek, week);
    if (sameWeek(stored, built) && score === weeklyScore(weekTotals(built), built.atSec)) return false;
    for (let attempt = 1; attempt <= TRANSACTION_ATTEMPTS; attempt += 1) {
      const outcome = await this.kv.transact([weekKey, ...entryKeys], (values): KvPlan => {
        const record = buildWeekRecord(week, dates.map((date, i) => readEntry(values[i + 1] ?? null, date)));
        return record ? weeklyOps(userId, record, display) : null;
      });
      if (outcome === 'conflict') continue;
      this.invalidate(dates[0] ?? '', week);
      this.log(`[leaderboard] repaired week=${week} result=${outcome}`);
      return outcome === 'committed';
    }
    return false;
  }

  /** Makes sure a week record exists before an incremental update, so earlier days of the week are never lost. */
  async ensureWeek(userId: string, date: string, display: PlayerDisplay | null): Promise<void> {
    const week = weekKeyOf(date);
    if ((await this.kv.get(playerKeys.week(userId, week))) !== null) return;
    await this.reconcileWeek(userId, week, display);
  }

  /**
   * Brings results from before Phase 6D onto the boards. Entries cannot be enumerated (Redis has no key scan), so each
   * player's own recent days (14, at most 3 weeks) are reconciled the first time they use the game or a board after
   * the update, then a marker stops it repeating. It is also idempotent, so running it twice is harmless.
   */
  async reconcileRecent(userId: string, display: PlayerDisplay | null): Promise<void> {
    const sessionKey = playerKeys.session(userId);
    if ((await this.kv.hGet(sessionKey, SYNC_FIELD)) === SYNC_VERSION) return;
    const today = dateKeyAt(this.now());
    const dates: string[] = [];
    for (let back = 0; back < RECENT_DAYS; back += 1) {
      const date = addDays(today, -back);
      if (date >= this.launch.key) dates.push(date);
    }
    const raws = await this.kv.mGet(dates.map((date) => playerKeys.competitive(userId, date)));
    const weeks = new Set<string>();
    for (let i = 0; i < dates.length; i += 1) {
      const date = dates[i];
      const raw = raws[i] ?? null;
      if (!date || raw === null) continue;
      await this.reconcileDay(userId, date, display, raw);
      weeks.add(weekKeyOf(date));
    }
    for (const week of weeks) await this.reconcileWeek(userId, week, display);
    await this.kv.hSet(sessionKey, { [SYNC_FIELD]: SYNC_VERSION });
  }
}

export type { StoredEntry };
