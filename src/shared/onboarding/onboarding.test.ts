import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RateLimiter } from '../modes/rate-limit.ts';
import type { ContextSnapshot, IdentitySource } from '../player/identity.ts';
import { playerKeys } from '../player/player-keys.ts';
import {
  OnboardingStore,
  handleGetOnboarding,
  handleRecordOnboarding,
  outcomeForEnd,
  parseOnboardingResponse,
  parseOnboardingUpdate,
  shouldAutoStartTutorial,
  type OnboardingHandlerDeps,
  type OnboardingKV,
} from './onboarding.ts';

const ALICE = 't2_alice1';
const BOB = 't2_bob22';

function memoryKv(): OnboardingKV & { readonly data: Map<string, Map<string, string>> } {
  const data = new Map<string, Map<string, string>>();
  return {
    data,
    hGet: (key, field) => Promise.resolve(data.get(key)?.get(field) ?? null),
    hSet: (key, values) => {
      const hash = data.get(key) ?? new Map<string, string>();
      for (const [field, value] of Object.entries(values)) hash.set(field, value);
      data.set(key, hash);
      return Promise.resolve();
    },
  };
}

function source(context: Partial<ContextSnapshot>): IdentitySource {
  return {
    readContext: () => ({ userId: undefined, username: undefined, snoovatar: undefined, loid: undefined, ...context }),
    fetchCurrentUser: () => Promise.resolve(undefined),
    fetchSnoovatar: () => Promise.resolve(undefined),
  };
}

const generous = (): RateLimiter => new RateLimiter({ capacity: 1000, refillPerSecond: 1000 }, { capacity: 1000, refillPerSecond: 1000 });

function deps(kv: OnboardingKV, context: Partial<ContextSnapshot>): OnboardingHandlerDeps {
  return { source: source(context), store: new OnboardingStore(kv), limiter: generous(), now: () => Date.UTC(2026, 11, 5), log: () => undefined };
}

void describe('onboarding persistence', () => {
  void it('a new player is pending; completing or skipping is remembered', async () => {
    const kv = memoryKv();
    assert.deepEqual((await handleGetOnboarding(deps(kv, { userId: ALICE }))).body, { status: 'ok', tutorial: 'pending', mode: null, inProgress: false });
    const started = await handleRecordOnboarding(deps(kv, { userId: ALICE }), JSON.stringify({ action: 'start', mode: 'quick' }));
    assert.deepEqual(started.body, { status: 'ok', tutorial: 'pending', mode: 'quick', inProgress: true });
    assert.deepEqual((await handleGetOnboarding(deps(kv, { userId: ALICE }))).body, { status: 'ok', tutorial: 'pending', mode: 'quick', inProgress: true });
    const skipped = await handleRecordOnboarding(deps(kv, { userId: ALICE }), JSON.stringify({ outcome: 'skipped' }));
    assert.equal(skipped.status, 200);
    assert.deepEqual(skipped.body, { status: 'ok', tutorial: 'skipped', mode: 'quick', inProgress: false });
    assert.deepEqual((await handleGetOnboarding(deps(kv, { userId: ALICE }))).body, { status: 'ok', tutorial: 'skipped', mode: 'quick', inProgress: false });
    await handleRecordOnboarding(deps(kv, { userId: BOB }), JSON.stringify({ outcome: 'completed' }));
    assert.deepEqual((await handleGetOnboarding(deps(kv, { userId: BOB }))).body, { status: 'ok', tutorial: 'completed', mode: null, inProgress: false });
  });

  void it('replaying the tutorial later never resets or changes the first outcome', async () => {
    const kv = memoryKv();
    await handleRecordOnboarding(deps(kv, { userId: ALICE }), JSON.stringify({ outcome: 'skipped' }));
    const replay = await handleRecordOnboarding(deps(kv, { userId: ALICE }), JSON.stringify({ outcome: 'completed' }));
    assert.deepEqual(replay.body, { status: 'ok', tutorial: 'skipped', mode: null, inProgress: false });
    // There is no way to clear it: only GET and POST exist, and POST only ever fills a pending record.
    assert.deepEqual((await handleGetOnboarding(deps(kv, { userId: ALICE }))).body, { status: 'ok', tutorial: 'skipped', mode: null, inProgress: false });
  });

  void it('persists the selected tutorial across refresh and records completion without changing it on replay', async () => {
    const kv = memoryKv();
    const store = new OnboardingStore(kv);
    assert.deepEqual(await store.start(ALICE, 'full'), { tutorial: 'pending', mode: 'full', inProgress: true });
    assert.deepEqual(await store.readState(ALICE), { tutorial: 'pending', mode: 'full', inProgress: true });
    await store.record(ALICE, 'completed', Date.UTC(2026, 11, 6), 'full');
    assert.deepEqual(await store.readState(ALICE), { tutorial: 'completed', mode: 'full', inProgress: false });
    assert.deepEqual(await store.start(ALICE, 'quick'), { tutorial: 'completed', mode: 'full', inProgress: false });
  });

  void it('follows the player: another device (same account) sees the record', async () => {
    const kv = memoryKv();
    await handleRecordOnboarding(deps(kv, { userId: ALICE }), JSON.stringify({ outcome: 'completed' }));
    const otherDevice = deps(kv, { userId: ALICE, loid: 'another.device' });
    assert.deepEqual((await handleGetOnboarding(otherDevice)).body, { status: 'ok', tutorial: 'completed', mode: null, inProgress: false });
  });

  void it('is keyed by the Reddit identity from the trusted context, never by anything the client sends', async () => {
    const kv = memoryKv();
    // A body that tries to name another account is ignored: identity comes from trusted context.
    await handleRecordOnboarding(deps(kv, { userId: ALICE }), JSON.stringify({ outcome: 'skipped', userId: BOB }));
    assert.equal(kv.data.has(playerKeys.onboarding(ALICE)), true);
    assert.equal(kv.data.has(playerKeys.onboarding(BOB)), false);
  });

  void it('guests get 401 and nothing is stored', async () => {
    const kv = memoryKv();
    for (const context of [{}, { loid: 'loid.1' }, { userId: 'not-an-id' }]) {
      assert.equal((await handleGetOnboarding(deps(kv, context))).status, 401);
      assert.equal((await handleRecordOnboarding(deps(kv, context), JSON.stringify({ outcome: 'skipped' }))).status, 401);
    }
    assert.equal(kv.data.size, 0);
  });

  void it('rejects malformed bodies', async () => {
    const kv = memoryKv();
    for (const body of ['', 'nope', '[]', '{"outcome":"left"}', '{"outcome":1}', JSON.stringify({ outcome: 'x'.repeat(500) })]) {
      assert.equal((await handleRecordOnboarding(deps(kv, { userId: ALICE }), body)).status, 400, body);
    }
    assert.equal(kv.data.size, 0);
  });

  void it('never exposes the Reddit user id or anything personal in a response', async () => {
    const kv = memoryKv();
    const response = await handleRecordOnboarding(deps(kv, { userId: ALICE, username: 'someone' }), JSON.stringify({ outcome: 'completed' }));
    const text = JSON.stringify(response);
    assert.ok(!text.includes(ALICE) && !text.includes('someone') && !text.includes('t2_'));
    assert.ok(typeof response.body === 'object' && response.body !== null);
    assert.deepEqual(Object.keys(response.body).sort(), ['inProgress', 'mode', 'status', 'tutorial']);
  });

  void it('a storage failure is a retryable 503, not a crash', async () => {
    const broken: OnboardingKV = { hGet: () => Promise.reject(new Error('down')), hSet: () => Promise.reject(new Error('down')) };
    const response = await handleGetOnboarding(deps(broken, { userId: ALICE }));
    assert.equal(response.status, 503);
  });

  void it('the client parser accepts only the documented shape', () => {
    assert.deepEqual(parseOnboardingResponse({ status: 'ok', tutorial: 'skipped' }), { ok: true, value: { status: 'ok', tutorial: 'skipped', mode: null, inProgress: false } });
    assert.deepEqual(parseOnboardingResponse({ status: 'ok', tutorial: 'pending', mode: 'full', inProgress: true }).ok, true);
    for (const bad of [null, 5, {}, { status: 'ok' }, { status: 'ok', tutorial: 'maybe' }, { status: 'error', tutorial: 'pending' }]) {
      assert.equal(parseOnboardingResponse(bad).ok, false);
    }
    assert.deepEqual(parseOnboardingUpdate('{"outcome":"completed"}'), { outcome: 'completed' });
    assert.deepEqual(parseOnboardingUpdate('{"action":"start","mode":"full"}'), { action: 'start', mode: 'full' });
    assert.equal(parseOnboardingUpdate('{"outcome":"pending"}'), null);
  });
});

void describe('first-time tutorial behaviour', () => {
  void it('only explicit completion and Skip are remembered', () => {
    assert.equal(outcomeForEnd('completed'), 'completed');
    assert.equal(outcomeForEnd('skipped'), 'skipped');
    assert.equal(outcomeForEnd('left'), null);
  });

  void it('starts by itself only for a first-time player', () => {
    assert.equal(shouldAutoStartTutorial({ seenOnThisDevice: false, identity: 'guest', server: 'unavailable' }), true);
    assert.equal(shouldAutoStartTutorial({ seenOnThisDevice: false, identity: 'authenticated', server: 'pending' }), true);
    assert.equal(shouldAutoStartTutorial({ seenOnThisDevice: false, identity: 'unknown', server: 'unavailable' }), true);
  });

  void it('uses the account record as authoritative for authenticated players', () => {
    assert.equal(shouldAutoStartTutorial({ seenOnThisDevice: true, identity: 'guest', server: 'unavailable' }), false);
    assert.equal(shouldAutoStartTutorial({ seenOnThisDevice: true, identity: 'authenticated', server: 'pending' }), true);
    assert.equal(shouldAutoStartTutorial({ seenOnThisDevice: false, identity: 'authenticated', server: 'completed' }), false);
    assert.equal(shouldAutoStartTutorial({ seenOnThisDevice: false, identity: 'authenticated', server: 'skipped' }), false);
  });

  void it('uses local completion only when the account record is unavailable', () => {
    assert.equal(shouldAutoStartTutorial({ seenOnThisDevice: true, identity: 'authenticated', server: 'unavailable' }), false);
    assert.equal(shouldAutoStartTutorial({ seenOnThisDevice: false, identity: 'authenticated', server: 'unavailable' }), true);
  });

  void it('the whole journey: skip once, and neither a refresh, another day nor a replay brings it back', async () => {
    const kv = memoryKv();
    const store = new OnboardingStore(kv);
    const firstVisit = await store.read(ALICE);
    assert.equal(shouldAutoStartTutorial({ seenOnThisDevice: false, identity: 'authenticated', server: firstVisit }), true);
    await store.record(ALICE, 'skipped', Date.UTC(2026, 11, 5));
    // A refresh on a device whose storage was wiped (sandboxed iframe), then another day, then another device.
    for (const day of [5, 6, 20]) {
      const status = await store.read(ALICE);
      assert.equal(shouldAutoStartTutorial({ seenOnThisDevice: false, identity: 'authenticated', server: status }), false, `day ${day}`);
    }
    // Replaying from Help and finishing it records again, which changes nothing.
    await store.record(ALICE, 'completed', Date.UTC(2026, 11, 21));
    assert.equal(await store.read(ALICE), 'skipped');
  });
});
