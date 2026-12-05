import type { HandlerResponse } from '../modes/mode-handlers.ts';
import type { Parsed } from '../modes/modes.ts';
import { RateLimiter } from '../modes/rate-limit.ts';
import { rateSubjectFor, readRequestIdentity, requireCompetitor, type IdentitySource } from '../player/identity.ts';
import { playerKeys } from '../player/player-keys.ts';

/**
 * First-time onboarding (the tutorial) as a small, per-player fact: "has this player already completed or dismissed
 * the automatic tutorial?". Signed-in players keep it on the server so it follows them across devices; guests keep
 * it in local storage only. The record holds the outcome and a date: no Reddit id ever reaches the client.
 *
 *   GET  /api/onboarding  ->  { status: 'ok', tutorial: 'pending' | 'completed' | 'skipped' }   (guests get 401)
 *   POST /api/onboarding  { outcome: 'completed' | 'skipped' }  -> same shape; the first outcome wins
 */

export const ONBOARDING_ENDPOINT = '/api/onboarding';

export type TutorialStatus = 'pending' | 'completed' | 'skipped';
export type TutorialOutcome = 'completed' | 'skipped';
/** How a tutorial run ended: played to the end, dismissed with Skip, or left for another mode. */
export type TutorialEndReason = 'completed' | 'skipped' | 'left';

/** What is remembered for each way a run can end: leaving mid-way counts as dismissing the tutorial. */
export function outcomeForEnd(end: TutorialEndReason): TutorialOutcome {
  return end === 'completed' ? 'completed' : 'skipped';
}

export type OnboardingResponse = { readonly status: 'ok'; readonly tutorial: TutorialStatus };

export function parseOnboardingResponse(input: unknown): Parsed<OnboardingResponse> {
  if (typeof input !== 'object' || input === null) return { ok: false, reason: 'not an object' };
  const record: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(input));
  if (record['status'] !== 'ok') return { ok: false, reason: 'status is not ok' };
  const tutorial = record['tutorial'];
  if (tutorial !== 'pending' && tutorial !== 'completed' && tutorial !== 'skipped') return { ok: false, reason: 'unknown tutorial status' };
  return { ok: true, value: { status: 'ok', tutorial } };
}

export function parseOutcomeBody(text: string): TutorialOutcome | null {
  if (text.length > 200) return null;
  try {
    const body: unknown = JSON.parse(text);
    if (typeof body !== 'object' || body === null) return null;
    const outcome = Object.fromEntries(Object.entries(body))['outcome'];
    return outcome === 'completed' || outcome === 'skipped' ? outcome : null;
  } catch {
    return null;
  }
}

// -------------------------------------------------------------------- storage

/** The subset of the progress key-value store this feature needs (injectable for tests). */
export type OnboardingKV = {
  hGet(key: string, field: string): Promise<string | null>;
  hSet(key: string, values: Readonly<Record<string, string>>): Promise<void>;
};

export class OnboardingStore {
  private readonly kv: OnboardingKV;

  constructor(kv: OnboardingKV) {
    this.kv = kv;
  }

  async read(userId: string): Promise<TutorialStatus> {
    const value = await this.kv.hGet(playerKeys.onboarding(userId), 'tutorial');
    return value === 'completed' || value === 'skipped' ? value : 'pending';
  }

  /** The first recorded outcome stays: replaying the tutorial later can never reset or change it. */
  async record(userId: string, outcome: TutorialOutcome, nowMs: number): Promise<TutorialStatus> {
    const existing = await this.read(userId);
    if (existing !== 'pending') return existing;
    await this.kv.hSet(playerKeys.onboarding(userId), { tutorial: outcome, at: new Date(nowMs).toISOString().slice(0, 10) });
    return outcome;
  }
}

// -------------------------------------------------------------------- handlers

export type OnboardingHandlerDeps = {
  readonly source: IdentitySource;
  readonly store: OnboardingStore;
  readonly limiter: RateLimiter;
  readonly now?: () => number;
  readonly log?: (line: string) => void;
};

/** Per player a burst of 8, then one every 3 s; overall 100, then 20/s. */
export function defaultOnboardingLimiter(now: () => number): RateLimiter {
  return new RateLimiter({ capacity: 8, refillPerSecond: 0.33, maxKeys: 4000, now }, { capacity: 100, refillPerSecond: 20, now });
}

const NO_STORE = { 'Cache-Control': 'private, no-store' } as const;

function failure(status: number, code: string, message: string, extra?: Readonly<Record<string, string>>): HandlerResponse {
  return { status, body: { status: 'error', code, message }, headers: { ...NO_STORE, ...extra } };
}

async function handle(deps: OnboardingHandlerDeps, run: (userId: string) => Promise<TutorialStatus>): Promise<HandlerResponse> {
  const log = deps.log ?? ((line: string) => console.info(line));
  const identity = readRequestIdentity(deps.source);
  const decision = deps.limiter.take(rateSubjectFor(identity));
  if (!decision.ok) return failure(429, 'rate_limited', 'Please wait a moment.', { 'Retry-After': String(Math.max(1, Math.ceil(decision.retryAfterMs / 1000))) });
  const competitor = requireCompetitor(identity);
  if (!competitor.ok) return failure(competitor.status, competitor.code, competitor.message);
  try {
    const tutorial = await run(competitor.userId);
    const body: OnboardingResponse = { status: 'ok', tutorial };
    return { status: 200, body, headers: NO_STORE };
  } catch {
    log('[onboarding] storage error');
    return failure(503, 'storage_unavailable', 'Your tutorial progress could not be reached right now.', { 'Retry-After': '2' });
  }
}

export function handleGetOnboarding(deps: OnboardingHandlerDeps): Promise<HandlerResponse> {
  return handle(deps, (userId) => deps.store.read(userId));
}

export async function handleRecordOnboarding(deps: OnboardingHandlerDeps, bodyText: string): Promise<HandlerResponse> {
  const outcome = parseOutcomeBody(bodyText);
  if (!outcome) return failure(400, 'bad_request', 'Tell the server whether the tutorial was completed or skipped.');
  const now = deps.now ?? (() => Date.now());
  return handle(deps, (userId) => deps.store.record(userId, outcome, now()));
}

// -------------------------------------------------------------------- decision

export type AutoStartInput = {
  /** This browser already finished or dismissed the tutorial (or an older build recorded that it was shown). */
  readonly seenOnThisDevice: boolean;
  /** Who is playing: only signed-in players have a server record. */
  readonly identity: 'authenticated' | 'guest' | 'unknown';
  /** What the server said; `unavailable` when it could not be reached. */
  readonly server: TutorialStatus | 'unavailable';
};

/**
 * Whether the tutorial should start by itself. Only a first-time player sees it: a finished or dismissed tutorial on
 * either this device or the player's account ends the automatic tutorial for good. If the server cannot be reached
 * the device record decides (an unreachable server never blocks play, and never nags a returning player twice
 * on the same device).
 */
export function shouldAutoStartTutorial(input: AutoStartInput): boolean {
  if (input.seenOnThisDevice) return false;
  if (input.identity === 'authenticated' && (input.server === 'completed' || input.server === 'skipped')) return false;
  return true;
}
