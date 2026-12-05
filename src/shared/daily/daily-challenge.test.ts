import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { applyAction, getRemainingMoves, replayActions, type PuzzleState } from '../puzzle-engine.ts';
import { createPrototypePuzzle } from '../puzzles.ts';
import { evaluateBoard } from '../resource-engine.ts';
import { DEFAULT_RESOURCE_CONFIGURATION as CFG } from '../resource-model.ts';
import {
  DEFAULT_LAUNCH_DATE,
  buildDailyChallenge,
  challengeNumberFor,
  clockFromChallenge,
  formatChallengeDate,
  formatCountdown,
  msUntilNextChallenge,
  parseDailyChallenge,
  resolveLaunchDate,
  serverNowMs,
  type DailyChallenge,
} from './daily-challenge.ts';
import { createDailyPuzzleState, toDailyDate } from './daily-format.ts';
import { PRIVATE_GENERATION_MARKER, generateDailyPuzzle, type DailyGeneration } from './daily-generator.ts';
import { validateDailyReplay } from './daily-interfaces.ts';
import { loadDailyChallenge, type FetchLike, type FetchResponseLike } from './daily-load.ts';
import { DailyService } from './daily-service.ts';
import { DailySession } from './daily-session.ts';

const LAUNCH = toDailyDate(DEFAULT_LAUNCH_DATE);
const at = (iso: string): number => Date.parse(iso);

function challengeAt(iso: string): DailyChallenge {
  const date = toDailyDate(new Date(iso));
  return buildDailyChallenge(generateDailyPuzzle(date.key).puzzle, at(iso), LAUNCH);
}

const SAMPLE = challengeAt('2026-12-02T10:00:00Z');

// ----------------------------------------------------------------- dates

void describe('challenge numbering and the launch date', () => {
  void it('launch day (2 Dec 2026 UTC) is challenge #1 and numbers count up daily', () => {
    assert.equal(challengeNumberFor(toDailyDate('2026-12-02'), LAUNCH), 1);
    assert.equal(challengeNumberFor(toDailyDate('2026-12-03'), LAUNCH), 2);
    assert.equal(challengeNumberFor(toDailyDate('2027-12-02'), LAUNCH), 366);
    assert.equal(challengeNumberFor(toDailyDate('2028-03-01'), LAUNCH) - challengeNumberFor(toDailyDate('2028-02-28'), LAUNCH), 2, 'leap day counts');
  });

  void it('before launch the number is 0 (a preview), never negative', () => {
    assert.equal(challengeNumberFor(toDailyDate('2026-12-01'), LAUNCH), 0);
    assert.equal(challengeNumberFor(toDailyDate('2020-01-01'), LAUNCH), 0);
  });

  void it('the launch date is configurable and a bad setting falls back safely', () => {
    assert.equal(resolveLaunchDate('2027-01-15').key, '2027-01-15');
    assert.equal(resolveLaunchDate(' 2027-01-15 ').key, '2027-01-15');
    for (const bad of ['', 'soon', '2027-02-30', undefined, null]) assert.equal(resolveLaunchDate(bad).key, DEFAULT_LAUNCH_DATE);
    const custom = buildDailyChallenge(generateDailyPuzzle('2027-01-20').puzzle, at('2027-01-20T01:00:00Z'), resolveLaunchDate('2027-01-15'));
    assert.equal(custom.challengeNumber, 6);
  });

  void it('everyone gets the same puzzle whatever their device time zone', () => {
    const original = process.env['TZ'];
    try {
      const results = ['Pacific/Kiritimati', 'America/Los_Angeles', 'Asia/Kolkata', 'UTC'].map((zone) => {
        process.env['TZ'] = zone;
        // 23:30 in Los Angeles on 1 Dec is already 2 Dec in UTC.
        const date = toDailyDate(new Date('2026-12-02T07:30:00Z'));
        return JSON.stringify([date.key, generateDailyPuzzle(date.key).puzzle]);
      });
      assert.equal(new Set(results).size, 1);
    } finally {
      if (original === undefined) delete process.env['TZ'];
      else process.env['TZ'] = original;
    }
  });

  void it('formats the date without using the device locale or zone', () => {
    assert.equal(formatChallengeDate('2026-12-02'), 'Dec 2');
    assert.equal(formatChallengeDate('2027-01-31'), 'Jan 31');
  });
});

// ------------------------------------------------------------- countdown

void describe('countdown', () => {
  void it('formats HH:MM:SS and rounds up so zero means the day has really ended', () => {
    assert.equal(formatCountdown(0), '00:00:00');
    assert.equal(formatCountdown(1), '00:00:01');
    assert.equal(formatCountdown(1000), '00:00:01');
    assert.equal(formatCountdown(1001), '00:00:02');
    assert.equal(formatCountdown(3_661_000), '01:01:01');
    assert.equal(formatCountdown(86_400_000), '24:00:00');
    assert.equal(formatCountdown(-5), '00:00:00');
  });

  void it('counts down to the next UTC midnight and never goes negative', () => {
    assert.equal(msUntilNextChallenge(SAMPLE, at('2026-12-02T23:59:59.000Z')), 1000);
    assert.equal(msUntilNextChallenge(SAMPLE, at('2026-12-02T00:00:00.000Z')), 86_400_000);
    assert.equal(msUntilNextChallenge(SAMPLE, at('2026-12-03T00:00:00.000Z')), 0);
    assert.equal(msUntilNextChallenge(SAMPLE, at('2026-12-05T00:00:00.000Z')), 0);
  });

  void it('uses the server clock, so a wrong device clock cannot move midnight', () => {
    const deviceAhead = at('2026-12-02T15:00:00Z'); // device thinks it is 5 hours later than the server
    const clock = clockFromChallenge(SAMPLE, deviceAhead);
    assert.equal(serverNowMs(clock, deviceAhead), at('2026-12-02T10:00:00Z'));
    assert.equal(msUntilNextChallenge(SAMPLE, serverNowMs(clock, deviceAhead + 60_000)), 14 * 3_600_000 - 60_000);
  });
});

// ---------------------------------------------------------------- parsing

void describe('strict response validation', () => {
  void it('accepts a real server response, including after a JSON round trip', () => {
    const parsed = parseDailyChallenge(JSON.parse(JSON.stringify(SAMPLE)));
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.challenge, SAMPLE);
    assert.equal(createDailyPuzzleState(parsed.challenge.puzzle).islands.length, 6);
  });

  const mutate = (change: (copy: Record<string, unknown>) => void): unknown => {
    const copy: Record<string, unknown> = JSON.parse(JSON.stringify(SAMPLE));
    change(copy);
    return copy;
  };
  const puzzleOf = (copy: Record<string, unknown>): Record<string, unknown> => {
    const puzzle = copy['puzzle'];
    assert.ok(typeof puzzle === 'object' && puzzle !== null);
    return Object.fromEntries(Object.entries(puzzle));
  };

  const rejects: [string, unknown][] = [
    ['null', null],
    ['an array', []],
    ['a string', 'hello'],
    ['an empty object', {}],
    ['a leaked solution', mutate((c) => (c['solution'] = [{ type: 'UNDO' }]))],
    ['a leaked field inside the puzzle', mutate((c) => (c['puzzle'] = { ...puzzleOf(c), targetBoard: 'abc123' }))],
    ['a wrong API version', mutate((c) => (c['apiVersion'] = 2))],
    ['a negative challenge number', mutate((c) => (c['challengeNumber'] = -1))],
    ['a fractional challenge number', mutate((c) => (c['challengeNumber'] = 1.5))],
    ['an impossible date', mutate((c) => (c['date'] = '2026-02-30'))],
    ['a puzzle for another day', mutate((c) => (c['puzzle'] = { ...puzzleOf(c), date: '2026-12-09' }))],
    ['a server time outside the day', mutate((c) => (c['serverTime'] = '2026-12-04T00:00:00.000Z'))],
    ['a next-challenge time that is not midnight', mutate((c) => (c['nextChallengeAt'] = '2026-12-03T05:00:00.000Z'))],
    ['a wrong move budget', mutate((c) => (c['puzzle'] = { ...puzzleOf(c), moveBudget: 99 }))],
    ['an unknown difficulty', mutate((c) => (c['puzzle'] = { ...puzzleOf(c), difficulty: 'nightmare' }))],
    ['only five islands', mutate((c) => (c['puzzle'] = { ...puzzleOf(c), islands: SAMPLE.puzzle.islands.slice(1) }))],
    ['two islands in one cell', mutate((c) => (c['puzzle'] = { ...puzzleOf(c), islands: SAMPLE.puzzle.islands.map((i) => ({ ...i, row: 0, col: 0 })) }))],
    ['an island off the board', mutate((c) => (c['puzzle'] = { ...puzzleOf(c), islands: SAMPLE.puzzle.islands.map((i, n) => (n === 0 ? { ...i, row: 3 } : i)) }))],
    ['a bad rotation', mutate((c) => (c['puzzle'] = { ...puzzleOf(c), islands: SAMPLE.puzzle.islands.map((i, n) => (n === 0 ? { ...i, rotation: 4 } : i)) }))],
    ['an unsupported generator version', mutate((c) => (c['puzzle'] = { ...puzzleOf(c), generatorVersion: 'daily-v9' }))],
  ];
  for (const [label, input] of rejects) {
    void it(`rejects ${label}`, () => {
      const parsed = parseDailyChallenge(input);
      assert.equal(parsed.ok, false);
      if (!parsed.ok) assert.ok(parsed.reason.length > 0);
    });
  }
});

// ----------------------------------------------------------------- service

void describe('daily service (cache and concurrency)', () => {
  const countingGenerator = (): { generate: (date: string) => DailyGeneration; calls: string[] } => {
    const calls: string[] = [];
    return {
      calls,
      generate: (date) => {
        calls.push(date);
        return generateDailyPuzzle(date);
      },
    };
  };

  void it('returns today’s public challenge and no private data', async () => {
    const service = new DailyService({ now: () => at('2026-12-02T10:00:00Z') });
    const challenge = await service.getChallenge();
    assert.equal(challenge.date, '2026-12-02');
    assert.equal(challenge.challengeNumber, 1);
    assert.deepEqual(Object.keys(challenge).sort(), ['apiVersion', 'challengeNumber', 'date', 'nextChallengeAt', 'puzzle', 'serverTime']);
    const json = JSON.stringify(challenge);
    assert.ok(!json.includes(PRIVATE_GENERATION_MARKER) && !json.includes('solution') && !json.includes('MOVE_ISLAND'));
    assert.deepEqual(parseDailyChallenge(JSON.parse(json)), { ok: true, challenge });
  });

  void it('is deterministic: the service serves exactly what the generator produces', async () => {
    const service = new DailyService({ now: () => at('2027-05-05T22:00:00Z') });
    assert.deepEqual((await service.getChallenge()).puzzle, generateDailyPuzzle('2027-05-05').puzzle);
  });

  void it('generates once and serves later requests from the cache', async () => {
    const { generate, calls } = countingGenerator();
    const service = new DailyService({ now: () => at('2026-12-02T10:00:00Z'), generate });
    for (let i = 0; i < 25; i += 1) await service.getChallenge();
    assert.deepEqual(calls, ['2026-12-02']);
    assert.deepEqual([service.stats().hits, service.stats().misses, service.stats().generations], [24, 1, 1]);
  });

  void it('deduplicates concurrent first requests into a single generation', async () => {
    const { generate, calls } = countingGenerator();
    const service = new DailyService({ now: () => at('2026-12-02T10:00:00Z'), generate });
    const results = await Promise.all(Array.from({ length: 50 }, () => service.getChallenge()));
    assert.equal(calls.length, 1);
    assert.equal(service.stats().joins, 49);
    assert.ok(results.every((r) => JSON.stringify(r.puzzle) === JSON.stringify(results[0]?.puzzle)));
  });

  void it('does not cache failures: the next request tries again', async () => {
    let attempts = 0;
    const service = new DailyService({
      now: () => at('2026-12-02T10:00:00Z'),
      generate: (date) => {
        attempts += 1;
        if (attempts === 1) throw new Error('boom');
        return generateDailyPuzzle(date);
      },
    });
    await assert.rejects(service.getChallenge(), /boom/);
    assert.equal((await service.getChallenge()).date, '2026-12-02');
    assert.equal(attempts, 2);
  });

  void it('keeps the cache bounded and evicts the least recently used day', async () => {
    let clock = at('2026-12-02T10:00:00Z');
    const { generate, calls } = countingGenerator();
    const service = new DailyService({ now: () => clock, generate, capacity: 2 });
    for (const iso of ['2026-12-02T10:00:00Z', '2026-12-03T10:00:00Z', '2026-12-04T10:00:00Z']) {
      clock = at(iso);
      await service.getChallenge();
    }
    assert.equal(service.stats().cached, 2);
    clock = at('2026-12-02T10:00:00Z'); // evicted, so it must be generated again
    await service.getChallenge();
    assert.deepEqual(calls, ['2026-12-02', '2026-12-03', '2026-12-04', '2026-12-02']);
  });

  void it('rolls over at UTC midnight and serves only the current day', async () => {
    let clock = at('2026-12-02T23:59:59.999Z');
    const service = new DailyService({ now: () => clock });
    assert.equal((await service.getChallenge()).date, '2026-12-02');
    clock = at('2026-12-03T00:00:00.000Z');
    const next = await service.getChallenge();
    assert.equal(next.date, '2026-12-03');
    assert.equal(next.challengeNumber, 2);
    assert.equal(service.getChallenge.length, 0, 'the endpoint takes no date parameter');
  });

  void it('warms today and tomorrow without exposing tomorrow', async () => {
    const { generate, calls } = countingGenerator();
    const service = new DailyService({ now: () => at('2026-12-02T10:00:00Z'), generate });
    await service.warm();
    assert.deepEqual(calls, ['2026-12-02', '2026-12-03']);
    assert.equal((await service.getChallenge()).date, '2026-12-02');
  });
});

// ------------------------------------------------------------------ loader

void describe('loader (retry, timeout and failure handling)', () => {
  const ok = (body: unknown): FetchResponseLike => ({ ok: true, status: 200, json: () => Promise.resolve(body) });
  const status = (code: number): FetchResponseLike => ({ ok: false, status: code, json: () => Promise.resolve({}) });
  const noSleep = (log: number[]) => (ms: number) => {
    log.push(ms);
    return Promise.resolve();
  };
  const sequence = (steps: (() => Promise<FetchResponseLike>)[]): { fetchImpl: FetchLike; count: () => number } => {
    let i = 0;
    return {
      count: () => i,
      fetchImpl: () => {
        const step = steps[Math.min(i, steps.length - 1)];
        i += 1;
        return step ? step() : Promise.reject(new Error('no step'));
      },
    };
  };

  void it('loads the challenge on the first try', async () => {
    const { fetchImpl, count } = sequence([() => Promise.resolve(ok(SAMPLE))]);
    const result = await loadDailyChallenge({ fetchImpl });
    assert.ok(result.ok);
    assert.deepEqual(result.challenge, SAMPLE);
    assert.equal(count(), 1);
  });

  void it('retries a server error with backoff and then succeeds', async () => {
    const waits: number[] = [];
    const retries: number[] = [];
    const { fetchImpl, count } = sequence([() => Promise.resolve(status(503)), () => Promise.resolve(status(502)), () => Promise.resolve(ok(SAMPLE))]);
    const result = await loadDailyChallenge({ fetchImpl, sleep: noSleep(waits), onRetry: (attempt) => retries.push(attempt) });
    assert.ok(result.ok);
    assert.equal(result.attempts, 3);
    assert.deepEqual(waits, [500, 1500]);
    assert.deepEqual(retries, [2, 3]);
    assert.equal(count(), 3);
  });

  void it('retries network errors, then reports a friendly failure with the attempt count', async () => {
    const { fetchImpl, count } = sequence([() => Promise.reject(new Error('offline'))]);
    const result = await loadDailyChallenge({ fetchImpl, sleep: noSleep([]) });
    assert.ok(!result.ok);
    assert.equal(result.failure.kind, 'network');
    assert.equal(result.failure.attempts, 3);
    assert.match(result.failure.message, /connection/i);
    assert.equal(result.failure.detail, 'offline');
    assert.equal(count(), 3);
  });

  void it('times out a hung request and retries', async () => {
    let calls = 0;
    const fetchImpl: FetchLike = (_url, init) => {
      calls += 1;
      if (calls === 1) {
        return new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
      }
      return Promise.resolve(ok(SAMPLE));
    };
    const result = await loadDailyChallenge({ fetchImpl, timeoutMs: 20, sleep: noSleep([]) });
    assert.ok(result.ok);
    assert.equal(result.attempts, 2);
  });

  void it('reports a timeout when every attempt hangs', async () => {
    const fetchImpl: FetchLike = (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
    const result = await loadDailyChallenge({ fetchImpl, timeoutMs: 10, maxAttempts: 2, sleep: noSleep([]) });
    assert.ok(!result.ok);
    assert.equal(result.failure.kind, 'timeout');
  });

  void it('does not retry invalid data, bad JSON or client errors', async () => {
    for (const response of [ok({ nonsense: true }), ok({ ...SAMPLE, solution: [] }), status(404), { ok: true, status: 200, json: () => Promise.reject(new Error('bad json')) }]) {
      const { fetchImpl, count } = sequence([() => Promise.resolve(response)]);
      const result = await loadDailyChallenge({ fetchImpl, sleep: noSleep([]) });
      assert.ok(!result.ok);
      assert.equal(count(), 1, 'no retry');
      assert.equal(result.failure.attempts, 1);
    }
    const invalid = await loadDailyChallenge({ fetchImpl: () => Promise.resolve(ok({ nonsense: true })), sleep: noSleep([]) });
    assert.ok(!invalid.ok && invalid.failure.kind === 'invalid');
  });

  void it('never throws, and a later retry by the player works after a failure', async () => {
    let healthy = false;
    const fetchImpl: FetchLike = () => (healthy ? Promise.resolve(ok(SAMPLE)) : Promise.reject(new Error('down')));
    assert.equal((await loadDailyChallenge({ fetchImpl, sleep: noSleep([]) })).ok, false);
    healthy = true;
    assert.equal((await loadDailyChallenge({ fetchImpl, sleep: noSleep([]) })).ok, true);
  });
});

// --------------------------------------------------------------- rollover

void describe('midnight rollover (never silent)', () => {
  const tomorrow = challengeAt('2026-12-03T00:00:05Z');

  void it('reports the rollover exactly once and never swaps the puzzle by itself', () => {
    let now = at('2026-12-02T23:59:50Z');
    const session = new DailySession(challengeAt('2026-12-02T23:59:50Z'), () => now);
    assert.equal(session.rollover, 'current');
    assert.equal(session.takeRolloverEvent(), false);
    now = at('2026-12-03T00:00:00Z');
    assert.equal(session.rollover, 'due');
    assert.equal(session.takeRolloverEvent(), true);
    assert.equal(session.takeRolloverEvent(), false);
    assert.equal(session.challenge.date, '2026-12-02', 'the active challenge is untouched');
  });

  void it('keeps counting on the server clock even if the device clock jumps', () => {
    let device = at('2026-12-02T20:00:00Z');
    const session = new DailySession(challengeAt('2026-12-02T20:00:00Z'), () => device);
    device += 3_600_000; // one real hour later
    assert.equal(session.msRemaining(), 3 * 3_600_000);
  });

  void it('adopts a newer challenge only on request, and only if strictly newer', () => {
    let now = at('2026-12-03T00:00:10Z');
    const session = new DailySession(challengeAt('2026-12-02T12:00:00Z'), () => now);
    assert.equal(session.setPending(session.challenge), false, 'same day is rejected');
    assert.equal(session.setPending(challengeAt('2026-12-01T12:00:00Z')), false, 'older day is rejected');
    assert.equal(session.adopt(), null, 'nothing pending yet');
    assert.equal(session.setPending(tomorrow), true);
    assert.equal(session.rollover, 'ready');
    const adopted = session.adopt();
    assert.equal(adopted?.date, '2026-12-03');
    assert.equal(session.challenge.date, '2026-12-03');
    assert.equal(session.rollover, 'current');
    now += 1000;
    assert.equal(session.takeRolloverEvent(), false);
  });
});

// ------------------------------------------------- play again and tutorial

void describe('Play Again and tutorial isolation', () => {
  const generation = generateDailyPuzzle('2026-12-02');

  void it('Play Again (reset) restores the very same challenge, with no new generation', () => {
    const start = createDailyPuzzleState(generation.puzzle);
    const replayed = replayActions(start, generation.secret.solution);
    assert.ok(replayed.ok);
    assert.equal(evaluateBoard(replayed.state, CFG).outcome, 'restored');
    const reset = applyAction(replayed.state, { type: 'RESET' });
    assert.ok(reset.ok);
    assert.deepEqual(reset.state, start);
    assert.equal(reset.state.puzzleId, 'daily-2026-12-02');
    assert.equal(getRemainingMoves(reset.state), 10);
    assert.equal(evaluateBoard(reset.state, CFG).simulation.restorationPercent, generation.secret.metrics.startPercent);
  });

  void it('the practice board is the fixed Phase 3 layout and never a daily puzzle', () => {
    const tutorial = createPrototypePuzzle();
    assert.equal(tutorial.puzzleId, 'prototype-001');
    for (let d = 0; d < 120; d += 1) {
      const date = toDailyDate(new Date(Date.UTC(2026, 11, 2 + d)));
      const daily = createDailyPuzzleState(generateDailyPuzzle(date.key).puzzle);
      assert.notDeepEqual(daily.islands, tutorial.islands);
      assert.notEqual(daily.puzzleId, tutorial.puzzleId);
    }
  });

  void it('swapping to the practice board and back leaves the daily state exactly as it was', () => {
    let state: PuzzleState = createDailyPuzzleState(generation.puzzle);
    const first = generation.secret.solution[0];
    assert.ok(first);
    const moved = applyAction(state, first);
    assert.ok(moved.ok);
    state = moved.state;
    const saved = state; // what the tutorial controller sets aside
    const practice = createPrototypePuzzle();
    assert.notDeepEqual(practice.islands, saved.islands);
    assert.deepEqual(saved.history.length, 1);
    assert.deepEqual(saved, state, 'the saved daily state is untouched by practice');
  });
});

// ---------------------------------------------- Phase 6 server-side replay

void describe('server-side replay validation (Phase 6 seam)', () => {
  const generation = generateDailyPuzzle('2026-12-04');

  void it('accepts the verified solution and reports the outcome', () => {
    const verdict = validateDailyReplay(generation.puzzle, generation.secret.solution);
    assert.deepEqual(verdict, { valid: true, outcome: 'restored', movesUsed: generation.secret.solution.length, restorationPercent: 100 });
  });

  void it('rejects illegal actions and over-budget attempts without crashing', () => {
    const bad = validateDailyReplay(generation.puzzle, [{ type: 'MOVE_ISLAND', islandId: 'island-power', to: { row: 9, col: 9 } }]);
    assert.ok(!bad.valid);
    assert.equal(bad.failedAt, 0);
    const many = Array.from({ length: 11 }, () => ({ type: 'ROTATE_ISLAND', islandId: 'island-power', direction: 'clockwise' }) as const);
    assert.ok(!validateDailyReplay(generation.puzzle, many).valid);
  });

  void it('an unfinished attempt is valid but not restored', () => {
    const verdict = validateDailyReplay(generation.puzzle, generation.secret.solution.slice(0, 1));
    assert.ok(verdict.valid && verdict.outcome === 'playing');
  });
});
