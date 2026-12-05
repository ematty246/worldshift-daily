import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { generateDailyPuzzle, type DailyGeneration } from '../daily/daily-generator.ts';
import { DailyService } from '../daily/daily-service.ts';
import { awardMedal, computeRating } from '../daily/rating.ts';
import { ModeService } from '../modes/mode-service.ts';
import { RateLimiter } from '../modes/rate-limit.ts';
import type { ContextSnapshot, IdentitySource } from '../player/identity.ts';
import type { PuzzleAction } from '../puzzle-engine.ts';
import { MOVE_BUDGET } from '../world-layout.ts';
import { newOpId, parseProgressResponse, parseSaveResponse, verificationView, type CompetitiveView, type SaveRequest, type SavedAction } from './progress.ts';
import { handleLoadProgress, handleSaveProgress, type ProgressHandlerDeps } from './progress-handlers.ts';
import { ProgressService, SCORE_MOVE_WEIGHT, competitionDeadline, competitiveScore } from './progress-service.ts';
import { MemoryProgressKV } from './progress-store.ts';
import { createPuzzleSource } from './puzzle-source.ts';

/** Phase 6C: server-authoritative competitive daily results. */

const LAUNCH = '2026-12-02';
const ALICE = 't2_alice01';
const BOB = 't2_bob02';
const DAY = '2026-12-09';
const ID = `daily-${DAY}`;
const ENTRY_KEY = (user: string, date = DAY): string => `ws:v1:player:${user}:competitive:daily:${date}`;

const generations = new Map<string, DailyGeneration>();
function cachedDaily(date: string): DailyGeneration {
  const hit = generations.get(date);
  if (hit) return hit;
  const made = generateDailyPuzzle(date);
  generations.set(date, made);
  return made;
}

function toSaved(actions: readonly PuzzleAction[]): SavedAction[] {
  const saved: SavedAction[] = [];
  for (const a of actions) {
    if (a.type === 'MOVE_ISLAND') saved.push({ type: 'MOVE_ISLAND', islandId: a.islandId, to: { row: a.to.row, col: a.to.col } });
    else if (a.type === 'ROTATE_ISLAND') saved.push({ type: 'ROTATE_ISLAND', islandId: a.islandId, direction: a.direction });
  }
  return saved;
}

const win = (date = DAY): SavedAction[] => toSaved(cachedDaily(date).secret.solution);

/** A longer but legal solution: one island turned and turned back first (two wasted moves). */
function longWin(date = DAY): SavedAction[] {
  const best = win(date);
  const first = best[0];
  if (!first) throw new Error('empty solution');
  return [{ type: 'ROTATE_ISLAND', islandId: first.islandId, direction: 'clockwise' }, { type: 'ROTATE_ISLAND', islandId: first.islandId, direction: 'anticlockwise' }, ...best];
}

const ratingOf = (date = DAY) => {
  const g = cachedDaily(date);
  return computeRating({ minimum: g.secret.minimumSolution, verifiedLength: g.secret.verifiedSolutionLength, moveBudget: MOVE_BUDGET });
};

type World = { kv: MemoryProgressKV; service: ProgressService; modes: ModeService; clock: { now: number }; logs: string[] };

function world(options: { readonly at?: string; readonly limiter?: RateLimiter } = {}): World {
  const clock = { now: Date.parse(options.at ?? `${DAY}T10:00:00Z`) };
  const now = (): number => clock.now;
  const logs: string[] = [];
  const kv = new MemoryProgressKV(now);
  const modes = new ModeService({ now, launchDate: LAUNCH, generateDaily: cachedDaily });
  const service = new ProgressService({
    kv,
    puzzles: createPuzzleSource({ daily: new DailyService({ now, launchDate: LAUNCH, generate: cachedDaily }), modes }),
    now,
    log: (line) => logs.push(line),
    ...(options.limiter ? { competitiveLimiter: options.limiter } : {}),
  });
  return { kv, service, modes, clock, logs };
}

const req = (mode: SaveRequest['mode'], puzzleId: string, baseRevision: number, actions: readonly SavedAction[], opId = newOpId()): SaveRequest => ({ mode, puzzleId, baseRevision, opId, actions });

void describe('competitive daily results', () => {
  void it('a valid on-time victory creates one verified entry with server-computed values', async () => {
    const { service, kv, clock, logs } = world();
    const moves = win();
    const saved = await service.save(ALICE, req('daily', ID, 0, moves));
    assert.ok(saved.ok && saved.competitive);
    assert.equal(saved.competitive.change, 'created');
    const entry = saved.competitive.entry;
    assert.ok(entry);
    const medal = awardMedal(ratingOf(), moves.length);
    assert.deepEqual(
      { first: [entry.firstMovesUsed, entry.firstMedal, entry.firstCompletedAt], best: [entry.bestMovesUsed, entry.bestMedal, entry.bestAchievedAt], improvements: entry.improvements },
      { first: [moves.length, medal, new Date(clock.now).toISOString()], best: [moves.length, medal, new Date(clock.now).toISOString()], improvements: 0 },
    );
    assert.equal(entry.score, competitiveScore(moves.length, clock.now));
    assert.equal(saved.competitive.deadline, '2026-12-10T00:00:00.000Z');
    assert.ok(saved.competitive.open);
    assert.ok(await kv.get(ENTRY_KEY(ALICE)));
    assert.equal(kv.ttlOf(ENTRY_KEY(ALICE)), null, 'competitive entries are kept for Phase 6D');
    assert.ok(logs.some((l) => /\[competitive\] date=2026-12-09 change=created/.test(l)) && !logs.some((l) => l.includes('t2_')));
  });

  void it('an unfinished board never creates an entry', async () => {
    const { service, kv } = world();
    const saved = await service.save(ALICE, req('daily', ID, 0, win().slice(0, 2)));
    assert.ok(saved.ok && saved.competitive?.change === 'none' && saved.competitive.entry === null);
    assert.equal(await kv.get(ENTRY_KEY(ALICE)), null);
  });

  void it('reloading returns the verified entry', async () => {
    const { service } = world();
    await service.save(ALICE, req('daily', ID, 0, win()));
    const loaded = await service.load(ALICE, 'daily', ID);
    assert.ok(loaded.ok && loaded.competitive?.entry?.bestMovesUsed === win().length && loaded.competitive.change === 'none');
  });
});

void describe('manipulation is refused', () => {
  function source(context: Partial<ContextSnapshot>): IdentitySource {
    return {
      readContext: () => ({ userId: undefined, username: undefined, snoovatar: undefined, loid: undefined, ...context }),
      fetchCurrentUser: () => Promise.resolve(undefined),
      fetchSnoovatar: () => Promise.resolve(undefined),
    };
  }
  const deps = (w: World, context: Partial<ContextSnapshot>): ProgressHandlerDeps => ({
    source: source(context),
    service: w.service,
    limiter: new RateLimiter({ capacity: 1000, refillPerSecond: 1000 }, { capacity: 1000, refillPerSecond: 1000 }, { capacity: 1000, refillPerSecond: 1000 }),
    now: () => w.clock.now,
    log: () => undefined,
  });

  void it('fake restoration, medals, scores and timestamps cannot be sent', async () => {
    const w = world();
    const body = req('daily', ID, 0, win().slice(0, 1));
    for (const fake of [{ restorationPercent: 100 }, { outcome: 'restored' }, { medal: 'gold' }, { score: 1 }, { completedAt: '2026-12-09T00:00:01Z' }, { movesUsed: 1 }, { competitive: { change: 'created' } }]) {
      const response = await handleSaveProgress(deps(w, { userId: ALICE }), JSON.stringify({ ...body, ...fake }));
      assert.equal(response.status, 400, JSON.stringify(fake));
    }
    assert.deepEqual(w.kv.keys(), []);
  });

  void it('illegal, excessive and post-victory moves are refused with nothing written', async () => {
    const w = world();
    const d = deps(w, { userId: ALICE });
    const illegal = await handleSaveProgress(d, JSON.stringify(req('daily', ID, 0, [...win().slice(0, 2), { type: 'MOVE_ISLAND', islandId: 'island-power', to: { row: 7, col: 7 } }])));
    assert.equal(illegal.status, 422);
    const excessive = await handleSaveProgress(d, JSON.stringify(req('daily', ID, 0, Array.from({ length: MOVE_BUDGET + 1 }, (): SavedAction => ({ type: 'ROTATE_ISLAND', islandId: 'island-power', direction: 'clockwise' })))));
    assert.equal(excessive.status, 400);
    const afterWin: SavedAction = { type: 'ROTATE_ISLAND', islandId: 'island-power', direction: 'clockwise' };
    if (win().length < MOVE_BUDGET) assert.equal((await handleSaveProgress(d, JSON.stringify(req('daily', ID, 0, [...win(), afterWin])))).status, 422);
    assert.equal((await handleSaveProgress(d, 'x'.repeat(4097))).status, 413);
    assert.deepEqual(w.kv.keys(), []);
  });

  void it('invalid and expired puzzle ids cannot compete', async () => {
    const w = world();
    const d = deps(w, { userId: ALICE });
    for (const [mode, id, status] of [
      ['daily', 'daily-2026-02-30', 400],
      ['daily', 'practice-easy-abcdef', 400],
      ['daily', 'prototype-001', 400],
      ['daily', 'daily-2026-12-10', 403],
      ['daily', 'daily-2026-12-07', 403],
      ['daily', 'daily-2026-11-30', 404],
    ] as const) {
      const response = await handleSaveProgress(d, JSON.stringify(req(mode, id, 0, [])));
      assert.equal(response.status, status, id);
    }
    assert.ok(!w.kv.keys().some((key) => key.includes(':competitive:')));
  });

  void it('guests and forged identities cannot submit', async () => {
    const w = world();
    for (const context of [{}, { loid: 'loid.1' }, { userId: 'alice' }, { userId: 't2_ALICE' }]) {
      assert.equal((await handleSaveProgress(deps(w, context), JSON.stringify(req('daily', ID, 0, win())))).status, 401);
    }
    assert.equal((await handleSaveProgress(deps(w, { userId: ALICE }), JSON.stringify({ ...req('daily', ID, 0, win()), userId: BOB }))).status, 400);
    assert.deepEqual(w.kv.keys(), []);
  });

  void it('responses parse strictly and carry no account id or solution', async () => {
    const w = world();
    const saved = await handleSaveProgress(deps(w, { userId: ALICE }), JSON.stringify(req('daily', ID, 0, win())));
    const parsed = parseSaveResponse(saved.body);
    assert.ok(parsed.ok && parsed.value.competitive?.change === 'created');
    const json = JSON.stringify(saved.body);
    assert.ok(!json.includes('t2_') && !json.includes('solution') && !json.includes('minimum'));
    const loaded = await handleLoadProgress(deps(w, { userId: ALICE }), { mode: 'daily', puzzleId: ID });
    assert.ok(parseProgressResponse(loaded.body).ok);
  });
});

void describe('isolation', () => {
  void it('archive, practice and the tutorial never create competitive entries', async () => {
    const w = world();
    const archived = await w.service.save(ALICE, req('archive', 'daily-2026-12-08', 0, win('2026-12-08')));
    assert.ok(archived.ok && archived.completedNow && archived.competitive === null);
    const practice = await w.modes.getPractice('easy', 'aaaaaa');
    const practised = await w.service.save(ALICE, req('practice', 'practice-easy-aaaaaa', 0, toSaved(practice.secret.solution)));
    assert.ok(practised.ok && practised.completedNow && practised.competitive === null);
    assert.ok(!(await w.service.save(ALICE, req('daily', 'prototype-001', 0, []))).ok);
    assert.ok(!w.kv.keys().some((key) => key.includes(':competitive:')));
    const daily = await w.service.load(ALICE, 'daily', 'daily-2026-12-08');
    assert.ok(daily.ok && daily.competitive?.entry === null, 'the archive replay of a day is not that day\'s competitive entry');
  });

  void it("accounts never see or touch each other's entries", async () => {
    const w = world();
    await w.service.save(ALICE, req('daily', ID, 0, longWin()));
    const bobView = await w.service.load(BOB, 'daily', ID);
    assert.ok(bobView.ok && bobView.competitive?.entry === null);
    const bob = await w.service.save(BOB, req('daily', ID, 0, win()));
    assert.ok(bob.ok && bob.competitive?.change === 'created');
    const alice = await w.service.load(ALICE, 'daily', ID);
    assert.ok(alice.ok && alice.competitive?.entry?.bestMovesUsed === longWin().length, "bob's better result never changes alice's entry");
  });
});

void describe('one entry per player per day: duplicates, races and improvements', () => {
  void it('a retried submission is a duplicate: no second entry, no counted improvement', async () => {
    const w = world();
    const request = req('daily', ID, 0, win(), 'abcdefabcdefabcd');
    const first = await w.service.save(ALICE, request);
    w.clock.now += 5000;
    const retry = await w.service.save(ALICE, request);
    assert.ok(first.ok && retry.ok && retry.status === 'duplicate' && retry.competitive?.change === 'none');
    assert.deepEqual(retry.competitive?.entry, first.competitive?.entry, 'the retry did not move the timestamp or score');
    assert.equal(w.kv.keys().filter((k) => k.includes(':competitive:')).length, 1);
  });

  void it('a stale tab completing the puzzle is refused (409) and writes nothing', async () => {
    const w = world();
    await w.service.save(ALICE, req('daily', ID, 0, win().slice(0, 1)));
    const stale = await w.service.save(ALICE, req('daily', ID, 0, win()));
    assert.ok(!stale.ok && stale.status === 409);
    assert.equal(await w.kv.get(ENTRY_KEY(ALICE)), null);
  });

  void it('concurrent completions: the race is detected and exactly one entry results', async () => {
    const w = world();
    const racer = new ProgressService({ kv: w.kv, puzzles: createPuzzleSource({ daily: new DailyService({ now: () => w.clock.now, launchDate: LAUNCH, generate: cachedDaily }), modes: w.modes }), now: () => w.clock.now, log: () => undefined });
    w.kv.beforeCommit = async () => {
      w.kv.beforeCommit = null;
      const other = await racer.save(ALICE, req('daily', ID, 0, longWin()));
      assert.ok(other.ok && other.competitive?.change === 'created');
    };
    const mine = await w.service.save(ALICE, req('daily', ID, 0, win()));
    assert.ok(!mine.ok && mine.status === 409, 'the loser re-reads, sees the new revision and does not overwrite');
    const loaded = await w.service.load(ALICE, 'daily', ID);
    assert.ok(loaded.ok && loaded.competitive?.entry?.firstMovesUsed === longWin().length && loaded.competitive.entry.improvements === 0);
  });

  void it('legitimate improvements replace the best, keep the first, and never add an entry', async () => {
    const w = world();
    const long = longWin();
    const first = await w.service.save(ALICE, req('daily', ID, 0, long));
    assert.ok(first.ok && first.competitive?.change === 'created');
    const firstAt = w.clock.now;
    w.clock.now += 60_000;
    await w.service.save(ALICE, req('daily', ID, 1, []));
    w.clock.now += 60_000;
    const better = await w.service.save(ALICE, req('daily', ID, 2, win()));
    assert.ok(better.ok && better.competitive?.change === 'improved' && better.competitive.entry);
    const entry = better.competitive.entry;
    assert.equal(entry.firstMovesUsed, long.length);
    assert.equal(entry.firstCompletedAt, new Date(firstAt).toISOString());
    assert.equal(entry.bestMovesUsed, win().length);
    assert.equal(entry.bestMedal, awardMedal(ratingOf(), win().length));
    assert.equal(entry.improvements, 1);
    assert.equal(entry.score, competitiveScore(win().length, w.clock.now));
    // Equal or worse later completions change nothing (the earlier time keeps the tie-break).
    await w.service.save(ALICE, req('daily', ID, 3, []));
    w.clock.now += 60_000;
    const same = await w.service.save(ALICE, req('daily', ID, 4, win()));
    assert.ok(same.ok && same.competitive?.change === 'unchanged');
    assert.deepEqual(same.competitive.entry, entry);
    await w.service.save(ALICE, req('daily', ID, 5, []));
    const worse = await w.service.save(ALICE, req('daily', ID, 6, long));
    assert.ok(worse.ok && worse.competitive?.change === 'unchanged' && worse.competitive.entry?.bestMovesUsed === win().length);
    assert.equal(w.kv.keys().filter((k) => k.includes(':competitive:')).length, 1);
    // The personal result counts every completion; the competitive entry counted only the improvement.
    assert.equal(worse.result?.completions, 4);
  });

  void it('storage failures and duplicate retries never spend competitive tokens', async () => {
    const w = world({ limiter: new RateLimiter({ capacity: 1, refillPerSecond: 0.0001, now: () => 0 }, { capacity: 100, refillPerSecond: 1, now: () => 0 }) });
    const request = req('daily', ID, 0, win());
    for (let i = 0; i < 4; i += 1) {
      w.kv.failNext(1);
      const failed = await w.service.save(ALICE, request);
      assert.ok(!failed.ok && failed.status === 503);
    }
    const saved = await w.service.save(ALICE, request);
    assert.ok(saved.ok && saved.competitive?.change === 'created', 'the single token was still available after four outages');
    const duplicate = await w.service.save(ALICE, request);
    assert.ok(duplicate.ok && duplicate.status === 'duplicate');
  });

  void it('competitive completions are rate limited without writing anything', async () => {
    const w = world({ limiter: new RateLimiter({ capacity: 1, refillPerSecond: 0.0001, now: () => 0 }, { capacity: 100, refillPerSecond: 1, now: () => 0 }) });
    assert.ok((await w.service.save(ALICE, req('daily', ID, 0, longWin()))).ok);
    await w.service.save(ALICE, req('daily', ID, 1, []));
    const limited = await w.service.save(ALICE, req('daily', ID, 2, win()));
    assert.ok(!limited.ok && limited.status === 429);
    const loaded = await w.service.load(ALICE, 'daily', ID);
    assert.ok(loaded.ok && loaded.progress?.movesUsed === 0 && loaded.competitive?.entry?.bestMovesUsed === longWin().length, 'nothing from the refused save was stored');
  });
});

void describe('UTC deadline and rollover', () => {
  void it('the last millisecond of the UTC day counts; midnight is late (personal only)', async () => {
    const w = world({ at: `${DAY}T23:59:59.999Z` });
    const onTime = await w.service.save(ALICE, req('daily', ID, 0, longWin()));
    assert.ok(onTime.ok && onTime.competitive?.change === 'created');
    await w.service.save(ALICE, req('daily', ID, 1, []));
    w.clock.now = Date.parse('2026-12-10T00:00:00.000Z');
    const late = await w.service.save(ALICE, req('daily', ID, 2, win()));
    assert.ok(late.ok && late.completedNow, 'the yesterday grace period still saves the board');
    assert.equal(late.competitive?.change, 'late');
    assert.equal(late.competitive?.open, false);
    assert.equal(late.competitive?.entry?.bestMovesUsed, longWin().length, 'a late better completion does not improve the entry');
    assert.equal(late.result?.bestMovesUsed, win().length, 'but it is the personal best');
  });

  void it("a player who only finishes after midnight has a personal result and no entry; today's challenge is separate", async () => {
    const w = world({ at: `${DAY}T23:00:00Z` });
    await w.service.save(ALICE, req('daily', ID, 0, win().slice(0, 1)));
    w.clock.now = Date.parse('2026-12-10T00:30:00Z');
    const late = await w.service.save(ALICE, req('daily', ID, 1, win()));
    assert.ok(late.ok && late.competitive?.change === 'late' && late.competitive.entry === null && late.result?.completions === 1);
    const today = await w.service.save(ALICE, req('daily', 'daily-2026-12-10', 0, win('2026-12-10')));
    assert.ok(today.ok && today.competitive?.change === 'created' && today.competitive.entry?.date === '2026-12-10');
    assert.equal(await w.kv.get(ENTRY_KEY(ALICE)), null);
    assert.equal(competitionDeadline('2026-12-10'), Date.parse('2026-12-11T00:00:00Z'));
  });
});

void describe('storage failures leave nothing partial', () => {
  void it('a failure at commit writes neither attempt, result nor entry; the retry then succeeds once', async () => {
    const w = world();
    const request = req('daily', ID, 0, win());
    w.kv.beforeCommit = () => {
      w.kv.beforeCommit = null;
      w.kv.failNext(1);
    };
    const failed = await w.service.save(ALICE, request);
    assert.ok(!failed.ok && failed.status === 503);
    assert.deepEqual(w.kv.keys(), []);
    const retried = await w.service.save(ALICE, request);
    assert.ok(retried.ok && retried.competitive?.change === 'created' && retried.result?.completions === 1);
  });

  void it('a failure before the transaction writes nothing', async () => {
    const w = world();
    w.kv.failNext(1);
    const failed = await w.service.save(ALICE, req('daily', ID, 0, win()));
    assert.ok(!failed.ok && failed.status === 503);
    assert.deepEqual(w.kv.keys(), []);
  });
});

void describe('scoring', () => {
  void it('fewer moves always rank ahead; equal moves go to the earlier server time; scores are exact integers', () => {
    const t = Date.parse('2026-12-09T10:00:00Z');
    assert.ok(competitiveScore(5, t + 86_399_999) < competitiveScore(6, t - 86_400_000));
    assert.ok(competitiveScore(5, t) < competitiveScore(5, t + 1));
    assert.ok(Number.isSafeInteger(competitiveScore(MOVE_BUDGET, Date.parse('2100-01-01T00:00:00Z'))));
    assert.ok(SCORE_MOVE_WEIGHT > Date.parse('2200-01-01T00:00:00Z'));
  });
});

void describe('verification view (victory card)', () => {
  const view = (over: Partial<Parameters<typeof verificationView>[0]>) =>
    verificationView({ mode: 'daily', account: 'signed_in', save: 'saved', saveMessage: null, competitive: null, ...over });
  const entry = { date: DAY, puzzleId: ID, firstMovesUsed: 8, firstMedal: 'bronze', firstCompletedAt: `${DAY}T10:00:00.000Z`, bestMovesUsed: 6, bestMedal: 'silver', bestAchievedAt: `${DAY}T11:00:00.000Z`, improvements: 1, score: 1 } as const;
  const comp = (change: CompetitiveView['change'], withEntry: boolean, open = true): CompetitiveView => ({ deadline: '2026-12-10T00:00:00.000Z', open, entry: withEntry ? entry : null, change });

  void it('maps every state', () => {
    assert.equal(view({ mode: 'archive' }).kind, 'personal');
    assert.equal(view({ mode: 'practice' }).kind, 'personal');
    assert.equal(view({ account: 'guest' }).kind, 'guest');
    assert.equal(view({ save: 'saving' }).kind, 'verifying');
    assert.equal(view({ account: 'unknown' }).kind, 'verifying');
    assert.deepEqual(view({ save: 'failed', saveMessage: 'offline' }), { kind: 'failed', message: 'offline' });
    assert.equal(view({ save: 'conflict' }).kind, 'failed');
    assert.deepEqual(view({ competitive: comp('improved', true) }), { kind: 'verified', entry, improved: true, late: false });
    assert.deepEqual(view({ competitive: comp('late', true, false) }), { kind: 'verified', entry, improved: false, late: true });
    assert.equal(view({ competitive: comp('late', false, false) }).kind, 'late');
    assert.equal(view({ competitive: comp('none', false, false) }).kind, 'late');
    assert.equal(view({ competitive: comp('none', false, true) }).kind, 'verifying');
  });
});
