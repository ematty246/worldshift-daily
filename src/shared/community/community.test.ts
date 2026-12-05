import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { generateDailyPuzzle, type DailyGeneration } from '../daily/daily-generator.ts';
import { DailyService } from '../daily/daily-service.ts';
import type { PerformanceRating } from '../daily/rating.ts';
import { ModeService } from '../modes/mode-service.ts';
import { RateLimiter } from '../modes/rate-limit.ts';
import type { ContextSnapshot, IdentitySource } from '../player/identity.ts';
import { playerKeys } from '../player/player-keys.ts';
import type { PuzzleAction } from '../puzzle-engine.ts';
import { handleSaveProgress } from '../progress/progress-handlers.ts';
import { ProgressService, type PuzzleSource } from '../progress/progress-service.ts';
import { MemoryProgressKV, type ProgressKV } from '../progress/progress-store.ts';
import { newOpId, type SaveRequest, type SavedAction } from '../progress/progress.ts';
import { createPuzzleSource } from '../progress/puzzle-source.ts';
import { MOVE_BUDGET } from '../world-layout.ts';
import { COMMUNITY_MILESTONES, dayFacts, milestoneState, parseCommunityResponse, restorationPercent, type CommunityResponse } from './community.ts';
import { defaultCommunityLimiter, handleCommunity } from './community-handlers.ts';
import { contributionChange, readCommunityCounts, readMarker, serializeMarker } from './community-records.ts';
import { CommunityService } from './community-service.ts';
import { SHARE_MAX_LENGTH, buildShareMessage, safePostLink, validateShareInput, type ShareInput } from './share.ts';

/** Phase 6F: community restoration and spoiler-free sharing. */

const LAUNCH = '2026-12-02';
const DAY = '2026-12-09';
const player = (n: number): string => `t2_p${String(n).padStart(3, '0')}`;
const ALICE = player(1);
const BOB = player(2);
const CARA = player(3);

const base: DailyGeneration = generateDailyPuzzle(DAY);
/** The same genuine board under any date, so a test can play several days without regenerating puzzles. */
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
const firstMove = win[0];
if (!firstMove) throw new Error('empty solution');
const longWin: SavedAction[] = [{ type: 'ROTATE_ISLAND', islandId: firstMove.islandId, direction: 'clockwise' }, { type: 'ROTATE_ISLAND', islandId: firstMove.islandId, direction: 'anticlockwise' }, ...win];
assert.ok(longWin.length <= MOVE_BUDGET);
/** One move of a real solution: a valid action that does not restore the world. */
const oneMove: SavedAction[] = win.slice(0, 1);

/** Gold at `win` moves, Silver one more, so `longWin` (two more) is Bronze: medal changes are easy to provoke. */
const RATING: Pick<PerformanceRating, 'gold' | 'silver' | 'provenOptimal'> = { gold: win.length, silver: win.length + 1, provenOptimal: false };

type World = { kv: MemoryProgressKV; progress: ProgressService; community: CommunityService; modes: ModeService; clock: { now: number }; logs: string[] };

function world(options: { at?: string; openTtlMs?: number; cacheCapacity?: number } = {}): World {
  const clock = { now: Date.parse(options.at ?? `${DAY}T10:00:00Z`) };
  const now = (): number => clock.now;
  const logs: string[] = [];
  const kv = new MemoryProgressKV(now);
  const daily = new DailyService({ now, launchDate: LAUNCH, generate: fakeDaily });
  const modes = new ModeService({ now, launchDate: LAUNCH, generateDaily: fakeDaily });
  const real = createPuzzleSource({ daily, modes });
  const puzzles: PuzzleSource = {
    resolve: async (mode, ref, id, purpose, nowMs) => {
      const found = await real.resolve(mode, ref, id, purpose, nowMs);
      return found.ok ? { ...found, rating: { ...found.rating, ...RATING } } : found;
    },
  };
  const community = new CommunityService({ kv, now, launchDate: LAUNCH, log: (line) => logs.push(line), ...(options.openTtlMs !== undefined ? { openTtlMs: options.openTtlMs } : {}), ...(options.cacheCapacity ? { cacheCapacity: options.cacheCapacity } : {}) });
  const progress = new ProgressService({
    kv,
    puzzles,
    now,
    log: (line) => logs.push(line),
    competitiveLimiter: new RateLimiter({ capacity: 10_000, refillPerSecond: 10_000 }, { capacity: 10_000, refillPerSecond: 10_000 }),
    community,
  });
  return { kv, progress, community, modes, clock, logs };
}

const req = (date: string, baseRevision: number, actions: readonly SavedAction[], opId = newOpId()): SaveRequest => ({ mode: 'daily', puzzleId: `daily-${date}`, baseRevision, opId, actions });

/** Saves `actions` on `date` for `who` at `at`, resetting any earlier attempt first (as "Play again" would). */
async function play(w: World, who: string, date: string, actions: readonly SavedAction[], at = `${date}T12:00:00Z`) {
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

async function view(w: World, date: string | null = null, who: string | null = null): Promise<CommunityResponse> {
  const outcome = await w.community.view(date, who ? { userId: who } : null);
  assert.ok(outcome.ok, outcome.ok ? '' : outcome.message);
  const parsed = parseCommunityResponse(outcome.response);
  assert.ok(parsed.ok, parsed.ok ? '' : parsed.reason);
  return outcome.response;
}

const numbers = (r: CommunityResponse): [number, number, number, number, number] => [r.participants, r.restorations, r.medals.gold, r.medals.silver, r.medals.bronze];

void describe('milestones and percentages', () => {
  void it('the eight permanent milestones are 1, 10, 25, 50, 100, 250, 500 and 1,000', () => {
    assert.deepEqual([...COMMUNITY_MILESTONES], [1, 10, 25, 50, 100, 250, 500, 1000]);
  });

  void it('real counts give the next milestone and progress toward it; zero is handled safely', () => {
    const zero = milestoneState(0);
    assert.deepEqual([zero.reached, zero.next, zero.previous, zero.remaining, zero.fraction], [[], 1, 0, 1, 0]);
    assert.deepEqual([milestoneState(1).reached, milestoneState(1).next, milestoneState(1).fraction], [[1], 10, 0]);
    const mid = milestoneState(5);
    assert.deepEqual([mid.next, mid.previous, mid.remaining, Math.round(mid.fraction * 100)], [10, 1, 5, 44]);
    assert.deepEqual([milestoneState(10).reached, milestoneState(10).next], [[1, 10], 25]);
    assert.deepEqual([milestoneState(24).next, milestoneState(25).next, milestoneState(999).next, milestoneState(1000).next], [25, 50, 1000, null]);
    const done = milestoneState(5000);
    assert.deepEqual([done.reached.length, done.next, done.remaining, done.fraction], [8, null, null, 1]);
    for (const bad of [-5, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(milestoneState(bad).count, 0, String(bad));
  });

  void it('the restoration percentage is winners over participants, and null with no one (never a made-up number)', () => {
    assert.equal(restorationPercent(0, 0), null);
    assert.equal(restorationPercent(3, 1), 33);
    assert.equal(restorationPercent(8, 5), 63);
    assert.equal(restorationPercent(4, 4), 100);
    assert.equal(restorationPercent(2, 9), 100, 'never above 100%');
  });

  void it('a day names its challenge and difficulty from the calendar', () => {
    const facts = dayFacts(DAY, LAUNCH);
    assert.equal(facts.challengeNumber, 8);
    assert.ok(['easy', 'medium', 'hard'].includes(facts.difficulty));
  });
});

void describe('the contribution marker is the only thing that moves a counter', () => {
  void it('first action: one participant; first win: one restorer; improvement: the medal is replaced; nothing after that', () => {
    const none = readMarker(null);
    assert.equal(contributionChange(DAY, none, { participates: false, medal: null }), null);
    const joined = contributionChange(DAY, none, { participates: true, medal: null });
    assert.deepEqual(joined?.hincrs.map((h) => [h.field, h.by]), [['participants', 1]]);
    const marker = joined?.marker;
    assert.ok(marker);
    const won = contributionChange(DAY, { kind: 'ok', marker }, { participates: true, medal: 'bronze' });
    assert.deepEqual(won?.hincrs.map((h) => [h.field, h.by]), [['bronze', 1]]);
    assert.ok(won);
    const better = contributionChange(DAY, { kind: 'ok', marker: won.marker }, { participates: true, medal: 'gold' });
    assert.deepEqual(better?.hincrs.map((h) => [h.field, h.by]), [['bronze', -1], ['gold', 1]], 'the old medal leaves, the new one joins');
    assert.ok(better);
    assert.equal(contributionChange(DAY, { kind: 'ok', marker: better.marker }, { participates: true, medal: 'gold' }), null, 'the same state changes nothing');
    assert.equal(contributionChange(DAY, { kind: 'ok', marker: better.marker }, { participates: true, medal: null }), null, 'an unfinished replay never removes a win');
  });

  void it('a restorer who was never seen playing still counts as a participant', () => {
    const change = contributionChange(DAY, { kind: 'absent' }, { participates: false, medal: 'silver' });
    assert.deepEqual(change?.hincrs.map((h) => [h.field, h.by]), [['participants', 1], ['silver', 1]]);
  });

  void it('a damaged marker changes nothing, rather than risk a double count', () => {
    for (const bad of ['not json', '{"schema":2,"participated":true,"medal":null}', '{"schema":1,"participated":true,"medal":"platinum"}', '[]']) {
      const state = readMarker(bad);
      assert.equal(state.kind, 'damaged', bad);
      assert.equal(contributionChange(DAY, state, { participates: true, medal: 'gold' }), null);
    }
    assert.deepEqual(readMarker(serializeMarker({ participated: true, medal: 'gold' })), { kind: 'ok', marker: { participated: true, medal: 'gold' } });
  });
});

void describe('live counting inside the save transaction', () => {
  void it('an empty community shows zeros, no percentage and the first milestone as next', async () => {
    const w = world();
    const empty = await view(w);
    assert.deepEqual(numbers(empty), [0, 0, 0, 0, 0]);
    assert.equal(empty.restorationPercent, null);
    assert.equal(milestoneState(empty.restorations).next, 1);
    assert.deepEqual([empty.open, empty.current, empty.viewer, empty.you], [true, true, 'guest', null]);
  });

  void it('one participant needs one valid action; an empty save and a repeat are not extra participants', async () => {
    const w = world();
    w.clock.now = Date.parse(`${DAY}T10:00:00Z`);
    await w.progress.save(ALICE, req(DAY, 0, []));
    assert.equal((await view(w)).participants, 0, 'an empty board is not an action');
    w.clock.now += 6000;
    await w.progress.save(ALICE, req(DAY, 1, oneMove));
    w.clock.now += 6000;
    assert.deepEqual(numbers(await view(w)), [1, 0, 0, 0, 0]);
    await w.progress.save(ALICE, req(DAY, 2, win.slice(0, 2)));
    await w.progress.save(ALICE, req(DAY, 3, oneMove));
    w.clock.now += 6000;
    assert.equal((await view(w)).participants, 1, 'more moves by the same player never add participants');
  });

  void it('a verified win adds one restoration with its medal, and the winner is a participant', async () => {
    const w = world();
    await play(w, ALICE, DAY, win);
    const day = await view(w);
    assert.deepEqual(numbers(day), [1, 1, 1, 0, 0]);
    assert.equal(day.restorationPercent, 100);
    assert.equal(milestoneState(day.restorations).reached.length, 1);
  });

  void it('participants who do not win lower the percentage; milestones use restorations only', async () => {
    const w = world();
    await play(w, ALICE, DAY, win);
    await play(w, BOB, DAY, oneMove);
    await play(w, CARA, DAY, oneMove);
    const day = await view(w);
    assert.deepEqual(numbers(day), [3, 1, 1, 0, 0]);
    assert.equal(day.restorationPercent, 33);
  });

  void it('Play again and a repeat of the same result never inflate anything', async () => {
    const w = world();
    await play(w, ALICE, DAY, win);
    await play(w, ALICE, DAY, win, `${DAY}T13:00:00Z`);
    await play(w, ALICE, DAY, win, `${DAY}T14:00:00Z`);
    assert.deepEqual(numbers(await view(w)), [1, 1, 1, 0, 0]);
  });

  void it('a duplicate or retried submission is byte-for-byte a no-op', async () => {
    const w = world();
    const request = req(DAY, 0, win, 'abcdefabcdefabcd');
    w.clock.now = Date.parse(`${DAY}T10:00:00Z`);
    assert.ok((await w.progress.save(ALICE, request)).ok);
    const before = JSON.stringify([[...w.kv.hashes.entries()].map(([k, v]) => [k, [...v.entries()]]), [...w.kv.strings.entries()].map(([k, v]) => [k, v.value])]);
    for (let i = 0; i < 3; i += 1) {
      w.clock.now += 1000;
      const retry = await w.progress.save(ALICE, request);
      assert.ok(retry.ok && retry.status === 'duplicate');
    }
    assert.equal(JSON.stringify([[...w.kv.hashes.entries()].map(([k, v]) => [k, [...v.entries()]]), [...w.kv.strings.entries()].map(([k, v]) => [k, v.value])]), before);
  });

  void it('a medal improvement replaces the old medal: Bronze leaves, Gold joins, the total stays one', async () => {
    const w = world();
    await play(w, ALICE, DAY, longWin);
    assert.deepEqual(numbers(await view(w)), [1, 1, 0, 0, 1], 'two extra moves is Bronze');
    await play(w, ALICE, DAY, win, `${DAY}T14:00:00Z`);
    w.clock.now += 6000;
    assert.deepEqual(numbers(await view(w)), [1, 1, 1, 0, 0]);
    await play(w, ALICE, DAY, longWin, `${DAY}T15:00:00Z`);
    w.clock.now += 6000;
    assert.deepEqual(numbers(await view(w)), [1, 1, 1, 0, 0], 'a worse replay never takes a medal away');
  });

  void it('players are counted independently and the medal distribution adds up to the restorations', async () => {
    const w = world();
    for (let i = 1; i <= 6; i += 1) await play(w, player(i), DAY, i % 2 === 0 ? win : longWin);
    for (let i = 7; i <= 9; i += 1) await play(w, player(i), DAY, oneMove);
    const day = await view(w);
    assert.deepEqual(numbers(day), [9, 6, 3, 0, 3]);
    assert.equal(day.medals.gold + day.medals.silver + day.medals.bronze, day.restorations);
    assert.equal(day.restorationPercent, 67);
  });

  void it("every personal contribution is the viewer's own: status, medal and moves", async () => {
    const w = world();
    await play(w, ALICE, DAY, win);
    await play(w, BOB, DAY, oneMove);
    w.clock.now += 6000;
    assert.deepEqual((await view(w, null, ALICE)).you, { status: 'restored', medal: 'gold', moves: win.length });
    assert.deepEqual((await view(w, null, BOB)).you, { status: 'participated', medal: null, moves: null });
    assert.deepEqual((await view(w, null, CARA)).you, { status: 'none', medal: null, moves: null });
    assert.equal((await view(w, null, ALICE)).viewer, 'signed_in');
  });

  void it('winning on the very first save still counts one participant and one restoration', async () => {
    const w = world();
    const saved = await play(w, ALICE, DAY, win);
    assert.equal(saved.competitive?.change, 'created');
    assert.deepEqual(numbers(await view(w)), [1, 1, 1, 0, 0]);
  });
});

void describe('what never counts: guests, other modes, tutorial and late results', () => {
  void it('archive, practice and the tutorial leave the community untouched', async () => {
    const w = world();
    w.clock.now = Date.parse(`${DAY}T10:00:00Z`);
    const archived = await w.progress.save(ALICE, { mode: 'archive', puzzleId: 'daily-2026-12-08', baseRevision: 0, opId: newOpId(), actions: win });
    assert.ok(archived.ok && archived.completedNow);
    const practised = await w.progress.save(ALICE, { mode: 'practice', puzzleId: 'practice-easy-aaaaaa', baseRevision: 0, opId: newOpId(), actions: [{ type: 'ROTATE_ISLAND', islandId: firstMove.islandId, direction: 'clockwise' }] });
    assert.ok(practised.ok);
    assert.ok(!(await w.progress.save(ALICE, req('prototype-001', 0, oneMove))).ok, 'the tutorial board has no valid id');
    assert.deepEqual([...w.kv.hashes.keys()].filter((k) => k.startsWith('ws:v1:community:')), []);
    assert.ok(!w.kv.keys().some((k) => k.includes(':community:')));
    assert.deepEqual(numbers(await view(w, '2026-12-08')), [0, 0, 0, 0, 0]);
    assert.deepEqual(numbers(await view(w)), [0, 0, 0, 0, 0]);
  });

  void it('guests cannot contribute: a guest save is refused and a guest view writes nothing', async () => {
    const w = world();
    const guest = (context: Partial<ContextSnapshot>): IdentitySource => source(context);
    const submit = await handleSaveProgress({ source: guest({}), service: w.progress, limiter: generous(), now: () => w.clock.now, log: () => undefined }, JSON.stringify(req(DAY, 0, win)));
    assert.equal(submit.status, 401);
    const before = JSON.stringify([...w.kv.keys()].sort());
    const response = await handleCommunity({ source: guest({ loid: 'loid.1' }), service: w.community, limiter: generous(), log: () => undefined }, {});
    assert.equal(response.status, 200);
    const parsed = parseCommunityResponse(response.body);
    assert.ok(parsed.ok && parsed.value.viewer === 'guest' && parsed.value.you === null && parsed.value.participants === 0);
    assert.equal(JSON.stringify([...w.kv.keys()].sort()), before, 'viewing as a guest creates nothing');
  });

  void it('late results never count: finishing after midnight adds no restoration and no participant', async () => {
    const w = world({ at: `${DAY}T23:00:00Z` });
    w.clock.now = Date.parse(`${DAY}T23:00:00Z`);
    await w.progress.save(ALICE, req(DAY, 0, oneMove));
    w.clock.now = Date.parse('2026-12-10T00:00:01Z');
    const late = await w.progress.save(ALICE, req(DAY, 1, win));
    assert.ok(late.ok && late.competitive?.change === 'late');
    // Bob only ever acts after midnight, on yesterday's board.
    const lateOnly = await w.progress.save(BOB, req(DAY, 0, win));
    assert.ok(lateOnly.ok && lateOnly.competitive?.change === 'late');
    const closed = await view(w, DAY);
    assert.deepEqual(numbers(closed), [1, 0, 0, 0, 0], 'Alice took part on time; neither late completion counts');
    assert.equal(closed.open, false);
  });
});

void describe('UTC rollover keeps every day separate', () => {
  void it('the last millisecond counts for the day, midnight starts a new one, and old days stay readable', async () => {
    const w = world({ at: `${DAY}T23:59:59.000Z` });
    w.clock.now = Date.parse(`${DAY}T23:59:59.999Z`);
    assert.ok((await w.progress.save(ALICE, req(DAY, 0, win))).ok);
    w.clock.now = Date.parse('2026-12-10T00:00:00.000Z');
    assert.ok((await w.progress.save(ALICE, req('2026-12-10', 0, win))).ok);
    assert.ok((await w.progress.save(BOB, req('2026-12-10', 0, oneMove))).ok);
    w.clock.now += 6000;
    assert.deepEqual(numbers(await view(w, DAY)), [1, 1, 1, 0, 0]);
    assert.deepEqual(numbers(await view(w)), [2, 1, 1, 0, 0]);
    const old = await view(w, DAY);
    assert.deepEqual([old.open, old.current], [false, false]);
    assert.equal((await view(w)).current, true);
  });

  void it('today\'s puzzle can never change yesterday\'s totals', async () => {
    const w = world({ at: `${DAY}T10:00:00Z` });
    await play(w, ALICE, DAY, win);
    const before = numbers(await view(w, DAY));
    await play(w, BOB, '2026-12-10', win, '2026-12-10T09:00:00Z');
    assert.deepEqual(numbers(await view(w, DAY)), before);
  });

  void it('date rules: no future days, nothing before launch, strict format', async () => {
    const w = world();
    for (const [date, status] of [['2026-12-10', 403], ['2026-12-01', 404], ['2026-02-30', 400], ['yesterday', 400], ['2026-12-9', 400]] as const) {
      const outcome = await w.community.view(date, null);
      assert.ok(!outcome.ok && outcome.status === status, date);
    }
    assert.ok((await w.community.view(LAUNCH, null)).ok, 'launch day itself exists');
  });
});

void describe('races and storage failures', () => {
  void it('a failure at commit counts nothing; the retry then counts the player once', async () => {
    const w = world();
    const request = req(DAY, 0, win);
    w.kv.beforeCommit = () => {
      w.kv.beforeCommit = null;
      w.kv.failNext(1);
    };
    const failed = await w.progress.save(ALICE, request);
    assert.ok(!failed.ok && failed.status === 503);
    assert.deepEqual(w.kv.keys(), [], 'no marker, no counter, no entry');
    assert.ok((await w.progress.save(ALICE, request)).ok);
    assert.deepEqual(numbers(await view(w)), [1, 1, 1, 0, 0]);
  });

  void it('two saves racing for one player: the loser re-reads, and the player is counted once', async () => {
    const w = world();
    const racer = new ProgressService({
      kv: w.kv,
      puzzles: createPuzzleSource({ daily: new DailyService({ now: () => w.clock.now, launchDate: LAUNCH, generate: fakeDaily }), modes: new ModeService({ now: () => w.clock.now, launchDate: LAUNCH, generateDaily: fakeDaily }) }),
      now: () => w.clock.now,
      log: () => undefined,
      community: w.community,
    });
    w.kv.beforeCommit = async () => {
      w.kv.beforeCommit = null;
      const other = await racer.save(ALICE, req(DAY, 0, oneMove));
      assert.ok(other.ok);
    };
    const mine = await w.progress.save(ALICE, req(DAY, 0, win));
    assert.ok(!mine.ok && mine.status === 409);
    w.clock.now += 6000;
    assert.deepEqual(numbers(await view(w)), [1, 0, 0, 0, 0]);
  });

  void it('many players saving in turn count each exactly once', async () => {
    const w = world();
    await Promise.all(Array.from({ length: 12 }, (_, i) => play(w, player(i + 1), DAY, i % 3 === 0 ? win : oneMove)));
    assert.deepEqual(numbers(await view(w)), [12, 4, 4, 0, 0]);
  });

  void it('a damaged marker blocks changes for that player only, and never double counts', async () => {
    const w = world();
    await play(w, ALICE, DAY, oneMove);
    w.kv.set(playerKeys.communityMarker(ALICE, DAY), 'garbage');
    await play(w, ALICE, DAY, win, `${DAY}T13:00:00Z`);
    w.clock.now += 6000;
    assert.equal((await view(w)).participants, 1, 'no second participant from a damaged marker');
    await play(w, BOB, DAY, win);
    w.clock.now += 6000;
    assert.equal((await view(w)).restorations, 1, "Bob is unaffected by Alice's damaged marker");
  });

  void it('a read failure answers 503 through the handler and recovers on the next request', async () => {
    const w = world();
    const guest = { source: source({}), service: w.community, limiter: generous(), log: () => undefined };
    w.kv.failNext(1);
    const down = await handleCommunity(guest, {});
    assert.equal(down.status, 503);
    assert.ok(Number(down.headers?.['Retry-After']) >= 1);
    assert.equal((await handleCommunity(guest, {})).status, 200);
  });

  void it('a failed catch-up never hides the public totals from a signed-in player', async () => {
    const w = world();
    await play(w, BOB, DAY, win);
    w.clock.now += 6000;
    w.kv.failNext(1); // consumed by the best-effort catch-up, which is skipped
    const response = await handleCommunity({ source: source({ userId: ALICE }), service: w.community, limiter: generous(), log: () => undefined }, {});
    assert.equal(response.status, 200);
    const parsed = parseCommunityResponse(response.body);
    assert.ok(parsed.ok && parsed.value.restorations === 1);
    assert.ok(w.logs.some((l) => /reconcile skipped/.test(l)));
  });
});

/** A Phase 6C/6D-era entry, written with no community marker (the state before this phase). */
function legacyEntry(w: World, who: string, date: string, medal: 'gold' | 'silver' | 'bronze', moves: number): void {
  const at = `${date}T12:00:00.000Z`;
  const entry = { schema: 1, date, puzzleId: `daily-${date}`, firstMovesUsed: moves, firstMedal: medal, firstCompletedAt: at, bestMovesUsed: moves, bestMedal: medal, bestAchievedAt: at, improvements: 0, score: moves * 10_000_000_000_000 + Date.parse(at) };
  w.kv.set(playerKeys.competitive(who, date), JSON.stringify(entry));
}

function legacyAttempt(w: World, who: string, date: string, actions: readonly SavedAction[], updatedAt: string): void {
  w.kv.set(playerKeys.progress(who, 'daily', `daily-${date}`), JSON.stringify({ schema: 1, mode: 'daily', puzzleId: `daily-${date}`, actions, revision: 1, lastOpId: 'abcdefabcdefabcd', updatedAt, outcome: 'playing' }));
}

void describe('reconciling results from before Phase 6F', () => {
  void it('a verified older winner is counted once, as a participant and a restorer, and never twice', async () => {
    const w = world();
    legacyEntry(w, ALICE, DAY, 'silver', 8);
    assert.deepEqual(numbers(await view(w)), [0, 0, 0, 0, 0], 'nothing is guessed before the owner is seen');
    assert.deepEqual(numbers(await view(w, null, ALICE)), [1, 1, 0, 1, 0]);
    w.clock.now += 6000;
    assert.deepEqual(numbers(await view(w, null, ALICE)), [1, 1, 0, 1, 0], 'a second pass changes nothing');
    assert.ok(w.logs.filter((l) => /\[community\] reconciled/.test(l)).length === 1);
  });

  void it('opening the game (loading progress) reconciles that day too', async () => {
    const w = world();
    legacyEntry(w, ALICE, DAY, 'gold', 7);
    legacyAttempt(w, BOB, DAY, oneMove, `${DAY}T09:00:00Z`);
    await w.progress.load(ALICE, 'daily', `daily-${DAY}`);
    await w.progress.load(BOB, 'daily', `daily-${DAY}`);
    w.clock.now += 6000;
    assert.deepEqual(numbers(await view(w)), [2, 1, 1, 0, 0]);
  });

  void it('older participation counts only when it is provable: actions, this date, saved before the day ended', async () => {
    const w = world({ at: '2026-12-10T08:00:00Z' });
    legacyAttempt(w, ALICE, DAY, oneMove, `${DAY}T20:00:00Z`);
    legacyAttempt(w, BOB, DAY, oneMove, '2026-12-10T01:00:00Z'); // last saved after the day ended: cannot prove it was on time
    legacyAttempt(w, CARA, DAY, [], `${DAY}T20:00:00Z`);
    for (const who of [ALICE, BOB, CARA]) await view(w, DAY, who);
    assert.deepEqual(numbers(await view(w, DAY)), [1, 0, 0, 0, 0]);
  });

  void it('catching up a winner who also has a stored attempt still counts them once', async () => {
    const w = world();
    legacyEntry(w, ALICE, DAY, 'bronze', 9);
    legacyAttempt(w, ALICE, DAY, win, `${DAY}T10:00:00Z`);
    await view(w, null, ALICE);
    w.clock.now += 6000;
    assert.deepEqual(numbers(await view(w)), [1, 1, 0, 0, 1]);
  });

  void it("one player's records can never be reconciled into another's totals", async () => {
    const w = world();
    legacyEntry(w, ALICE, DAY, 'gold', 7);
    await view(w, null, BOB);
    await view(w, null, CARA);
    assert.deepEqual(numbers(await view(w)), [0, 0, 0, 0, 0]);
  });

  void it('is bounded: one marker read when there is nothing, a handful of explicit-key reads when there is', async () => {
    const w = world();
    let calls = 0;
    const counted: ProgressKV = new Proxy(w.kv, {
      get(target, property, receiver) {
        const value: unknown = Reflect.get(target, property, receiver);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          calls += 1;
          return Reflect.apply(value, target, args);
        };
      },
    });
    const service = new CommunityService({ kv: counted, now: () => w.clock.now, launchDate: LAUNCH, log: () => undefined });
    await service.reconcile(ALICE, DAY);
    assert.ok(calls <= 4, `${calls} commands for a player with nothing to reconcile`);
    legacyEntry(w, ALICE, DAY, 'gold', 7);
    calls = 0;
    await service.reconcile(ALICE, DAY);
    assert.ok(calls <= 8, `${calls} commands for a player with something to reconcile`);
    calls = 0;
    await service.reconcile(ALICE, DAY);
    assert.equal(calls, 1, 'once recorded, repeating costs a single marker read');
  });

  void it('a reconciliation racing a live save counts the player once', async () => {
    const w = world();
    legacyEntry(w, ALICE, DAY, 'bronze', 9);
    let injected = false;
    w.kv.beforeCommit = async () => {
      if (injected) return;
      injected = true;
      w.kv.beforeCommit = null;
      await play(w, ALICE, DAY, win, `${DAY}T15:00:00Z`);
    };
    await w.community.reconcile(ALICE, DAY);
    w.clock.now += 6000;
    const day = await view(w);
    assert.equal(day.participants, 1);
    assert.equal(day.restorations, 1);
    assert.equal(day.medals.gold + day.medals.silver + day.medals.bronze, 1);
  });
});

void describe('performance, privacy and protocol', () => {
  void it('a clock that moves backwards never makes an old cached page look fresh', async () => {
    const w = world({ at: '2026-12-10T09:00:00Z' });
    await play(w, ALICE, '2026-12-10', win, '2026-12-10T09:00:00Z');
    w.clock.now += 6000;
    assert.deepEqual(numbers(await view(w)), [1, 1, 1, 0, 0]);
    // The clock jumps back a day (skew between instances, or a restarted test): the cached page is older than "now".
    w.kv.hashes.delete(playerKeys.community('2026-12-10'));
    w.clock.now = Date.parse('2026-12-10T08:00:00Z');
    assert.deepEqual(numbers(await view(w)), [0, 0, 0, 0, 0], 'the page was re-read, not served from a cache from the future');
  });

  void it('totals are cached briefly, refreshed after a write, and the cache is bounded', async () => {
    const w = world({ cacheCapacity: 3, openTtlMs: 5000 });
    await play(w, ALICE, DAY, oneMove);
    w.clock.now += 6000;
    await view(w);
    await view(w);
    await view(w);
    assert.equal(w.community.countReads, 1, 'three requests, one Redis read');
    await play(w, BOB, DAY, win);
    assert.equal((await view(w)).participants, 2, 'a save shows immediately on this instance');
    for (const date of ['2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']) await view(w, date);
    assert.ok(w.community.cacheSize <= 3);
  });

  void it('responses carry counts and the viewer\'s own status only: no account id, key, solution or other player', async () => {
    const w = world();
    await play(w, ALICE, DAY, win);
    await play(w, BOB, DAY, oneMove);
    w.clock.now += 6000;
    const response = await handleCommunity({ source: source({ userId: ALICE }), service: w.community, limiter: generous(), log: () => undefined }, {});
    assert.equal(response.status, 200);
    assert.equal(response.headers?.['Cache-Control'], 'private, no-store');
    const json = JSON.stringify(response.body);
    for (const secret of ['t2_', 'ws:v1', 'solution', 'actions', 'ROTATE_ISLAND', 'marker', 'opId', 'revision', 'bob', 'alice']) assert.ok(!json.includes(secret), `leaks ${secret}`);
    assert.ok(parseCommunityResponse(response.body).ok);
  });

  void it('the query cannot name a player or ask for an odd period', async () => {
    const w = world();
    const deps = { source: source({ userId: ALICE }), service: w.community, limiter: generous(), log: () => undefined };
    assert.equal((await handleCommunity(deps, { date: 'x'.repeat(40) })).status, 400);
    assert.equal((await handleCommunity(deps, { date: '2026-12-10' })).status, 403);
    assert.equal((await handleCommunity(deps, { date: '2026-12-01' })).status, 404);
    assert.equal((await handleCommunity(deps, { date: DAY })).status, 200);
    assert.equal((await handleCommunity(deps, {})).status, 200);
  });

  void it('reads are rate limited per player, with a shared pool for logged-out visitors', async () => {
    const w = world();
    const limiter = defaultCommunityLimiter(() => 0);
    const statuses: number[] = [];
    for (let i = 0; i < 22; i += 1) statuses.push((await handleCommunity({ source: source({ userId: ALICE }), service: w.community, limiter, log: () => undefined }, {})).status);
    assert.equal(statuses.filter((s) => s === 200).length, 20);
    const limited = await handleCommunity({ source: source({ userId: ALICE }), service: w.community, limiter, log: () => undefined }, {});
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers?.['Retry-After']) >= 1);
    const pool = defaultCommunityLimiter(() => 0);
    let guests = 0;
    for (let i = 0; i < 60; i += 1) if ((await handleCommunity({ source: source({ loid: `loid.${i}` }), service: w.community, limiter: pool, log: () => undefined }, {})).status === 200) guests += 1;
    assert.equal(guests, 40, 'rotating logged-out ids cannot exceed the shared pool');
  });

  void it('the response parser rejects inconsistent numbers, so a bad server can never show invented ones', async () => {
    const w = world();
    await play(w, ALICE, DAY, win);
    await play(w, BOB, DAY, oneMove);
    w.clock.now += 6000;
    const good = await view(w, null, ALICE);
    const bad: Record<string, unknown>[] = [
      { ...good, restorations: 5 },
      { ...good, participants: 0 },
      { ...good, restorationPercent: 99 },
      { ...good, medals: { ...good.medals, gold: 7 } },
      { ...good, medals: { ...good.medals, extra: 1 } },
      { ...good, viewer: 'guest' },
      { ...good, you: { status: 'restored', medal: null, moves: null } },
      { ...good, you: { status: 'participated', medal: 'gold', moves: 3 } },
      { ...good, extra: 1 },
      { ...good, date: '2026-02-30' },
      { ...good, difficulty: 'impossible' },
    ];
    for (const item of bad) assert.ok(!parseCommunityResponse(item).ok, JSON.stringify(item).slice(0, 90));
    const guestView = await view(w);
    assert.ok(!parseCommunityResponse({ ...guestView, you: { status: 'none', medal: null, moves: null } }).ok, 'a guest cannot have a contribution');
    assert.ok(parseCommunityResponse(good).ok);
  });

  void it('counts read from storage are clamped so a winner can never outnumber participants', async () => {
    const w = world();
    w.kv.hashes.set(playerKeys.community(DAY), new Map([['participants', '1'], ['gold', '3'], ['silver', 'x'], ['bronze', '-4']]));
    assert.deepEqual(await readCommunityCounts(w.kv, DAY), { participants: 3, restorations: 3, medals: { gold: 3, silver: 0, bronze: 0 } });
  });
});

function source(context: Partial<ContextSnapshot>): IdentitySource {
  return {
    readContext: () => ({ userId: undefined, username: undefined, snoovatar: undefined, loid: undefined, ...context }),
    fetchCurrentUser: () => Promise.resolve(undefined),
    fetchSnoovatar: () => Promise.resolve(undefined),
  };
}

const generous = (): RateLimiter => new RateLimiter({ capacity: 1000, refillPerSecond: 1000 }, { capacity: 1000, refillPerSecond: 1000 }, { capacity: 1000, refillPerSecond: 1000 });

const SHARE: ShareInput = { challengeNumber: 8, date: DAY, difficulty: 'medium', moves: 7, moveBudget: 10, medal: 'silver', restoredPercent: 100, link: 'https://www.reddit.com/r/worldshift_dev/comments/1abc2de/' };

void describe('spoiler-free sharing', () => {
  void it('names the challenge, date, difficulty, verified moves, medal and restoration, with a symbolic line and the post link', () => {
    const message = buildShareMessage(SHARE);
    assert.ok(message);
    assert.equal(message.text, ['WorldShift Daily #8 · Dec 9 · Medium', '🥈 Silver · 7/10 moves · 100% restored', '🟩🟩🟩🟩🟩🟩🟩⬛⬛⬛', 'Verified on Reddit', 'https://www.reddit.com/r/worldshift_dev/comments/1abc2de/'].join('\n'));
    assert.ok(message.text.length <= SHARE_MAX_LENGTH);
    assert.ok(!/[\u{1F300}-\u{1FAFF}\u{2B1B}]/u.test(message.plain), 'the plain version has no emoji for screen readers');
    assert.ok(message.plain.includes('Silver') && message.plain.includes('7/10'));
  });

  void it('the symbolic line counts moves only: the same result always gives the same message', () => {
    const squares = (moves: number): string => buildShareMessage({ ...SHARE, moves })?.text.split('\n')[2] ?? '';
    for (const moves of [1, 5, 10]) {
      assert.equal([...squares(moves)].filter((c) => c === '🟩').length, moves);
      assert.equal([...squares(moves)].length, 10);
    }
    assert.equal(buildShareMessage(SHARE)?.text, buildShareMessage({ ...SHARE })?.text);
  });

  void it('it can contain nothing spoiler-like or private: no positions, rotations, actions, solutions or ids', () => {
    for (const medal of ['gold', 'silver', 'bronze'] as const) {
      for (const difficulty of ['easy', 'medium', 'hard'] as const) {
        const text = buildShareMessage({ ...SHARE, medal, difficulty })?.text ?? '';
        for (const secret of ['island', 'Island', 'rotate', 'ROTATE', 'MOVE', 'row', 'col', 'solution', 't2_', 'userId', 'opId', '{', '[']) assert.ok(!text.includes(secret), `${medal}/${difficulty} contains ${secret}`);
      }
    }
    assert.deepEqual(Object.keys(SHARE).sort(), ['challengeNumber', 'date', 'difficulty', 'link', 'medal', 'moveBudget', 'moves', 'restoredPercent'], 'the input has no field that could carry a board or an action list');
  });

  void it('a message without a link is still valid, and a bad value produces no message at all', () => {
    assert.ok(buildShareMessage({ ...SHARE, link: null })?.text.endsWith('Verified on Reddit'));
    const bad: Partial<ShareInput>[] = [{ moves: 0 }, { moves: 11 }, { moves: 2.5 }, { challengeNumber: 0 }, { date: '2026-02-30' }, { medal: 'platinum' as never }, { difficulty: 'brutal' as never }, { restoredPercent: 101 }, { moveBudget: 11 }, { link: 'javascript:alert(1)' }, { link: 'https://evil.example/comments/1abc2de/' }, { link: 'https://www.reddit.com.evil.example/comments/1abc2de/' }];
    for (const patch of bad) {
      assert.equal(buildShareMessage({ ...SHARE, ...patch }), null, JSON.stringify(patch));
      assert.ok(!validateShareInput({ ...SHARE, ...patch }).ok);
    }
  });

  void it('the post link is built only from a well-formed post id and subreddit from the official context', () => {
    assert.equal(safePostLink('t3_1abc2de', 'worldshift_dev'), 'https://www.reddit.com/r/worldshift_dev/comments/1abc2de/');
    assert.equal(safePostLink('t3_1abc2de', undefined), 'https://www.reddit.com/comments/1abc2de/');
    assert.equal(safePostLink('t3_1abc2de', 'bad name!'), 'https://www.reddit.com/comments/1abc2de/');
    for (const id of [undefined, null, '', 'abc', 't2_1abc2de', 't3_', 't3_UPPER', 't3_1abc/../x', `t3_${'a'.repeat(30)}`]) assert.equal(safePostLink(id, 'worldshift_dev'), null, String(id));
    const built = buildShareMessage({ ...SHARE, link: safePostLink('t3_1abc2de', 'worldshift_dev') });
    assert.ok(built?.text.includes('comments/1abc2de'));
  });
});
