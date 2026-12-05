import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { DailyGeneration } from '../daily/daily-generator.ts';
import { handleArchiveChallenge, handlePractice } from '../modes/mode-handlers.ts';
import { ModeService } from '../modes/mode-service.ts';
import { RateLimiter } from '../modes/rate-limit.ts';
import { generateDailyPuzzle } from '../daily/daily-generator.ts';
import { generatePracticePuzzle } from '../modes/practice-generator.ts';
import {
  isRedditUserId,
  rateSubjectFor,
  readRequestIdentity,
  requireCompetitor,
  resolvePlayer,
  type ContextSnapshot,
  type IdentitySource,
  type RedditUserSummary,
} from './identity.ts';
import { defaultPlayerLimiter, handleCurrentPlayer } from './player-handlers.ts';
import { isoWeekKey, playerKeys } from './player-keys.ts';
import {
  AVATAR_TONES,
  avatarMonogram,
  avatarTone,
  formatMemberSince,
  isTrustedAvatarUrl,
  parseCurrentPlayer,
  playerDisplayName,
  profileFailureMessage,
  type CurrentPlayer,
} from './player.ts';
import { MemoryProfileStore, RedisProfileStore, type PlayerProfile, type PlayerProfileStore, type ProfileRedis } from './profile-store.ts';

const ALICE = 't2_alice01';
const AVATAR = 'https://i.redd.it/snoovatar/avatars/abc123.png';

type SourceOptions = {
  readonly context?: Partial<ContextSnapshot> | 'throws';
  readonly currentUser?: RedditUserSummary | undefined | 'throws' | 'hangs';
  readonly snoovatar?: string | undefined | 'throws' | 'hangs';
};

function source(options: SourceOptions = {}): IdentitySource & { calls: { user: number; avatar: number } } {
  const calls = { user: 0, avatar: 0 };
  const behave = <T>(value: T | 'throws' | 'hangs'): Promise<T> => {
    if (value === 'throws') return Promise.reject(new Error('Reddit API failed'));
    if (value === 'hangs') return new Promise<T>(() => undefined);
    return Promise.resolve(value);
  };
  return {
    calls,
    readContext: () => {
      if (options.context === 'throws') throw new Error('No context found.');
      return { userId: undefined, username: undefined, snoovatar: undefined, loid: undefined, ...options.context };
    },
    fetchCurrentUser: () => {
      calls.user += 1;
      return behave('currentUser' in options ? options.currentUser : undefined);
    },
    fetchSnoovatar: () => {
      calls.avatar += 1;
      return behave('snoovatar' in options ? options.snoovatar : undefined);
    },
  };
}

function generous(): RateLimiter {
  return new RateLimiter({ capacity: 1000, refillPerSecond: 1000 }, { capacity: 1000, refillPerSecond: 1000 }, { capacity: 1000, refillPerSecond: 1000 });
}

const NOW = Date.parse('2026-12-02T15:00:00Z');

async function current(src: IdentitySource, profiles: PlayerProfileStore = new MemoryProfileStore(), limiter = generous()) {
  return handleCurrentPlayer({ source: src, profiles, limiter, now: () => NOW, timeoutMs: 30 });
}

function bodyOf(response: { body: unknown }): CurrentPlayer {
  const parsed = parseCurrentPlayer(response.body);
  assert.ok(parsed.ok, parsed.ok ? '' : parsed.reason);
  return parsed.value;
}

void describe('request identity (trusted Devvit context only)', () => {
  void it('a logged-in Reddit user is authenticated by the context user id', () => {
    assert.deepEqual(readRequestIdentity(source({ context: { userId: ALICE } })), { kind: 'authenticated', userId: ALICE });
  });

  void it('no user in the context is anonymous, keeping the logged-out id for rate limiting', () => {
    assert.deepEqual(readRequestIdentity(source({ context: { loid: 'loid.0001' } })), { kind: 'anonymous', loid: 'loid.0001', reason: 'logged_out' });
    assert.deepEqual(readRequestIdentity(source({ context: { userId: '' } })), { kind: 'anonymous', loid: null, reason: 'logged_out' });
  });

  void it('a malformed user id is never trusted', () => {
    for (const userId of ['admin', 't2_', 't3_abc123', 't2_ALICE', 't2_alice:profile', 't2_a b', `t2_${'a'.repeat(40)}`]) {
      assert.equal(readRequestIdentity(source({ context: { userId } })).kind, 'anonymous', userId);
    }
    assert.ok(isRedditUserId(ALICE));
  });

  void it('a context that cannot be read is "unavailable", not anonymous and not anyone', () => {
    assert.deepEqual(readRequestIdentity(source({ context: 'throws' })), { kind: 'unavailable' });
  });

  void it('only a verified account may compete', () => {
    assert.deepEqual(requireCompetitor({ kind: 'authenticated', userId: ALICE }), { ok: true, userId: ALICE });
    const anon = requireCompetitor({ kind: 'anonymous', loid: null, reason: 'logged_out' });
    assert.ok(!anon.ok && anon.status === 401 && anon.code === 'login_required');
    const down = requireCompetitor({ kind: 'unavailable' });
    assert.ok(!down.ok && down.status === 503);
  });
});

void describe('player resolution', () => {
  void it('uses the context username and snoovatar without calling Reddit', async () => {
    const src = source({ context: { userId: ALICE, username: 'Alice_01', snoovatar: AVATAR } });
    const player = await resolvePlayer(src, 30);
    assert.deepEqual(player, { kind: 'authenticated', userId: ALICE, username: 'Alice_01', avatarUrl: AVATAR, notices: [] });
    assert.deepEqual(src.calls, { user: 0, avatar: 0 });
  });

  void it('fills a missing username and avatar from the Reddit API', async () => {
    const src = source({ context: { userId: ALICE }, currentUser: { id: ALICE, username: 'Alice_01' }, snoovatar: AVATAR });
    const player = await resolvePlayer(src, 30);
    assert.ok(player.kind === 'authenticated');
    assert.equal(player.username, 'Alice_01');
    assert.equal(player.avatarUrl, AVATAR);
  });

  void it('ignores a Reddit API answer for a different account (no identity swap)', async () => {
    const src = source({ context: { userId: ALICE }, currentUser: { id: 't2_mallory', username: 'mallory' } });
    const player = await resolvePlayer(src, 30);
    assert.ok(player.kind === 'authenticated');
    assert.equal(player.userId, ALICE);
    assert.equal(player.username, null);
  });

  void it('Reddit API failures and timeouts degrade to a nameless but still authenticated player', async () => {
    for (const currentUser of ['throws', 'hangs'] as const) {
      const player = await resolvePlayer(source({ context: { userId: ALICE }, currentUser }), 30);
      assert.ok(player.kind === 'authenticated', currentUser);
      assert.equal(player.username, null);
      assert.deepEqual(player.notices, ['reddit_unavailable']);
    }
    const slowAvatar = await resolvePlayer(source({ context: { userId: ALICE, username: 'alice' }, snoovatar: 'hangs' }), 30);
    assert.ok(slowAvatar.kind === 'authenticated');
    assert.equal(slowAvatar.username, 'alice');
    assert.equal(slowAvatar.avatarUrl, null);
  });

  void it('a player with no snoovatar gets no avatar URL (the client draws a fallback)', async () => {
    const player = await resolvePlayer(source({ context: { userId: ALICE, username: 'alice' }, snoovatar: undefined }), 30);
    assert.ok(player.kind === 'authenticated');
    assert.equal(player.avatarUrl, null);
    assert.deepEqual(player.notices, []);
  });

  void it('avatar URLs that are not Reddit-hosted https images are dropped', async () => {
    for (const bad of ['http://i.redd.it/a.png', 'https://evil.example/a.png', 'javascript:alert(1)', 'https://i.redd.it.evil.com/a.png', 'https://user:pw@i.redd.it/a.png', 'data:image/png;base64,AAAA']) {
      const player = await resolvePlayer(source({ context: { userId: ALICE, username: 'alice', snoovatar: bad }, snoovatar: bad }), 30);
      assert.ok(player.kind === 'authenticated');
      assert.equal(player.avatarUrl, null, bad);
    }
  });

  void it('an unsafe username from the context is replaced by the API one', async () => {
    const player = await resolvePlayer(source({ context: { userId: ALICE, username: '<img src=x>' }, currentUser: { id: ALICE, username: 'alice' } }), 30);
    assert.ok(player.kind === 'authenticated');
    assert.equal(player.username, 'alice');
  });
});

void describe('GET /api/player handler', () => {
  void it('authenticated: username, avatar, competitive access and a profile, nothing more', async () => {
    const response = await current(source({ context: { userId: ALICE, username: 'alice', snoovatar: AVATAR, loid: 'loid.secret' } }));
    assert.equal(response.status, 200);
    assert.equal(response.headers?.['Cache-Control'], 'private, no-store');
    const body = bodyOf(response);
    assert.equal(body.status, 'authenticated');
    assert.deepEqual(body.player, { username: 'alice', avatarUrl: AVATAR });
    assert.equal(body.canCompete, true);
    assert.deepEqual(body.profile, { memberSince: '2026-12-02' });
    const json = JSON.stringify(response.body);
    assert.ok(!json.includes('t2_'), 'the Reddit user id never leaves the server');
    assert.ok(!json.includes('loid'), 'the logged-out id never leaves the server');
  });

  void it('anonymous players can load the endpoint but cannot compete', async () => {
    const response = await current(source({ context: { loid: 'loid.1' } }));
    assert.equal(response.status, 200);
    const body = bodyOf(response);
    assert.deepEqual({ status: body.status, player: body.player, canCompete: body.canCompete, profile: body.profile }, { status: 'anonymous', player: null, canCompete: false, profile: null });
  });

  void it('anonymous requests never create a profile', async () => {
    const profiles = new MemoryProfileStore();
    await current(source({ context: { loid: 'loid.1' } }), profiles);
    await current(source({ context: { userId: 'not-an-id' } }), profiles);
    assert.equal(profiles.size, 0);
  });

  void it('an unreadable context answers 503 instead of guessing', async () => {
    const response = await current(source({ context: 'throws' }));
    assert.equal(response.status, 503);
    assert.ok(!parseCurrentPlayer(response.body).ok);
  });

  void it('a failing or slow profile store still returns the Reddit identity', async () => {
    const broken: PlayerProfileStore = { get: () => Promise.reject(new Error('redis down')), getOrCreate: () => Promise.reject(new Error('redis down')) };
    const slow: PlayerProfileStore = { get: () => new Promise(() => undefined), getOrCreate: () => new Promise(() => undefined) };
    for (const profiles of [broken, slow]) {
      const body = bodyOf(await current(source({ context: { userId: ALICE, username: 'alice' } }), profiles));
      assert.equal(body.status, 'authenticated');
      assert.equal(body.profile, null);
      assert.deepEqual(body.notices, ['profile_unavailable']);
    }
  });

  void it('Reddit API failure is reported as a notice, not an error', async () => {
    const body = bodyOf(await current(source({ context: { userId: ALICE }, currentUser: 'throws' })));
    assert.equal(body.status, 'authenticated');
    assert.equal(body.player?.username, null);
    assert.deepEqual(body.notices, ['reddit_unavailable']);
    assert.equal(playerDisplayName(body.player), 'Reddit player');
  });

  void it('the profile is created once and keeps its first date', async () => {
    const profiles = new MemoryProfileStore();
    const src = source({ context: { userId: ALICE, username: 'alice' } });
    const first = bodyOf(await handleCurrentPlayer({ source: src, profiles, limiter: generous(), now: () => NOW }));
    const later = bodyOf(await handleCurrentPlayer({ source: src, profiles, limiter: generous(), now: () => NOW + 9 * 86_400_000 }));
    assert.deepEqual(first.profile, later.profile);
    assert.equal(profiles.size, 1);
  });

  void it('is rate limited per player with Retry-After', async () => {
    let nowMs = NOW;
    const limiter = defaultPlayerLimiter(() => nowMs);
    const src = source({ context: { userId: ALICE, username: 'alice' } });
    const statuses: number[] = [];
    for (let i = 0; i < 7; i += 1) statuses.push((await handleCurrentPlayer({ source: src, profiles: new MemoryProfileStore(), limiter, now: () => nowMs })).status);
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 200, 429]);
    const limited = await handleCurrentPlayer({ source: src, profiles: new MemoryProfileStore(), limiter, now: () => nowMs });
    assert.ok(Number(limited.headers?.['Retry-After']) >= 1);
    // Someone else is unaffected.
    const bob = await handleCurrentPlayer({ source: source({ context: { userId: 't2_bob', username: 'bob' } }), profiles: new MemoryProfileStore(), limiter, now: () => nowMs });
    assert.equal(bob.status, 200);
    nowMs += 10_000;
    assert.equal((await handleCurrentPlayer({ source: src, profiles: new MemoryProfileStore(), limiter, now: () => nowMs })).status, 200);
  });
});

void describe('identity spoofing', () => {
  void it('the client parser rejects any extra identity field the server might be tricked into echoing', () => {
    const valid = { apiVersion: 1, status: 'authenticated', player: { username: 'alice', avatarUrl: null }, canCompete: true, profile: null, notices: [], serverTime: new Date(NOW).toISOString() };
    assert.ok(parseCurrentPlayer(valid).ok);
    assert.ok(!parseCurrentPlayer({ ...valid, userId: ALICE }).ok);
    assert.ok(!parseCurrentPlayer({ ...valid, player: { username: 'alice', avatarUrl: null, userId: ALICE } }).ok);
    assert.ok(!parseCurrentPlayer({ ...valid, status: 'anonymous' }).ok, 'anonymous cannot carry a player');
    assert.ok(!parseCurrentPlayer({ ...valid, status: 'anonymous', player: null, canCompete: true }).ok, 'anonymous cannot compete');
    assert.ok(!parseCurrentPlayer({ ...valid, canCompete: false }).ok);
    assert.ok(!parseCurrentPlayer({ ...valid, player: { username: '<b>', avatarUrl: null } }).ok);
    assert.ok(!parseCurrentPlayer({ ...valid, player: { username: 'alice', avatarUrl: 'https://evil.example/x.png' } }).ok);
    assert.ok(!parseCurrentPlayer({ ...valid, notices: ['admin'] }).ok);
    assert.ok(!parseCurrentPlayer({ ...valid, apiVersion: 2 }).ok);
  });

  void it('server routes take identity only from the Devvit context, never from the request', () => {
    const server = join(import.meta.dirname, '..', '..', 'server');
    const identity = readFileSync(join(server, 'core', 'identity.ts'), 'utf8');
    assert.ok(identity.includes('context.userId') && !identity.includes('c.req') && !identity.includes('.header(') && !identity.includes('headers['));
    const playerRoute = readFileSync(join(server, 'routes', 'player.ts'), 'utf8');
    assert.ok(!playerRoute.includes('c.req'), 'the player route reads nothing from the request');
    const modes = readFileSync(join(server, 'routes', 'modes.ts'), 'utf8');
    assert.ok(!/c\.req\.(header|json|body|parseBody)/.test(modes), 'mode routes read no client headers or bodies');
    assert.ok(!/userId|username/.test(modes), 'mode routes never read a client-supplied identity');
    assert.equal((modes.match(/currentRateSubject\(\)/g) ?? []).length, 2, 'archive and practice are charged to the trusted subject');
    const index = readFileSync(join(server, 'index.ts'), 'utf8');
    assert.ok(!index.includes("route('/api', api)"), 'the template counter routes are not mounted');
  });

  void it('rate-limit subjects come from the trusted identity only', () => {
    assert.deepEqual(rateSubjectFor({ kind: 'authenticated', userId: ALICE }), { key: `user:${ALICE}`, anonymous: false });
    assert.deepEqual(rateSubjectFor({ kind: 'anonymous', loid: 'loid.1', reason: 'logged_out' }), { key: 'loid:loid.1', anonymous: true });
    assert.deepEqual(rateSubjectFor({ kind: 'anonymous', loid: null, reason: 'invalid_identity' }), { key: 'anonymous', anonymous: true });
    assert.deepEqual(rateSubjectFor({ kind: 'unavailable' }), { key: 'anonymous', anonymous: true });
    // A malformed logged-out id is not used as a key.
    assert.deepEqual(rateSubjectFor(readRequestIdentity(source({ context: { loid: 'a b\n' } }))), { key: 'anonymous', anonymous: true });
  });
});

void describe('anonymous rate limiting', () => {
  void it('rotating anonymous keys cannot escape the shared anonymous pool', () => {
    const limiter = new RateLimiter({ capacity: 5, refillPerSecond: 0.001, now: () => 0 }, { capacity: 100, refillPerSecond: 0.001, now: () => 0 }, { capacity: 3, refillPerSecond: 0.001, now: () => 0 });
    const results = Array.from({ length: 5 }, (_, i) => limiter.take({ key: `loid:${i}`, anonymous: true }).ok);
    assert.deepEqual(results, [true, true, true, false, false]);
    // Logged-in players are not charged to the anonymous pool.
    assert.ok(limiter.take({ key: `user:${ALICE}`, anonymous: false }).ok);
  });

  void it('plain string keys keep the Phase 5.3 behaviour', () => {
    const limiter = new RateLimiter({ capacity: 1, refillPerSecond: 0.001, now: () => 0 }, { capacity: 10, refillPerSecond: 0.001, now: () => 0 }, { capacity: 1, refillPerSecond: 0.001, now: () => 0 });
    assert.ok(limiter.take('a').ok);
    assert.ok(limiter.take('b').ok, 'strings are never treated as anonymous');
  });
});

void describe('archive rate limiting', () => {
  const generations = new Map<string, DailyGeneration>();
  const cachedDaily = (date: string): DailyGeneration => {
    const hit = generations.get(date);
    if (hit) return hit;
    const made = generateDailyPuzzle(date);
    generations.set(date, made);
    return made;
  };
  const serviceWith = (archiveLimiter: RateLimiter, nowMs = Date.parse('2026-12-09T10:00:00Z')): ModeService =>
    new ModeService({ now: () => nowMs, launchDate: '2026-12-02', generateDaily: cachedDaily, archiveLimiter });

  void it('player requests are limited per subject with Retry-After; others are unaffected', async () => {
    const service = serviceWith(new RateLimiter({ capacity: 2, refillPerSecond: 0.001, now: () => 0 }, { capacity: 100, refillPerSecond: 1, now: () => 0 }));
    const alice = { key: `user:${ALICE}`, anonymous: false };
    assert.equal((await handleArchiveChallenge(service, '2026-12-05', alice)).status, 200);
    assert.equal((await handleArchiveChallenge(service, '2026-12-05', alice)).status, 200);
    const limited = await handleArchiveChallenge(service, '2026-12-05', alice);
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers?.['Retry-After']) >= 1);
    assert.ok(!JSON.stringify(limited.body).includes('puzzle'));
    assert.equal((await handleArchiveChallenge(service, '2026-12-05', { key: 'user:t2_bob', anonymous: false })).status, 200);
  });

  void it('refused dates cost nothing, and server-internal calls are never limited', async () => {
    const service = serviceWith(new RateLimiter({ capacity: 1, refillPerSecond: 0.001, now: () => 0 }, { capacity: 100, refillPerSecond: 1, now: () => 0 }));
    const subject = { key: 'loid:x', anonymous: true };
    for (const date of ['nope', '2026-12-10', '2026-12-09', '2026-11-30']) assert.notEqual((await handleArchiveChallenge(service, date, subject)).status, 429, date);
    assert.equal((await handleArchiveChallenge(service, '2026-12-05', subject)).status, 200);
    assert.equal((await handleArchiveChallenge(service, '2026-12-05', subject)).status, 429);
    assert.ok((await service.archiveChallenge('2026-12-05')).ok, 'internal calls pass no subject');
  });

  void it('the default archive limiter allows normal browsing', async () => {
    const service = new ModeService({ now: () => Date.parse('2026-12-09T10:00:00Z'), launchDate: '2026-12-02', generateDaily: cachedDaily });
    const subject = { key: `user:${ALICE}`, anonymous: false };
    for (const date of ['2026-12-08', '2026-12-07', '2026-12-06', '2026-12-05', '2026-12-04']) assert.equal((await handleArchiveChallenge(service, date, subject)).status, 200);
  });

  void it('practice accepts trusted subjects and keeps its limits', async () => {
    const service = new ModeService({
      now: () => 0,
      generatePractice: (difficulty, code) => generatePracticePuzzle(difficulty, code),
      limiter: new RateLimiter({ capacity: 1, refillPerSecond: 0.001, now: () => 0 }, { capacity: 100, refillPerSecond: 1, now: () => 0 }, { capacity: 100, refillPerSecond: 1, now: () => 0 }),
    });
    const subject = { key: 'loid:p', anonymous: true };
    assert.equal((await handlePractice(service, { difficulty: 'easy' }, subject)).status, 200);
    assert.equal((await handlePractice(service, { difficulty: 'easy' }, subject)).status, 429);
  });
});

void describe('profile storage', () => {
  function fakeRedis(): ProfileRedis & { hashes: Map<string, Record<string, string>> } {
    const hashes = new Map<string, Record<string, string>>();
    return {
      hashes,
      hGetAll: (key) => Promise.resolve({ ...(hashes.get(key) ?? {}) }),
      hSetNX: (key, field, value) => {
        const hash = hashes.get(key) ?? {};
        if (field in hash) return Promise.resolve(0);
        hashes.set(key, { ...hash, [field]: value });
        return Promise.resolve(1);
      },
    };
  }

  void it('creates a profile once under the installation-scoped key and returns it afterwards', async () => {
    const redis = fakeRedis();
    const store = new RedisProfileStore(redis);
    assert.equal(await store.get(ALICE), null);
    const created = await store.getOrCreate(ALICE, NOW);
    const again = await store.getOrCreate(ALICE, NOW + 86_400_000);
    assert.deepEqual(again, created);
    assert.deepEqual([...redis.hashes.keys()], [`ws:v1:player:${ALICE}:profile`]);
    assert.deepEqual(redis.hashes.get(`ws:v1:player:${ALICE}:profile`), { createdAt: '2026-12-02T15:00:00.000Z', schema: '1' });
  });

  void it('concurrent first visits agree on one creation time', async () => {
    const store = new RedisProfileStore(fakeRedis());
    const [a, b] = await Promise.all([store.getOrCreate(ALICE, NOW), store.getOrCreate(ALICE, NOW + 5000)]);
    assert.deepEqual(a, b);
  });

  void it('stores no username, avatar or statistics', async () => {
    const redis = fakeRedis();
    await new RedisProfileStore(redis).getOrCreate(ALICE, NOW);
    assert.deepEqual(Object.keys(redis.hashes.get(`ws:v1:player:${ALICE}:profile`) ?? {}).sort(), ['createdAt', 'schema']);
  });

  void it('refuses ids that are not Reddit user ids', async () => {
    const store = new RedisProfileStore(fakeRedis());
    await assert.rejects(() => store.getOrCreate('t2_alice:streak', NOW));
    await assert.rejects(() => new MemoryProfileStore().getOrCreate('anonymous', NOW));
  });

  void it('the memory store is bounded', async () => {
    const store = new MemoryProfileStore(3);
    for (let i = 0; i < 10; i += 1) await store.getOrCreate(`t2_user${i}`, NOW);
    assert.equal(store.size, 3);
    const kept: PlayerProfile | null = await store.get('t2_user9');
    assert.ok(kept);
  });
});

void describe('Redis key conventions', () => {
  void it('builds stable, versioned keys from validated segments', () => {
    assert.equal(playerKeys.profile(ALICE), 'ws:v1:player:t2_alice01:profile');
    assert.equal(playerKeys.progress(ALICE, 'daily', 'daily-2026-12-02'), 'ws:v1:player:t2_alice01:progress:daily:daily-2026-12-02');
    assert.equal(playerKeys.streak(ALICE), 'ws:v1:player:t2_alice01:streak');
    assert.equal(playerKeys.achievements(ALICE), 'ws:v1:player:t2_alice01:achievements');
    assert.equal(playerKeys.dailyLeaderboard('2026-12-02'), 'ws:v1:leaderboard:daily:2026-12-02');
    assert.equal(playerKeys.weeklyLeaderboard('2026-W49'), 'ws:v1:leaderboard:weekly:2026-W49');
    assert.equal(playerKeys.community('2026-12-02'), 'ws:v1:community:2026-12-02');
  });

  void it('rejects segments that could address someone else', () => {
    assert.throws(() => playerKeys.profile('t2_alice:x'));
    assert.throws(() => playerKeys.profile('alice'));
    assert.throws(() => playerKeys.progress(ALICE, 'daily', 'a:b'));
    assert.throws(() => playerKeys.dailyLeaderboard('2026-02-30'));
    assert.throws(() => playerKeys.weeklyLeaderboard('2026-W54'));
  });

  void it('computes ISO weeks (Monday start, ISO year)', () => {
    assert.equal(isoWeekKey('2026-12-02'), '2026-W49');
    assert.equal(isoWeekKey('2021-01-03'), '2020-W53');
    assert.equal(isoWeekKey('2024-12-30'), '2025-W01');
    assert.equal(isoWeekKey('2026-01-01'), '2026-W01');
  });
});

void describe('avatar and display fallbacks', () => {
  void it('accepts only https Reddit image hosts', () => {
    for (const ok of [AVATAR, 'https://styles.redditmedia.com/t5_x/styles/profileIcon.png', 'https://www.redditstatic.com/avatars/defaults/v2/avatar_default_1.png']) assert.ok(isTrustedAvatarUrl(ok), ok);
    for (const bad of ['', 'not a url', 'http://i.redd.it/a.png', 'https://redd.it.example.com/a.png', 'https://i.redd.it:8443/a.png', `https://i.redd.it/${'a'.repeat(2100)}`]) assert.ok(!isTrustedAvatarUrl(bad), bad);
  });

  void it('monogram, tone and labels never fail', () => {
    assert.equal(avatarMonogram('alice'), 'A');
    assert.equal(avatarMonogram('__bob'), 'B');
    assert.equal(avatarMonogram('-_-'), '');
    assert.equal(avatarMonogram(null), '');
    for (const name of ['alice', 'Bob', 'x', null]) {
      const tone = avatarTone(name);
      assert.ok(Number.isInteger(tone) && tone >= 0 && tone < AVATAR_TONES);
    }
    assert.equal(avatarTone('Alice'), avatarTone('alice'));
    assert.equal(playerDisplayName(null), 'Guest');
    assert.equal(playerDisplayName({ username: 'alice', avatarUrl: null }), 'u/alice');
    assert.equal(formatMemberSince('2026-12-02'), 'Dec 2, 2026');
  });

  void it('every load failure has friendly copy', () => {
    for (const kind of ['network', 'timeout', 'server', 'invalid', 'rejected', 'rate_limited'] as const) {
      const message = profileFailureMessage(kind);
      assert.ok(message.length > 10 && !/HTTP|undefined|error/i.test(message), kind);
    }
  });
});
