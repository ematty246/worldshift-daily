import { DEFAULT_LAUNCH_DATE, challengeNumberFor, resolveLaunchDate } from '../daily/daily-challenge.ts';
import { toDailyDate, type DailyDate, type DailyDifficulty } from '../daily/daily-format.ts';
import { generateDailyPuzzle, type DailyGeneration } from '../daily/daily-generator.ts';
import { DailyService } from '../daily/daily-service.ts';
import { computeRating } from '../daily/rating.ts';
import { MOVE_BUDGET } from '../world-layout.ts';
import {
  ARCHIVE_PAGE_SIZE,
  MODE_API_VERSION,
  PRACTICE_CODE_ALPHABET,
  PRACTICE_CODE_LENGTH,
  PRACTICE_CODE_PATTERN,
  archiveCount,
  archiveEntries,
  checkArchiveDate,
  practiceId,
  type ArchiveChallenge,
  type ArchivePage,
  type PracticeChallenge,
} from './modes.ts';
import { generatePracticePuzzle, type PracticeGeneration } from './practice-generator.ts';
import { RateLimiter, type RateSubject } from './rate-limit.ts';

/**
 * SERVER-ONLY service for the archive and practice modes (Phase 5.3).
 *
 * - Archive: reuses the deterministic daily generator through its own bounded
 *   LRU cache (with in-flight de-duplication). It serves only days that have
 *   ended and began on or after the launch date, so a future puzzle can never
 *   be requested, and today's stays with the daily endpoint.
 * - Practice: unlimited generated puzzles, a separate bounded cache, and a
 *   rate limiter (per player plus global) so generation cannot be abused.
 * - Solutions stay in the cached generations (for Phase 6 validation) and
 *   never appear in a response.
 */

export type ArchiveResult =
  | { readonly ok: true; readonly challenge: ArchiveChallenge }
  | { readonly ok: false; readonly status: 400 | 403 | 404 | 409; readonly code: string; readonly message: string }
  | { readonly ok: false; readonly status: 429; readonly code: string; readonly message: string; readonly retryAfterSeconds: number };

export type PracticeResult =
  | { readonly ok: true; readonly challenge: PracticeChallenge }
  | { readonly ok: false; readonly status: 400 | 429; readonly code: string; readonly message: string; readonly retryAfterSeconds?: number };

export type ModeServiceOptions = {
  readonly now?: () => number;
  readonly launchDate?: string | null;
  readonly archiveCapacity?: number;
  readonly practiceCapacity?: number;
  /** Injectable for tests. */
  readonly generateDaily?: (date: string) => DailyGeneration | Promise<DailyGeneration>;
  readonly generatePractice?: (difficulty: DailyDifficulty, code: string) => PracticeGeneration;
  readonly randomCode?: () => string;
  readonly limiter?: RateLimiter;
  /** Archive puzzle requests (Phase 6A). */
  readonly archiveLimiter?: RateLimiter;
};

/**
 * Per player: a burst of 8 new puzzles, then one every 2 seconds. Overall: a burst of 60, then 20 per second.
 * Anonymous (logged-out) players additionally share a pool of 30, then 5 per second.
 */
export function defaultPracticeLimiter(now: () => number): RateLimiter {
  return new RateLimiter(
    { capacity: 8, refillPerSecond: 0.5, maxKeys: 2000, now },
    { capacity: 60, refillPerSecond: 20, now },
    { capacity: 30, refillPerSecond: 5, now },
  );
}

/**
 * Archive puzzles (a cold day costs about a second of generation): per player a burst of 10, then one every
 * 2 seconds; overall a burst of 40, then 8 per second; anonymous players share 20, then 2 per second.
 * The archive list is pure date arithmetic and is not limited.
 */
export function defaultArchiveLimiter(now: () => number): RateLimiter {
  return new RateLimiter(
    { capacity: 10, refillPerSecond: 0.5, maxKeys: 2000, now },
    { capacity: 40, refillPerSecond: 8, now },
    { capacity: 20, refillPerSecond: 2, now },
  );
}

function limited(retryAfterMs: number, message: string): { readonly ok: false; readonly status: 429; readonly code: string; readonly message: string; readonly retryAfterSeconds: number } {
  return { ok: false, status: 429, code: 'rate_limited', message, retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)) };
}

function randomCodeDefault(): string {
  const bytes = new Uint8Array(PRACTICE_CODE_LENGTH);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => PRACTICE_CODE_ALPHABET.charAt(byte % PRACTICE_CODE_ALPHABET.length)).join('');
}

export class ModeService {
  private readonly now: () => number;
  private readonly launch: DailyDate;
  private readonly archiveGenerations: DailyService;
  private readonly practiceCache = new Map<string, PracticeGeneration>();
  private readonly practiceInflight = new Map<string, Promise<PracticeGeneration>>();
  private readonly practiceCapacity: number;
  private readonly generatePractice: (difficulty: DailyDifficulty, code: string) => PracticeGeneration;
  private readonly randomCode: () => string;
  private readonly limiter: RateLimiter;
  private readonly archiveLimiter: RateLimiter;
  private practiceGenerations = 0;

  constructor(options: ModeServiceOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.launch = resolveLaunchDate(options.launchDate ?? DEFAULT_LAUNCH_DATE);
    this.archiveGenerations = new DailyService({
      now: this.now,
      launchDate: options.launchDate ?? null,
      capacity: options.archiveCapacity ?? 32,
      generate: options.generateDaily ?? ((date) => generateDailyPuzzle(date)),
    });
    this.practiceCapacity = Math.max(1, options.practiceCapacity ?? 64);
    this.generatePractice = options.generatePractice ?? ((difficulty, code) => generatePracticePuzzle(difficulty, code));
    this.randomCode = options.randomCode ?? randomCodeDefault;
    this.limiter = options.limiter ?? defaultPracticeLimiter(this.now);
    this.archiveLimiter = options.archiveLimiter ?? defaultArchiveLimiter(this.now);
  }

  get launchDate(): DailyDate {
    return this.launch;
  }

  stats(): { readonly archive: ReturnType<DailyService['stats']>; readonly practiceCached: number; readonly practiceGenerations: number } {
    return { archive: this.archiveGenerations.stats(), practiceCached: this.practiceCache.size, practiceGenerations: this.practiceGenerations };
  }

  // ---------------------------------------------------------------- archive

  /** `page` must be a non-negative integer; anything else is the caller's 400. */
  archivePage(page: number): ArchivePage {
    const nowMs = this.now();
    return {
      apiVersion: MODE_API_VERSION,
      mode: 'archive',
      page,
      pageSize: ARCHIVE_PAGE_SIZE,
      total: archiveCount(this.launch, nowMs),
      entries: archiveEntries(this.launch, nowMs, page),
      serverTime: new Date(nowMs).toISOString(),
    };
  }

  /**
   * One finished day. Player requests pass the `subject` they are charged to (built from the trusted request
   * context); server-internal calls omit it. Malformed and out-of-range dates are refused before any charge.
   */
  async archiveChallenge(dateKey: string, subject?: RateSubject): Promise<ArchiveResult> {
    const nowMs = this.now();
    const check = checkArchiveDate(dateKey, this.launch, nowMs);
    if (!check.ok) return { ok: false, status: check.status, code: check.code, message: check.message };
    if (subject) {
      const decision = this.archiveLimiter.take(subject);
      if (!decision.ok) return limited(decision.retryAfterMs, 'You are opening archived challenges very quickly. Please wait a moment.');
    }
    const { puzzle, secret } = await this.archiveGenerations.getGeneration(check.date.key);
    return {
      ok: true,
      challenge: {
        apiVersion: MODE_API_VERSION,
        mode: 'archive',
        challengeNumber: challengeNumberFor(toDailyDate(puzzle.date), this.launch),
        date: puzzle.date,
        puzzle,
        rating: computeRating({ minimum: secret.minimumSolution, verifiedLength: secret.verifiedSolutionLength, moveBudget: MOVE_BUDGET }),
        serverTime: new Date(nowMs).toISOString(),
      },
    };
  }

  /** Private verified generation reused by server-only clue computation. */
  getArchiveGeneration(dateKey: string): Promise<DailyGeneration> {
    return this.archiveGenerations.getGeneration(dateKey);
  }

  /**
   * Pre-generates the most recent archived days (yesterday and back) so the top of the archive opens
   * instantly. Neighbouring days share most of their repeat-history work, so only the first is slow.
   * Runs one day at a time, yielding between days; never throws.
   */
  async warm(days = 7): Promise<number> {
    const nowMs = this.now();
    const today = toDailyDate(new Date(nowMs));
    const count = Math.min(days, archiveCount(this.launch, nowMs));
    let warmed = 0;
    for (let back = 1; back <= count; back += 1) {
      await this.archiveGenerations.getGeneration(toDailyDate(new Date((today.dayNumber - back) * 86_400_000)).key);
      warmed += 1;
    }
    return warmed;
  }

  // --------------------------------------------------------------- practice

  /**
   * A practice puzzle for `difficulty`. A `code` replays a specific puzzle
   * (used by Play Again); without one the server mints a fresh code.
   * Every request spends a rate-limit token, cached or not.
   */
  async practice(difficulty: DailyDifficulty, code: string | null, subject: string | RateSubject): Promise<PracticeResult> {
    if (code !== null && !PRACTICE_CODE_PATTERN.test(code)) return { ok: false, status: 400, code: 'invalid_code', message: 'That practice code is not valid.' };
    const decision = this.limiter.take(subject);
    if (!decision.ok) return limited(decision.retryAfterMs, 'You are generating puzzles very quickly. Please wait a moment.');
    const chosen = code ?? this.randomCode();
    const generation = await this.getPractice(difficulty, chosen);
    return { ok: true, challenge: { apiVersion: MODE_API_VERSION, mode: 'practice', code: chosen, puzzle: generation.puzzle, rating: generation.rating } };
  }

  /** Full generation (private solution included) for server code such as Phase 6 validation. */
  getPractice(difficulty: DailyDifficulty, code: string): Promise<PracticeGeneration> {
    const id = practiceId(difficulty, code);
    const cached = this.practiceCache.get(id);
    if (cached) {
      this.practiceCache.delete(id);
      this.practiceCache.set(id, cached);
      return Promise.resolve(cached);
    }
    const running = this.practiceInflight.get(id);
    if (running) return running;
    const promise = Promise.resolve()
      .then(() => {
        this.practiceGenerations += 1;
        return this.generatePractice(difficulty, code);
      })
      .then((generation) => {
        this.practiceCache.set(id, generation);
        while (this.practiceCache.size > this.practiceCapacity) {
          const oldest = this.practiceCache.keys().next();
          if (oldest.done) break;
          this.practiceCache.delete(oldest.value);
        }
        return generation;
      })
      .finally(() => {
        this.practiceInflight.delete(id);
      });
    this.practiceInflight.set(id, promise);
    return promise;
  }
}
