import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { activationAllows, describePlatform, isActivationEvent, levelDb } from './audio-activation.ts';
import type { AudioHudModel } from './audio-hooks.ts';
import { ATTEMPT_TIMEOUT_MS, AudioLifecycle, type AudioStatus, type ContextState, type LifecycleAction } from './audio-lifecycle.ts';
import { describeAudioState } from './audio-status.ts';

/**
 * Phase 7F.1 regression tests: mobile touch activation, embedded (iframe)
 * start-up, suspension and resume races.
 */

/**
 * A spec-faithful AudioContext stand-in: `resume()` called without user
 * activation does not start the context and its promise stays pending
 * (Web Audio "pendingResumePromises"), until a later allowed resume starts
 * rendering and resolves every pending promise at once.
 */
class SpecContext {
  state: ContextState = 'suspended';
  private pendingResolvers: (() => void)[] = [];

  resume(activated: boolean): Promise<void> {
    return new Promise((resolve) => {
      this.pendingResolvers.push(resolve);
      if (!activated) return;
      this.state = 'running';
      for (const r of this.pendingResolvers.splice(0)) r();
    });
  }

  get waiting(): number {
    return this.pendingResolvers.length;
  }
}

/** Mirrors AudioEngine.run/create/settle around the shared lifecycle. */
class Driver {
  readonly life: AudioLifecycle;
  ctx: SpecContext | null = null;
  creations = 0;

  constructor(muted = false, hidden = false) {
    this.life = new AudioLifecycle(muted, hidden);
  }

  /** One DOM event reaching the capture listener. `activation` is what the browser grants for it. */
  event(type: string, pointerType: string | null, activation: boolean): void {
    if (!isActivationEvent({ type, pointerType })) return;
    this.run(this.life.gesture(activationAllows({ isActive: activation })), activation);
  }

  run(action: LifecycleAction, activation: boolean): void {
    if (action === 'create') {
      this.creations += 1;
      this.ctx = new SpecContext();
      this.life.created(this.ctx.state);
      this.attempt(activation);
    } else if (action === 'resume') this.attempt(activation);
    else if (action === 'suspend' && this.ctx) {
      this.ctx.state = 'suspended';
      this.life.contextChanged('suspended');
    }
  }

  private attempt(activation: boolean): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const id = this.life.currentAttempt;
    void ctx.resume(activation).then(() => {
      this.life.settled(ctx.state === 'running', ctx.state, id);
      this.run(this.life.reconcile(), false);
    });
  }

  /** The engine's ATTEMPT_TIMEOUT_MS timer firing for the latest attempt. */
  expire(): void {
    this.life.attemptExpired(this.life.currentAttempt, this.ctx?.state ?? 'none');
  }
}

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** A real touch tap on Android/iOS: only its end carries user activation. */
function touchTap(d: Driver): void {
  d.event('pointerdown', 'touch', false);
  d.event('pointerup', 'touch', true);
  d.event('touchend', null, true);
  d.event('click', 'touch', true);
}

void describe('mobile touch activation (Phase 7F.1)', () => {
  void it('classifies activation-triggering events like the HTML spec', () => {
    assert.equal(isActivationEvent({ type: 'pointerdown', pointerType: 'touch' }), false, 'a touch pointerdown carries no activation');
    assert.equal(isActivationEvent({ type: 'pointerdown', pointerType: 'pen' }), false);
    assert.equal(isActivationEvent({ type: 'pointerdown', pointerType: 'mouse' }), true);
    assert.equal(isActivationEvent({ type: 'pointerup', pointerType: 'touch' }), true);
    assert.equal(isActivationEvent({ type: 'pointerup', pointerType: 'mouse' }), false, 'the mouse already activated on pointerdown');
    assert.equal(isActivationEvent({ type: 'touchend' }), true);
    assert.equal(isActivationEvent({ type: 'click', pointerType: 'touch' }), true);
    assert.equal(isActivationEvent({ type: 'mousedown' }), true);
    assert.equal(isActivationEvent({ type: 'keydown', key: 'Enter' }), true);
    assert.equal(isActivationEvent({ type: 'keydown', key: 'Escape' }), false);
    assert.equal(isActivationEvent({ type: 'touchstart' }), false);
    assert.equal(isActivationEvent({ type: 'scroll' }), false);
    assert.equal(activationAllows(null), true, 'older Safari without the API: the event type decides');
    assert.equal(activationAllows({ isActive: false }), false);
  });

  void it('a touch tap starts audio at the end of the tap, creating exactly one context', async () => {
    const d = new Driver();
    d.event('pointerdown', 'touch', false);
    assert.ok(d.creations === 0, 'nothing is created by the non-activating pointerdown');
    assert.equal(d.life.status, 'locked');
    d.event('pointerup', 'touch', true);
    d.event('touchend', null, true);
    d.event('click', 'touch', true);
    await flush();
    assert.equal(d.creations, 1);
    assert.equal(d.ctx?.state, 'running');
    assert.equal(d.life.status, 'running');
    assert.ok(!d.life.needsGesture);
  });

  void it('root cause: an attempt made without activation can no longer hold back later taps', async () => {
    // Even if a context gets created at a moment without activation (e.g. an unknown event
    // ordering in some WebView), its resume() stays pending forever, as browsers do.
    const d = new Driver();
    d.run(d.life.gesture(true), false);
    await flush();
    assert.equal(d.ctx?.state, 'suspended');
    assert.equal(d.ctx?.waiting, 1, 'the unallowed resume() is still pending');
    assert.equal(d.life.status, 'starting');
    // Phase 7F returned 'none' here (an attempt was "pending"): silence for the whole visit.
    touchTap(d);
    await flush();
    assert.equal(d.ctx?.state, 'running', 'the next real tap resumes it');
    assert.equal(d.life.status, 'running');
    assert.equal(d.creations, 1, 'never a second context');
  });

  void it('an unanswered attempt expires into "blocked" and offers Enable sound', async () => {
    const d = new Driver();
    d.run(d.life.gesture(true), false);
    await flush();
    assert.ok(ATTEMPT_TIMEOUT_MS >= 1000 && ATTEMPT_TIMEOUT_MS <= 3000);
    d.expire();
    assert.equal(d.life.status, 'blocked');
    assert.ok(d.life.needsGesture);
    assert.equal(d.life.failedAttempts, 1);
    // An expiry for an older attempt changes nothing.
    d.life.attemptExpired(d.life.currentAttempt - 1, 'suspended');
    assert.equal(d.life.failedAttempts, 1);
    // Enable sound (a click) works.
    d.event('click', 'touch', true);
    await flush();
    assert.equal(d.life.status, 'running');
    assert.equal(d.life.failedAttempts, 0, 'success resets the failure count');
  });

  void it('counts repeated refusals so the media fallback can be offered', async () => {
    const d = new Driver();
    for (let i = 0; i < 2; i += 1) {
      d.run(d.life.gesture(true), false);
      await flush();
      d.expire();
    }
    assert.equal(d.life.failedAttempts, 2);
    assert.equal(d.life.status, 'blocked');
  });

  void it('a late answer to a superseded attempt does not count as a failure', () => {
    const life = new AudioLifecycle(false);
    life.gesture(true);
    life.created('suspended');
    const first = life.currentAttempt;
    life.gesture(true);
    life.settled(false, 'suspended', first);
    assert.equal(life.failedAttempts, 0);
    assert.equal(life.status, 'starting', 'the newer attempt is still in flight');
  });
});

void describe('embedded (iframe) start-up (Phase 7F.1)', () => {
  void it('a page created hidden (prerendered in the feed) starts once shown and tapped', async () => {
    const d = new Driver(false, true);
    assert.equal(d.life.gesture(true), 'none', 'never while hidden');
    assert.equal(d.life.visibility(false), 'none', 'showing the page alone never starts audio');
    touchTap(d);
    await flush();
    assert.equal(d.ctx?.state, 'running');
  });

  void it('describes common mobile browsers and in-app WebViews', () => {
    const androidChrome = 'Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
    assert.deepEqual(describePlatform(androidChrome), { os: 'Android', browser: 'Chrome', webview: false, redditApp: false });
    const androidWebView = 'Mozilla/5.0 (Linux; Android 14; SM-S911B; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36';
    assert.deepEqual(describePlatform(androidWebView), { os: 'Android', browser: 'Android WebView', webview: true, redditApp: false });
    const samsung = 'Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36';
    assert.equal(describePlatform(samsung).browser, 'Samsung Internet');
    const iphoneSafari = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
    assert.deepEqual(describePlatform(iphoneSafari), { os: 'iOS', browser: 'Safari', webview: false, redditApp: false });
    const iphoneApp = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Reddit/Version 2024.20.0';
    assert.deepEqual(describePlatform(iphoneApp), { os: 'iOS', browser: 'iOS WebView', webview: true, redditApp: true });
    const ipadAsMac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15';
    assert.equal(describePlatform(ipadAsMac, 5).os, 'iOS');
    assert.equal(describePlatform(ipadAsMac, 0).os, 'macOS');
    const windowsChrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    assert.deepEqual(describePlatform(windowsChrome), { os: 'Windows', browser: 'Chrome', webview: false, redditApp: false });
    assert.equal(levelDb(0), -120);
    assert.equal(Math.round(levelDb(0.1)), -20);
  });
});

void describe('suspension and resume races (Phase 7F.1)', () => {
  void it('hidden while the first start is in flight: it ends suspended, and resumes on return', async () => {
    const d = new Driver();
    d.event('click', 'touch', true);
    d.run(d.life.visibility(true), false);
    await flush();
    assert.equal(d.ctx?.state, 'suspended', 'reconcile suspends what started while hidden');
    d.run(d.life.visibility(false), true);
    await flush();
    assert.equal(d.ctx?.state, 'running');
  });

  void it('screen lock and return where the browser refuses a resume without a tap (iOS)', async () => {
    const d = new Driver();
    touchTap(d);
    await flush();
    d.run(d.life.visibility(true), false);
    assert.equal(d.ctx?.state, 'suspended');
    // Back in view: the resume is not allowed without a fresh gesture and never answers.
    d.run(d.life.visibility(false), false);
    await flush();
    assert.equal(d.life.status, 'starting');
    d.expire();
    assert.equal(d.life.status, 'blocked');
    assert.ok(d.life.needsGesture, 'Enable sound is offered');
    assert.equal(d.life.reconcile(), 'none', 'no retry loop without the player');
    touchTap(d);
    await flush();
    assert.equal(d.life.status, 'running');
  });

  void it('an iOS interruption (call, Siri) recovers on the next tap', async () => {
    const d = new Driver();
    touchTap(d);
    await flush();
    if (d.ctx) d.ctx.state = 'interrupted';
    d.life.contextChanged('interrupted');
    assert.equal(d.life.status, 'blocked');
    touchTap(d);
    await flush();
    assert.equal(d.life.status, 'running');
  });

  void it('mute and unmute during an in-flight start never fight', async () => {
    const d = new Driver();
    d.event('click', 'touch', true);
    d.run(d.life.setMuted(true), false);
    await flush();
    assert.equal(d.ctx?.state, 'suspended', 'muted before the start answered: it rests suspended');
    assert.equal(d.life.status, 'paused');
    d.run(d.life.setMuted(false), true);
    await flush();
    assert.equal(d.ctx?.state, 'running');
  });
});

void describe('honest audio status text (Phase 7F.1)', () => {
  void it('never says sound is running just because mute is off', () => {
    const say = (status: AudioStatus, extra: Partial<Pick<AudioHudModel, 'muted' | 'engine' | 'clock'>> = {}) => describeAudioState({ status, muted: false, engine: 'none', clock: 'unknown', ...extra });
    assert.match(say('locked').text, /Enable sound/);
    assert.match(say('starting').text, /Starting/);
    assert.match(say('blocked').text, /blocking/);
    assert.match(say('unavailable').text, /failed to initialise/);
    assert.doesNotMatch(say('running').text, /is running/, 'not before the clock was seen moving');
    assert.match(say('running', { engine: 'webaudio', clock: 'advancing' }).text, /is running/);
    assert.equal(say('running', { engine: 'webaudio', clock: 'stalled' }).tone, 'warn');
    assert.match(say('blocked', { engine: 'fallback' }).text, /simplified/);
    assert.match(say('running', { muted: true }).text, /Muted/);
  });
});
