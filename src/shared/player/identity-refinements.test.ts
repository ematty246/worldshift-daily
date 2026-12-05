import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { defaultArchiveLimiter, defaultPracticeLimiter } from '../modes/mode-service.ts';
import { SHARED_ANONYMOUS_KEY } from '../modes/rate-limit.ts';
import { RateLimiter } from '../modes/rate-limit.ts';
import { rateSubjectFor, readRequestIdentity, requireCompetitor, resolvePlayerDetailed, type ContextSnapshot, type IdentitySource, type RedditUserSummary } from './identity.ts';
import { handleCurrentPlayer } from './player-handlers.ts';
import { normalizeAvatarUrl, parseCurrentPlayer, urlHost, type CurrentPlayer } from './player.ts';
import { MemoryProfileStore } from './profile-store.ts';

/** Phase 6A refinements: avatar normalisation and diagnostics, guest access and session isolation. */

const ALICE = 't2_alice01';
const BOB = 't2_bob02';
const SNOO = 'https://i.redd.it/snoovatar/avatars/nftv2_bmZ0X2VpcDE1.png';
const NOW = Date.parse('2026-12-03T12:00:00Z');

type Fake = {
  readonly context?: Partial<ContextSnapshot> | 'throws';
  readonly currentUser?: RedditUserSummary | undefined | 'throws';
  readonly snoovatar?: string | undefined | 'throws';
};

function source(fake: Fake): IdentitySource {
  const answer = <T>(value: T | 'throws'): Promise<T> => (value === 'throws' ? Promise.reject(new Error('Reddit API failed')) : Promise.resolve(value));
  return {
    readContext: () => {
      if (fake.context === 'throws') throw new Error('No context found.');
      return { userId: undefined, username: undefined, snoovatar: undefined, loid: undefined, ...fake.context };
    },
    fetchCurrentUser: () => answer('currentUser' in fake ? fake.currentUser : undefined),
    fetchSnoovatar: () => answer('snoovatar' in fake ? fake.snoovatar : undefined),
  };
}

function generous(): RateLimiter {
  return new RateLimiter({ capacity: 1000, refillPerSecond: 1000 }, { capacity: 1000, refillPerSecond: 1000 }, { capacity: 1000, refillPerSecond: 1000 });
}

function parsed(body: unknown): CurrentPlayer {
  const result = parseCurrentPlayer(body);
  assert.ok(result.ok, result.ok ? '' : result.reason);
  return result.value;
}

void describe('avatar URL normalisation', () => {
  void it('reads protocol-relative Reddit image URLs as https, and still refuses plain http', () => {
    assert.equal(normalizeAvatarUrl('//i.redd.it/snoovatar/avatars/a.png'), 'https://i.redd.it/snoovatar/avatars/a.png');
    assert.equal(normalizeAvatarUrl('http://i.redd.it/snoovatar/avatars/a.png'), null);
    assert.equal(normalizeAvatarUrl('  https://i.redd.it/a.png \n'), 'https://i.redd.it/a.png');
  });

  void it('keeps official Reddit avatar URLs, including signed query strings', () => {
    for (const url of [SNOO, 'https://styles.redditmedia.com/t5_2qh1i/styles/profileIcon_snoo1.png?width=256&height=256&crop=256:256,smart&s=0a1b2c', 'https://preview.redd.it/snoovatar/avatars/x.png?width=128&auto=webp&s=abc', 'https://www.redditstatic.com/avatars/defaults/v2/avatar_default_3.png']) {
      assert.equal(normalizeAvatarUrl(url), url);
    }
  });

  void it('still refuses anything that is not a Reddit image host', () => {
    for (const bad of ['http://evil.example/a.png', '//evil.example/a.png', 'javascript:alert(1)', 'https://i.redd.it.evil.example/a.png', 'ftp://i.redd.it/a.png', '']) assert.equal(normalizeAvatarUrl(bad), null, bad);
  });

  void it('reports only the host for diagnostics', () => {
    assert.equal(urlHost('https://i.redd.it/snoovatar/avatars/secret-path.png'), 'i.redd.it');
    assert.equal(urlHost('//Evil.Example/x'), 'evil.example');
    assert.equal(urlHost('not a url'), 'invalid');
  });
});

void describe('avatar resolution diagnostics', () => {
  async function diagnose(fake: Fake) {
    const player = await resolvePlayerDetailed(source(fake), 30);
    assert.ok(player.kind === 'authenticated');
    return player;
  }

  void it('context snoovatar (the SDK fast path)', async () => {
    const p = await diagnose({ context: { userId: ALICE, username: 'alice', snoovatar: SNOO } });
    assert.equal(p.avatarUrl, SNOO);
    assert.deepEqual(p.diagnostics, { username: 'context', avatar: 'context', rejectedAvatarHost: null });
  });

  void it('a protocol-relative context snoovatar is now accepted (previously dropped)', async () => {
    const p = await diagnose({ context: { userId: ALICE, username: 'alice', snoovatar: '//i.redd.it/snoovatar/avatars/a.png' } });
    assert.equal(p.avatarUrl, 'https://i.redd.it/snoovatar/avatars/a.png');
    assert.equal(p.diagnostics.avatar, 'context');
  });

  void it('falls back to reddit.getSnoovatarUrl when the context has none', async () => {
    const p = await diagnose({ context: { userId: ALICE, username: 'alice' }, snoovatar: SNOO });
    assert.equal(p.avatarUrl, SNOO);
    assert.equal(p.diagnostics.avatar, 'reddit_api');
  });

  void it('an account without a Snoovatar is reported as "none" and keeps the monogram', async () => {
    const p = await diagnose({ context: { userId: ALICE, username: 'alice' }, snoovatar: undefined });
    assert.equal(p.avatarUrl, null);
    assert.deepEqual(p.diagnostics, { username: 'context', avatar: 'none', rejectedAvatarHost: null });
    assert.deepEqual(p.notices, []);
  });

  void it('a non-Reddit URL is "rejected" with its host only', async () => {
    const p = await diagnose({ context: { userId: ALICE, username: 'alice', snoovatar: 'https://cdn.evil.example/u/alice.png' }, snoovatar: 'https://cdn.evil.example/u/alice.png' });
    assert.equal(p.avatarUrl, null);
    assert.deepEqual(p.diagnostics, { username: 'context', avatar: 'rejected', rejectedAvatarHost: 'cdn.evil.example' });
  });

  void it('API failure is "api_failed"; no username means the avatar lookup is skipped', async () => {
    const failed = await diagnose({ context: { userId: ALICE, username: 'alice' }, snoovatar: 'throws' });
    assert.equal(failed.diagnostics.avatar, 'api_failed');
    assert.deepEqual(failed.notices, ['reddit_unavailable']);
    const nameless = await diagnose({ context: { userId: ALICE }, currentUser: 'throws' });
    assert.deepEqual(nameless.diagnostics, { username: 'api_failed', avatar: 'skipped_no_username', rejectedAvatarHost: null });
  });

  void it('another account returned by the API is recorded and ignored', async () => {
    const p = await diagnose({ context: { userId: ALICE }, currentUser: { id: BOB, username: 'bob' }, snoovatar: SNOO });
    assert.equal(p.username, null);
    assert.equal(p.avatarUrl, null);
    assert.equal(p.diagnostics.username, 'api_other_account');
  });
});

void describe('diagnostic logging is privacy-safe', () => {
  async function linesFor(fake: Fake, limiter = generous()): Promise<string[]> {
    const lines: string[] = [];
    await handleCurrentPlayer({ source: source(fake), profiles: new MemoryProfileStore(), limiter, now: () => NOW, timeoutMs: 30, log: (line) => lines.push(line) });
    return lines;
  }
  const PRIVATE = [ALICE, 'alice', 'loid.secret.42', 'snoovatar/avatars', 'nftv2_'];

  void it('one line per request, categories only', async () => {
    const cases: [Fake, RegExp][] = [
      [{ context: { userId: ALICE, username: 'alice', snoovatar: SNOO, loid: 'loid.secret.42' } }, /^\[player\] identity=authenticated username=context avatar=context profile=ok$/],
      [{ context: { userId: ALICE, username: 'alice' }, snoovatar: undefined }, /avatar=none profile=ok$/],
      [{ context: { userId: ALICE, username: 'alice', snoovatar: 'https://cdn.evil.example/alice/1.png' } }, /avatar=rejected rejected_host=cdn\.evil\.example profile=ok$/],
      [{ context: { loid: 'loid.secret.42' } }, /^\[player\] identity=anonymous reason=logged_out loid=present$/],
      [{ context: {} }, /^\[player\] identity=anonymous reason=logged_out loid=absent$/],
      [{ context: { userId: 'alice' } }, /reason=invalid_identity/],
      [{ context: 'throws' }, /^\[player\] identity=unavailable/],
    ];
    for (const [fake, pattern] of cases) {
      const lines = await linesFor(fake);
      assert.equal(lines.length, 1);
      assert.match(lines[0] ?? '', pattern);
      for (const secret of PRIVATE) assert.ok(!(lines[0] ?? '').includes(secret), `${lines[0]} leaks ${secret}`);
    }
  });

  void it('rate-limited requests are logged without identity', async () => {
    const limiter = new RateLimiter({ capacity: 1, refillPerSecond: 0.001, now: () => 0 }, { capacity: 100, refillPerSecond: 1, now: () => 0 });
    const fake: Fake = { context: { userId: ALICE, username: 'alice' } };
    await linesFor(fake, limiter);
    const lines = await linesFor(fake, limiter);
    assert.deepEqual(lines, ['[player] rate_limited identity=authenticated']);
  });
});

void describe('guest access', () => {
  void it('every logged-out shape is anonymous and can never compete', () => {
    for (const context of [{}, { loid: 'loid.1' }, { userId: '' }, { userId: 'alice' }, { userId: 't3_post' }]) {
      const identity = readRequestIdentity(source({ context }));
      assert.equal(identity.kind, 'anonymous', JSON.stringify(context));
      const gate = requireCompetitor(identity);
      assert.ok(!gate.ok && gate.status === 401);
    }
  });

  void it('guests without a logged-out id cannot lock each other out of practice', () => {
    let nowMs = 0;
    const limiter = defaultPracticeLimiter(() => nowMs);
    const guest = rateSubjectFor({ kind: 'anonymous', loid: null, reason: 'logged_out' });
    assert.equal(guest.key, SHARED_ANONYMOUS_KEY);
    // Before the fix, the 9th request from any id-less guest was refused for every guest.
    const allowed = Array.from({ length: 30 }, () => limiter.take(guest).ok).filter(Boolean).length;
    assert.equal(allowed, 30);
    assert.equal(limiter.take(guest).ok, false, 'the anonymous pool still bounds guests');
    assert.ok(limiter.take({ key: `user:${ALICE}`, anonymous: false }).ok, 'logged-in players are unaffected');
    nowMs += 1000;
    assert.ok(limiter.take(guest).ok, 'the pool refills');
  });

  void it('guests without a logged-out id can browse the archive', () => {
    const limiter = defaultArchiveLimiter(() => 0);
    const guest = rateSubjectFor({ kind: 'unavailable' });
    assert.equal(Array.from({ length: 20 }, () => limiter.take(guest).ok).filter(Boolean).length, 20);
  });

  void it('guests with a logged-out id keep their own bucket and the pool', () => {
    const limiter = defaultPracticeLimiter(() => 0);
    const guest = rateSubjectFor({ kind: 'anonymous', loid: 'loid.7', reason: 'logged_out' });
    assert.equal(Array.from({ length: 10 }, () => limiter.take(guest).ok).filter(Boolean).length, 8);
  });

  void it('guests never create or read player records', async () => {
    const profiles = new MemoryProfileStore();
    await profiles.getOrCreate(ALICE, NOW);
    for (const context of [{}, { loid: 'loid.1' }, { userId: 'alice' }]) {
      const body = parsed((await handleCurrentPlayer({ source: source({ context }), profiles, limiter: generous(), now: () => NOW, log: () => undefined })).body);
      assert.deepEqual({ status: body.status, player: body.player, profile: body.profile, canCompete: body.canCompete }, { status: 'anonymous', player: null, profile: null, canCompete: false });
    }
    assert.equal(profiles.size, 1, 'only the existing account record');
  });
});

void describe('session switching', () => {
  void it('alice, then a guest, then bob on one server: nobody sees another player', async () => {
    const profiles = new MemoryProfileStore();
    const limiter = generous();
    const call = async (context: Partial<ContextSnapshot>, at: number) =>
      handleCurrentPlayer({ source: source({ context, snoovatar: undefined }), profiles, limiter, now: () => at, log: () => undefined });

    const alice = parsed((await call({ userId: ALICE, username: 'alice', snoovatar: SNOO }, NOW)).body);
    const guest = await call({ loid: 'loid.shared-device' }, NOW + 1000);
    const bob = parsed((await call({ userId: BOB, username: 'bob' }, NOW + 86_400_000)).body);

    assert.equal(alice.player?.username, 'alice');
    const guestJson = JSON.stringify(guest.body);
    assert.ok(!guestJson.includes('alice') && !guestJson.includes(SNOO) && !guestJson.includes('memberSince'));
    assert.equal(parsed(guest.body).status, 'anonymous');
    assert.deepEqual(bob.player, { username: 'bob', avatarUrl: null }, "bob never inherits alice's name or avatar");
    assert.deepEqual(bob.profile, { memberSince: '2026-12-04' }, 'bob gets his own record');
    assert.equal(guest.headers?.['Cache-Control'], 'private, no-store');
  });
});
