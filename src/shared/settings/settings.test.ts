import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { DEFAULT_AUDIO_SETTINGS, withMuted, withVolume } from '../audio/audio-settings.ts';
import { RateLimiter } from '../modes/rate-limit.ts';
import type { ContextSnapshot, IdentitySource } from '../player/identity.ts';
import { playerKeys } from '../player/player-keys.ts';
import {
  DEFAULT_PLAYER_SETTINGS,
  SETTINGS_FIELDS,
  SettingsStore,
  applyPatch,
  audioChange,
  changedFromDefaults,
  decodeSettings,
  encodePatch,
  fullPatch,
  handleGetSettings,
  handlePutSettings,
  isEmptyPatch,
  mergePatches,
  parseSettingsPatch,
  parseSettingsResponse,
  type SettingsHandlerDeps,
  type SettingsKV,
  type SettingsPatch,
} from './settings.ts';
import { SettingsQueue, type Scheduler, type SendResult } from './settings-queue.ts';

const ALICE = 't2_alice1';
const BOB = 't2_bob22';

function memoryKv(): SettingsKV & { readonly data: Map<string, Map<string, string>> } {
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

function deps(kv: SettingsKV, userId: string | undefined): SettingsHandlerDeps {
  return {
    source: source({ userId }),
    store: new SettingsStore(kv),
    limiter: new RateLimiter({ capacity: 1000, refillPerSecond: 1000 }, { capacity: 1000, refillPerSecond: 1000 }),
    log: () => undefined,
  };
}

function settingsOf(response: { readonly body: unknown }): { saved: boolean; settings: ReturnType<typeof decodeSettings>['settings'] } {
  const parsed = parseSettingsResponse(response.body);
  assert.ok(parsed.ok, 'a valid settings response');
  return { saved: parsed.value.saved, settings: parsed.value.settings };
}

async function put(kv: SettingsKV, user: string, patch: SettingsPatch): Promise<void> {
  const response = await handlePutSettings(deps(kv, user), JSON.stringify(patch));
  assert.equal(response.status, 200);
}

/** "Close and reopen": a brand-new request (and store object) reading what the server kept. */
async function reopen(kv: SettingsKV, user: string): ReturnType<typeof settingsOf> extends infer T ? Promise<T> : never {
  return settingsOf(await handleGetSettings(deps(kv, user)));
}

void describe('settings persistence on the server (the same record a reopened game reads)', () => {
  void it('a new player has nothing saved, and gets the defaults with Clear weather', async () => {
    const result = await reopen(memoryKv(), ALICE);
    assert.equal(result.saved, false);
    assert.deepEqual(result.settings, DEFAULT_PLAYER_SETTINGS);
    assert.equal(result.settings.weather, 'clear');
    assert.equal(result.settings.audio.muted, false);
  });

  void it('mute, close and reopen: still muted', async () => {
    const kv = memoryKv();
    await put(kv, ALICE, audioChange(DEFAULT_AUDIO_SETTINGS, withMuted(DEFAULT_AUDIO_SETTINGS, true)));
    const result = await reopen(kv, ALICE);
    assert.equal(result.saved, true);
    assert.equal(result.settings.audio.muted, true);
  });

  void it('unmute, close and reopen: still unmuted (the latest choice wins, in both directions)', async () => {
    const kv = memoryKv();
    const muted = withMuted(DEFAULT_AUDIO_SETTINGS, true);
    await put(kv, ALICE, audioChange(DEFAULT_AUDIO_SETTINGS, muted));
    assert.equal((await reopen(kv, ALICE)).settings.audio.muted, true);
    await put(kv, ALICE, audioChange(muted, withMuted(muted, false)));
    assert.equal((await reopen(kv, ALICE)).settings.audio.muted, false);
  });

  void it('every audio volume persists on its own, and a change to one leaves the others alone', async () => {
    const kv = memoryKv();
    let audio = DEFAULT_AUDIO_SETTINGS;
    for (const [channel, volume] of [['master', 0.3], ['music', 0.15], ['sfx', 0.9], ['ambience', 0.4], ['exploration', 0.55], ['cinematic', 0.05]] as const) {
      const next = withVolume(audio, channel, volume);
      await put(kv, ALICE, audioChange(audio, next));
      audio = next;
    }
    const result = await reopen(kv, ALICE);
    assert.deepEqual(result.settings.audio.volumes, { master: 0.3, music: 0.15, sfx: 0.9, ambience: 0.4, exploration: 0.55, cinematic: 0.05 });
    // Only the music slider moves: master (0.3) is not rewritten from a stale copy.
    await put(kv, ALICE, audioChange(audio, withVolume(audio, 'music', 0.8)));
    const again = await reopen(kv, ALICE);
    assert.equal(again.settings.audio.volumes.music, 0.8);
    assert.equal(again.settings.audio.volumes.master, 0.3);
  });

  void it('graphics, motion, environment time and every weather setting persist', async () => {
    const kv = memoryKv();
    await put(kv, ALICE, { quality: 'low', motion: 'reduced', environmentTime: 'night', weather: 'rain', weatherOptions: { intensity: 0.4, particles: false, lightning: true } });
    const result = await reopen(kv, ALICE);
    assert.equal(result.settings.quality, 'low');
    assert.equal(result.settings.motion, 'reduced');
    assert.equal(result.settings.environmentTime, 'night');
    assert.equal(result.settings.weather, 'rain');
    assert.deepEqual(result.settings.weatherOptions, { intensity: 0.4, particles: false, lightning: true });
  });

  void it('a manually selected weather is kept: every condition, across reopens and unrelated changes', async () => {
    for (const weather of ['clear', 'cloudy', 'rain', 'fog', 'storm', 'postrain', 'snow'] as const) {
      const kv = memoryKv();
      await put(kv, ALICE, { weather });
      assert.equal((await reopen(kv, ALICE)).settings.weather, weather);
      // Changing audio or graphics (as happens when switching between Daily, Archive and Practice) never touches it.
      await put(kv, ALICE, { quality: 'high', audio: { muted: true } });
      assert.equal((await reopen(kv, ALICE)).settings.weather, weather);
    }
  });

  void it('settings are the player\'s, not a game mode\'s: the record has no mode in it', () => {
    assert.equal(playerKeys.settings(ALICE), 'ws:v1:player:t2_alice1:settings');
    for (const mode of ['daily', 'archive', 'practice']) assert.ok(!playerKeys.settings(ALICE).includes(mode));
  });

  void it('two Reddit accounts have separate preferences', async () => {
    const kv = memoryKv();
    await put(kv, ALICE, { weather: 'snow', audio: { muted: true } });
    await put(kv, BOB, { weather: 'fog', audio: { volumes: { music: 0.2 } } });
    const alice = await reopen(kv, ALICE);
    const bob = await reopen(kv, BOB);
    assert.equal(alice.settings.weather, 'snow');
    assert.equal(alice.settings.audio.muted, true);
    assert.equal(bob.settings.weather, 'fog');
    assert.equal(bob.settings.audio.muted, false);
    assert.equal(bob.settings.audio.volumes.music, 0.2);
    assert.equal(alice.settings.audio.volumes.music, DEFAULT_AUDIO_SETTINGS.volumes.music);
    assert.notEqual(playerKeys.settings(ALICE), playerKeys.settings(BOB));
  });

  void it('another device with the same account sees the same settings', async () => {
    const kv = memoryKv();
    await put(kv, ALICE, { weather: 'storm', audio: { muted: true } });
    // A second, independent request path (a different device) reads the same record.
    const other = await reopen(kv, ALICE);
    assert.equal(other.settings.weather, 'storm');
    assert.equal(other.settings.audio.muted, true);
  });

  void it('migrates a saved Automatic (Simulated) weather to Clear and keeps every other valid choice', async () => {
    // An old record that held "auto", written before Automatic was removed.
    const kv = memoryKv();
    kv.data.set(playerKeys.settings(ALICE), new Map([['weather', 'auto'], ['quality', 'high']]));
    const migrated = await reopen(kv, ALICE);
    assert.equal(migrated.settings.weather, 'clear');
    assert.equal(migrated.settings.quality, 'high');
    // An old client that still sends "auto" is stored as Clear.
    const response = await handlePutSettings(deps(kv, ALICE), JSON.stringify({ weather: 'auto' }));
    assert.equal(response.status, 200);
    assert.equal(kv.data.get(playerKeys.settings(ALICE))?.get('weather'), 'clear');
    for (const kept of ['cloudy', 'rain', 'fog', 'storm', 'postrain', 'snow'] as const) {
      kv.data.set(playerKeys.settings(ALICE), new Map([['weather', kept]]));
      assert.equal(decodeSettings({ weather: kept }).settings.weather, kept);
    }
  });

  void it('Restore Defaults: sending the defaults resets every setting, weather back to Clear', async () => {
    const kv = memoryKv();
    await put(kv, ALICE, { quality: 'low', motion: 'full', environmentTime: 'evening', weather: 'snow', weatherOptions: { intensity: 0.1, particles: false, lightning: true }, audio: { muted: true, volumes: { music: 0.1, sfx: 0.2 } } });
    await put(kv, ALICE, fullPatch(DEFAULT_PLAYER_SETTINGS));
    const result = await reopen(kv, ALICE);
    assert.deepEqual(result.settings, DEFAULT_PLAYER_SETTINGS);
    assert.equal(result.settings.weather, 'clear');
    assert.ok(isEmptyPatch(changedFromDefaults(DEFAULT_PLAYER_SETTINGS)));
  });

  void it('missing or corrupt stored fields fall back one by one, and never break the others', () => {
    const decoded = decodeSettings({ muted: 'maybe', 'vol.music': 'loud', 'vol.sfx': '0.25', quality: 'ultra', motion: 'reduced', weather: 'hail', intensity: '9', particles: '0' });
    assert.equal(decoded.settings.audio.muted, false);
    assert.equal(decoded.settings.audio.volumes.music, DEFAULT_AUDIO_SETTINGS.volumes.music);
    assert.equal(decoded.settings.audio.volumes.sfx, 0.25);
    assert.equal(decoded.settings.quality, 'auto');
    assert.equal(decoded.settings.motion, 'reduced');
    assert.equal(decoded.settings.weather, 'clear');
    assert.equal(decoded.settings.weatherOptions.intensity, 1);
    assert.equal(decoded.settings.weatherOptions.particles, false);
    assert.equal(decodeSettings({}).saved, false);
  });
});

void describe('settings requests are validated on the server and carry no account id', () => {
  void it('rejects invalid values and changes nothing', async () => {
    const kv = memoryKv();
    for (const bad of [
      '{"weather":"hail"}',
      '{"weather":7}',
      '{"quality":"ultra"}',
      '{"motion":"sometimes"}',
      '{"environmentTime":"dawn"}',
      '{"audio":{"muted":"yes"}}',
      '{"audio":{"volumes":{"music":2}}}',
      '{"audio":{"volumes":{"music":-1}}}',
      '{"audio":{"volumes":{"music":"loud"}}}',
      '{"weatherOptions":{"intensity":5}}',
      '{"weatherOptions":{"particles":1}}',
      '{"weatherOptions":{"lightning":"on"}}',
      '{"weather":"rain","quality":"ultra"}',
      '{}',
      '{"unknown":1}',
      '[]',
      'null',
      'not json',
      `{"weather":"${'x'.repeat(3000)}"}`,
    ]) {
      const response = await handlePutSettings(deps(kv, ALICE), bad);
      assert.equal(response.status, 400, bad.slice(0, 60));
    }
    assert.equal(kv.data.size, 0, 'nothing was stored');
  });

  void it('guests get 401 and nothing is stored; an unreadable identity is 503', async () => {
    const kv = memoryKv();
    const guest = await handlePutSettings(deps(kv, undefined), '{"weather":"rain"}');
    assert.equal(guest.status, 401);
    assert.equal((await handleGetSettings(deps(kv, undefined))).status, 401);
    assert.equal(kv.data.size, 0);
    const broken = { ...deps(kv, ALICE), source: { ...source({}), readContext: () => { throw new Error('no context'); } } };
    assert.equal((await handleGetSettings(broken)).status, 503);
  });

  void it('a storage failure is a 503 (so the client retries), and the player id never appears in a response', async () => {
    const failing: SettingsKV = { hGet: () => Promise.reject(new Error('down')), hSet: () => Promise.reject(new Error('down')) };
    const down = await handlePutSettings(deps(failing, ALICE), '{"weather":"rain"}');
    assert.equal(down.status, 503);
    const kv = memoryKv();
    const ok = await handlePutSettings(deps(kv, ALICE), '{"weather":"rain"}');
    assert.ok(!JSON.stringify(ok.body).includes(ALICE));
    assert.ok(!JSON.stringify(ok.headers ?? {}).includes(ALICE));
    assert.equal(ok.headers?.['Cache-Control'], 'private, no-store');
  });

  void it('the server only writes the fields that were sent, and every stored field is one it knows', async () => {
    const kv = memoryKv();
    await put(kv, ALICE, { weather: 'fog' });
    assert.deepEqual([...(kv.data.get(playerKeys.settings(ALICE))?.keys() ?? [])], ['weather']);
    const all = encodePatch(fullPatch(DEFAULT_PLAYER_SETTINGS));
    for (const field of Object.keys(all)) assert.ok(SETTINGS_FIELDS.includes(field), field);
    assert.equal(Object.keys(all).length, SETTINGS_FIELDS.length);
  });

  void it('the client accepts only a well-formed, sanitised server answer', () => {
    assert.equal(parseSettingsResponse(null).ok, false);
    assert.equal(parseSettingsResponse({ status: 'error' }).ok, false);
    assert.equal(parseSettingsResponse({ status: 'ok', saved: true }).ok, false);
    const parsed = parseSettingsResponse({ status: 'ok', saved: true, settings: { audio: { muted: true, volumes: { music: 9 } }, quality: 'x', motion: 'full', environmentTime: 'night', weather: 'auto', weatherOptions: { intensity: 0.5, particles: false, lightning: true } } });
    assert.ok(parsed.ok);
    assert.equal(parsed.value.settings.audio.muted, true);
    assert.equal(parsed.value.settings.audio.volumes.music, 1);
    assert.equal(parsed.value.settings.quality, 'auto');
    assert.equal(parsed.value.settings.weather, 'clear', 'a retired "auto" arrives as Clear');
    assert.equal(parsed.value.settings.motion, 'full');
  });

  void it('patch helpers: newer wins, merging is lossless, an empty change is detected', () => {
    const merged = mergePatches({ weather: 'rain', audio: { muted: true, volumes: { music: 0.1, sfx: 0.2 } } }, { weather: 'snow', audio: { volumes: { music: 0.9 } } });
    assert.equal(merged.weather, 'snow');
    assert.equal(merged.audio?.muted, true);
    assert.deepEqual(merged.audio?.volumes, { music: 0.9, sfx: 0.2 });
    assert.equal(isEmptyPatch({}), true);
    assert.equal(isEmptyPatch({ audio: { volumes: {} } }), true);
    assert.equal(isEmptyPatch({ audio: { muted: false } }), false);
    assert.deepEqual(applyPatch(DEFAULT_PLAYER_SETTINGS, { weather: 'fog' }).weather, 'fog');
    assert.ok(parseSettingsPatch('{"weather":"fog"}').ok);
  });
});

void describe('Weather in the Settings selector', () => {
  void it('has no Automatic option: exactly the seven manual conditions, in the HUD source', () => {
    const hud = readFileSync(new URL('../../client/ui/GameHUD.ts', import.meta.url), 'utf8');
    const start = hud.indexOf("attrs: { id: 'setting-weather' }");
    assert.ok(start > 0, 'the weather selector exists');
    const block = hud.slice(start, hud.indexOf("weather.value = this.prefs.weather", start));
    assert.ok(!/automatic/i.test(block), 'no Automatic option');
    assert.ok(!/value: 'auto'/.test(block));
    const values = [...block.matchAll(/attrs: \{ value: '([a-z]+)' \}/g)].map((match) => match[1]);
    assert.deepEqual(values, ['clear', 'cloudy', 'rain', 'fog', 'storm', 'postrain', 'snow']);
  });
});

// ------------------------------------------------------------------- the queue

type FakeTask = { readonly id: number; readonly at: number; readonly run: () => void };

function fakeScheduler(): Scheduler & { advance(ms: number): Promise<void>; readonly pending: () => number } {
  let now = 0;
  let nextId = 1;
  let tasks: FakeTask[] = [];
  return {
    set(run, ms) {
      const task = { id: nextId, at: now + ms, run };
      nextId += 1;
      tasks.push(task);
      return task.id;
    },
    clear(handle) {
      tasks = tasks.filter((task) => task.id !== handle);
    },
    async advance(ms) {
      const target = now + ms;
      for (;;) {
        const due = tasks.filter((task) => task.at <= target).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        tasks = tasks.filter((task) => task !== due);
        now = Math.max(now, due.at);
        due.run();
        // Let the awaited send settle before the next timer fires.
        for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
      }
      now = target;
    },
    pending: () => tasks.length,
  };
}

function server(): { readonly kv: ReturnType<typeof memoryKv>; send: (patch: SettingsPatch) => Promise<SendResult>; outcomes: SendResult[]; sent: SettingsPatch[] } {
  const kv = memoryKv();
  const state = { kv, outcomes: [] as SendResult[], sent: [] as SettingsPatch[], send: async (patch: SettingsPatch): Promise<SendResult> => {
    const outcome = state.outcomes.shift() ?? 'ok';
    state.sent.push(patch);
    if (outcome === 'ok') await put(kv, ALICE, patch);
    return outcome;
  } };
  return state;
}

void describe('the settings queue: retries and rapid changes', () => {
  void it('rapid changes to one setting are sent together, with the latest value', async () => {
    const scheduler = fakeScheduler();
    const remote = server();
    const queue = new SettingsQueue({ send: remote.send, scheduler });
    for (const volume of [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7]) queue.enqueue({ audio: { volumes: { music: volume } } });
    queue.enqueue({ audio: { muted: true } });
    queue.enqueue({ audio: { muted: false } });
    queue.enqueue({ audio: { muted: true } });
    await scheduler.advance(1000);
    assert.equal(remote.sent.length, 1, 'one request, not ten');
    const result = await reopen(remote.kv, ALICE);
    assert.equal(result.settings.audio.volumes.music, 0.7);
    assert.equal(result.settings.audio.muted, true, 'the last mute/unmute choice wins');
    assert.equal(queue.busy, false);
  });

  void it('a failed request is retried, with the same changes, until it succeeds', async () => {
    const scheduler = fakeScheduler();
    const remote = server();
    remote.outcomes.push('retry', 'retry');
    const queue = new SettingsQueue({ send: remote.send, scheduler });
    queue.enqueue({ weather: 'rain', audio: { muted: true } });
    await scheduler.advance(500);
    assert.equal(remote.sent.length, 1);
    assert.equal(queue.busy, true, 'still waiting to be delivered');
    assert.equal((await reopen(remote.kv, ALICE)).saved, false);
    await scheduler.advance(2000);
    assert.equal(remote.sent.length, 2);
    await scheduler.advance(5000);
    assert.equal(remote.sent.length, 3);
    const result = await reopen(remote.kv, ALICE);
    assert.equal(result.settings.weather, 'rain');
    assert.equal(result.settings.audio.muted, true);
    assert.equal(queue.busy, false);
  });

  void it('a change made while a request fails is not lost, and the newest value wins over the failed one', async () => {
    const scheduler = fakeScheduler();
    const remote = server();
    let release: (value: SendResult) => void = () => undefined;
    let calls = 0;
    const queue = new SettingsQueue({
      scheduler,
      send: (patch) => {
        calls += 1;
        if (calls > 1) return remote.send(patch);
        remote.sent.push(patch);
        return new Promise<SendResult>((resolve) => {
          release = resolve;
        });
      },
    });
    queue.enqueue({ weather: 'rain', audio: { muted: true } });
    await scheduler.advance(500); // the first request is now in flight
    queue.enqueue({ weather: 'snow' }); // chosen while it is away
    queue.enqueue({ audio: { muted: false } });
    release('retry');
    await scheduler.advance(0);
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    await scheduler.advance(5000);
    const result = await reopen(remote.kv, ALICE);
    assert.equal(result.settings.weather, 'snow', 'the newer weather replaced the failed one');
    assert.equal(result.settings.audio.muted, false, 'the later unmute replaced the failed mute');
    assert.equal(queue.busy, false);
  });

  void it('only one request is in flight at a time, so an older answer cannot land after a newer one', async () => {
    const scheduler = fakeScheduler();
    let active = 0;
    let peak = 0;
    const order: (string | undefined)[] = [];
    const queue = new SettingsQueue({
      scheduler,
      send: async (patch) => {
        active += 1;
        peak = Math.max(peak, active);
        order.push(patch.weather);
        await Promise.resolve();
        await Promise.resolve();
        active -= 1;
        return 'ok';
      },
    });
    queue.enqueue({ weather: 'rain' });
    await scheduler.advance(500);
    queue.enqueue({ weather: 'fog' });
    queue.enqueue({ weather: 'snow' });
    await scheduler.advance(2000);
    assert.equal(peak, 1);
    assert.equal(order.at(-1), 'snow');
  });

  void it('changes that never reached the server are kept (for local storage) and sent after the next start', async () => {
    const scheduler = fakeScheduler();
    const remote = server();
    remote.outcomes.push('retry');
    const kept: (SettingsPatch | null)[] = [];
    const first = new SettingsQueue({ send: remote.send, scheduler, onPending: (pending) => kept.push(pending) });
    first.enqueue({ audio: { muted: true } });
    await scheduler.advance(500);
    const outstanding = kept.at(-1);
    assert.ok(outstanding && outstanding.audio?.muted === true, 'the unsent mute is kept');
    // The game is closed here. On the next start the kept changes are restored and sent.
    const reopened = new SettingsQueue({ send: remote.send, scheduler: fakeScheduler() });
    const scheduler2 = fakeScheduler();
    const second = new SettingsQueue({ send: remote.send, scheduler: scheduler2 });
    second.restore(outstanding);
    await scheduler2.advance(500);
    assert.equal((await reopen(remote.kv, ALICE)).settings.audio.muted, true);
    assert.equal(reopened.busy, false);
    // A choice made after the restore wins over the restored one.
    second.restore({ weather: 'rain' });
    second.enqueue({ weather: 'fog' });
    await scheduler2.advance(500);
    assert.equal((await reopen(remote.kv, ALICE)).settings.weather, 'fog');
  });

  void it('a guest (401) stops the queue: nothing is retried and nothing is kept', async () => {
    const scheduler = fakeScheduler();
    let calls = 0;
    const kept: (SettingsPatch | null)[] = [];
    const queue = new SettingsQueue({ scheduler, send: () => { calls += 1; return Promise.resolve('unauthorized'); }, onPending: (pending) => kept.push(pending) });
    queue.enqueue({ weather: 'rain' });
    await scheduler.advance(500);
    queue.enqueue({ weather: 'fog' });
    await scheduler.advance(60000);
    assert.equal(calls, 1);
    assert.equal(queue.isStopped, true);
    assert.equal(kept.at(-1), null);
    assert.equal(scheduler.pending(), 0);
  });

  void it('a send that throws is treated as a failure and retried', async () => {
    const scheduler = fakeScheduler();
    let calls = 0;
    const queue = new SettingsQueue({ scheduler, send: () => { calls += 1; return calls === 1 ? Promise.reject(new Error('offline')) : Promise.resolve('ok'); } });
    queue.enqueue({ quality: 'low' });
    await scheduler.advance(500);
    await scheduler.advance(2000);
    assert.equal(calls, 2);
    assert.equal(queue.busy, false);
  });

  void it('flushNow sends straight away (the page is being hidden)', async () => {
    const scheduler = fakeScheduler();
    const remote = server();
    const queue = new SettingsQueue({ send: remote.send, scheduler });
    queue.enqueue({ audio: { muted: true } });
    queue.flushNow();
    await scheduler.advance(0);
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
    assert.equal(remote.sent.length, 1);
  });
});
