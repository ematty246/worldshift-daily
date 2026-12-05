import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { generateDailyPuzzle, type DailyGeneration } from '../daily/daily-generator.ts';
import { DailyService } from '../daily/daily-service.ts';
import { awardMedal, computeRating, type Medal } from '../daily/rating.ts';
import { ModeService } from '../modes/mode-service.ts';
import { RateLimiter } from '../modes/rate-limit.ts';
import type { ContextSnapshot, IdentitySource, PlayerDisplay } from '../player/identity.ts';
import { isoWeekKey, playerKeys } from '../player/player-keys.ts';
import type { PuzzleAction } from '../puzzle-engine.ts';
import { handleSaveProgress, type ProgressHandlerDeps } from '../progress/progress-handlers.ts';
import { ProgressService } from '../progress/progress-service.ts';
import { MemoryProgressKV, type ProgressKV } from '../progress/progress-store.ts';
import { newOpId, type SaveRequest, type SavedAction } from '../progress/progress.ts';
import { createPuzzleSource } from '../progress/puzzle-source.ts';
import { MOVE_BUDGET } from '../world-layout.ts';
import {
  LEADERBOARD_PAGE_SIZE,
  MAX_WEEK_MOVES,
  MEDAL_POINTS,
  WEEK_TIME_WEIGHT,
  addDays,
  applyDay,
  decodeWeeklyScore,
  nextWeekKey,
  parseLeaderboardResponse,
  periodLabel,
  previousWeekKey,
  weekDates,
  weekKeyOf,
  weekTotals,
  weeklyScore,
  type BoardRow,
  type LeaderboardResponse,
  type WeekDay,
} from './leaderboard.ts';
import { defaultLeaderboardLimiter, handleLeaderboard, type LeaderboardHandlerDeps } from './leaderboard-handlers.ts';
import { LeaderboardService, type Viewer } from './leaderboard-service.ts';

/** Phase 6D: daily and weekly leaderboards. */

const LAUNCH = '2026-12-02';
const DAY = '2026-12-09'; // Wednesday, ISO week 2026-W50 (Mon Dec 7 - Sun Dec 13)
const WEEK = '2026-W50';
const user = (name: string): string => `t2_${name}`;
const ALICE = user('alice01');
const BOB = user('bob0002');
const CARA = user('cara003');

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

/** A legal, two-moves-longer solution (one island turned and turned back first). Only when the budget allows. */
function longWin(date = DAY): SavedAction[] {
  const best = win(date);
  const first = best[0];
  if (!first) throw new Error('empty solution');
  const longer: SavedAction[] = [{ type: 'ROTATE_ISLAND', islandId: first.islandId, direction: 'clockwise' }, { type: 'ROTATE_ISLAND', islandId: first.islandId, direction: 'anticlockwise' }, ...best];
  if (longer.length > MOVE_BUDGET) throw new Error(`no longer solution fits ${date}`);
  return longer;
}

const ratingOf = (date: string) => {
  const g = cachedDaily(date);
  return computeRating({ minimum: g.secret.minimumSolution, verifiedLength: g.secret.verifiedSolutionLength, moveBudget: MOVE_BUDGET });
};
const medalFor = (date: string, moves: number): Medal => awardMedal(ratingOf(date), moves);

type World = { kv: MemoryProgressKV; progress: ProgressService; board: LeaderboardService; modes: ModeService; clock: { now: number }; logs: string[] };

function world(options: { at?: string; cacheCapacity?: number; openTtlMs?: number } = {}): World {
  const clock = { now: Date.parse(options.at ?? `${DAY}T10:00:00Z`) };
  const now = (): number => clock.now;
  const logs: string[] = [];
  const kv = new MemoryProgressKV(now);
  const modes = new ModeService({ now, launchDate: LAUNCH, generateDaily: cachedDaily });
  const board = new LeaderboardService({ kv, now, launchDate: LAUNCH, log: (line) => logs.push(line), ...(options.cacheCapacity ? { cacheCapacity: options.cacheCapacity } : {}), ...(options.openTtlMs !== undefined ? { openTtlMs: options.openTtlMs } : {}) });
  const progress = new ProgressService({
    kv,
    puzzles: createPuzzleSource({ daily: new DailyService({ now, launchDate: LAUNCH, generate: cachedDaily }), modes }),
    now,
    log: (line) => logs.push(line),
    competitiveLimiter: new RateLimiter({ capacity: 1000, refillPerSecond: 1000 }, { capacity: 1000, refillPerSecond: 1000 }),
    leaderboard: board,
  });
  return { kv, progress, board, modes, clock, logs };
}

const req = (puzzleId: string, baseRevision: number, actions: readonly SavedAction[], opId = newOpId()): SaveRequest => ({ mode: 'daily', puzzleId, baseRevision, opId, actions });

/** Plays `actions` on `date` for `who` at `at` (resetting a previous attempt first), as the real client would. */
async function finish(w: World, who: string, date: string, actions: readonly SavedAction[], at: string, display: PlayerDisplay | null = { username: who.slice(3), avatarUrl: null }) {
  w.clock.now = Date.parse(at);
  const id = `daily-${date}`;
  const loaded = await w.progress.load(who, 'daily', id, display);
  assert.ok(loaded.ok);
  let revision = loaded.progress?.revision ?? 0;
  if (loaded.progress && loaded.progress.actions.length > 0) {
    const reset = await w.progress.save(who, req(id, revision, []), display);
    assert.ok(reset.ok);
    revision = reset.progress.revision;
  }
  return w.progress.save(who, req(id, revision, actions), display);
}

async function daily(w: World, key: string | null = null, page = 0, viewer: Viewer | null = null): Promise<LeaderboardResponse> {
  const outcome = await w.board.view({ kind: 'daily', key, page }, viewer);
  assert.ok(outcome.ok, outcome.ok ? '' : outcome.message);
  const parsed = parseLeaderboardResponse(outcome.response);
  assert.ok(parsed.ok, parsed.ok ? '' : parsed.reason);
  return outcome.response;
}

async function weekly(w: World, key: string | null = null, page = 0, viewer: Viewer | null = null): Promise<LeaderboardResponse> {
  const outcome = await w.board.view({ kind: 'weekly', key, page }, viewer);
  assert.ok(outcome.ok, outcome.ok ? '' : outcome.message);
  const parsed = parseLeaderboardResponse(outcome.response);
  assert.ok(parsed.ok, parsed.ok ? '' : parsed.reason);
  return outcome.response;
}

const names = (rows: readonly BoardRow[]): (string | null)[] => rows.map((row) => row.username);

void describe('calendar and score packing', () => {
  void it('ISO weeks run Monday to Sunday and agree with the Redis key helper', () => {
    assert.equal(weekKeyOf('2026-12-07'), '2026-W50');
    assert.equal(weekKeyOf('2026-12-13'), '2026-W50');
    assert.equal(weekKeyOf('2026-12-14'), '2026-W51');
    assert.equal(weekKeyOf('2027-01-01'), '2026-W53');
    for (const date of ['2026-12-02', '2026-12-09', '2026-12-13', '2026-12-14', '2027-01-03', '2027-01-04', '2028-01-01']) assert.equal(weekKeyOf(date), isoWeekKey(date), date);
    assert.deepEqual(weekDates('2026-W50'), ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13']);
    assert.equal(weekDates('2026-W54'), null);
    assert.equal(weekDates('2027-W53'), null, '2027 has no week 53');
    assert.equal(weekDates('nope'), null);
    assert.equal(previousWeekKey('2026-W50'), '2026-W49');
    assert.equal(nextWeekKey('2026-W53'), '2027-W01');
    assert.equal(periodLabel('daily', DAY), 'Dec 9');
    assert.equal(periodLabel('weekly', WEEK), 'Dec 7 – Dec 13');
  });

  void it('weekly points: Gold 100, Silver 75, Bronze 50; a day is replaced, never added twice', () => {
    assert.deepEqual(MEDAL_POINTS, { gold: 100, silver: 75, bronze: 50 });
    const day = (medal: Medal, moves: number): WeekDay => ({ medal, moves });
    let record = applyDay(null, WEEK, '2026-12-07', day('bronze', 9), 1000);
    record = applyDay(record, WEEK, '2026-12-08', day('gold', 4), 2000);
    assert.deepEqual(weekTotals(record), { points: 150, days: 2, totalMoves: 13 });
    record = applyDay(record, WEEK, '2026-12-07', day('gold', 5), 3000);
    assert.deepEqual(weekTotals(record), { points: 200, days: 2, totalMoves: 9 }, 'the improvement replaced Monday');
    assert.equal(record.atSec, 3000);
  });

  void it('the weekly score orders by points, then days, then total moves, then time; and round-trips exactly', () => {
    const t = Math.floor(Date.parse('2026-12-09T10:00:00Z') / 1000);
    const s = (points: number, days: number, totalMoves: number, at = t): number => weeklyScore({ points, days, totalMoves }, at);
    assert.ok(s(200, 2, 20) < s(175, 2, 5), 'more points beat fewer moves');
    assert.ok(s(150, 3, 20) < s(150, 2, 5), 'at equal points more completed days win');
    assert.ok(s(150, 2, 12) < s(150, 2, 13), 'at equal days fewer total moves win');
    assert.ok(s(150, 2, 12, t) < s(150, 2, 12, t + 1), 'then the earlier standing wins');
    for (const points of [0, 25, 50, 75, 100, 350, 700]) {
      for (const days of [1, 4, 7]) {
        for (const totalMoves of [1, 17, MAX_WEEK_MOVES]) {
          const score = s(points, days, totalMoves);
          assert.ok(Number.isSafeInteger(score));
          assert.deepEqual(decodeWeeklyScore(score), { points, days, totalMoves, atSec: t });
        }
      }
    }
    assert.ok(WEEK_TIME_WEIGHT > Math.floor(Date.parse('2200-01-01T00:00:00Z') / 1000));
  });
});

void describe('daily leaderboard', () => {
  void it('ranks verified results: fewer moves first, then the earlier server-verified time', async () => {
    const w = world();
    const L = win().length;
    await finish(w, CARA, DAY, win(), `${DAY}T12:00:00Z`);
    await finish(w, ALICE, DAY, longWin(), `${DAY}T09:00:00Z`);
    await finish(w, BOB, DAY, win(), `${DAY}T11:00:00Z`);
    w.clock.now = Date.parse(`${DAY}T13:00:00Z`);
    const board = await daily(w);
    assert.equal(board.total, 3);
    assert.deepEqual(names(board.rows), ['bob0002', 'cara003', 'alice01'], 'Bob and Cara tie on moves: Bob was earlier');
    assert.deepEqual(board.rows.map((row) => row.moves), [L, L, L + 2]);
    assert.deepEqual(board.rows.map((row) => row.rank), [1, 2, 3]);
    assert.equal(board.rows[0]?.medal, medalFor(DAY, L));
    assert.equal(board.rows[2]?.medal, medalFor(DAY, L + 2));
    assert.ok(board.period.current && board.period.open && board.period.next === null && board.period.previous === addDays(DAY, -1));
  });

  void it('exact ties (same moves, same millisecond) keep a stable, id-based order', async () => {
    const w = world();
    for (const who of [user('zed0001'), user('amy0001'), user('mia0001')]) await finish(w, who, DAY, win(), `${DAY}T12:00:00Z`);
    w.clock.now = Date.parse(`${DAY}T13:00:00Z`);
    const first = names((await daily(w)).rows);
    assert.deepEqual(first, ['amy0001', 'mia0001', 'zed0001']);
    w.clock.now += 60_000;
    assert.deepEqual(names((await daily(w)).rows), first, 'repeated reads never reshuffle ties');
  });

  void it('one entry per player per day: an improvement moves the player up, never adds a row', async () => {
    const w = world();
    await finish(w, ALICE, DAY, longWin(), `${DAY}T09:00:00Z`);
    await finish(w, BOB, DAY, win(), `${DAY}T10:00:00Z`);
    w.clock.now = Date.parse(`${DAY}T10:30:00Z`);
    assert.deepEqual(names((await daily(w)).rows), ['bob0002', 'alice01']);
    const better = await finish(w, ALICE, DAY, win(), `${DAY}T11:00:00Z`);
    assert.ok(better.ok && better.competitive?.change === 'improved');
    w.clock.now = Date.parse(`${DAY}T11:05:00Z`);
    const board = await daily(w);
    assert.equal(board.total, 2);
    assert.deepEqual(names(board.rows), ['bob0002', 'alice01'], 'equal moves: Bob reached them first');
    assert.deepEqual(board.rows.map((row) => row.moves), [win().length, win().length]);
    // A worse or equal replay changes nothing.
    await finish(w, BOB, DAY, longWin(), `${DAY}T12:00:00Z`);
    w.clock.now = Date.parse(`${DAY}T12:01:00Z`);
    assert.deepEqual((await daily(w)).rows.map((row) => row.moves), [win().length, win().length]);
  });

  void it('late completions, archive, practice and the tutorial never reach a board', async () => {
    const w = world({ at: `${DAY}T23:30:00Z` });
    await w.progress.save(ALICE, req(`daily-${DAY}`, 0, win().slice(0, 1)));
    w.clock.now = Date.parse('2026-12-10T00:10:00Z');
    const late = await w.progress.save(ALICE, req(`daily-${DAY}`, 1, win()));
    assert.ok(late.ok && late.competitive?.change === 'late');
    const archived = await w.progress.save(BOB, { mode: 'archive', puzzleId: 'daily-2026-12-08', baseRevision: 0, opId: newOpId(), actions: win('2026-12-08') });
    assert.ok(archived.ok && archived.completedNow);
    const practice = await w.modes.getPractice('easy', 'aaaaaa');
    const practised = await w.progress.save(BOB, { mode: 'practice', puzzleId: 'practice-easy-aaaaaa', baseRevision: 0, opId: newOpId(), actions: toSaved(practice.secret.solution) });
    assert.ok(practised.ok && practised.completedNow);
    assert.ok(!(await w.progress.save(BOB, req('prototype-001', 0, []))).ok);
    assert.equal((await daily(w, DAY)).total, 0);
    assert.equal((await daily(w, '2026-12-08')).total, 0);
    assert.equal((await weekly(w, WEEK)).total, 0);
    assert.ok(!w.kv.keys().some((key) => key.includes(':leaderboard:')), 'no board row was written at all');
  });

  void it('historical boards stay available once their day has closed', async () => {
    const w = world();
    await finish(w, ALICE, DAY, win(), `${DAY}T09:00:00Z`);
    w.clock.now = Date.parse('2026-12-12T08:00:00Z');
    const old = await daily(w, DAY);
    assert.deepEqual(names(old.rows), ['alice01']);
    assert.ok(!old.period.open && !old.period.current);
    assert.equal(old.period.next, addDays(DAY, 1));
    assert.equal(old.period.end, '2026-12-10T00:00:00.000Z');
    const today = await daily(w);
    assert.equal(today.period.key, '2026-12-12');
    assert.equal(today.total, 0);
  });

  void it('period rules: no future days, nothing before launch, strict formats', async () => {
    const w = world();
    const cases: [string, number][] = [['2026-12-10', 403], ['2026-12-01', 404], ['2026-02-30', 400], ['yesterday', 400], ['2026-12-9', 400]];
    for (const [key, status] of cases) {
      const outcome = await w.board.view({ kind: 'daily', key, page: 0 }, null);
      assert.ok(!outcome.ok && outcome.status === status, key);
    }
    assert.ok((await w.board.view({ kind: 'daily', key: LAUNCH, page: 0 }, null)).ok, 'launch day itself exists');
    const first = await daily(w, LAUNCH);
    assert.equal(first.period.previous, null);
  });
});

void describe('weekly leaderboard', () => {
  void it('adds one best result per day: gold 100, silver 75, bronze 50, ranked by points, days, moves', async () => {
    const w = world();
    // Alice plays Mon and Tue; Bob only Tue (a stronger single result); Cara plays Mon..Wed.
    const mon = '2026-12-07';
    const tue = '2026-12-08';
    await finish(w, ALICE, mon, win(mon), `${mon}T10:00:00Z`);
    await finish(w, CARA, mon, win(mon), `${mon}T10:30:00Z`);
    await finish(w, ALICE, tue, win(tue), `${tue}T10:00:00Z`);
    await finish(w, BOB, tue, win(tue), `${tue}T10:10:00Z`);
    await finish(w, CARA, tue, win(tue), `${tue}T10:20:00Z`);
    await finish(w, CARA, DAY, win(), `${DAY}T10:00:00Z`);
    w.clock.now = Date.parse(`${DAY}T11:00:00Z`);
    const board = await weekly(w);
    assert.equal(board.total, 3);
    const points = (date: string): number => MEDAL_POINTS[medalFor(date, win(date).length)];
    const caraPoints = points(mon) + points(tue) + points(DAY);
    const alicePoints = points(mon) + points(tue);
    const bobPoints = points(tue);
    const expected = [
      { who: 'cara003', points: caraPoints, days: 3, moves: win(mon).length + win(tue).length + win().length },
      { who: 'alice01', points: alicePoints, days: 2, moves: win(mon).length + win(tue).length },
      { who: 'bob0002', points: bobPoints, days: 1, moves: win(tue).length },
    ].sort((a, b) => b.points - a.points || b.days - a.days || a.moves - b.moves);
    assert.deepEqual(names(board.rows), expected.map((e) => e.who));
    assert.deepEqual(board.rows.map((row) => [row.points, row.days, row.totalMoves]), expected.map((e) => [e.points, e.days, e.moves]));
    assert.ok(board.rows.every((row) => row.medal === null && row.moves === null), 'weekly rows carry points, not a single medal');
    assert.ok(board.period.key === WEEK && board.period.current && board.period.previous === '2026-W49');
  });

  void it('an improvement replaces the day, it does not add points', async () => {
    const w = world();
    const L = win().length;
    await finish(w, ALICE, DAY, longWin(), `${DAY}T09:00:00Z`);
    w.clock.now = Date.parse(`${DAY}T09:30:00Z`);
    const before = (await weekly(w)).rows[0];
    assert.deepEqual([before?.points, before?.days, before?.totalMoves], [MEDAL_POINTS[medalFor(DAY, L + 2)], 1, L + 2]);
    await finish(w, ALICE, DAY, win(), `${DAY}T10:00:00Z`);
    w.clock.now = Date.parse(`${DAY}T10:30:00Z`);
    const after = await weekly(w);
    assert.equal(after.total, 1);
    assert.deepEqual([after.rows[0]?.points, after.rows[0]?.days, after.rows[0]?.totalMoves], [MEDAL_POINTS[medalFor(DAY, L)], 1, L]);
  });

  void it('a retried submission adds nothing', async () => {
    const w = world();
    const request = req(`daily-${DAY}`, 0, win(), 'abcdefabcdefabcd');
    assert.ok((await w.progress.save(ALICE, request)).ok);
    const snapshot = JSON.stringify([...w.kv.zsets.entries()].map(([k, v]) => [k, [...v.entries()]]));
    w.clock.now += 5000;
    const retry = await w.progress.save(ALICE, request);
    assert.ok(retry.ok && retry.status === 'duplicate');
    assert.equal(JSON.stringify([...w.kv.zsets.entries()].map(([k, v]) => [k, [...v.entries()]])), snapshot, 'no score, row or point changed');
  });

  void it('ties on points, days and moves go to whoever reached the standing first, then to the id', async () => {
    const w = world();
    await finish(w, BOB, DAY, win(), `${DAY}T12:00:00Z`);
    await finish(w, ALICE, DAY, win(), `${DAY}T11:00:00Z`);
    await finish(w, user('aaa0001'), DAY, win(), `${DAY}T12:00:00Z`);
    w.clock.now = Date.parse(`${DAY}T13:00:00Z`);
    assert.deepEqual(names((await weekly(w)).rows), ['alice01', 'aaa0001', 'bob0002'], 'earlier first; the same second falls back to the id order');
  });

  void it('week rollover: Sunday night belongs to the old week, Monday starts a new one, both stay readable', async () => {
    const w = world({ at: '2026-12-13T23:00:00Z' });
    const sun = '2026-12-13';
    const mon = '2026-12-14';
    await finish(w, ALICE, sun, win(sun), '2026-12-13T23:59:59Z');
    await finish(w, ALICE, mon, win(mon), '2026-12-14T00:00:01Z');
    w.clock.now = Date.parse('2026-12-14T08:00:00Z');
    const lastWeek = await weekly(w, WEEK);
    const thisWeek = await weekly(w);
    assert.equal(thisWeek.period.key, '2026-W51');
    assert.deepEqual([lastWeek.rows[0]?.days, thisWeek.rows[0]?.days], [1, 1]);
    assert.deepEqual([lastWeek.rows[0]?.points, thisWeek.rows[0]?.points], [MEDAL_POINTS[medalFor(sun, win(sun).length)], MEDAL_POINTS[medalFor(mon, win(mon).length)]]);
    assert.ok(!lastWeek.period.open && !lastWeek.period.current && lastWeek.period.next === '2026-W51');
    assert.ok(thisWeek.period.open && thisWeek.period.current && thisWeek.period.previous === WEEK && thisWeek.period.next === null);
  });

  void it('period rules: the launch week exists, the week before it and future weeks do not', async () => {
    const w = world();
    assert.ok((await w.board.view({ kind: 'weekly', key: '2026-W49', page: 0 }, null)).ok, 'the launch week (Dec 2 is a Wednesday)');
    const before = await w.board.view({ kind: 'weekly', key: '2026-W48', page: 0 }, null);
    assert.ok(!before.ok && before.status === 404);
    const future = await w.board.view({ kind: 'weekly', key: '2026-W51', page: 0 }, null);
    assert.ok(!future.ok && future.status === 403);
    const invalid = await w.board.view({ kind: 'weekly', key: '2026-W99', page: 0 }, null);
    assert.ok(!invalid.ok && invalid.status === 400);
    assert.equal((await weekly(w, '2026-W49')).period.previous, null);
  });
});

void describe('existing Phase 6C results (reconciliation)', () => {
  /** Writes an entry exactly as Phase 6C stored it, with no board row and no week record (pre-6D state). */
  async function legacyEntry(w: World, who: string, date: string, moves: number, at: string): Promise<void> {
    const medal = medalFor(date, moves);
    const ms = Date.parse(at);
    const entry = { schema: 1, date, puzzleId: `daily-${date}`, firstMovesUsed: moves, firstMedal: medal, firstCompletedAt: at, bestMovesUsed: moves, bestMedal: medal, bestAchievedAt: at, improvements: 0, score: moves * 10_000_000_000_000 + ms };
    w.kv.set(playerKeys.competitive(who, date), JSON.stringify(entry));
  }

  void it('appears on the daily and weekly boards the first time its owner opens a board, and is idempotent', async () => {
    const w = world();
    await legacyEntry(w, ALICE, '2026-12-07', win('2026-12-07').length, '2026-12-07T10:00:00.000Z');
    await legacyEntry(w, ALICE, DAY, win().length, `${DAY}T09:00:00.000Z`);
    await legacyEntry(w, BOB, DAY, win().length, `${DAY}T09:30:00.000Z`);
    assert.equal((await daily(w)).total, 0, 'before reconciliation the boards know nothing of them');
    const viewer: Viewer = { userId: ALICE, display: { username: 'alice01', avatarUrl: null } };
    const board = await daily(w, null, 0, viewer);
    assert.deepEqual(names(board.rows), ['alice01'], "only the viewer's own results can be repaired; Bob appears when he opens the game");
    assert.deepEqual([board.you?.rank, board.you?.row?.moves], [1, win().length]);
    const week = await weekly(w, null, 0, viewer);
    assert.deepEqual([week.rows[0]?.days, week.rows[0]?.points], [2, MEDAL_POINTS[medalFor('2026-12-07', win('2026-12-07').length)] + MEDAL_POINTS[medalFor(DAY, win().length)]]);

    const state = JSON.stringify([[...w.kv.zsets.entries()].map(([k, v]) => [k, [...v.entries()]]), [...w.kv.hashes.entries()].map(([k, v]) => [k, [...v.entries()]])]);
    w.board.invalidate(DAY, WEEK);
    await daily(w, null, 0, viewer);
    await weekly(w, null, 0, viewer);
    await w.board.reconcileRecent(ALICE, viewer.display);
    assert.equal(JSON.stringify([[...w.kv.zsets.entries()].map(([k, v]) => [k, [...v.entries()]]), [...w.kv.hashes.entries()].map(([k, v]) => [k, [...v.entries()]])]), state, 'a second pass changes nothing');
    // Bob joins when he next loads the game (progress load reconciles his own entry for that date).
    w.clock.now += 1000;
    await w.progress.load(BOB, 'daily', `daily-${DAY}`, { username: 'bob0002', avatarUrl: null });
    assert.deepEqual(names((await daily(w)).rows), ['alice01', 'bob0002']);
  });

  void it('earlier days of the week are never lost when a new completion arrives before reconciliation', async () => {
    const w = world();
    await legacyEntry(w, ALICE, '2026-12-07', win('2026-12-07').length, '2026-12-07T10:00:00.000Z');
    await legacyEntry(w, ALICE, '2026-12-08', win('2026-12-08').length, '2026-12-08T10:00:00.000Z');
    const done = await finish(w, ALICE, DAY, win(), `${DAY}T10:00:00Z`);
    assert.ok(done.ok && done.competitive?.change === 'created');
    w.clock.now = Date.parse(`${DAY}T11:00:00Z`);
    const row = (await weekly(w)).rows[0];
    const sum = ['2026-12-07', '2026-12-08', DAY].reduce((total, date) => total + MEDAL_POINTS[medalFor(date, win(date).length)], 0);
    assert.deepEqual([row?.days, row?.points], [3, sum]);
  });

  void it('repairs a stale or missing row from the entry, and never lowers an improved score', async () => {
    const w = world();
    await finish(w, ALICE, DAY, win(), `${DAY}T10:00:00Z`);
    const key = playerKeys.dailyLeaderboard(DAY);
    const good = await w.kv.zScore(key, ALICE);
    assert.ok(good !== null);
    w.kv.zsets.get(key)?.set(ALICE, good + 5 * 10_000_000_000_000); // an older, worse score
    w.kv.hashes.get(playerKeys.dailyMedals(DAY))?.delete(ALICE);
    w.board.invalidate(DAY, WEEK);
    await w.board.reconcileDay(ALICE, DAY, null);
    assert.equal(await w.kv.zScore(key, ALICE), good);
    assert.equal(await w.kv.hGet(playerKeys.dailyMedals(DAY), ALICE), medalFor(DAY, win().length));
    // A reconciliation racing with an improvement does not overwrite it.
    const better = ALICE;
    await finish(w, better, DAY, longWin(), `${DAY}T11:00:00Z`);
    assert.equal(await w.kv.zScore(key, better), good, 'a worse replay never replaced the entry');
  });

  void it('a damaged entry never puts anyone on a board', async () => {
    const w = world();
    w.kv.set(playerKeys.competitive(ALICE, DAY), '{"schema":1,"date":"2026-12-09","puzzleId":"daily-2026-12-09","bestMovesUsed":0,"score":-4}');
    w.kv.set(playerKeys.competitive(BOB, DAY), 'not json');
    for (const who of [ALICE, BOB]) await daily(w, null, 0, { userId: who, display: null });
    assert.equal((await daily(w)).total, 0);
  });
});

void describe('pagination, caching and bounded cost', () => {
  async function crowd(w: World, count: number): Promise<void> {
    for (let i = 0; i < count; i += 1) {
      const id = `t2_p${String(i).padStart(3, '0')}`;
      await finish(w, id, DAY, i % 3 === 0 ? longWin() : win(), `${DAY}T${String(8 + Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}:00Z`, { username: `player${i}`, avatarUrl: null });
    }
  }

  function counting(kv: MemoryProgressKV): { kv: ProgressKV; calls: () => number } {
    let calls = 0;
    const wrapped = new Proxy(kv, {
      get(target, property, receiver) {
        const value: unknown = Reflect.get(target, property, receiver);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          calls += 1;
          return Reflect.apply(value, target, args);
        };
      },
    });
    return { kv: wrapped, calls: () => calls };
  }

  void it('pages are 20 rows, ranks continue across pages, and a page past the end is empty', async () => {
    const w = world();
    await crowd(w, 45);
    w.clock.now = Date.parse(`${DAY}T20:00:00Z`);
    const pages = [await daily(w, null, 0), await daily(w, null, 1), await daily(w, null, 2), await daily(w, null, 3)];
    assert.deepEqual(pages.map((page) => page.rows.length), [LEADERBOARD_PAGE_SIZE, LEADERBOARD_PAGE_SIZE, 5, 0]);
    assert.ok(pages.every((page) => page.total === 45));
    const ranks = pages.flatMap((page) => page.rows.map((row) => row.rank));
    assert.deepEqual(ranks, Array.from({ length: 45 }, (_, i) => i + 1));
    const moves = pages.flatMap((page) => page.rows.map((row) => row.moves ?? 0));
    assert.deepEqual([...moves].sort((a, b) => a - b), moves, 'moves never get worse down the list');
    const seen = new Set(pages.flatMap((page) => names(page.rows)));
    assert.equal(seen.size, 45, 'no player repeats or is missing');
    for (const page of [-1, 1.5, 501]) assert.ok(!(await w.board.view({ kind: 'daily', key: null, page }, null)).ok);
  });

  void it("the viewer's own rank is found without paging, even deep in the list", async () => {
    const w = world();
    await crowd(w, 45);
    w.clock.now = Date.parse(`${DAY}T20:00:00Z`);
    const viewer: Viewer = { userId: 't2_p044', display: { username: 'player44', avatarUrl: null } };
    const board = await daily(w, null, 0, viewer);
    assert.equal(board.viewer, 'signed_in');
    assert.ok(!board.rows.some((row) => row.you), 'not on page one');
    assert.ok(board.you?.rank && board.you.rank > 20 && board.you.row?.you && board.you.row.username === 'player44');
    const rowOnItsPage = (await daily(w, null, Math.floor((board.you.rank - 1) / 20), viewer)).rows.find((row) => row.you);
    assert.equal(rowOnItsPage?.rank, board.you.rank);
    const nobody = await daily(w, null, 0, { userId: user('never01'), display: null });
    assert.deepEqual(nobody.you, { rank: null, row: null });
  });

  void it('a page costs a handful of Redis commands however many players there are', async () => {
    const small = world();
    await crowd(small, 6);
    const large = world();
    await crowd(large, 60);
    const measure = async (w: World): Promise<number> => {
      const { kv, calls } = counting(w.kv);
      const service = new LeaderboardService({ kv, now: () => w.clock.now, launchDate: LAUNCH, log: () => undefined });
      const outcome = await service.view({ kind: 'daily', key: DAY, page: 0 }, null);
      assert.ok(outcome.ok);
      return calls();
    };
    const [a, b] = [await measure(small), await measure(large)];
    assert.equal(a, b, 'the same number of commands for 6 and for 60 players');
    assert.ok(b <= 4, `a guest page read used ${b} commands`);
  });

  void it('pages are cached briefly, refreshed after a write, and the cache is bounded', async () => {
    const w = world({ cacheCapacity: 3, openTtlMs: 5000 });
    await finish(w, ALICE, DAY, longWin(), `${DAY}T09:00:00Z`);
    w.clock.now = Date.parse(`${DAY}T09:10:00Z`);
    await daily(w);
    await daily(w);
    await daily(w);
    assert.equal(w.board.snapshotReads, 1, 'three requests, one Redis read');
    w.clock.now += 6000;
    await daily(w);
    assert.equal(w.board.snapshotReads, 2, 'a new read after the short lifetime');
    await finish(w, BOB, DAY, win(), `${DAY}T09:20:00Z`);
    w.clock.now = Date.parse(`${DAY}T09:20:01Z`);
    assert.deepEqual(names((await daily(w)).rows), ['bob0002', 'alice01'], 'a verified result shows immediately on this instance');
    for (const date of ['2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']) await daily(w, date);
    assert.ok(w.board.cacheSize <= 3);
  });

  void it('closed periods are cached for much longer than open ones', async () => {
    const w = world({ at: '2026-12-12T10:00:00Z' });
    await daily(w, DAY);
    w.clock.now += 120_000;
    await daily(w, DAY);
    assert.equal(w.board.snapshotReads, 1);
  });
});

void describe('privacy, identity and access', () => {
  function source(context: Partial<ContextSnapshot> | 'throws'): IdentitySource {
    return {
      readContext: () => {
        if (context === 'throws') throw new Error('No context');
        return { userId: undefined, username: undefined, snoovatar: undefined, loid: undefined, ...context };
      },
      fetchCurrentUser: () => Promise.resolve(undefined),
      fetchSnoovatar: () => Promise.resolve(undefined),
    };
  }
  const generous = (): RateLimiter => new RateLimiter({ capacity: 1000, refillPerSecond: 1000 }, { capacity: 1000, refillPerSecond: 1000 }, { capacity: 1000, refillPerSecond: 1000 });
  const depsFor = (w: World, context: Partial<ContextSnapshot> | 'throws', limiter = generous()): LeaderboardHandlerDeps => ({ source: source(context), service: w.board, limiter, log: () => undefined });
  const AVATAR = 'https://i.redd.it/snoovatar/avatars/alice.png';

  void it('rows carry names and avatars only: no account id, action list, solution or timestamp', async () => {
    const w = world();
    await finish(w, ALICE, DAY, win(), `${DAY}T09:00:00Z`, { username: 'alice01', avatarUrl: AVATAR });
    w.clock.now = Date.parse(`${DAY}T10:00:00Z`);
    for (const query of [{ kind: 'daily' }, { kind: 'weekly' }]) {
      const response = await handleLeaderboard(depsFor(w, { userId: ALICE, username: 'alice01', snoovatar: AVATAR }), query);
      assert.equal(response.status, 200);
      const json = JSON.stringify(response.body);
      for (const secret of ['t2_', 'solution', 'actions', 'opId', 'revision', 'ROTATE_ISLAND', 'MOVE_ISLAND', 'bestAchievedAt', 'score']) assert.ok(!json.includes(secret), `${query.kind} leaks ${secret}`);
      const parsed = parseLeaderboardResponse(response.body);
      assert.ok(parsed.ok && parsed.value.rows[0]?.avatarUrl === AVATAR && parsed.value.rows[0].you);
      assert.equal(response.headers?.['Cache-Control'], 'private, no-store');
    }
  });

  void it('names and avatars come from the trusted context; unsafe or client-sent ones are never shown', async () => {
    const w = world();
    const unsafe = 'https://evil.example/a.png';
    await finish(w, ALICE, DAY, win(), `${DAY}T09:00:00Z`, { username: 'alice01', avatarUrl: unsafe });
    w.kv.hashes.get(playerKeys.people())?.set(BOB, '{"u":"<script>","a":"javascript:alert(1)"}');
    await finish(w, BOB, DAY, win(), `${DAY}T09:05:00Z`, null);
    w.clock.now = Date.parse(`${DAY}T10:00:00Z`);
    const guest = await handleLeaderboard(depsFor(w, {}), { kind: 'daily', userId: 't2_evil', username: 'evil' } as { kind: string });
    const parsed = parseLeaderboardResponse(guest.body);
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.value.rows.map((row) => [row.username, row.avatarUrl]), [['alice01', null], [null, null]]);
  });

  void it('guests read the same public boards, with no personal rank, and create nothing', async () => {
    const w = world();
    await finish(w, ALICE, DAY, win(), `${DAY}T09:00:00Z`);
    const before = JSON.stringify([...w.kv.strings.keys(), ...w.kv.hashes.keys(), ...w.kv.zsets.keys()].sort());
    w.clock.now = Date.parse(`${DAY}T10:00:00Z`);
    for (const context of [{}, { loid: 'loid.1' }, { userId: 'not-an-id' }]) {
      const response = await handleLeaderboard(depsFor(w, context), { kind: 'weekly' });
      const parsed = parseLeaderboardResponse(response.body);
      assert.ok(parsed.ok && parsed.value.viewer === 'guest' && parsed.value.you === null && parsed.value.total === 1);
      assert.ok(parsed.value.rows.every((row) => !row.you));
    }
    assert.equal(JSON.stringify([...w.kv.strings.keys(), ...w.kv.hashes.keys(), ...w.kv.zsets.keys()].sort()), before, 'viewing as a guest writes nothing');
    const submit: ProgressHandlerDeps = { source: source({}), service: w.progress, limiter: generous(), now: () => w.clock.now, log: () => undefined };
    assert.equal((await handleSaveProgress(submit, JSON.stringify(req(`daily-${DAY}`, 0, win())))).status, 401, 'guests cannot submit results');
  });

  void it('switching accounts shows each player only their own place', async () => {
    const w = world();
    await finish(w, ALICE, DAY, win(), `${DAY}T09:00:00Z`);
    await finish(w, BOB, DAY, longWin(), `${DAY}T09:05:00Z`);
    w.clock.now = Date.parse(`${DAY}T10:00:00Z`);
    const asAlice = parseLeaderboardResponse((await handleLeaderboard(depsFor(w, { userId: ALICE, username: 'alice01' }), { kind: 'daily' })).body);
    const asBob = parseLeaderboardResponse((await handleLeaderboard(depsFor(w, { userId: BOB, username: 'bob0002' }), { kind: 'daily' })).body);
    assert.ok(asAlice.ok && asBob.ok);
    assert.deepEqual([asAlice.value.you?.rank, asBob.value.you?.rank], [1, 2]);
    assert.deepEqual(asAlice.value.rows.map((row) => row.you), [true, false]);
    assert.deepEqual(asBob.value.rows.map((row) => row.you), [false, true]);
  });

  void it('queries are validated and cannot name a player or a huge window', async () => {
    const w = world();
    const d = depsFor(w, { userId: ALICE });
    const bad: [Record<string, string>, number][] = [
      [{}, 400],
      [{ kind: 'monthly' }, 400],
      [{ kind: 'daily', page: '-1' }, 400],
      [{ kind: 'daily', page: '1e3' }, 400],
      [{ kind: 'daily', page: '9999' }, 400],
      [{ kind: 'daily', date: '2026-12-10' }, 403],
      [{ kind: 'daily', date: '2026-12-01' }, 404],
      [{ kind: 'daily', date: 'x'.repeat(40) }, 400],
      [{ kind: 'weekly', week: '2026-W51' }, 403],
      [{ kind: 'weekly', week: '2026-W48' }, 404],
    ];
    for (const [query, status] of bad) assert.equal((await handleLeaderboard(d, query)).status, status, JSON.stringify(query));
    assert.equal((await handleLeaderboard(d, { kind: 'daily' })).status, 200);
  });

  void it('reads are rate limited per player, with a shared pool for logged-out visitors', async () => {
    const w = world();
    const limiter = defaultLeaderboardLimiter(() => 0);
    const alice = depsFor(w, { userId: ALICE }, limiter);
    const statuses: number[] = [];
    for (let i = 0; i < 22; i += 1) statuses.push((await handleLeaderboard(alice, { kind: 'daily' })).status);
    assert.equal(statuses.filter((s) => s === 200).length, 20);
    const limited = await handleLeaderboard(alice, { kind: 'daily' });
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers?.['Retry-After']) >= 1);
    assert.equal((await handleLeaderboard(depsFor(w, { userId: BOB }, limiter), { kind: 'daily' })).status, 200, 'another player is unaffected');
    const pool = defaultLeaderboardLimiter(() => 0);
    let guests = 0;
    for (let i = 0; i < 60; i += 1) if ((await handleLeaderboard(depsFor(w, { loid: `loid.${i}` }, pool), { kind: 'daily' })).status === 200) guests += 1;
    assert.equal(guests, 40, 'rotating logged-out ids cannot exceed the shared pool');
  });
});

void describe('storage failures and atomicity', () => {
  void it('a board read during an outage answers 503; recovery needs no manual step', async () => {
    const w = world();
    await finish(w, ALICE, DAY, win(), `${DAY}T09:00:00Z`);
    w.clock.now = Date.parse(`${DAY}T10:00:00Z`);
    const deps: LeaderboardHandlerDeps = {
      source: { readContext: () => ({ userId: undefined, username: undefined, snoovatar: undefined, loid: undefined }), fetchCurrentUser: () => Promise.resolve(undefined), fetchSnoovatar: () => Promise.resolve(undefined) },
      service: w.board,
      limiter: new RateLimiter({ capacity: 100, refillPerSecond: 100 }, { capacity: 100, refillPerSecond: 100 }, { capacity: 100, refillPerSecond: 100 }),
      log: () => undefined,
    };
    w.kv.failNext(1);
    const down = await handleLeaderboard(deps, { kind: 'daily' });
    assert.equal(down.status, 503);
    assert.ok(Number(down.headers?.['Retry-After']) >= 1);
    const up = await handleLeaderboard(deps, { kind: 'daily' });
    assert.equal(up.status, 200);
  });

  void it('a failure at commit leaves no entry, no board row and no weekly points', async () => {
    const w = world();
    const request = req(`daily-${DAY}`, 0, win());
    w.kv.beforeCommit = () => {
      w.kv.beforeCommit = null;
      w.kv.failNext(1);
    };
    const failed = await w.progress.save(ALICE, request);
    assert.ok(!failed.ok && failed.status === 503);
    assert.deepEqual(w.kv.keys(), []);
    const retried = await w.progress.save(ALICE, request);
    assert.ok(retried.ok && retried.competitive?.change === 'created');
    assert.equal((await daily(w)).total, 1);
    assert.equal((await weekly(w)).total, 1);
  });

  void it('concurrent completions of one player leave exactly one row and one weekly contribution', async () => {
    const w = world();
    const racer = new ProgressService({
      kv: w.kv,
      puzzles: createPuzzleSource({ daily: new DailyService({ now: () => w.clock.now, launchDate: LAUNCH, generate: cachedDaily }), modes: w.modes }),
      now: () => w.clock.now,
      log: () => undefined,
      leaderboard: w.board,
    });
    w.kv.beforeCommit = async () => {
      w.kv.beforeCommit = null;
      const other = await racer.save(ALICE, req(`daily-${DAY}`, 0, longWin()), { username: 'alice01', avatarUrl: null });
      assert.ok(other.ok && other.competitive?.change === 'created');
    };
    const mine = await w.progress.save(ALICE, req(`daily-${DAY}`, 0, win()), { username: 'alice01', avatarUrl: null });
    assert.ok(!mine.ok && mine.status === 409);
    w.clock.now += 1000;
    const board = await daily(w);
    const week = await weekly(w);
    assert.deepEqual([board.total, week.total, week.rows[0]?.days], [1, 1, 1]);
    assert.equal(board.rows[0]?.moves, longWin().length, 'the board shows the stored entry, not the loser of the race');
  });

  void it('a damaged player record in Redis cannot break a board page', async () => {
    const w = world();
    await finish(w, ALICE, DAY, win(), `${DAY}T09:00:00Z`);
    w.kv.hashes.get(playerKeys.people())?.set(ALICE, 'not json');
    w.kv.hashes.get(playerKeys.dailyMedals(DAY))?.set(ALICE, 'platinum');
    w.board.invalidate(DAY, WEEK);
    const board = await daily(w);
    assert.equal(board.rows[0]?.username, null);
    assert.equal(board.rows[0]?.medal, 'bronze', 'the guaranteed minimum, never an invented medal');
  });
});
