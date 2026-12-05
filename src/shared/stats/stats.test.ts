import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { generateDailyPuzzle, type DailyGeneration } from '../daily/daily-generator.ts';
import { DailyService } from '../daily/daily-service.ts';
import { awardMedal, type Medal, type PerformanceRating } from '../daily/rating.ts';
import { MEDAL_POINTS, addDays } from '../leaderboard/leaderboard.ts';
import { LeaderboardService } from '../leaderboard/leaderboard-service.ts';
import { ModeService } from '../modes/mode-service.ts';
import { RateLimiter } from '../modes/rate-limit.ts';
import type { ContextSnapshot, IdentitySource } from '../player/identity.ts';
import { playerKeys } from '../player/player-keys.ts';
import type { PuzzleAction } from '../puzzle-engine.ts';
import { ProgressService, type PuzzleSource } from '../progress/progress-service.ts';
import { MemoryProgressKV, type ProgressKV } from '../progress/progress-store.ts';
import { newOpId, parseSaveResponse, type SaveRequest, type SavedAction } from '../progress/progress.ts';
import { createPuzzleSource } from '../progress/puzzle-source.ts';
import { handleSaveProgress } from '../progress/progress-handlers.ts';
import { MOVE_BUDGET } from '../world-layout.ts';
import { ACHIEVEMENT_IDS, isAchievementId } from './achievement-ids.ts';
import { ACHIEVEMENTS, achievementDef, achievementValue, computeStats, earnedAchievements, parseStatsResponse, type DayStat, type StatsResponse } from './stats.ts';
import { handleStats, defaultStatsLimiter } from './stats-handlers.ts';
import { betterDay, mergeDays, readStatsRecord, serializeStatsRecord, statsView, unlockEarned, EMPTY_RECORD } from './stats-records.ts';
import { RATING_BUDGET, StatsService, WINDOW_DAYS } from './stats-service.ts';

/** Phase 6E: player statistics, streaks and achievements. */

const LAUNCH = '2026-12-02';
const ALICE = 't2_alice01';
const BOB = 't2_bob0002';
const user = (name: string): string => `t2_${name}`;

const base: DailyGeneration = generateDailyPuzzle('2026-12-09');
/** The same genuine board under any date: lets a test play dozens of consecutive days without regenerating puzzles. */
function fakeDaily(date: string): DailyGeneration {
  return { puzzle: { ...base.puzzle, puzzleId: `daily-${date}`, date }, secret: base.secret };
}

function toSaved(actions: readonly PuzzleAction[]): SavedAction[] {
  const saved: SavedAction[] = [];
  for (const a of actions) {
    if (a.type === 'MOVE_ISLAND') saved.push({ type: 'MOVE_ISLAND', islandId: a.islandId, to: { row: a.to.row, col: a.to.col } });
    else if (a.type === 'ROTATE_ISLAND') saved.push({ type: 'ROTATE_ISLAND', islandId: a.islandId, direction: a.direction });
  }
  return saved;
}

const win: SavedAction[] = toSaved(base.secret.solution);
const first = win[0];
if (!first) throw new Error('empty solution');
const longWin: SavedAction[] = [{ type: 'ROTATE_ISLAND', islandId: first.islandId, direction: 'clockwise' }, { type: 'ROTATE_ISLAND', islandId: first.islandId, direction: 'anticlockwise' }, ...win];
assert.ok(longWin.length <= MOVE_BUDGET);

type RatingOverride = Pick<PerformanceRating, 'gold' | 'silver' | 'provenOptimal'>;

type World = { kv: MemoryProgressKV; progress: ProgressService; stats: StatsService; clock: { now: number }; logs: string[]; ratingCalls: string[] };

function world(options: { at?: string; rating?: RatingOverride } = {}): World {
  const clock = { now: Date.parse(options.at ?? '2026-12-09T10:00:00Z') };
  const now = (): number => clock.now;
  const logs: string[] = [];
  const ratingCalls: string[] = [];
  const kv = new MemoryProgressKV(now);
  const daily = new DailyService({ now, launchDate: LAUNCH, generate: fakeDaily });
  const modes = new ModeService({ now, launchDate: LAUNCH, generateDaily: fakeDaily });
  const real = createPuzzleSource({ daily, modes });
  const puzzles: PuzzleSource = {
    resolve: async (mode, ref, id, purpose, nowMs) => {
      const found = await real.resolve(mode, ref, id, purpose, nowMs);
      if (!found.ok || !options.rating) return found;
      return { ...found, rating: { ...found.rating, ...options.rating, bronze: found.rating.bronze } };
    },
  };
  const stats = new StatsService({
    kv,
    now,
    launchDate: LAUNCH,
    log: (line) => logs.push(line),
    ratings: async (date) => {
      ratingCalls.push(date);
      const found = await puzzles.resolve('daily', { kind: 'dated', date }, `daily-${date}`, 'load', now());
      return found.ok ? { gold: found.rating.gold, provenOptimal: found.rating.provenOptimal } : null;
    },
  });
  const board = new LeaderboardService({ kv, now, launchDate: LAUNCH, log: () => undefined });
  const progress = new ProgressService({
    kv,
    puzzles,
    now,
    log: (line) => logs.push(line),
    competitiveLimiter: new RateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }, { capacity: 10_000, refillPerSecond: 10_000 }),
    leaderboard: board,
    stats,
  });
  return { kv, progress, stats, clock, logs, ratingCalls };
}

const req = (date: string, baseRevision: number, actions: readonly SavedAction[], opId = newOpId()): SaveRequest => ({ mode: 'daily', puzzleId: `daily-${date}`, baseRevision, opId, actions });

/** Plays `actions` on `date` for `who` at `at` (resetting an earlier attempt first), as the real client would. */
async function finish(w: World, who: string, date: string, actions: readonly SavedAction[], at = `${date}T12:00:00Z`) {
  w.clock.now = Date.parse(at);
  const loaded = await w.progress.load(who, 'daily', `daily-${date}`);
  assert.ok(loaded.ok);
  let revision = loaded.progress?.revision ?? 0;
  if (loaded.progress && loaded.progress.actions.length > 0) {
    const reset = await w.progress.save(who, req(date, revision, []));
    assert.ok(reset.ok);
    revision = reset.progress.revision;
  }
  const saved = await w.progress.save(who, req(date, revision, actions));
  assert.ok(saved.ok, saved.ok ? '' : saved.message);
  return saved;
}

async function view(w: World, who: string): Promise<StatsResponse> {
  const response = await w.stats.get(who);
  const parsed = parseStatsResponse(response);
  assert.ok(parsed.ok, parsed.ok ? '' : parsed.reason);
  return response;
}

const day = (medal: Medal, moves: number, perfect: 0 | 1 | 2 = 0): DayStat => ({ medal, moves, perfect });
const NOW = Date.parse('2026-12-20T10:00:00Z');

void describe('statistics are derived from one best result per UTC day', () => {
  void it('counts days, medals, average best moves, points and completion rate', () => {
    const stats = computeStats({ '2026-12-07': day('gold', 5), '2026-12-08': day('silver', 7), '2026-12-10': day('bronze', 10) }, Date.parse('2026-12-10T12:00:00Z'));
    assert.deepEqual([stats.completedDays, stats.gold, stats.silver, stats.bronze], [3, 1, 1, 1]);
    assert.equal(stats.averageBestMoves, 7.3);
    assert.equal(stats.totalPoints, MEDAL_POINTS.gold + MEDAL_POINTS.silver + MEDAL_POINTS.bronze);
    assert.equal(stats.completionRate, 75, '3 of 4 days since the first one (Dec 7 to Dec 10)');
    assert.deepEqual([stats.firstDay, stats.lastDay], ['2026-12-07', '2026-12-10']);
  });

  void it('an empty record reports nothing: no invented average, rate or dates', () => {
    const stats = computeStats({}, NOW);
    assert.deepEqual([stats.completedDays, stats.currentStreak, stats.longestStreak, stats.averageBestMoves, stats.completionRate, stats.firstDay], [0, 0, 0, null, null, null]);
  });

  void it('streaks use UTC dates: consecutive days link, a gap restarts, and today or yesterday keeps one alive', () => {
    const run = (dates: string[], now: string) => computeStats(Object.fromEntries(dates.map((d) => [d, day('gold', 5)])), Date.parse(now));
    const connected = run(['2026-12-07', '2026-12-08', '2026-12-09'], '2026-12-09T23:59:59Z');
    assert.deepEqual([connected.currentStreak, connected.longestStreak], [3, 3]);
    assert.equal(run(['2026-12-07', '2026-12-08', '2026-12-09'], '2026-12-10T00:00:00Z').currentStreak, 3, 'yesterday still counts: today can extend it');
    assert.equal(run(['2026-12-07', '2026-12-08', '2026-12-09'], '2026-12-11T00:00:00Z').currentStreak, 0, 'a missed day breaks the current streak');
    assert.equal(run(['2026-12-07', '2026-12-08', '2026-12-09'], '2026-12-11T00:00:00Z').longestStreak, 3, 'but never the longest');
    const gap = run(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-05', '2026-12-06'], '2026-12-06T10:00:00Z');
    assert.deepEqual([gap.currentStreak, gap.longestStreak], [2, 3]);
    assert.equal(run(['2026-12-31', '2027-01-01'], '2027-01-01T10:00:00Z').currentStreak, 2, 'across a year boundary');
    assert.equal(run(['2028-02-28', '2028-02-29', '2028-03-01'], '2028-03-01T10:00:00Z').currentStreak, 3, 'across a leap day');
  });

  void it('replacing a day swaps its medal out of the counts instead of adding to them', () => {
    const before = { '2026-12-07': day('bronze', 9), '2026-12-08': day('silver', 7) };
    const after = { ...before, '2026-12-07': day('gold', 5) };
    const a = computeStats(before, NOW);
    const b = computeStats(after, NOW);
    assert.deepEqual([a.completedDays, a.gold, a.bronze, a.totalPoints], [2, 0, 1, 125]);
    assert.deepEqual([b.completedDays, b.gold, b.bronze, b.totalPoints], [2, 1, 0, 175]);
  });

  void it('"better" and "merge" never make a day worse, so reconciliation is safe to repeat', () => {
    assert.deepEqual(betterDay(day('silver', 7), day('gold', 5)), day('gold', 5));
    assert.deepEqual(betterDay(day('gold', 5), day('silver', 7)), day('gold', 5));
    assert.deepEqual(betterDay(day('gold', 5, 2), day('gold', 5, 1)), day('gold', 5, 1), 'a known flag beats an unknown one');
    const record = { ...EMPTY_RECORD, days: { '2026-12-07': day('gold', 4, 1) } };
    const merged = mergeDays(record, { '2026-12-07': day('silver', 7, 0), '2026-12-08': day('bronze', 9, 0) });
    assert.deepEqual(merged.days['2026-12-07'], day('gold', 4, 1));
    assert.deepEqual(mergeDays(merged, { '2026-12-07': day('silver', 7, 0), '2026-12-08': day('bronze', 9, 0) }), merged);
  });
});

void describe('the eight permanent achievements', () => {
  const ids = (days: Record<string, DayStat>, now = NOW): string[] => earnedAchievements(computeStats(days, now));
  const consecutive = (n: number, medal: Medal = 'bronze', perfect: 0 | 1 = 0): Record<string, DayStat> => Object.fromEntries(Array.from({ length: n }, (_, i) => [addDays('2026-12-01', i), day(medal, 9, perfect)]));
  const at = (n: number): number => Date.parse(`${addDays('2026-12-01', n)}T12:00:00Z`);

  void it('the catalogue has exactly the eight achievements, with unique ids and clear targets', () => {
    assert.deepEqual(ACHIEVEMENTS.map((a) => a.id), [...ACHIEVEMENT_IDS]);
    assert.equal(ACHIEVEMENTS.length, 8);
    assert.deepEqual(ACHIEVEMENTS.map((a) => a.name), ['First Restoration', 'Golden Architect', 'On a Roll', 'Weekly Guardian', 'Master Architect', 'World Guardian', 'Perfect Efficiency', 'Legendary Restorer']);
    assert.ok(ACHIEVEMENTS.every((a) => a.description.length > 10 && a.target >= 1));
    assert.equal(achievementDef('nope'), null);
    assert.ok(!isAchievementId('nope'));
  });

  void it('First Restoration: the first verified daily victory; nothing before it', () => {
    assert.deepEqual(ids({}), []);
    assert.deepEqual(ids({ '2026-12-07': day('bronze', 9) }), ['first_restoration']);
  });

  void it('Golden Architect: the first Gold, and only Gold', () => {
    assert.ok(!ids({ '2026-12-07': day('silver', 7) }).includes('golden_architect'));
    assert.ok(ids({ '2026-12-07': day('gold', 5) }).includes('golden_architect'));
  });

  void it('On a Roll (3), Weekly Guardian (7) and Legendary Restorer (30) follow the longest streak, and a gap does not count', () => {
    const has = (n: number): string[] => ids(consecutive(n), at(n));
    assert.deepEqual([has(2).includes('on_a_roll'), has(3).includes('on_a_roll')], [false, true]);
    assert.deepEqual([has(6).includes('weekly_guardian'), has(7).includes('weekly_guardian')], [false, true]);
    assert.deepEqual([has(29).includes('legendary_restorer'), has(30).includes('legendary_restorer')], [false, true]);
    const broken = { ...consecutive(7) };
    delete broken['2026-12-04'];
    assert.ok(!ids(broken, at(7)).includes('weekly_guardian'), 'six days then a gap is not a seven-day streak');
    assert.ok(ids(consecutive(7), at(40)).includes('weekly_guardian'), 'the best streak counts even after it ended');
  });

  void it('Master Architect needs 10 Gold days; World Guardian needs 30 different days', () => {
    assert.deepEqual([ids(consecutive(9, 'gold')).includes('master_architect'), ids(consecutive(10, 'gold')).includes('master_architect')], [false, true]);
    assert.ok(!ids({ ...consecutive(9, 'gold'), '2027-02-01': day('silver', 7) }).includes('master_architect'), 'a Silver day is not a Gold day');
    assert.deepEqual([ids(consecutive(29)).includes('world_guardian'), ids(consecutive(30)).includes('world_guardian')], [false, true]);
  });

  void it('Perfect Efficiency needs a day that matched a proven minimum, never an unknown one', () => {
    assert.ok(!ids({ '2026-12-07': day('gold', 5, 0) }).includes('perfect_efficiency'));
    assert.ok(!ids({ '2026-12-07': day('gold', 5, 2) }).includes('perfect_efficiency'), 'unknown stays locked until it is known');
    assert.ok(ids({ '2026-12-07': day('gold', 5, 1) }).includes('perfect_efficiency'));
  });

  void it('progress values never go back and locked achievements show how far there is to go', () => {
    const stats = computeStats(consecutive(5, 'gold'), at(5));
    const roll = achievementDef('on_a_roll');
    const guardian = achievementDef('weekly_guardian');
    assert.ok(roll && guardian);
    assert.deepEqual([achievementValue(roll, stats), achievementValue(guardian, stats)], [5, 5]);
  });

  void it('unlocks are permanent and never repeat: a second evaluation unlocks nothing new', () => {
    const record = { ...EMPTY_RECORD, days: consecutive(3, 'gold') };
    const once = unlockEarned(record, at(3));
    assert.deepEqual([...once.newlyUnlocked].sort(), ['first_restoration', 'golden_architect', 'on_a_roll']);
    const again = unlockEarned(once.record, at(10));
    assert.deepEqual(again.newlyUnlocked, []);
    assert.deepEqual(again.record.unlocked, once.record.unlocked, 'the unlock times are untouched');
    // Losing the streak later does not lock anything.
    const view = statsView({ ...once.record, days: { '2026-12-01': day('gold', 5) } }, at(60), []);
    assert.ok(view.achievements.find((a) => a.id === 'on_a_roll')?.unlockedAt, 'still unlocked');
  });
});

void describe('live updates inside the competitive transaction', () => {
  void it('a verified on-time victory creates the first day, First Restoration and the right medal count', async () => {
    const w = world();
    const saved = await finish(w, ALICE, '2026-12-09', win);
    assert.ok(saved.unlocked.includes('first_restoration'));
    const medal = saved.competitive?.entry?.bestMedal;
    assert.ok(medal);
    const stats = (await view(w, ALICE)).stats;
    assert.deepEqual([stats.completedDays, stats.currentStreak, stats.longestStreak, stats[medal]], [1, 1, 1, 1]);
    assert.equal(stats.averageBestMoves, win.length);
    assert.equal(stats.totalPoints, MEDAL_POINTS[medal]);
  });

  void it('an unfinished board changes nothing', async () => {
    const w = world();
    await finish(w, ALICE, '2026-12-09', win.slice(0, 2));
    assert.equal(await w.kv.get(playerKeys.stats(ALICE)), null);
  });

  void it('replays and duplicate saves never increase anything', async () => {
    const w = world();
    const request = req('2026-12-09', 0, win, 'abcdefabcdefabcd');
    w.clock.now = Date.parse('2026-12-09T10:00:00Z');
    const first = await w.progress.save(ALICE, request);
    assert.ok(first.ok);
    const state = await w.kv.get(playerKeys.stats(ALICE));
    const retry = await w.progress.save(ALICE, request);
    assert.ok(retry.ok && retry.status === 'duplicate' && retry.unlocked.length === 0);
    assert.equal(await w.kv.get(playerKeys.stats(ALICE)), state, 'a retry is byte-for-byte the same');
    // Playing the same day again with the same moves is not a new day either.
    await finish(w, ALICE, '2026-12-09', win, '2026-12-09T15:00:00Z');
    await finish(w, ALICE, '2026-12-09', longWin, '2026-12-09T16:00:00Z');
    const stats = (await view(w, ALICE)).stats;
    assert.deepEqual([stats.completedDays, stats.longestStreak], [1, 1]);
    assert.equal(stats.averageBestMoves, win.length, 'a worse replay did not lower the best');
  });

  void it('archive, practice, the tutorial and late completions never reach the statistics', async () => {
    const w = world();
    w.clock.now = Date.parse('2026-12-09T10:00:00Z');
    const archived = await w.progress.save(ALICE, { mode: 'archive', puzzleId: 'daily-2026-12-08', baseRevision: 0, opId: newOpId(), actions: win });
    assert.ok(archived.ok && archived.completedNow && archived.unlocked.length === 0);
    const practised = await w.progress.save(ALICE, { mode: 'practice', puzzleId: 'practice-easy-aaaaaa', baseRevision: 0, opId: newOpId(), actions: [{ type: 'ROTATE_ISLAND', islandId: 'island-power', direction: 'clockwise' }] });
    assert.ok(practised.ok);
    assert.ok(!(await w.progress.save(ALICE, req('prototype-001', 0, []))).ok, 'the tutorial board has no valid id at all');
    // A late completion: unfinished at 23:00, finished after midnight.
    w.clock.now = Date.parse('2026-12-09T23:00:00Z');
    await w.progress.save(ALICE, req('2026-12-09', 0, win.slice(0, 1)));
    w.clock.now = Date.parse('2026-12-10T00:00:01Z');
    const late = await w.progress.save(ALICE, req('2026-12-09', 1, win));
    assert.ok(late.ok && late.competitive?.change === 'late' && late.unlocked.length === 0);
    assert.equal(await w.kv.get(playerKeys.stats(ALICE)), null, 'nothing was written at all');
    assert.deepEqual((await view(w, ALICE)).stats.completedDays, 0);
  });

  void it('an improvement replaces the day: the Silver or Bronze leaves the counts and the Gold joins them', async () => {
    const w = world({ rating: { gold: win.length, silver: win.length + 1, provenOptimal: true } });
    const slow = await finish(w, ALICE, '2026-12-09', longWin);
    assert.equal(slow.competitive?.entry?.bestMedal, awardMedal({ gold: win.length, silver: win.length + 1, bronze: MOVE_BUDGET, provenOptimal: true }, longWin.length));
    const before = (await view(w, ALICE)).stats;
    assert.deepEqual([before.completedDays, before.gold], [1, 0]);
    const better = await finish(w, ALICE, '2026-12-09', win, '2026-12-09T14:00:00Z');
    assert.equal(better.competitive?.change, 'improved');
    const after = (await view(w, ALICE)).stats;
    assert.deepEqual([after.completedDays, after.gold, after.silver + after.bronze, after.totalPoints], [1, 1, 0, 100]);
  });

  void it('Perfect Efficiency unlocks exactly when the moves match a proven minimum', async () => {
    const proven = world({ rating: { gold: win.length, silver: win.length + 1, provenOptimal: true } });
    const done = await finish(proven, ALICE, '2026-12-09', win);
    assert.ok(done.unlocked.includes('perfect_efficiency') && done.unlocked.includes('golden_architect'));
    const lowerBound = world({ rating: { gold: win.length, silver: win.length + 1, provenOptimal: false } });
    const notProven = await finish(lowerBound, ALICE, '2026-12-09', win);
    assert.ok(notProven.unlocked.includes('golden_architect') && !notProven.unlocked.includes('perfect_efficiency'), 'a best-known length is not a proven minimum');
    const slow = world({ rating: { gold: win.length - 1, silver: win.length, provenOptimal: true } });
    assert.ok(!(await finish(slow, ALICE, '2026-12-09', win)).unlocked.includes('perfect_efficiency'));
  });

  void it('a 3-day streak unlocks On a Roll exactly once, on the third day', async () => {
    const w = world();
    const a = await finish(w, ALICE, '2026-12-07', win);
    const b = await finish(w, ALICE, '2026-12-08', win);
    const c = await finish(w, ALICE, '2026-12-09', win);
    assert.ok(a.unlocked.includes('first_restoration'));
    assert.deepEqual([b.unlocked.includes('on_a_roll'), c.unlocked.includes('on_a_roll')], [false, true]);
    const d = await finish(w, ALICE, '2026-12-10', win);
    assert.ok(!d.unlocked.includes('on_a_roll') && !d.unlocked.includes('first_restoration'), 'never announced twice');
  });

  void it('7-day, 10-gold and 30-day milestones: Weekly Guardian, Master Architect, World Guardian and Legendary Restorer', async () => {
    const w = world({ rating: { gold: win.length, silver: win.length + 1, provenOptimal: false } });
    const seen = new Map<string, string>();
    for (let i = 0; i < 30; i += 1) {
      const date = addDays('2026-12-02', i);
      w.clock.now = Date.parse(`${date}T12:00:00Z`);
      const saved = await finish(w, ALICE, date, win);
      for (const id of saved.unlocked) seen.set(id, date);
    }
    assert.equal(seen.get('on_a_roll'), '2026-12-04');
    assert.equal(seen.get('weekly_guardian'), '2026-12-08');
    assert.equal(seen.get('master_architect'), '2026-12-11', '10 Gold days');
    assert.equal(seen.get('world_guardian'), '2026-12-31', '30 different days');
    assert.equal(seen.get('legendary_restorer'), '2026-12-31', 'a 30-day streak');
    assert.ok(!seen.has('perfect_efficiency'), 'a best-known length never counts');
    const view30 = await view(w, ALICE);
    assert.equal(view30.achievements.filter((a) => a.unlockedAt !== null).length, 7);
    assert.deepEqual([view30.stats.currentStreak, view30.stats.longestStreak, view30.stats.completedDays], [30, 30, 30]);
  });

  void it('UTC boundaries: 23:59:59 and 00:00:01 are consecutive days; a skipped day breaks the current streak but not the longest', async () => {
    const w = world();
    await finish(w, ALICE, '2026-12-09', win, '2026-12-09T23:59:59Z');
    await finish(w, ALICE, '2026-12-10', win, '2026-12-10T00:00:01Z');
    w.clock.now = Date.parse('2026-12-10T12:00:00Z');
    assert.deepEqual([(await view(w, ALICE)).stats.currentStreak, (await view(w, ALICE)).stats.longestStreak], [2, 2]);
    w.clock.now = Date.parse('2026-12-12T00:00:00Z');
    const later = (await view(w, ALICE)).stats;
    assert.deepEqual([later.currentStreak, later.longestStreak], [0, 2]);
  });

  void it('statistics are per account', async () => {
    const w = world();
    await finish(w, ALICE, '2026-12-09', win);
    await finish(w, BOB, '2026-12-09', longWin);
    const a = (await view(w, ALICE)).stats;
    const b = (await view(w, BOB)).stats;
    assert.deepEqual([a.completedDays, b.completedDays, a.averageBestMoves, b.averageBestMoves], [1, 1, win.length, longWin.length]);
    assert.equal((await view(w, user('never01'))).stats.completedDays, 0);
  });
});

void describe('atomicity, races and storage failures', () => {
  void it('a failure at commit leaves no entry, no board row, no statistics and no unlock; the retry then works once', async () => {
    const w = world();
    const request = req('2026-12-09', 0, win);
    w.kv.beforeCommit = () => {
      w.kv.beforeCommit = null;
      w.kv.failNext(1);
    };
    const failed = await w.progress.save(ALICE, request);
    assert.ok(!failed.ok && failed.status === 503);
    assert.deepEqual(w.kv.keys(), []);
    const retried = await w.progress.save(ALICE, request);
    assert.ok(retried.ok && retried.unlocked.includes('first_restoration'));
    assert.equal((await view(w, ALICE)).stats.completedDays, 1);
  });

  void it('a concurrent completion by the same player counts the day once and unlocks once', async () => {
    const w = world();
    const racer = new ProgressService({ kv: w.kv, puzzles: createPuzzleSource({ daily: new DailyService({ now: () => w.clock.now, launchDate: LAUNCH, generate: fakeDaily }), modes: new ModeService({ now: () => w.clock.now, launchDate: LAUNCH, generateDaily: fakeDaily }) }), now: () => w.clock.now, log: () => undefined, stats: w.stats });
    w.kv.beforeCommit = async () => {
      w.kv.beforeCommit = null;
      const other = await racer.save(ALICE, req('2026-12-09', 0, longWin));
      assert.ok(other.ok && other.unlocked.includes('first_restoration'));
    };
    const mine = await w.progress.save(ALICE, req('2026-12-09', 0, win));
    assert.ok(!mine.ok && mine.status === 409, 'the loser of the race learns it lost and unlocks nothing');
    const result = await view(w, ALICE);
    assert.equal(result.stats.completedDays, 1);
    assert.equal(result.achievements.filter((a) => a.unlockedAt !== null).length, 1 + (result.stats.gold > 0 ? 1 : 0));
  });

  void it('a catch-up racing with a live improvement can neither undo it nor unlock twice', async () => {
    const w = world();
    await legacyEntry(w, ALICE, '2026-12-08', 'bronze', 9);
    await finish(w, ALICE, '2026-12-09', win);
    w.kv.set(playerKeys.stats(ALICE), serializeStatsRecord(EMPTY_RECORD));
    // The catch-up reads the entries, then a live save changes the record before the catch-up commits.
    let injected = false;
    w.kv.beforeCommit = async () => {
      if (injected) return;
      injected = true;
      w.kv.beforeCommit = null;
      await finish(w, ALICE, '2026-12-09', longWin, '2026-12-09T16:00:00Z');
    };
    await w.stats.catchUp(ALICE);
    const result = await view(w, ALICE);
    assert.equal(result.stats.completedDays, 2);
    const names = result.achievements.filter((a) => a.unlockedAt !== null).map((a) => a.id);
    assert.equal(new Set(names).size, names.length);
  });

  void it('a damaged record reads as empty and is rebuilt from the entries; it can never invent a day', async () => {
    const w = world();
    await finish(w, ALICE, '2026-12-09', win);
    for (const bad of ['not json', '{"schema":1,"days":{"2026-12-09":["gold",0,1]},"unlocked":{}}', '{"schema":1,"days":{"2026-12-09":["platinum",5,1]},"unlocked":{}}', '{"schema":1,"days":{},"unlocked":{"made_up":"2026-12-09T00:00:00Z"}}']) {
      w.kv.set(playerKeys.stats(ALICE), bad);
      assert.deepEqual(readStatsRecord(bad).days, {});
      const rebuilt = (await view(w, ALICE)).stats;
      assert.equal(rebuilt.completedDays, 1, 'the competitive entry is the source of truth');
    }
  });

  void it('Redis outages answer 503 and write nothing; the next request recovers', async () => {
    const w = world();
    const deps = { source: signedIn(ALICE), service: w.stats, limiter: generous(), log: () => undefined };
    w.kv.failNext(1);
    assert.equal((await handleStats(deps)).status, 503);
    assert.equal((await handleStats(deps)).status, 200);
  });
});

/** Writes an entry exactly as Phase 6C stored it, with no statistics (the state before this phase). */
async function legacyEntry(w: World, who: string, date: string, medal: Medal, moves: number): Promise<void> {
  const at = `${date}T12:00:00.000Z`;
  const entry = { schema: 1, date, puzzleId: `daily-${date}`, firstMovesUsed: moves, firstMedal: medal, firstCompletedAt: at, bestMovesUsed: moves, bestMedal: medal, bestAchievedAt: at, improvements: 0, score: moves * 10_000_000_000_000 + Date.parse(at) };
  w.kv.set(playerKeys.competitive(who, date), JSON.stringify(entry));
}

void describe('reconciling results from before Phase 6E', () => {
  void it('folds earlier verified days into the statistics once, with their streak, and unlocks what they earn', async () => {
    const w = world({ at: '2026-12-09T10:00:00Z' });
    for (const [date, medal, moves] of [['2026-12-07', 'bronze', 9], ['2026-12-08', 'silver', 7], ['2026-12-09', 'bronze', 9]] as const) await legacyEntry(w, ALICE, date, medal, moves);
    assert.equal(await w.kv.get(playerKeys.stats(ALICE)), null);
    const first = await view(w, ALICE);
    assert.deepEqual([first.stats.completedDays, first.stats.currentStreak, first.stats.longestStreak, first.stats.silver, first.stats.bronze], [3, 3, 3, 1, 2]);
    assert.deepEqual([...first.newlyUnlocked].sort(), ['first_restoration', 'on_a_roll']);
    const second = await view(w, ALICE);
    assert.deepEqual(second.newlyUnlocked, [], 'announced once');
    assert.deepEqual(second.achievements, first.achievements, 'the unlock times did not move');
    assert.ok(w.logs.some((l) => /\[stats\] caught up days=3/.test(l)));
  });

  void it('is bounded: explicit keys in a few chunks, never a scan, and nothing at all once synced', async () => {
    const w = world({ at: '2027-12-30T10:00:00Z' }); // more than a year after launch
    let calls = 0;
    const counted: ProgressKV = new Proxy(w.kv, {
      get(target, property, receiver) {
        const value: unknown = Reflect.get(target, property, receiver);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          if (property === 'mGet') calls += 1;
          return Reflect.apply(value, target, args);
        };
      },
    });
    const service = new StatsService({ kv: counted, now: () => w.clock.now, launchDate: LAUNCH, ratings: () => Promise.resolve(null), log: () => undefined });
    await service.get(ALICE);
    assert.ok(calls >= 1 && calls <= Math.ceil(WINDOW_DAYS / 100), `${calls} chunked reads for a 400-day window`);
    const synced = calls;
    await service.get(ALICE);
    assert.equal(calls, synced, 'a synced player costs no scan');
  });

  void it('a result older than the window is out of reach by design, never guessed', async () => {
    const w = world({ at: '2028-06-01T10:00:00Z' });
    await legacyEntry(w, ALICE, '2026-12-07', 'gold', 5);
    assert.equal((await view(w, ALICE)).stats.completedDays, 0, 'more than 400 days before today');
  });

  void it('Gold days are checked for a proven minimum a few at a time, newest first, never wrongly', async () => {
    const w = world({ at: '2026-12-20T10:00:00Z', rating: { gold: 5, silver: 6, provenOptimal: true } });
    const golds = ['2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17'];
    for (const date of golds) await legacyEntry(w, ALICE, date, 'gold', 5);
    await legacyEntry(w, ALICE, '2026-12-18', 'silver', 7);
    const first = await view(w, ALICE);
    assert.equal(w.ratingCalls.length, RATING_BUDGET, 'only a small budget of puzzle lookups per pass');
    assert.deepEqual(w.ratingCalls, golds.slice().reverse().slice(0, RATING_BUDGET));
    assert.equal(first.stats.perfectDays, RATING_BUDGET);
    assert.ok(first.newlyUnlocked.includes('perfect_efficiency'));
    const second = await view(w, ALICE);
    assert.equal(second.stats.perfectDays, golds.length, 'the rest are resolved on the next pass');
    assert.equal(w.ratingCalls.length, golds.length);
    const third = await view(w, ALICE);
    assert.equal(w.ratingCalls.length, golds.length, 'nothing left to check');
    assert.deepEqual(third.stats, second.stats);
  });

  void it('an older Gold day that matched a proven minimum unlocks Perfect Efficiency', async () => {
    const w = world({ at: '2026-12-20T10:00:00Z', rating: { gold: 5, silver: 6, provenOptimal: true } });
    await legacyEntry(w, ALICE, '2026-12-12', 'gold', 5);
    const synced = await view(w, ALICE);
    assert.equal(synced.stats.perfectDays, 1);
    assert.ok(synced.achievements.some((a) => a.id === 'perfect_efficiency' && a.unlockedAt !== null));
  });

  void it('a live completion first catches up earlier days, so streaks and unlocks include them', async () => {
    const w = world({ at: '2026-12-09T10:00:00Z' });
    await legacyEntry(w, ALICE, '2026-12-07', 'bronze', 9);
    await legacyEntry(w, ALICE, '2026-12-08', 'silver', 7);
    const done = await finish(w, ALICE, '2026-12-09', win);
    assert.deepEqual([...done.unlocked].filter((id) => id === 'on_a_roll' || id === 'first_restoration').sort(), ['first_restoration', 'on_a_roll'], 'the streak includes the older two days');
    const stats = (await view(w, ALICE)).stats;
    assert.deepEqual([stats.completedDays, stats.currentStreak], [3, 3]);
  });

  void it('a damaged entry is skipped, and another player\'s entries are never read', async () => {
    const w = world({ at: '2026-12-09T10:00:00Z' });
    w.kv.set(playerKeys.competitive(ALICE, '2026-12-08'), 'not json');
    await legacyEntry(w, BOB, '2026-12-08', 'gold', 5);
    assert.equal((await view(w, ALICE)).stats.completedDays, 0);
    assert.equal((await view(w, BOB)).stats.completedDays, 1);
  });
});

function signedIn(userId: string): IdentitySource {
  return source({ userId });
}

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

const generous = (): RateLimiter => new RateLimiter({ capacity: 1000, refillPerSecond: 1000 }, { capacity: 1000, refillPerSecond: 1000 });

void describe('API, guests and privacy', () => {
  void it('guests cannot read or earn anything: 401 and nothing is created', async () => {
    const w = world();
    for (const context of [{}, { loid: 'loid.1' }, { userId: 'not-an-id' }]) {
      const response = await handleStats({ source: source(context), service: w.stats, limiter: generous(), log: () => undefined });
      assert.equal(response.status, 401);
      assert.ok(!JSON.stringify(response.body).includes('completedDays'));
    }
    assert.equal((await handleStats({ source: source('throws'), service: w.stats, limiter: generous(), log: () => undefined })).status, 503);
    assert.deepEqual(w.kv.keys(), []);
    const submit = await handleSaveProgress({ source: source({}), service: w.progress, limiter: generous(), now: () => w.clock.now, log: () => undefined }, JSON.stringify(req('2026-12-09', 0, win)));
    assert.equal(submit.status, 401, 'a guest cannot submit a result, so no achievement can be earned');
  });

  void it('the response is the viewer\'s own and carries no account id, entry, score or action', async () => {
    const w = world();
    await finish(w, ALICE, '2026-12-09', win);
    await finish(w, BOB, '2026-12-09', longWin);
    const response = await handleStats({ source: source({ userId: ALICE }), service: w.stats, limiter: generous(), log: () => undefined });
    assert.equal(response.status, 200);
    assert.equal(response.headers?.['Cache-Control'], 'private, no-store');
    const json = JSON.stringify(response.body);
    for (const secret of ['t2_', 'solution', 'actions', 'ROTATE_ISLAND', 'opId', 'score', 'bestAchievedAt', 'puzzleId', 'revision']) assert.ok(!json.includes(secret), `leaks ${secret}`);
    const parsed = parseStatsResponse(response.body);
    assert.ok(parsed.ok && parsed.value.stats.averageBestMoves === win.length, "Bob's longer solution is not in Alice's numbers");
  });

  void it('save responses carry the unlock list, strictly parsed', async () => {
    const w = world();
    const response = await handleSaveProgress({ source: source({ userId: ALICE }), service: w.progress, limiter: generous(), now: () => w.clock.now, log: () => undefined }, JSON.stringify(req('2026-12-09', 0, win)));
    const parsed = parseSaveResponse(response.body);
    assert.ok(parsed.ok && parsed.value.unlocked.includes('first_restoration'));
    if (typeof response.body === 'object' && response.body !== null) {
      assert.ok(!parseSaveResponse({ ...response.body, unlocked: ['made_up'] }).ok);
      assert.ok(!parseSaveResponse({ ...response.body, unlocked: ['first_restoration', 'first_restoration'] }).ok);
      assert.ok(!parseSaveResponse({ ...response.body, unlocked: 'first_restoration' }).ok);
    }
  });

  void it('the response parser rejects inconsistent numbers, so a bad server can never show invented statistics', async () => {
    const w = world();
    await finish(w, ALICE, '2026-12-09', win);
    const good = await view(w, ALICE);
    const mutate = (patch: Record<string, unknown>) => ({ ...good, stats: { ...good.stats, ...patch } });
    for (const bad of [mutate({ gold: 5 }), mutate({ totalPoints: 7 }), mutate({ currentStreak: 9 }), mutate({ averageBestMoves: 99 }), mutate({ completionRate: 101 }), mutate({ firstDay: 'soon' }), mutate({ extra: 1 })]) assert.ok(!parseStatsResponse(bad).ok, JSON.stringify(bad.stats).slice(0, 80));
    assert.ok(!parseStatsResponse({ ...good, achievements: good.achievements.slice(1) }).ok, 'all eight must be listed');
    assert.ok(!parseStatsResponse({ ...good, achievements: good.achievements.map((a, i) => (i === 0 ? { ...a, target: 2 } : a)) }).ok);
    assert.ok(!parseStatsResponse({ ...good, newlyUnlocked: ['perfect_efficiency'] }).ok, 'cannot announce something that is locked');
    assert.ok(parseStatsResponse(good).ok);
  });

  void it('reads are rate limited per player', async () => {
    const w = world();
    const limiter = defaultStatsLimiter(() => 0);
    const deps = { source: source({ userId: ALICE }), service: w.stats, limiter, log: () => undefined };
    const statuses: number[] = [];
    for (let i = 0; i < 12; i += 1) statuses.push((await handleStats(deps)).status);
    assert.equal(statuses.filter((s) => s === 200).length, 10);
    const limited = await handleStats(deps);
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers?.['Retry-After']) >= 1);
    assert.equal((await handleStats({ ...deps, source: source({ userId: BOB }) })).status, 200);
  });
});
