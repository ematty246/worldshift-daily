import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { applyAction, type PuzzleState } from '../puzzle-engine.ts';
import { evaluateBoard } from '../resource-engine.ts';
import { DEFAULT_RESOURCE_CONFIGURATION as CFG } from '../resource-model.ts';
import { MOVE_BUDGET } from '../world-layout.ts';
import { DEFAULT_LAUNCH_DATE, buildDailyChallenge, parseDailyChallenge } from '../daily/daily-challenge.ts';
import { DAILY_DIFFICULTIES, createDailyPuzzleState, difficultyForDate, toDailyDate } from '../daily/daily-format.ts';
import { generateDailyPuzzle, DIFFICULTY_RULES, verifySolution } from '../daily/daily-generator.ts';
import { DailyService } from '../daily/daily-service.ts';
import { awardMedal, computeRating, goldDescription, medalLabel, nextMedalTarget, parseRating } from '../daily/rating.ts';
import type { FetchLike, FetchResponseLike } from '../daily/daily-load.ts';
import { handleArchiveChallenge, handleArchiveList, handlePractice } from './mode-handlers.ts';
import { loadMode } from './mode-load.ts';
import { ModeService } from './mode-service.ts';
import {
  ARCHIVE_PAGE_SIZE,
  PRACTICE_CODE_PATTERN,
  ResultLedger,
  archiveCount,
  archiveEntries,
  archiveIdentity,
  buildResult,
  checkArchiveDate,
  dailyIdentity,
  discardMessage,
  identityTitle,
  isUnfinished,
  parseArchiveChallenge,
  parseArchivePage,
  parsePracticeChallenge,
  practiceIdentity,
  practiceSeed,
} from './modes.ts';
import { generatePracticePuzzle } from './practice-generator.ts';
import { RateLimiter, TokenBuckets } from './rate-limit.ts';

const LAUNCH = toDailyDate(DEFAULT_LAUNCH_DATE); // 2026-12-02
const at = (iso: string): number => Date.parse(iso);

/** A service whose clock the test controls. */
function serviceAt(iso: string, extra: Partial<ConstructorParameters<typeof ModeService>[0]> = {}): { service: ModeService; setNow: (iso: string) => void } {
  let nowMs = at(iso);
  const service = new ModeService({ now: () => nowMs, launchDate: DEFAULT_LAUNCH_DATE, ...extra });
  return { service, setNow: (next) => (nowMs = at(next)) };
}

function jsonResponse(status: number, body: unknown): FetchResponseLike {
  return { ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) };
}

// ------------------------------------------------------------ ratings

void describe('performance ratings', () => {
  void it('gold is the proven minimum, silver adds a third of the spare moves, bronze is the budget', () => {
    const r = computeRating({ minimum: { kind: 'exact', value: 4 }, verifiedLength: 6, moveBudget: 10 });
    assert.deepEqual(r, { gold: 4, silver: 6, bronze: 10, provenOptimal: true });
  });

  void it('claims "proven optimal" only for an exact minimum', () => {
    const lower = computeRating({ minimum: { kind: 'at_least', value: 9 }, verifiedLength: 10, moveBudget: 10 });
    assert.equal(lower.provenOptimal, false);
    assert.equal(lower.gold, 10, 'gold benchmarks the best known solution when only a lower bound is proven');
    assert.ok(!/minimum|optimal/i.test(goldDescription(lower)), goldDescription(lower));
    assert.match(goldDescription(lower), /best known/);
    const exact = computeRating({ minimum: { kind: 'exact', value: 5 }, verifiedLength: 7, moveBudget: 10 });
    assert.match(goldDescription(exact), /proven minimum/);
  });

  void it('a lower bound that the verified solution already meets is a proven minimum', () => {
    const r = computeRating({ minimum: { kind: 'at_least', value: 9 }, verifiedLength: 9, moveBudget: 10 });
    assert.equal(r.provenOptimal, true);
    assert.equal(r.gold, 9);
  });

  void it('is difficulty-aware: harder puzzles are judged against their own, longer benchmark', () => {
    const easy = computeRating({ minimum: { kind: 'exact', value: 3 }, verifiedLength: 5, moveBudget: 10 });
    const hard = computeRating({ minimum: { kind: 'exact', value: 8 }, verifiedLength: 9, moveBudget: 10 });
    assert.ok(hard.gold > easy.gold);
    assert.ok(hard.silver - hard.gold <= easy.silver - easy.gold, 'less room for silver when there are fewer spare moves');
  });

  void it('thresholds are ordered and within the budget for every generated difficulty', () => {
    for (const difficulty of DAILY_DIFFICULTIES) {
      for (let i = 0; i < 12; i += 1) {
        const g = generatePracticePuzzle(difficulty, `tst${i}${difficulty.charAt(0)}x`.slice(0, 6).padEnd(6, 'a'));
        const r = g.rating;
        assert.ok(r.gold >= 1 && r.gold <= r.silver && r.silver <= r.bronze && r.bronze === MOVE_BUDGET, JSON.stringify(r));
        assert.ok(r.gold <= g.secret.verifiedSolutionLength, 'gold is never harder than the verified solution');
      }
    }
  });

  void it('awards medals at the exact thresholds', () => {
    const r = { gold: 4, silver: 6, bronze: 10, provenOptimal: true };
    assert.equal(awardMedal(r, 1), 'gold');
    assert.equal(awardMedal(r, 4), 'gold');
    assert.equal(awardMedal(r, 5), 'silver');
    assert.equal(awardMedal(r, 6), 'silver');
    assert.equal(awardMedal(r, 7), 'bronze');
    assert.equal(awardMedal(r, 10), 'bronze');
    assert.equal(medalLabel('silver'), 'Silver');
  });

  void it('degenerate hard ratings (no spare moves) still give gold for the benchmark and bronze otherwise', () => {
    const r = computeRating({ minimum: { kind: 'at_least', value: 9 }, verifiedLength: 10, moveBudget: 10 });
    assert.deepEqual([r.gold, r.silver, r.bronze], [10, 10, 10]);
    assert.equal(awardMedal(r, 10), 'gold');
  });

  void it('points the player at the next medal', () => {
    const r = { gold: 4, silver: 6, bronze: 10, provenOptimal: true };
    assert.deepEqual(nextMedalTarget(r, 'bronze'), { medal: 'silver', maxMoves: 6 });
    assert.deepEqual(nextMedalTarget(r, 'silver'), { medal: 'gold', maxMoves: 4 });
    assert.equal(nextMedalTarget(r, 'gold'), null);
    assert.deepEqual(nextMedalTarget({ gold: 4, silver: 10, bronze: 10, provenOptimal: true }, 'bronze'), { medal: 'gold', maxMoves: 4 });
  });

  void it('rejects malformed or inconsistent ratings', () => {
    assert.equal(parseRating({ gold: 4, silver: 6, bronze: 10, provenOptimal: true }, 10).ok, true);
    const bad: unknown[] = [
      null,
      [],
      { gold: 4, silver: 6, bronze: 10 },
      { gold: 4, silver: 6, bronze: 10, provenOptimal: true, solution: [] },
      { gold: 6, silver: 4, bronze: 10, provenOptimal: true },
      { gold: 4, silver: 6, bronze: 9, provenOptimal: true },
      { gold: 0, silver: 6, bronze: 10, provenOptimal: true },
      { gold: 4.5, silver: 6, bronze: 10, provenOptimal: true },
      { gold: '4', silver: 6, bronze: 10, provenOptimal: true },
    ];
    for (const input of bad) assert.equal(parseRating(input, 10).ok, false, JSON.stringify(input));
  });
});

// --------------------------------------------------------- archive rules

void describe('archive date boundaries', () => {
  const nowOnLaunchDay = at('2026-12-02T12:00:00Z');

  void it('serves only days that have ended, from launch day onward', () => {
    const now = at('2026-12-05T08:00:00Z');
    assert.equal(checkArchiveDate('2026-12-02', LAUNCH, now).ok, true);
    assert.equal(checkArchiveDate('2026-12-04', LAUNCH, now).ok, true);
    const today = checkArchiveDate('2026-12-05', LAUNCH, now);
    assert.ok(!today.ok && today.status === 409 && today.code === 'today');
  });

  void it('rejects future dates with 403', () => {
    for (const future of ['2026-12-06', '2027-01-01', '2099-12-31']) {
      const result = checkArchiveDate(future, LAUNCH, at('2026-12-05T23:59:59Z'));
      assert.ok(!result.ok && result.status === 403 && result.code === 'future', future);
    }
  });

  void it('rejects dates before the configured launch date with 404', () => {
    const result = checkArchiveDate('2026-12-01', LAUNCH, at('2026-12-05T00:00:00Z'));
    assert.ok(!result.ok && result.status === 404 && result.code === 'before_launch');
    assert.ok(!checkArchiveDate('2020-01-01', LAUNCH, at('2026-12-05T00:00:00Z')).ok);
  });

  void it('respects a different launch date', () => {
    const launch = toDailyDate('2027-03-01');
    const now = at('2027-03-10T00:00:00Z');
    assert.equal(checkArchiveDate('2027-03-01', launch, now).ok, true);
    assert.ok(!checkArchiveDate('2027-02-28', launch, now).ok);
    assert.equal(archiveCount(launch, now), 9);
  });

  void it('the day boundary is exactly UTC midnight', () => {
    const justBefore = checkArchiveDate('2026-12-02', LAUNCH, at('2026-12-02T23:59:59.999Z'));
    assert.ok(!justBefore.ok && justBefore.code === 'today');
    assert.equal(checkArchiveDate('2026-12-02', LAUNCH, at('2026-12-03T00:00:00.000Z')).ok, true);
  });

  void it('rejects malformed and non-calendar dates with 400', () => {
    for (const input of ['', 'today', '2026-13-01', '2026-02-30', '2026-1-2', '2026-12-02T00:00:00Z', ' 2026-12-02', '2026/12/02', '12-02-2026']) {
      const result = checkArchiveDate(input, LAUNCH, at('2027-01-01T00:00:00Z'));
      assert.ok(!result.ok && result.status === 400, JSON.stringify(input));
    }
  });

  void it('is empty on launch day and before launch', () => {
    assert.equal(archiveCount(LAUNCH, nowOnLaunchDay), 0);
    assert.deepEqual(archiveEntries(LAUNCH, nowOnLaunchDay, 0), []);
    assert.equal(archiveCount(LAUNCH, at('2026-11-20T00:00:00Z')), 0);
  });

  void it('lists finished days newest first with number, date and difficulty from the schedule', () => {
    const now = at('2026-12-06T09:00:00Z'); // days 2..5 are finished
    const entries = archiveEntries(LAUNCH, now, 0);
    assert.deepEqual(entries.map((e) => e.date), ['2026-12-05', '2026-12-04', '2026-12-03', '2026-12-02']);
    assert.deepEqual(entries.map((e) => e.challengeNumber), [4, 3, 2, 1]);
    for (const entry of entries) assert.equal(entry.difficulty, difficultyForDate(toDailyDate(entry.date)));
  });

  void it('pages are complete, in order and without overlap', () => {
    const now = at('2027-01-20T00:00:00Z');
    const total = archiveCount(LAUNCH, now);
    assert.equal(total, 49);
    const seen: string[] = [];
    for (let page = 0; page * ARCHIVE_PAGE_SIZE < total; page += 1) seen.push(...archiveEntries(LAUNCH, now, page).map((e) => e.date));
    assert.equal(seen.length, total);
    assert.equal(new Set(seen).size, total);
    assert.deepEqual([...seen].sort().reverse(), seen);
    assert.deepEqual(archiveEntries(LAUNCH, now, 99), []);
  });

  void it('an entry produced by the server parses; one that lists an unfinished day or the wrong difficulty does not', () => {
    const { service } = serviceAt('2026-12-06T09:00:00Z');
    const page = service.archivePage(0);
    assert.equal(parseArchivePage(JSON.parse(JSON.stringify(page))).ok, true);
    const first = page.entries[0];
    assert.ok(first);
    assert.equal(parseArchivePage({ ...page, entries: [{ ...first, date: '2026-12-06', challengeNumber: 5 }] }).ok, false, 'today is not finished');
    assert.equal(parseArchivePage({ ...page, entries: [{ ...first, difficulty: first.difficulty === 'hard' ? 'easy' : 'hard' }] }).ok, false);
    assert.equal(parseArchivePage({ ...page, extra: 1 }).ok, false);
    assert.equal(parseArchivePage({ ...page, entries: [{ ...first, solution: [] }] }).ok, false);
  });
});

void describe('archive service', () => {
  void it('replays exactly the puzzle that was the daily challenge on that day', async () => {
    const { service } = serviceAt('2026-12-09T10:00:00Z');
    const result = await service.archiveChallenge('2026-12-04');
    assert.ok(result.ok);
    const daily = new DailyService({ now: () => at('2026-12-04T15:00:00Z'), launchDate: DEFAULT_LAUNCH_DATE });
    const original = await daily.getChallenge();
    assert.deepEqual(result.challenge.puzzle, original.puzzle);
    assert.equal(result.challenge.challengeNumber, original.challengeNumber);
    assert.equal(result.challenge.challengeNumber, 3);
  });

  void it('responses carry only public fields and validate strictly', async () => {
    const { service } = serviceAt('2026-12-09T10:00:00Z');
    const result = await service.archiveChallenge('2026-12-03');
    assert.ok(result.ok);
    assert.deepEqual(Object.keys(result.challenge).sort(), ['apiVersion', 'challengeNumber', 'date', 'mode', 'puzzle', 'rating', 'serverTime']);
    const text = JSON.stringify(result.challenge);
    for (const secret of ['solution', 'worldshift-daily-private-v1', 'startBoard', 'targetBoard', 'attempts', 'minimumSolution']) assert.ok(!text.includes(secret), secret);
    const parsed = parseArchiveChallenge(JSON.parse(text));
    assert.ok(parsed.ok);
    assert.equal(parseArchiveChallenge({ ...JSON.parse(text), solution: [] }).ok, false);
    assert.equal(parseArchiveChallenge({ ...JSON.parse(text), date: '2026-12-04' }).ok, false, 'date must match the puzzle');
  });

  void it('never generates for a rejected date', async () => {
    let generated = 0;
    const { service } = serviceAt('2026-12-09T10:00:00Z', {
      generateDaily: (date) => {
        generated += 1;
        return generateDailyPuzzle(date);
      },
    });
    for (const date of ['2026-12-09', '2026-12-10', '2030-01-01', '2026-12-01', 'garbage']) {
      const result = await service.archiveChallenge(date);
      assert.equal(result.ok, false, date);
    }
    assert.equal(generated, 0);
  });

  void it('rejects tomorrow even though the daily service pre-generates it', async () => {
    const { service } = serviceAt('2026-12-09T23:59:59Z');
    const result = await service.archiveChallenge('2026-12-10');
    assert.ok(!result.ok && result.status === 403);
  });

  void it('the boundary moves with the clock: today becomes archivable after midnight', async () => {
    const { service, setNow } = serviceAt('2026-12-05T23:59:59Z');
    assert.equal((await service.archiveChallenge('2026-12-05')).ok, false);
    setNow('2026-12-06T00:00:00Z');
    assert.equal((await service.archiveChallenge('2026-12-05')).ok, true);
  });

  void it('shares one generation between concurrent requests and then serves from cache', async () => {
    let generated = 0;
    const { service } = serviceAt('2026-12-09T10:00:00Z', {
      generateDaily: (date) => {
        generated += 1;
        return generateDailyPuzzle(date);
      },
    });
    const results = await Promise.all(Array.from({ length: 6 }, () => service.archiveChallenge('2026-12-05')));
    assert.ok(results.every((r) => r.ok));
    assert.equal(generated, 1);
    await service.archiveChallenge('2026-12-05');
    assert.equal(generated, 1);
  });

  void it('warm-up pre-generates only finished days, newest first, and never before launch', async () => {
    const seen: string[] = [];
    const { service } = serviceAt('2026-12-04T10:00:00Z', {
      generateDaily: (date) => {
        seen.push(date);
        return generateDailyPuzzle(date);
      },
    });
    assert.equal(await service.warm(7), 2, 'only Dec 2 and Dec 3 have ended');
    assert.deepEqual(seen, ['2026-12-03', '2026-12-02']);
    const launchDay = serviceAt('2026-12-02T10:00:00Z');
    assert.equal(await launchDay.service.warm(7), 0, 'nothing to warm on launch day');
  });

  void it('keeps a bounded cache', async () => {
    const { service } = serviceAt('2026-12-20T10:00:00Z', { archiveCapacity: 2 });
    for (const date of ['2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']) await service.archiveChallenge(date);
    assert.equal(service.stats().archive.cached, 2);
  });
});

// ----------------------------------------------------- practice generation

function replaySolution(start: PuzzleState, solution: readonly import('../puzzle-engine.ts').PuzzleAction[]): PuzzleState {
  let state = start;
  for (const action of solution) {
    const result = applyAction(state, action);
    assert.ok(result.ok, 'solution action rejected');
    state = result.state;
  }
  return state;
}

void describe('practice generation', () => {
  void it('every difficulty is solvable within the ten-move budget, verified through the engines', () => {
    for (const difficulty of DAILY_DIFFICULTIES) {
      for (let i = 0; i < 15; i += 1) {
        const code = `p${i}k2x${i % 8}`.slice(0, 6);
        const g = generatePracticePuzzle(difficulty, code);
        const start = createDailyPuzzleState(g.puzzle);
        assert.equal(start.moveBudget, MOVE_BUDGET);
        assert.equal(evaluateBoard(start, CFG).simulation.fullyRestored, false, 'a practice puzzle never starts restored');
        assert.ok(g.secret.solution.length >= 1 && g.secret.solution.length <= MOVE_BUDGET);
        assert.equal(verifySolution(start, g.secret.solution, CFG).ok, true);
        const end = replaySolution(start, g.secret.solution);
        assert.equal(evaluateBoard(end, CFG).outcome, 'restored');
        assert.equal(g.secret.usedFallback, false);
      }
    }
  });

  void it('matches the difficulty tier by proven minimum', () => {
    for (const difficulty of DAILY_DIFFICULTIES) {
      const [lo, hi] = DIFFICULTY_RULES[difficulty].minimum;
      for (let i = 0; i < 15; i += 1) {
        const g = generatePracticePuzzle(difficulty, `m${i}q7w${i % 9}`.slice(0, 6));
        assert.ok(g.secret.minimumSolution.value >= lo && g.secret.minimumSolution.value <= hi, `${difficulty} ${JSON.stringify(g.secret.minimumSolution)}`);
      }
    }
  });

  void it('is deterministic per (difficulty, code) and varied across codes', () => {
    const a = generatePracticePuzzle('medium', 'abc234');
    const b = generatePracticePuzzle('medium', 'abc234');
    assert.deepEqual(a, b);
    const boards = new Set<string>();
    for (let i = 0; i < 40; i += 1) boards.add(JSON.stringify(generatePracticePuzzle('medium', `v${i}zz${i % 7}`.slice(0, 6)).puzzle.islands));
    assert.ok(boards.size >= 25, `only ${boards.size} distinct boards in 40 codes`);
  });

  void it('is separate from daily puzzles: ids, seeds and format cannot be confused', () => {
    const g = generatePracticePuzzle('easy', 'abc234');
    assert.equal(g.puzzle.puzzleId, 'practice-easy-abc234');
    assert.equal(g.puzzle.seed, practiceSeed('easy', 'abc234'));
    assert.ok(!g.puzzle.puzzleId.startsWith('daily-'));
    assert.ok(!g.puzzle.seed.startsWith('worldshift:daily-v1'));
    assert.equal('date' in g.puzzle, false);
    // A practice response is not a valid daily response, and a daily response is not a valid practice response.
    const practice = { apiVersion: 1, mode: 'practice', code: 'abc234', puzzle: g.puzzle, rating: g.rating };
    assert.equal(parseDailyChallenge(practice).ok, false);
    const daily = buildDailyChallenge(generateDailyPuzzle('2026-12-02').puzzle, at('2026-12-02T10:00:00Z'), LAUNCH);
    assert.equal(parsePracticeChallenge(daily).ok, false);
  });

  void it('falls back to a verified puzzle when generation cannot succeed', () => {
    for (const difficulty of DAILY_DIFFICULTIES) {
      const g = generatePracticePuzzle(difficulty, 'abc234', { maxAttempts: 0 });
      assert.equal(g.secret.usedFallback, true);
      assert.equal(verifySolution(createDailyPuzzleState(g.puzzle), g.secret.solution, CFG).ok, true);
    }
  });

  void it('serves the same board for a code, which is what Play Again relies on', async () => {
    const { service } = serviceAt('2026-12-09T10:00:00Z');
    const first = await service.practice('hard', null, 'u1');
    assert.ok(first.ok);
    const again = await service.practice('hard', first.challenge.code, 'u1');
    assert.ok(again.ok);
    assert.deepEqual(again.challenge, first.challenge);
  });
});

void describe('practice service', () => {
  void it('mints valid, distinct codes and only public fields', async () => {
    const { service } = serviceAt('2026-12-09T10:00:00Z');
    const codes = new Set<string>();
    for (let i = 0; i < 10; i += 1) {
      const r = await service.practice('easy', null, `user${i}`);
      assert.ok(r.ok);
      assert.match(r.challenge.code, PRACTICE_CODE_PATTERN);
      codes.add(r.challenge.code);
      assert.deepEqual(Object.keys(r.challenge).sort(), ['apiVersion', 'code', 'mode', 'puzzle', 'rating']);
      const text = JSON.stringify(r.challenge);
      for (const secret of ['solution', 'worldshift-daily-private-v1', 'minimumSolution', 'startBoard']) assert.ok(!text.includes(secret), secret);
      assert.equal(parsePracticeChallenge(JSON.parse(text)).ok, true);
    }
    assert.ok(codes.size >= 9);
  });

  void it('rejects a malformed code', async () => {
    const { service } = serviceAt('2026-12-09T10:00:00Z');
    for (const code of ['x', 'ABC234', 'abc23', 'abc2345', 'abc 23', 'abcil0', '../../1']) {
      const r = await service.practice('easy', code, 'u');
      assert.ok(!r.ok && r.status === 400, code);
    }
  });

  void it('limits how fast one player can generate, without affecting others, and refills over time', async () => {
    let nowMs = at('2026-12-09T10:00:00Z');
    const limiter = new RateLimiter({ capacity: 3, refillPerSecond: 1, now: () => nowMs }, { capacity: 100, refillPerSecond: 100, now: () => nowMs });
    let generated = 0;
    const { service } = serviceAt('2026-12-09T10:00:00Z', {
      limiter,
      generatePractice: (difficulty, code) => {
        generated += 1;
        return generatePracticePuzzle(difficulty, code);
      },
    });
    for (let i = 0; i < 3; i += 1) assert.ok((await service.practice('easy', null, 'greedy')).ok);
    const blocked = await service.practice('easy', null, 'greedy');
    assert.ok(!blocked.ok && blocked.status === 429 && (blocked.retryAfterSeconds ?? 0) >= 1);
    assert.equal(generated, 3, 'a rate-limited request does no generation work');
    assert.ok((await service.practice('easy', null, 'someone-else')).ok);
    nowMs += 2000;
    assert.ok((await service.practice('easy', null, 'greedy')).ok, 'tokens refill');
  });

  void it('applies a global cap across all players', async () => {
    const nowMs = at('2026-12-09T10:00:00Z');
    const limiter = new RateLimiter({ capacity: 10, refillPerSecond: 10, now: () => nowMs }, { capacity: 4, refillPerSecond: 0.1, now: () => nowMs });
    const { service } = serviceAt('2026-12-09T10:00:00Z', { limiter });
    let ok = 0;
    let limited = 0;
    for (let i = 0; i < 8; i += 1) {
      const r = await service.practice('easy', null, `player${i}`);
      if (r.ok) ok += 1;
      else if (r.status === 429) limited += 1;
    }
    assert.equal(ok, 4);
    assert.equal(limited, 4);
  });

  void it('shares one generation for concurrent requests for a code and bounds the cache', async () => {
    let generated = 0;
    const { service } = serviceAt('2026-12-09T10:00:00Z', {
      practiceCapacity: 3,
      generatePractice: (difficulty, code) => {
        generated += 1;
        return generatePracticePuzzle(difficulty, code);
      },
    });
    await Promise.all(Array.from({ length: 5 }, () => service.getPractice('easy', 'abc234')));
    assert.equal(generated, 1);
    for (const code of ['bcd234', 'cde234', 'def234', 'efg234']) await service.getPractice('easy', code);
    assert.equal(service.stats().practiceCached, 3);
  });

  void it('does not cache a failed generation', async () => {
    let calls = 0;
    const { service } = serviceAt('2026-12-09T10:00:00Z', {
      generatePractice: (difficulty, code) => {
        calls += 1;
        if (calls === 1) throw new Error('boom');
        return generatePracticePuzzle(difficulty, code);
      },
    });
    await assert.rejects(service.getPractice('easy', 'abc234'));
    await service.getPractice('easy', 'abc234');
    assert.equal(calls, 2);
  });

  void it('default codes use the full alphabet safely', async () => {
    const { service } = serviceAt('2026-12-09T10:00:00Z', {
      limiter: new RateLimiter({ capacity: 1000, refillPerSecond: 1000 }, { capacity: 1000, refillPerSecond: 1000 }),
      generatePractice: (difficulty, code) => generatePracticePuzzle(difficulty, code, { maxAttempts: 0 }),
    });
    for (let i = 0; i < 100; i += 1) {
      const r = await service.practice('easy', null, 'k');
      assert.ok(r.ok);
      assert.match(r.challenge.code, PRACTICE_CODE_PATTERN);
    }
  });
});

void describe('rate limiter', () => {
  void it('bounds the number of tracked keys', () => {
    const buckets = new TokenBuckets({ capacity: 2, refillPerSecond: 1, maxKeys: 5 });
    for (let i = 0; i < 50; i += 1) buckets.take(`k${i}`);
    assert.equal(buckets.size, 5);
  });

  void it('refills at the configured rate and reports how long to wait', () => {
    let nowMs = 0;
    const buckets = new TokenBuckets({ capacity: 2, refillPerSecond: 0.5, now: () => nowMs });
    assert.ok(buckets.take('a').ok);
    assert.ok(buckets.take('a').ok);
    const denied = buckets.take('a');
    assert.ok(!denied.ok && denied.retryAfterMs === 2000);
    nowMs = 1000;
    assert.equal(buckets.take('a').ok, false);
    nowMs = 2000;
    assert.equal(buckets.take('a').ok, true);
  });
});

// ------------------------------------------------------------ handlers

void describe('request handlers', () => {
  void it('practice: rejects an unknown difficulty and ignores any date', async () => {
    const { service } = serviceAt('2026-12-09T10:00:00Z');
    for (const difficulty of [undefined, null, '', 'impossible', 'EASY', 'easy;drop']) {
      const r = await handlePractice(service, { difficulty }, 'u');
      assert.equal(r.status, 400, String(difficulty));
    }
    const ok = await handlePractice(service, { difficulty: 'easy' }, 'u');
    assert.equal(ok.status, 200);
    assert.equal(ok.headers?.['Cache-Control'], 'no-store');
  });

  void it('practice: a rate limit is a 429 with Retry-After', async () => {
    const nowMs = at('2026-12-09T10:00:00Z');
    const limiter = new RateLimiter({ capacity: 1, refillPerSecond: 0.1, now: () => nowMs }, { capacity: 10, refillPerSecond: 10, now: () => nowMs });
    const { service } = serviceAt('2026-12-09T10:00:00Z', { limiter });
    assert.equal((await handlePractice(service, { difficulty: 'easy' }, 'u')).status, 200);
    const limited = await handlePractice(service, { difficulty: 'easy' }, 'u');
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers?.['Retry-After']) >= 1);
  });

  void it('archive list: validates the page number', async () => {
    const { service } = serviceAt('2026-12-09T10:00:00Z');
    for (const page of ['-1', 'abc', '1.5', '1e3', '999999', ' 1']) assert.equal((await handleArchiveList(service, page)).status, 400, page);
    assert.equal((await handleArchiveList(service, undefined)).status, 200);
    assert.equal((await handleArchiveList(service, '0')).status, 200);
    assert.equal((await handleArchiveList(service, '5')).status, 404);
  });

  void it('archive list: an empty archive (launch day) is a normal, empty first page', async () => {
    const { service } = serviceAt('2026-12-02T10:00:00Z');
    const r = await handleArchiveList(service, undefined);
    assert.equal(r.status, 200);
    const parsed = parseArchivePage(JSON.parse(JSON.stringify(r.body)));
    assert.ok(parsed.ok);
    assert.equal(parsed.value.total, 0);
    assert.deepEqual(parsed.value.entries, []);
  });

  void it('archive puzzle: maps every rejection to the right status', async () => {
    const { service } = serviceAt('2026-12-09T10:00:00Z');
    assert.equal((await handleArchiveChallenge(service, '2026-12-05')).status, 200);
    assert.equal((await handleArchiveChallenge(service, '2026-12-09')).status, 409);
    assert.equal((await handleArchiveChallenge(service, '2026-12-10')).status, 403);
    assert.equal((await handleArchiveChallenge(service, '2026-11-30')).status, 404);
    assert.equal((await handleArchiveChallenge(service, 'nope')).status, 400);
    const body = (await handleArchiveChallenge(service, '2026-12-10')).body;
    assert.ok(JSON.stringify(body).includes('not happened yet'));
    assert.ok(!JSON.stringify(body).includes('puzzle'), 'a rejection reveals nothing about the puzzle');
  });
});

// ---------------------------------------------------- the daily endpoint

void describe('daily challenge medal thresholds', () => {
  void it('the rated daily response validates, and the unrated one still does (older server)', async () => {
    const service = new DailyService({ now: () => at('2026-12-02T10:00:00Z'), launchDate: DEFAULT_LAUNCH_DATE });
    const rated = await service.getRatedChallenge();
    const parsed = parseDailyChallenge(JSON.parse(JSON.stringify(rated)));
    assert.ok(parsed.ok);
    assert.ok(parsed.challenge.rating);
    const plain = await service.getChallenge();
    assert.equal(Object.keys(plain).includes('rating'), false, 'the plain challenge is unchanged');
    assert.equal(parseDailyChallenge(JSON.parse(JSON.stringify(plain))).ok, true);
    assert.equal(parseDailyChallenge({ ...JSON.parse(JSON.stringify(rated)), rating: { gold: 1 } }).ok, false);
    assert.equal(parseDailyChallenge({ ...JSON.parse(JSON.stringify(rated)), solution: [] }).ok, false);
  });
});

// ------------------------------------------------- results and switching

void describe('mode results are strictly separated', () => {
  const daily = dailyIdentity(buildDailyChallenge(generateDailyPuzzle('2026-12-02').puzzle, at('2026-12-02T10:00:00Z'), LAUNCH));

  void it('a medal is earned only by restoring the world', () => {
    const rated = { ...daily, rating: { gold: 4, silver: 6, bronze: 10, provenOptimal: true } };
    assert.equal(buildResult(rated, 'restored', 4, 10, 100).medal, 'gold');
    assert.equal(buildResult(rated, 'restored', 8, 10, 100).medal, 'bronze');
    assert.equal(buildResult(rated, 'moves_exhausted', 10, 10, 80).medal, null);
    assert.equal(buildResult({ ...rated, rating: null }, 'restored', 4, 10, 100).medal, null, 'no rating, no medal');
  });

  void it('daily, archive and practice results never mix, even for the same puzzle id', () => {
    const ledger = new ResultLedger();
    const rated = { gold: 4, silver: 6, bronze: 10, provenOptimal: true };
    const archive = archiveIdentity({
      apiVersion: 1,
      mode: 'archive',
      challengeNumber: 1,
      date: '2026-12-02',
      puzzle: generateDailyPuzzle('2026-12-02').puzzle,
      rating: rated,
      serverTime: '2026-12-09T00:00:00.000Z',
    });
    const practice = practiceIdentity({ apiVersion: 1, mode: 'practice', code: 'abc234', puzzle: generatePracticePuzzle('easy', 'abc234').puzzle, rating: rated });
    assert.equal(archive.puzzleId, daily.puzzleId, 'an archive replay is the same puzzle as the daily one');

    assert.ok(ledger.record(buildResult(archive, 'restored', 5, 10, 100)));
    assert.equal(ledger.best('archive', daily.puzzleId)?.movesUsed, 5);
    assert.equal(ledger.best('daily', daily.puzzleId), null, 'an archive replay is not a daily result');
    assert.equal(ledger.count('daily'), 0);

    assert.ok(ledger.record(buildResult({ ...daily, rating: rated }, 'restored', 4, 10, 100)));
    assert.equal(ledger.best('daily', daily.puzzleId)?.movesUsed, 4);
    assert.equal(ledger.best('archive', daily.puzzleId)?.movesUsed, 5);

    assert.ok(ledger.record(buildResult(practice, 'restored', 3, 10, 100)));
    assert.equal(ledger.count('practice'), 1);
    assert.equal(ledger.count('daily'), 1);
    assert.equal(ledger.count('archive'), 1);
    assert.equal(ledger.best('practice', daily.puzzleId), null);
  });

  void it('refuses a result filed under the wrong mode or with impossible moves', () => {
    const ledger = new ResultLedger();
    const practiceResult = { mode: 'practice', puzzleId: 'practice-easy-abc234', difficulty: 'easy', outcome: 'restored', movesUsed: 3, moveBudget: 10, percent: 100, medal: 'gold' } as const;
    assert.equal(ledger.record({ ...practiceResult, mode: 'daily' }), false, 'a practice puzzle cannot be a daily result');
    assert.equal(ledger.record({ ...practiceResult, mode: 'archive' }), false);
    assert.equal(ledger.record({ ...practiceResult, puzzleId: 'daily-2026-12-02' }), false, 'a daily puzzle cannot be a practice result');
    assert.equal(ledger.record({ ...practiceResult, movesUsed: 0 }), false);
    assert.equal(ledger.record({ ...practiceResult, movesUsed: 11 }), false);
    assert.equal(ledger.record(practiceResult), true);
  });

  void it('best attempt is the fewest moves and failed attempts never count as best', () => {
    const ledger = new ResultLedger();
    const base = { mode: 'archive', puzzleId: 'daily-2026-12-02', difficulty: 'medium', moveBudget: 10, percent: 100 } as const;
    ledger.record({ ...base, outcome: 'moves_exhausted', movesUsed: 10, percent: 70, medal: null });
    assert.equal(ledger.best('archive', base.puzzleId), null);
    ledger.record({ ...base, outcome: 'restored', movesUsed: 8, medal: 'bronze' });
    ledger.record({ ...base, outcome: 'restored', movesUsed: 6, medal: 'silver' });
    ledger.record({ ...base, outcome: 'restored', movesUsed: 7, medal: 'bronze' });
    assert.equal(ledger.best('archive', base.puzzleId)?.movesUsed, 6);
    assert.equal(ledger.attempts('archive', base.puzzleId).length, 4);
  });
});

void describe('switching modes', () => {
  const fresh = createDailyPuzzleState(generateDailyPuzzle('2026-12-02').puzzle);

  void it('only a started, unfinished puzzle needs confirmation', () => {
    assert.equal(isUnfinished(fresh, 'playing'), false, 'untouched board');
    const move = fresh.islands[0];
    assert.ok(move);
    const rotated = applyAction(fresh, { type: 'ROTATE_ISLAND', islandId: move.id, direction: 'clockwise' });
    assert.ok(rotated.ok);
    assert.equal(isUnfinished(rotated.state, 'playing'), true);
    assert.equal(isUnfinished(rotated.state, 'restored'), false, 'a finished puzzle is not discarded progress');
    assert.equal(isUnfinished(rotated.state, 'moves_exhausted'), false);
  });

  void it('the confirmation names what is being left and where the player is going', () => {
    const daily = dailyIdentity(buildDailyChallenge(generateDailyPuzzle('2026-12-02').puzzle, at('2026-12-02T10:00:00Z'), LAUNCH));
    assert.match(discardMessage(daily, { mode: 'practice', difficulty: 'easy' }), /today’s puzzle.*practice/);
    assert.match(discardMessage(daily, { mode: 'archive', date: '2026-12-02' }), /archive/);
    const practice = practiceIdentity({ apiVersion: 1, mode: 'practice', code: 'abc234', puzzle: generatePracticePuzzle('easy', 'abc234').puzzle, rating: { gold: 3, silver: 5, bronze: 10, provenOptimal: true } });
    assert.match(discardMessage(practice, { mode: 'daily' }), /this practice puzzle.*Today’s Challenge/);
    assert.match(discardMessage(practice, { mode: 'daily' }), /isn’t saved/);
  });

  void it('names the puzzle in the header for each mode', () => {
    const daily = dailyIdentity(buildDailyChallenge(generateDailyPuzzle('2026-12-02').puzzle, at('2026-12-02T10:00:00Z'), LAUNCH));
    assert.deepEqual(identityTitle(daily), { title: 'Daily #1', detail: '· Dec 2' });
    assert.deepEqual(identityTitle({ ...daily, mode: 'archive', challengeNumber: 3, date: '2026-12-04' }), { title: 'Archive #3', detail: '· Dec 4' });
    assert.deepEqual(identityTitle({ ...daily, mode: 'practice', challengeNumber: null, date: null, code: 'abc234' }), { title: 'Practice', detail: '· ABC234' });
    assert.equal(identityTitle({ ...daily, challengeNumber: 0 }).title, 'Daily preview');
  });
});

// ------------------------------------------------------------- loader

void describe('mode loader', () => {
  const instant = (): Promise<void> => Promise.resolve();
  const respond = (count: () => void, response: FetchResponseLike): Promise<FetchResponseLike> => {
    count();
    return Promise.resolve(response);
  };
  const parse = (input: unknown): { ok: true; value: unknown } => ({ ok: true, value: input });

  void it('loads and validates', async () => {
    const fetchImpl: FetchLike = () => Promise.resolve(jsonResponse(200, { a: 1 }));
    const r = await loadMode({ fetchImpl, url: '/x', parse });
    assert.ok(r.ok && r.attempts === 1);
  });

  void it('retries a server error once, then succeeds', async () => {
    let calls = 0;
    const fetchImpl: FetchLike = () => Promise.resolve(++calls === 1 ? jsonResponse(503, {}) : jsonResponse(200, { a: 1 }));
    const r = await loadMode({ fetchImpl, url: '/x', parse, sleep: instant });
    assert.ok(r.ok && r.attempts === 2);
  });

  void it('retries network errors and gives a friendly failure when they persist', async () => {
    let calls = 0;
    const fetchImpl: FetchLike = () => {
      calls += 1;
      return Promise.reject(new Error('offline'));
    };
    const r = await loadMode({ fetchImpl, url: '/x', parse, sleep: instant, maxAttempts: 3 });
    assert.ok(!r.ok);
    assert.equal(calls, 3);
    assert.equal(r.failure.kind, 'network');
    assert.ok(!r.failure.message.includes('offline'), 'technical detail is not the player-facing message');
  });

  void it('does not retry a rejection and shows the server’s own explanation', async () => {
    let calls = 0;
    const fetchImpl: FetchLike = () => respond(() => { calls += 1; }, jsonResponse(403, { status: 'error', message: 'That challenge has not happened yet.' }));
    const r = await loadMode({ fetchImpl, url: '/x', parse, sleep: instant });
    assert.ok(!r.ok);
    assert.equal(calls, 1);
    assert.equal(r.failure.kind, 'rejected');
    assert.equal(r.failure.message, 'That challenge has not happened yet.');
  });

  void it('does not retry a rate limit', async () => {
    let calls = 0;
    const fetchImpl: FetchLike = () => respond(() => { calls += 1; }, jsonResponse(429, { status: 'error', message: 'Slow down.' }));
    const r = await loadMode({ fetchImpl, url: '/x', parse, sleep: instant });
    assert.ok(!r.ok && r.failure.kind === 'rate_limited' && r.failure.message === 'Slow down.');
    assert.equal(calls, 1);
  });

  void it('refuses invalid data without retrying', async () => {
    let calls = 0;
    const fetchImpl: FetchLike = () => respond(() => { calls += 1; }, jsonResponse(200, { nope: true }));
    const r = await loadMode({ fetchImpl, url: '/x', parse: () => ({ ok: false, reason: 'bad' }), sleep: instant });
    assert.ok(!r.ok && r.failure.kind === 'invalid' && r.failure.detail === 'bad');
    assert.equal(calls, 1);
  });

  void it('times out a hung request', async () => {
    const fetchImpl: FetchLike = (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
    const r = await loadMode({ fetchImpl, url: '/x', parse, timeoutMs: 20, maxAttempts: 1 });
    assert.ok(!r.ok && r.failure.kind === 'timeout');
  });

  void it('ignores an oversized or non-string server message', async () => {
    const fetchImpl: FetchLike = () => Promise.resolve(jsonResponse(400, { message: 'x'.repeat(500) }));
    const r = await loadMode({ fetchImpl, url: '/x', parse });
    assert.ok(!r.ok && r.failure.message === 'That puzzle cannot be loaded.');
  });
});
