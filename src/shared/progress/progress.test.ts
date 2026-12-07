import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createDailyPuzzleState } from '../daily/daily-format.ts';
import { generateDailyPuzzle, type DailyGeneration } from '../daily/daily-generator.ts';
import { DailyService } from '../daily/daily-service.ts';
import { awardMedal, computeRating } from '../daily/rating.ts';
import { ModeService } from '../modes/mode-service.ts';
import { generatePracticePuzzle } from '../modes/practice-generator.ts';
import { RateLimiter } from '../modes/rate-limit.ts';
import type { ContextSnapshot, IdentitySource } from '../player/identity.ts';
import { replayActions, resetPuzzle, type PuzzleAction } from '../puzzle-engine.ts';
import { evaluateBoard } from '../resource-engine.ts';
import { DEFAULT_RESOURCE_CONFIGURATION } from '../resource-model.ts';
import { MOVE_BUDGET } from '../world-layout.ts';
import {
  historyToActions,
  newOpId,
  parseMedalsResponse,
  parseProgressResponse,
  parsePuzzleRef,
  parseResumeResponse,
  parseSaveConflict,
  parseSaveRequest,
  parseSaveResponse,
  type SaveRequest,
  type SavedAction,
} from './progress.ts';
import { handleLoadProgress, handleResume, handleSaveProgress, type ProgressHandlerDeps } from './progress-handlers.ts';
import { DATED_ATTEMPT_TTL_SECONDS, PRACTICE_TTL_SECONDS, ProgressService } from './progress-service.ts';
import { MemoryProgressKV } from './progress-store.ts';
import { createPuzzleSource } from './puzzle-source.ts';

/** Phase 6B: server-authoritative save and resume. */

const LAUNCH = '2026-12-02';
const ALICE = 't2_alice01';
const BOB = 't2_bob02';
const generations = new Map<string, DailyGeneration>();
function cachedDaily(date: string): DailyGeneration {
  const hit = generations.get(date);
  if (hit) return hit;
  const made = generateDailyPuzzle(date);
  generations.set(date, made);
  return made;
}

type World = { kv: MemoryProgressKV; service: ProgressService; modes: ModeService; clock: { now: number }; logs: string[] };

function world(options: { readonly keep?: number; readonly at?: string } = {}): World {
  const clock = { now: Date.parse(options.at ?? '2026-12-09T10:00:00Z') };
  const now = (): number => clock.now;
  const logs: string[] = [];
  const kv = new MemoryProgressKV(now);
  const daily = new DailyService({ now, launchDate: LAUNCH, generate: cachedDaily });
  const modes = new ModeService({ now, launchDate: LAUNCH, generateDaily: cachedDaily });
  const service = new ProgressService({ kv, puzzles: createPuzzleSource({ daily, modes }), now, log: (line) => logs.push(line), ...(options.keep === undefined ? {} : { practiceKeep: options.keep }) });
  return { kv, service, modes, clock, logs };
}

function solution(date: string): SavedAction[] {
  return toSaved(cachedDaily(date).secret.solution);
}

function toSaved(actions: readonly PuzzleAction[]): SavedAction[] {
  const saved: SavedAction[] = [];
  for (const action of actions) {
    if (action.type === 'MOVE_ISLAND') saved.push({ type: 'MOVE_ISLAND', islandId: action.islandId, to: { row: action.to.row, col: action.to.col } });
    else if (action.type === 'ROTATE_ISLAND') saved.push({ type: 'ROTATE_ISLAND', islandId: action.islandId, direction: action.direction });
  }
  return saved;
}

function req(mode: SaveRequest['mode'], puzzleId: string, baseRevision: number, actions: readonly SavedAction[], opId = newOpId()): SaveRequest {
  return { mode, puzzleId, baseRevision, opId, actions };
}

const TODAY = 'daily-2026-12-09';

void describe('protocol', () => {
  void it('history becomes plain move/rotate actions (undo and reset already applied)', () => {
    const start = createDailyPuzzleState(cachedDaily('2026-12-09').puzzle);
    const actions = cachedDaily('2026-12-09').secret.solution.slice(0, 3);
    const played = replayActions(start, actions);
    assert.ok(played.ok);
    const saved = historyToActions(played.state.history);
    assert.deepEqual(saved, toSaved(actions));
    const rebuilt = replayActions(resetPuzzle(played.state), saved);
    assert.ok(rebuilt.ok);
    assert.deepEqual(rebuilt.state.islands, played.state.islands, 'the saved actions rebuild the exact board');
  });

  void it('save requests are strict: no board, score, medal or identity can be sent', () => {
    const valid = req('daily', TODAY, 0, solution('2026-12-09').slice(0, 2));
    assert.ok(parseSaveRequest(valid).ok);
    for (const extra of [{ movesUsed: 1 }, { restorationPercent: 100 }, { medal: 'gold' }, { board: [] }, { userId: ALICE }, { username: 'alice' }]) {
      assert.ok(!parseSaveRequest({ ...valid, ...extra }).ok, JSON.stringify(extra));
    }
    assert.ok(!parseSaveRequest({ ...valid, actions: [{ type: 'UNDO' }] }).ok, 'undo/reset are applied, never sent');
    assert.ok(!parseSaveRequest({ ...valid, actions: [{ type: 'MOVE_ISLAND', islandId: 'island-power', to: { row: 1, col: 1, z: 0 } }] }).ok);
    assert.ok(!parseSaveRequest({ ...valid, actions: Array.from({ length: MOVE_BUDGET + 1 }, () => ({ type: 'ROTATE_ISLAND', islandId: 'island-power', direction: 'clockwise' })) }).ok, 'bounded by the move budget');
    assert.ok(!parseSaveRequest({ ...valid, opId: 'not-hex!' }).ok);
    assert.ok(!parseSaveRequest({ ...valid, baseRevision: -1 }).ok);
  });

  void it('puzzle ids must belong to their mode; the tutorial board has no valid id', () => {
    assert.deepEqual(parsePuzzleRef('daily', TODAY), { kind: 'dated', date: '2026-12-09' });
    assert.deepEqual(parsePuzzleRef('practice', 'practice-hard-k7m2qx'), { kind: 'practice', difficulty: 'hard', code: 'k7m2qx' });
    for (const [mode, id] of [['daily', 'practice-easy-abcdef'], ['practice', TODAY], ['archive', 'daily-2026-02-30'], ['daily', 'prototype-001'], ['practice', 'practice-easy-ABCDEF'], ['daily', 'daily-2026-12-09:x']] as const) {
      assert.equal(parsePuzzleRef(mode, id), null, `${mode} ${id}`);
    }
  });
});

void describe('save and resume', () => {
  void it('saves after a move and restores exact positions, rotations, moves and restoration', async () => {
    const { service } = world();
    const actions = solution('2026-12-09').slice(0, 3);
    const saved = await service.save(ALICE, req('daily', TODAY, 0, actions));
    assert.ok(saved.ok && saved.status === 'saved');
    const loaded = await service.load(ALICE, 'daily', TODAY);
    assert.ok(loaded.ok && loaded.progress);
    assert.deepEqual(loaded.progress.actions, actions);
    assert.equal(loaded.progress.revision, 1);
    // Every number comes from the server's own replay.
    const replay = replayActions(createDailyPuzzleState(cachedDaily('2026-12-09').puzzle), actions);
    assert.ok(replay.ok);
    const evaluation = evaluateBoard(replay.state, DEFAULT_RESOURCE_CONFIGURATION);
    assert.equal(loaded.progress.movesUsed, 3);
    assert.equal(loaded.progress.movesRemaining, MOVE_BUDGET - 3);
    assert.equal(loaded.progress.restorationPercent, Math.round(evaluation.simulation.restorationPercent));
    assert.equal(loaded.progress.outcome, evaluation.outcome);
  });

  void it('refresh and reopen: a new service on the same storage restores the same attempt', async () => {
    const first = world();
    await first.service.save(ALICE, req('daily', TODAY, 0, solution('2026-12-09').slice(0, 2)));
    const reopened = new ProgressService({ kv: first.kv, puzzles: createPuzzleSource({ daily: new DailyService({ now: () => first.clock.now, launchDate: LAUNCH, generate: cachedDaily }), modes: first.modes }), now: () => first.clock.now, log: () => undefined });
    const loaded = await reopened.load(ALICE, 'daily', TODAY);
    assert.ok(loaded.ok && loaded.progress?.movesUsed === 2);
  });

  void it('undo and reset are saved as shorter histories', async () => {
    const { service } = world();
    const all = solution('2026-12-09');
    let revision = 0;
    for (const actions of [all.slice(0, 2), all.slice(0, 1), []]) {
      const saved = await service.save(ALICE, req('daily', TODAY, revision, actions));
      assert.ok(saved.ok);
      revision = saved.progress.revision;
    }
    const loaded = await service.load(ALICE, 'daily', TODAY);
    assert.ok(loaded.ok && loaded.progress);
    assert.deepEqual(loaded.progress.actions, []);
    assert.equal(loaded.progress.revision, 3);
  });

  void it('illegal or post-restoration moves are refused (422) and nothing is stored', async () => {
    const { service, kv } = world();
    const illegal = await service.save(ALICE, req('daily', TODAY, 0, [{ type: 'MOVE_ISLAND', islandId: 'island-power', to: { row: 9, col: 9 } }]));
    assert.ok(!illegal.ok && illegal.status === 422);
    const unknown = await service.save(ALICE, req('daily', TODAY, 0, [{ type: 'ROTATE_ISLAND', islandId: 'island-castle', direction: 'clockwise' }]));
    assert.ok(!unknown.ok && unknown.status === 422);
    const won = solution('2026-12-09');
    const afterWin: SavedAction = { type: 'ROTATE_ISLAND', islandId: 'island-power', direction: 'clockwise' };
    const extra = await service.save(ALICE, req('daily', TODAY, 0, [...won, afterWin].slice(0, MOVE_BUDGET)));
    if (won.length < MOVE_BUDGET) assert.ok(!extra.ok && extra.status === 422, 'no moves after the world is restored');
    assert.deepEqual(kv.keys(), []);
  });
});

void describe('completed results', () => {
  void it('records server medal, moves and time; survives Reset and Play Again; counts completions once', async () => {
    const { service, clock } = world();
    const win = solution('2026-12-09');
    const generation = cachedDaily('2026-12-09');
    const rating = computeRating({ minimum: generation.secret.minimumSolution, verifiedLength: generation.secret.verifiedSolutionLength, moveBudget: MOVE_BUDGET });
    const done = await service.save(ALICE, req('daily', TODAY, 0, win, 'aaaaaaaaaaaaaaaa'));
    assert.ok(done.ok && done.completedNow && done.result);
    assert.equal(done.result.medal, awardMedal(rating, win.length));
    assert.equal(done.result.movesUsed, win.length);
    assert.equal(done.result.completedAt, new Date(clock.now).toISOString());
    assert.equal(done.result.completions, 1);

    // A retried request (same opId) is a duplicate, not a second completion.
    const retry = await service.save(ALICE, req('daily', TODAY, 0, win, 'aaaaaaaaaaaaaaaa'));
    assert.ok(retry.ok && retry.status === 'duplicate' && !retry.completedNow && retry.result?.completions === 1);

    // Reset (Play Again) clears the attempt but not the result.
    clock.now += 60_000;
    const reset = await service.save(ALICE, req('daily', TODAY, 1, []));
    assert.ok(reset.ok && reset.result?.completions === 1);
    const afterReset = await service.load(ALICE, 'daily', TODAY);
    assert.ok(afterReset.ok && afterReset.progress?.movesUsed === 0 && afterReset.result?.medal === done.result.medal);

    // Completing again counts once more; the first completion never changes.
    const again = await service.save(ALICE, req('daily', TODAY, 2, win));
    assert.ok(again.ok && again.completedNow && again.result);
    assert.equal(again.result.completions, 2);
    assert.equal(again.result.completedAt, done.result.completedAt);
    assert.equal(again.result.bestMovesUsed, win.length);
  });

  void it('saving an already restored board again is not a new completion', async () => {
    const { service } = world();
    const win = solution('2026-12-09');
    await service.save(ALICE, req('daily', TODAY, 0, win));
    const same = await service.save(ALICE, req('daily', TODAY, 1, win));
    assert.ok(same.ok && !same.completedNow && same.result?.completions === 1);
  });
});

void describe('mode isolation, accounts and rollover', () => {
  void it('daily and archive of the same date, and practice, are separate records', async () => {
    const { service, clock } = world();
    const date = '2026-12-08';
    clock.now = Date.parse('2026-12-08T12:00:00Z');
    await service.save(ALICE, req('daily', `daily-${date}`, 0, solution(date).slice(0, 1)));
    clock.now = Date.parse('2026-12-09T12:00:00Z');
    const archived = await service.save(ALICE, req('archive', `daily-${date}`, 0, solution(date).slice(0, 2)));
    assert.ok(archived.ok && archived.progress.revision === 1, 'the archive replay starts its own record');
    const daily = await service.load(ALICE, 'daily', `daily-${date}`);
    const archive = await service.load(ALICE, 'archive', `daily-${date}`);
    assert.ok(daily.ok && archive.ok);
    assert.equal(daily.progress?.movesUsed, 1);
    assert.equal(archive.progress?.movesUsed, 2);
    const practiceGeneration = generatePracticePuzzle('easy', 'abc234');
    const practice = await service.save(ALICE, req('practice', 'practice-easy-abc234', 0, toSaved(practiceGeneration.secret.solution).slice(0, 1)));
    assert.ok(practice.ok);
  });

  void it("one player's progress is never visible to another", async () => {
    const { service, kv } = world();
    await service.save(ALICE, req('daily', TODAY, 0, solution('2026-12-09').slice(0, 2)));
    const bob = await service.load(BOB, 'daily', TODAY);
    assert.ok(bob.ok && bob.progress === null && bob.result === null);
    // Bob saving from revision 0 is not a conflict with Alice: different key.
    const bobSave = await service.save(BOB, req('daily', TODAY, 0, []));
    assert.ok(bobSave.ok && bobSave.status === 'saved');
    // Phase 6F added one shared, player-free key (the community totals); every other key must belong to Alice or Bob.
    assert.ok(kv.keys().filter((key) => !key.startsWith('ws:v1:community:')).every((key) => key.includes(`:${ALICE}:`) || key.includes(`:${BOB}:`)));
    assert.deepEqual(kv.keys().filter((key) => key.includes(BOB)).sort(), [`ws:v1:player:${BOB}:progress:daily:${TODAY}`, `ws:v1:player:${BOB}:session`]);
  });

  void it("rollover: yesterday's daily may still be finished, today's is a new record, older days close", async () => {
    const { service, clock } = world({ at: '2026-12-09T23:59:00Z' });
    await service.save(ALICE, req('daily', TODAY, 0, solution('2026-12-09').slice(0, 2)));
    clock.now = Date.parse('2026-12-10T00:01:00Z');
    const finishYesterday = await service.save(ALICE, req('daily', TODAY, 1, solution('2026-12-09').slice(0, 3)));
    assert.ok(finishYesterday.ok, 'a board open at midnight can still be saved');
    const today = await service.save(ALICE, req('daily', 'daily-2026-12-10', 0, solution('2026-12-10').slice(0, 1)));
    assert.ok(today.ok && today.progress.revision === 1);
    const yesterday = await service.load(ALICE, 'daily', TODAY);
    assert.ok(yesterday.ok && yesterday.progress?.movesUsed === 3, "today's puzzle never overwrote yesterday's progress");
    clock.now = Date.parse('2026-12-11T09:00:00Z');
    const closed = await service.save(ALICE, req('daily', TODAY, 2, solution('2026-12-09').slice(0, 4)));
    assert.ok(!closed.ok && closed.status === 403 && closed.code === 'daily_closed');
    const stillReadable = await service.load(ALICE, 'daily', TODAY);
    assert.ok(stillReadable.ok && stillReadable.progress?.movesUsed === 3);
  });

  void it('dates are validated per mode', async () => {
    const { service } = world();
    const cases: [SaveRequest['mode'], string, number][] = [
      ['daily', 'daily-2026-12-10', 403],
      ['daily', 'daily-2026-11-30', 404],
      ['archive', 'daily-2026-12-09', 409],
      ['archive', 'daily-2026-12-10', 403],
      ['archive', 'daily-2026-11-30', 404],
    ];
    for (const [mode, id, status] of cases) {
      const saved = await service.save(ALICE, req(mode, id, 0, []));
      assert.ok(!saved.ok && saved.status === status, `${mode} ${id}`);
    }
  });
});

void describe('concurrency and retries', () => {
  void it('a stale save from another tab is a conflict carrying the saved version', async () => {
    const { service } = world();
    const all = solution('2026-12-09');
    const tabA = await service.save(ALICE, req('daily', TODAY, 0, all.slice(0, 1)));
    assert.ok(tabA.ok);
    const tabB = await service.save(ALICE, req('daily', TODAY, 0, all.slice(0, 2)));
    assert.ok(!tabB.ok && tabB.status === 409 && 'progress' in tabB);
    assert.equal(tabB.progress?.revision, 1);
    assert.deepEqual(tabB.progress?.actions, all.slice(0, 1));
    // "Keep this board": resend on top of the revision it saw.
    const kept = await service.save(ALICE, req('daily', TODAY, 1, all.slice(0, 2)));
    assert.ok(kept.ok && kept.progress.revision === 2);
  });

  void it('a write racing between read and commit is detected, re-read and refused (never overwritten)', async () => {
    const w = world();
    await w.service.save(ALICE, req('daily', TODAY, 0, []));
    const racer = new ProgressService({ kv: w.kv, puzzles: createPuzzleSource({ daily: new DailyService({ now: () => w.clock.now, launchDate: LAUNCH, generate: cachedDaily }), modes: w.modes }), now: () => w.clock.now, log: () => undefined });
    let raced = false;
    w.kv.beforeCommit = async () => {
      if (raced) return;
      raced = true;
      w.kv.beforeCommit = null;
      const other = await racer.save(ALICE, req('daily', TODAY, 1, solution('2026-12-09').slice(0, 1)));
      assert.ok(other.ok);
    };
    const mine = await w.service.save(ALICE, req('daily', TODAY, 1, solution('2026-12-09').slice(0, 2)));
    assert.ok(!mine.ok && mine.status === 409, 'the loser of the race learns about the winner');
    const stored = await w.service.load(ALICE, 'daily', TODAY);
    assert.ok(stored.ok && stored.progress?.movesUsed === 1);
  });

  void it('endless races give up with 503 instead of looping', async () => {
    const w = world();
    let n = 0;
    w.kv.beforeCommit = () => {
      n += 1;
      w.kv.set(`ws:v1:player:${ALICE}:result:daily:${TODAY}`, `noise-${n}`);
    };
    const saved = await w.service.save(ALICE, req('daily', TODAY, 0, []));
    assert.ok(!saved.ok && saved.status === 503 && saved.code === 'busy');
    assert.equal(n, 3);
  });

  void it('duplicate retries never advance the revision', async () => {
    const { service } = world();
    const request = req('daily', TODAY, 0, solution('2026-12-09').slice(0, 1));
    const first = await service.save(ALICE, request);
    const second = await service.save(ALICE, request);
    const third = await service.save(ALICE, request);
    assert.ok(first.ok && second.ok && third.ok);
    assert.deepEqual([first.status, second.status, third.status], ['saved', 'duplicate', 'duplicate']);
    assert.equal(third.progress.revision, 1);
  });
});

void describe('failures and storage bounds', () => {
  void it('Redis failures answer 503; the same save succeeds after recovery', async () => {
    const { service, kv } = world();
    const request = req('daily', TODAY, 0, solution('2026-12-09').slice(0, 1));
    kv.failNext(1);
    const failed = await service.save(ALICE, request);
    assert.ok(!failed.ok && failed.status === 503 && failed.code === 'storage_unavailable');
    kv.failNext(1);
    const loadFailed = await service.load(ALICE, 'daily', TODAY);
    assert.ok(!loadFailed.ok && loadFailed.status === 503);
    const recovered = await service.save(ALICE, request);
    assert.ok(recovered.ok && recovered.status === 'saved' && recovered.progress.revision === 1);
  });

  void it('a corrupted stored record is ignored, not trusted', async () => {
    const { service, kv } = world();
    kv.set(`ws:v1:player:${ALICE}:progress:daily:${TODAY}`, '{"schema":1,"mode":"daily","puzzleId":"daily-2026-12-09","actions":[{"type":"MOVE_ISLAND","islandId":"island-power","to":{"row":9,"col":9}}],"revision":4,"lastOpId":"x","updatedAt":"2026-12-09T00:00:00Z","outcome":"restored"}');
    const loaded = await service.load(ALICE, 'daily', TODAY);
    assert.ok(loaded.ok && loaded.progress === null);
    kv.set(`ws:v1:player:${ALICE}:progress:daily:${TODAY}`, 'not json');
    assert.ok((await service.load(ALICE, 'daily', TODAY)).ok);
  });

  void it('practice storage is bounded per player, with expiry; daily results are kept', async () => {
    const { service, kv, clock, modes } = world({ keep: 3 });
    const ids: string[] = [];
    for (const code of ['aaaaaa', 'bbbbbb', 'cccccc', 'dddddd', 'eeeeee']) {
      clock.now += 1000;
      const id = `practice-easy-${code}`;
      ids.push(id);
      const generation = await modes.getPractice('easy', code);
      const saved = await service.save(ALICE, req('practice', id, 0, toSaved(generation.secret.solution)));
      assert.ok(saved.ok && saved.completedNow);
    }
    const index = await kv.zMembers(`ws:v1:player:${ALICE}:practice-index`);
    assert.deepEqual(index, ids.slice(2), 'only the three most recent practice puzzles remain');
    for (const old of ids.slice(0, 2)) {
      assert.equal(await kv.get(`ws:v1:player:${ALICE}:progress:practice:${old}`), null);
      assert.equal(await kv.get(`ws:v1:player:${ALICE}:result:practice:${old}`), null);
    }
    assert.equal(kv.ttlOf(`ws:v1:player:${ALICE}:progress:practice:${ids[4]}`), PRACTICE_TTL_SECONDS);
    assert.equal(kv.ttlOf(`ws:v1:player:${ALICE}:result:practice:${ids[4]}`), PRACTICE_TTL_SECONDS);
    await service.save(ALICE, req('daily', TODAY, 0, solution('2026-12-09')));
    assert.equal(kv.ttlOf(`ws:v1:player:${ALICE}:progress:daily:${TODAY}`), DATED_ATTEMPT_TTL_SECONDS);
    assert.equal(kv.ttlOf(`ws:v1:player:${ALICE}:result:daily:${TODAY}`), null, 'daily results do not expire (Phase 6C)');
  });

  void it('an expired practice attempt simply starts fresh', async () => {
    const { service, clock } = world();
    await service.save(ALICE, req('practice', 'practice-easy-aaaaaa', 0, []));
    clock.now += (PRACTICE_TTL_SECONDS + 1) * 1000;
    const loaded = await service.load(ALICE, 'practice', 'practice-easy-aaaaaa');
    assert.ok(loaded.ok && loaded.progress === null);
  });
});

void describe('resume pointers', () => {
  void it('reopens the last unfinished archive puzzle, and practice per difficulty', async () => {
    const { service } = world();
    assert.equal(await service.resume(ALICE, null), null);
    await service.save(ALICE, req('archive', 'daily-2026-12-05', 0, solution('2026-12-05').slice(0, 1)));
    const archive = await service.resume(ALICE, null);
    assert.ok(archive && archive.mode === 'archive' && archive.date === '2026-12-05');
    await service.save(ALICE, req('practice', 'practice-hard-k7m2qx', 0, [{ type: 'ROTATE_ISLAND', islandId: 'island-power', direction: 'clockwise' }]));
    const practice = await service.resume(ALICE, 'hard');
    assert.ok(practice && practice.mode === 'practice' && practice.code === 'k7m2qx');
    assert.equal(await service.resume(ALICE, 'easy'), null);
    assert.equal(await service.resume(BOB, null), null);
  });

  void it('finished or untouched puzzles are not resumed', async () => {
    const { service } = world();
    await service.save(ALICE, req('archive', 'daily-2026-12-05', 0, solution('2026-12-05')));
    assert.equal(await service.resume(ALICE, null), null);
    await service.save(ALICE, req('archive', 'daily-2026-12-06', 0, []));
    assert.equal(await service.resume(ALICE, null), null);
  });
});

void describe('HTTP handlers', () => {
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
  const depsFor = (w: World, context: Partial<ContextSnapshot> | 'throws', limiter = generous()): ProgressHandlerDeps => ({ source: source(context), service: w.service, limiter, now: () => w.clock.now, log: () => undefined });

  void it('guests can call nothing: 401 on load, save and resume, and nothing is stored', async () => {
    const w = world();
    for (const context of [{}, { loid: 'loid.1' }, { userId: 'not-an-id' }]) {
      const deps = depsFor(w, context);
      assert.equal((await handleLoadProgress(deps, { mode: 'daily', puzzleId: TODAY })).status, 401);
      assert.equal((await handleSaveProgress(deps, JSON.stringify(req('daily', TODAY, 0, [])))).status, 401);
      assert.equal((await handleResume(deps, {})).status, 401);
    }
    assert.equal((await handleLoadProgress(depsFor(w, 'throws'), { mode: 'daily', puzzleId: TODAY })).status, 503);
    assert.deepEqual(w.kv.keys(), []);
  });

  void it('a first authenticated daily load with no progress record succeeds with an empty snapshot', async () => {
    const w = world();
    const response = await handleLoadProgress(depsFor(w, { userId: ALICE }), { mode: 'daily', puzzleId: TODAY });
    assert.equal(response.status, 200);
    const parsed = parseProgressResponse(response.body);
    assert.ok(parsed.ok && parsed.value.progress === null);
  });

  void it('the body can never choose the player', async () => {
    const w = world();
    const body = JSON.stringify({ ...req('daily', TODAY, 0, []), userId: BOB });
    assert.equal((await handleSaveProgress(depsFor(w, { userId: ALICE }), body)).status, 400);
    const ok = await handleSaveProgress(depsFor(w, { userId: ALICE }), JSON.stringify(req('daily', TODAY, 0, [])));
    assert.equal(ok.status, 200);
    assert.ok(w.kv.keys().every((key) => key.includes(ALICE)));
    assert.ok(!JSON.stringify(ok.body).includes('t2_'), 'responses carry no account id');
  });

  void it('payload size, JSON and shape are validated', async () => {
    const w = world();
    const deps = depsFor(w, { userId: ALICE });
    assert.equal((await handleSaveProgress(deps, 'x'.repeat(5000))).status, 413);
    assert.equal((await handleSaveProgress(deps, '{not json')).status, 400);
    assert.equal((await handleSaveProgress(deps, '')).status, 400);
    assert.equal((await handleSaveProgress(deps, JSON.stringify({ mode: 'daily' }))).status, 400);
    assert.equal((await handleLoadProgress(deps, { mode: 'tutorial', puzzleId: 'prototype-001' })).status, 400);
  });

  void it('responses parse strictly on the client; conflicts carry the saved version', async () => {
    const w = world();
    const deps = depsFor(w, { userId: ALICE });
    const saved = await handleSaveProgress(deps, JSON.stringify(req('daily', TODAY, 0, solution('2026-12-09').slice(0, 1))));
    assert.ok(parseSaveResponse(saved.body).ok);
    const conflict = await handleSaveProgress(deps, JSON.stringify(req('daily', TODAY, 0, [])));
    assert.equal(conflict.status, 409);
    const parsed = parseSaveConflict(conflict.body);
    assert.ok(parsed.ok && parsed.value.progress?.revision === 1);
    const loaded = await handleLoadProgress(deps, { mode: 'daily', puzzleId: TODAY });
    assert.ok(parseProgressResponse(loaded.body).ok);
    await handleSaveProgress(deps, JSON.stringify(req('archive', 'daily-2026-12-05', 0, solution('2026-12-05').slice(0, 1))));
    const resume = await handleResume(deps, {});
    const target = parseResumeResponse(resume.body);
    assert.ok(target.ok && target.value.target?.mode === 'archive');
    assert.equal((await handleResume(deps, { difficulty: 'impossible' })).status, 400);
  });

  void it('saves are rate limited per player', async () => {
    const w = world();
    const limiter = new RateLimiter({ capacity: 2, refillPerSecond: 0.001, now: () => 0 }, { capacity: 100, refillPerSecond: 1, now: () => 0 });
    const deps = depsFor(w, { userId: ALICE }, limiter);
    await handleLoadProgress(deps, { mode: 'daily', puzzleId: TODAY });
    await handleLoadProgress(deps, { mode: 'daily', puzzleId: TODAY });
    const limited = await handleSaveProgress(deps, JSON.stringify(req('daily', TODAY, 0, [])));
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers?.['Retry-After']) >= 1);
  });
});

void describe('reopening finished archive puzzles', () => {
  const DAY = '2026-12-05';
  const ID = `daily-${DAY}`;

  void it('opens the solved board after Play again or Reset emptied the attempt, and keeps the record and best result', async () => {
    const { service } = world();
    const done = await service.save(ALICE, req('archive', ID, 0, solution(DAY)));
    assert.ok(done.ok && done.completedNow && done.result);
    const again = await service.save(ALICE, req('archive', ID, done.progress.revision, []));
    assert.ok(again.ok && again.progress.movesUsed === 0, 'Play again empties the attempt');
    const loaded = await service.load(ALICE, 'archive', ID);
    assert.ok(loaded.ok && loaded.progress);
    assert.deepEqual(loaded.progress.actions, solution(DAY), 'the verified solution is replayed');
    assert.equal(loaded.progress.outcome, 'restored');
    assert.equal(loaded.progress.restorationPercent, 100);
    assert.equal(loaded.progress.revision, again.progress.revision, 'a later Play again saves on top without a conflict');
    assert.ok(loaded.result && loaded.result.medal === done.result.medal && loaded.result.movesUsed === solution(DAY).length, 'medal and moves are kept');
    const next = await service.save(ALICE, req('archive', ID, loaded.progress.revision, []));
    assert.ok(next.ok, 'resetting again is accepted');
    const after = await service.load(ALICE, 'archive', ID);
    assert.ok(after.ok && after.result?.completions === 1 && after.result.bestMovesUsed === done.result.bestMovesUsed, 'the record is never erased');
  });

  void it('a replay in progress resumes as saved, and a never-played puzzle opens unsolved', async () => {
    const { service } = world();
    await service.save(ALICE, req('archive', ID, 0, solution(DAY)));
    const second = await service.load(ALICE, 'archive', ID);
    assert.ok(second.ok && second.progress);
    const partial = solution(DAY).slice(0, 1);
    await service.save(ALICE, req('archive', ID, second.progress.revision, []));
    const reload = await service.load(ALICE, 'archive', ID);
    assert.ok(reload.ok && reload.progress);
    await service.save(ALICE, req('archive', ID, reload.progress.revision, partial));
    const resumed = await service.load(ALICE, 'archive', ID);
    assert.ok(resumed.ok && resumed.progress && resumed.progress.actions.length === 1 && resumed.progress.outcome !== 'restored');
    const fresh = await service.load(ALICE, 'archive', 'daily-2026-12-06');
    assert.ok(fresh.ok && fresh.progress === null && fresh.result === null);
    const other = await service.load(BOB, 'archive', ID);
    assert.ok(other.ok && other.progress === null, 'another player sees nothing');
  });

  void it('a day completed as Today’s Challenge opens solved in the archive without touching competitive records', async () => {
    const { service, kv, clock } = world({ at: '2026-12-08T10:00:00Z' });
    const date = '2026-12-08';
    const daily = await service.save(ALICE, req('daily', `daily-${date}`, 0, solution(date)));
    assert.ok(daily.ok && daily.completedNow);
    clock.now = Date.parse('2026-12-09T00:30:00Z');
    const before = JSON.stringify(await kv.get(`ws:v1:player:${ALICE}:result:archive:daily-${date}`));
    const archived = await service.load(ALICE, 'archive', `daily-${date}`);
    assert.ok(archived.ok && archived.progress);
    assert.deepEqual(archived.progress.actions, solution(date));
    assert.equal(archived.progress.outcome, 'restored');
    assert.equal(archived.progress.mode, 'archive');
    assert.equal(JSON.stringify(await kv.get(`ws:v1:player:${ALICE}:result:archive:daily-${date}`)), before, 'loading writes nothing');
    const replay = await service.save(ALICE, req('archive', `daily-${date}`, archived.progress.revision, []));
    assert.ok(replay.ok && replay.competitive === null, 'archive replays never reach competitive records');
  });

  void it('an unfinished daily attempt is not presented as a completed archive board', async () => {
    const { service, clock } = world({ at: '2026-12-08T10:00:00Z' });
    const date = '2026-12-08';
    await service.save(ALICE, req('daily', `daily-${date}`, 0, solution(date).slice(0, 2)));
    clock.now = Date.parse('2026-12-09T00:30:00Z');
    const archived = await service.load(ALICE, 'archive', `daily-${date}`);
    assert.ok(archived.ok && archived.progress === null);
  });
});

void describe('archive medals', () => {
  void it('lists every earned medal in one call, from archive and daily records, and none for unfinished days', async () => {
    const { service } = world({ at: '2026-12-09T10:00:00Z' });
    await service.save(ALICE, req('archive', 'daily-2026-12-05', 0, solution('2026-12-05')));
    const daily = await service.save(ALICE, req('daily', 'daily-2026-12-08', 0, solution('2026-12-08')));
    assert.ok(daily.ok && daily.completedNow);
    await service.save(ALICE, req('archive', 'daily-2026-12-06', 0, solution('2026-12-06').slice(0, 1)));
    const medals = await service.medals(ALICE, ['2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08']);
    assert.ok(medals);
    assert.deepEqual(medals.map((m) => m.date), ['2026-12-05', '2026-12-08'], 'unfinished and never-played days have no medal');
    assert.ok(medals.every((m) => ['gold', 'silver', 'bronze'].includes(m.medal)));
    assert.deepEqual(await service.medals(ALICE, ['2026-12-05']), await service.medals(ALICE, ['2026-12-05']), 'stable across reloads');
    assert.deepEqual(await service.medals(BOB, ['2026-12-05', '2026-12-08']), [], 'medals belong to their player');
  });

  void it('the medals response parses strictly', () => {
    const parsed = parseMedalsResponse({ apiVersion: 1, medals: [{ date: '2026-12-05', medal: 'gold' }] });
    assert.ok(parsed.ok);
    assert.ok(!parseMedalsResponse({ apiVersion: 1, medals: [{ date: '2026-02-30', medal: 'gold' }] }).ok);
    assert.ok(!parseMedalsResponse({ apiVersion: 1, medals: [{ date: '2026-12-05', medal: 'platinum' }] }).ok);
    assert.ok(!parseMedalsResponse({ apiVersion: 1, medals: [], extra: 1 }).ok);
  });
});
