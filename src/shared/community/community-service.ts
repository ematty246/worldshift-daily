import { DEFAULT_LAUNCH_DATE, resolveLaunchDate } from '../daily/daily-challenge.ts';
import type { DailyDate } from '../daily/daily-format.ts';
import { dateKeyAt, isRealDate } from '../leaderboard/leaderboard.ts';
import { playerKeys } from '../player/player-keys.ts';
import { readEntry } from '../progress/competitive-record.ts';
import type { KvPlan, ProgressKV } from '../progress/progress-store.ts';
import { COMMUNITY_API_VERSION, dayFacts, restorationPercent, type CommunityResponse, type YourContribution } from './community.ts';
import { attemptShowsParticipation, contributionChange, readCommunityCounts, readMarker, serializeMarker, type CommunityCounts } from './community-records.ts';

/**
 * SERVER-ONLY community reads and reconciliation (Phase 6F).
 *
 * Live counts are written by `ProgressService.save`, inside the transaction that already creates or improves the
 * player's competitive entry (see `community-records.ts`). This service reads them, adds the viewer's own contribution,
 * and catches up a player's results from before Phase 6F.
 *
 * Reads: one batched `hMGet` of four counters per day, cached briefly in memory (bounded). The viewer's own part is two
 * more direct reads. Nothing scans.
 *
 * Reconciliation never invents data. A player's own contribution is rebuilt only from their own records, by explicit
 * key: a verified competitive entry (a winner, who is also counted as a participant) or a stored daily attempt with at
 * least one action that was last saved before the day ended. The marker gates every increment, so repeating it, or
 * racing it with a live save, cannot count anyone twice.
 */

export type CommunityServiceOptions = {
  readonly kv: ProgressKV;
  readonly now?: () => number;
  readonly launchDate?: string | null;
  readonly cacheCapacity?: number;
  /** Cache lifetime for a day that can still change (default 5 s) and for a closed day (default 10 min). */
  readonly openTtlMs?: number;
  readonly closedTtlMs?: number;
  readonly log?: (line: string) => void;
};

export type CommunityViewer = { readonly userId: string };

export type CommunityOutcome =
  | { readonly ok: true; readonly response: CommunityResponse }
  | { readonly ok: false; readonly status: 400 | 403 | 404; readonly code: string; readonly message: string };

type CacheEntry = { readonly at: number; readonly ttl: number; readonly counts: CommunityCounts };

const TRANSACTION_ATTEMPTS = 3;
const DAY_MS = 86_400_000;

export class CommunityService {
  private readonly kv: ProgressKV;
  private readonly now: () => number;
  private readonly launch: DailyDate;
  private readonly launchKey: string;
  private readonly capacity: number;
  private readonly openTtl: number;
  private readonly closedTtl: number;
  private readonly log: (line: string) => void;
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inflight = new Map<string, Promise<CommunityCounts>>();
  private reads = 0;

  constructor(options: CommunityServiceOptions) {
    this.kv = options.kv;
    this.now = options.now ?? (() => Date.now());
    this.launchKey = options.launchDate ?? DEFAULT_LAUNCH_DATE;
    this.launch = resolveLaunchDate(this.launchKey);
    this.capacity = Math.max(1, options.cacheCapacity ?? 32);
    this.openTtl = options.openTtlMs ?? 5000;
    this.closedTtl = options.closedTtlMs ?? 600_000;
    this.log = options.log ?? ((line) => console.info(line));
  }

  /** Reads that reached Redis (cache hits are not counted), so tests can assert bounded cost. */
  get countReads(): number {
    return this.reads;
  }

  get cacheSize(): number {
    return this.cache.size;
  }

  /** Called after a competitive write so this instance serves the new totals immediately. */
  invalidate(date: string): void {
    this.cache.delete(date);
  }

  /** Days that exist: from the launch date to today, nothing in the future. */
  resolveDate(requested: string | null): { readonly ok: true; readonly date: string } | Extract<CommunityOutcome, { ok: false }> {
    const today = dateKeyAt(this.now());
    const date = requested ?? today;
    if (!isRealDate(date)) return { ok: false, status: 400, code: 'invalid_date', message: 'That is not a valid date.' };
    if (date > today) return { ok: false, status: 403, code: 'future_date', message: 'That day has not started yet.' };
    if (date < this.launch.key) return { ok: false, status: 404, code: 'before_launch', message: 'There was no challenge on that date.' };
    return { ok: true, date };
  }

  private deadline(date: string): number {
    return Date.parse(`${date}T00:00:00Z`) + DAY_MS;
  }

  // ---------------------------------------------------------------- reading

  async view(requested: string | null, viewer: CommunityViewer | null): Promise<CommunityOutcome> {
    const resolved = this.resolveDate(requested);
    if (!resolved.ok) return resolved;
    const { date } = resolved;
    if (viewer) {
      try {
        await this.reconcile(viewer.userId, date);
      } catch {
        this.log('[community] reconcile skipped (storage unavailable)');
      }
    }
    const counts = await this.counts(date);
    const you = viewer ? await this.contribution(viewer.userId, date) : null;
    const nowMs = this.now();
    const facts = dayFacts(date, this.launchKey);
    return {
      ok: true,
      response: {
        apiVersion: COMMUNITY_API_VERSION,
        date,
        open: nowMs < this.deadline(date),
        current: date === dateKeyAt(nowMs),
        challengeNumber: facts.challengeNumber,
        difficulty: facts.difficulty,
        participants: counts.participants,
        restorations: counts.restorations,
        restorationPercent: restorationPercent(counts.participants, counts.restorations),
        medals: counts.medals,
        viewer: viewer ? 'signed_in' : 'guest',
        you,
        serverTime: new Date(nowMs).toISOString(),
      },
    };
  }

  private async counts(date: string): Promise<CommunityCounts> {
    const hit = this.cache.get(date);
    // A cached page is fresh only while its age is within [0, ttl): a clock that moves backwards must never make an old page look new.
    const age = hit ? this.now() - hit.at : -1;
    if (hit && age >= 0 && age < hit.ttl) {
      this.cache.delete(date);
      this.cache.set(date, hit);
      return hit.counts;
    }
    const running = this.inflight.get(date);
    if (running) return running;
    const open = this.now() < this.deadline(date);
    const promise = (async () => {
      this.reads += 1;
      return readCommunityCounts(this.kv, date);
    })()
      .then((counts) => {
        this.cache.set(date, { at: this.now(), ttl: open ? this.openTtl : this.closedTtl, counts });
        while (this.cache.size > this.capacity) {
          const oldest = this.cache.keys().next();
          if (oldest.done) break;
          this.cache.delete(oldest.value);
        }
        return counts;
      })
      .finally(() => {
        this.inflight.delete(date);
      });
    this.inflight.set(date, promise);
    return promise;
  }

  /** The viewer's own part, read fresh. A winner's moves come from their own competitive entry. */
  private async contribution(userId: string, date: string): Promise<YourContribution> {
    const [rawMarker, rawEntry] = await Promise.all([this.kv.get(playerKeys.communityMarker(userId, date)), this.kv.get(playerKeys.competitive(userId, date))]);
    const state = readMarker(rawMarker);
    if (state.kind !== 'ok') return { status: 'none', medal: null, moves: null };
    const entry = readEntry(rawEntry, date);
    if (state.marker.medal && entry) return { status: 'restored', medal: entry.bestMedal, moves: entry.bestMovesUsed };
    return { status: 'participated', medal: null, moves: null };
  }

  // ---------------------------------------------------------- reconciliation

  /**
   * Brings one player's contribution for one day in line with their own records, if it is not recorded yet. Idempotent
   * and race-safe (see the file comment). Returns true when it recorded something.
   * `prefetched` lets a caller that has already read the raw records avoid reading them again.
   */
  async reconcile(userId: string, date: string, prefetched?: { readonly attempt: string | null; readonly entry: string | null }): Promise<boolean> {
    const markerKey = playerKeys.communityMarker(userId, date);
    if (readMarker(await this.kv.get(markerKey)).kind !== 'absent') return false;
    const entryKey = playerKeys.competitive(userId, date);
    const attemptKey = playerKeys.progress(userId, 'daily', `daily-${date}`);
    if (prefetched && prefetched.attempt === null && prefetched.entry === null) return false;
    const deadline = this.deadline(date);
    for (let attempt = 1; attempt <= TRANSACTION_ATTEMPTS; attempt += 1) {
      const outcome = await this.kv.transact([markerKey, entryKey, attemptKey], ([rawMarker, rawEntry, rawAttempt]): KvPlan => {
        const state = readMarker(rawMarker ?? null);
        if (state.kind !== 'absent') return null;
        const entry = readEntry(rawEntry ?? null, date);
        const change = contributionChange(date, state, { participates: attemptShowsParticipation(rawAttempt ?? null, date, deadline), medal: entry ? entry.bestMedal : null });
        if (!change) return null;
        return { writes: [{ key: markerKey, value: serializeMarker(change.marker), ttlSeconds: null }], hincrs: change.hincrs };
      });
      if (outcome === 'conflict') continue;
      if (outcome === 'committed') {
        this.invalidate(date);
        this.log(`[community] reconciled date=${date}`);
      }
      return outcome === 'committed';
    }
    return false;
  }
}
