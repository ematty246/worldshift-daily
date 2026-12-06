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
export type TutorialMode = 'quick' | 'full';
/** How a tutorial run ended: played to the end, dismissed with Skip, or left unfinished. */
export type TutorialEndReason = 'completed' | 'skipped' | 'left';

/** A run is remembered only when finished or explicitly skipped; leaving mid-way stays eligible to resume. */
export function outcomeForEnd(end: TutorialEndReason): TutorialOutcome | null {
  return end === 'left' ? null : end;
}

export type OnboardingState = { readonly tutorial: TutorialStatus; readonly mode: TutorialMode | null; readonly inProgress: boolean };
export type OnboardingResponse = { readonly status: 'ok' } & OnboardingState;

export function parseOnboardingResponse(input: unknown): Parsed<OnboardingResponse> {
  if (typeof input !== 'object' || input === null) return { ok: false, reason: 'not an object' };
  const record: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(input));
  if (record['status'] !== 'ok') return { ok: false, reason: 'status is not ok' };
  const tutorial = record['tutorial'];
  if (tutorial !== 'pending' && tutorial !== 'completed' && tutorial !== 'skipped') return { ok: false, reason: 'unknown tutorial status' };
  const mode = record['mode'] === 'quick' || record['mode'] === 'full' ? record['mode'] : null;
  return { ok: true, value: { status: 'ok', tutorial, mode, inProgress: record['inProgress'] === true && mode !== null } };
}

export type OnboardingUpdate = { readonly mode: TutorialMode; readonly action: 'start' } | { readonly outcome: TutorialOutcome; readonly mode?: TutorialMode };

export function parseOnboardingUpdate(text: string): OnboardingUpdate | null {
  if (text.length > 200) return null;
  try {
    const body: unknown = JSON.parse(text);
    if (typeof body !== 'object' || body === null) return null;
    const record = Object.fromEntries(Object.entries(body));
    if (record['action'] === 'start' && (record['mode'] === 'quick' || record['mode'] === 'full')) return { action: 'start', mode: record['mode'] };
    const outcome = record['outcome'];
    if (outcome !== 'completed' && outcome !== 'skipped') return null;
    return { outcome, ...(record['mode'] === 'quick' || record['mode'] === 'full' ? { mode: record['mode'] } : {}) };
  } catch {
    return null;
  }
}

// -------------------------------------------------------------------- storage

/** The subset of the progress key-value store this feature needs (injectable for tests). */
export type OnboardingKV = {
  hGet(key: string, field: string): Promise<string | null>;
  hMGet?(key: string, fields: readonly string[]): Promise<readonly (string | null)[]>;
  hSet(key: string, values: Readonly<Record<string, string>>): Promise<void>;
};

export class OnboardingStore {
  private readonly kv: OnboardingKV;

  constructor(kv: OnboardingKV) {
    this.kv = kv;
  }

  async readState(userId: string): Promise<OnboardingState> {
    const key = playerKeys.onboarding(userId);
    const [tutorial, mode, started] = this.kv.hMGet
      ? await this.kv.hMGet(key, ['tutorial', 'mode', 'started'])
      : await Promise.all(['tutorial', 'mode', 'started'].map((field) => this.kv.hGet(key, field)));
    const status: TutorialStatus = tutorial === 'completed' || tutorial === 'skipped' ? tutorial : 'pending';
    const selected: TutorialMode | null = mode === 'quick' || mode === 'full' ? mode : null;
    return { tutorial: status, mode: selected, inProgress: status === 'pending' && started === '1' && selected !== null };
  }

  async read(userId: string): Promise<TutorialStatus> {
    return (await this.readState(userId)).tutorial;
  }

  async start(userId: string, mode: TutorialMode): Promise<OnboardingState> {
    const existing = await this.readState(userId);
    if (existing.tutorial !== 'pending') return existing;
    await this.kv.hSet(playerKeys.onboarding(userId), { mode, started: '1' });
    return { tutorial: 'pending', mode, inProgress: true };
  }

  /** The first recorded outcome stays: replaying the tutorial later can never reset or change it. */
  async record(userId: string, outcome: TutorialOutcome, nowMs: number, mode?: TutorialMode): Promise<TutorialStatus> {
    const existing = await this.readState(userId);
    if (existing.tutorial !== 'pending') return existing.tutorial;
    const selected = mode ?? existing.mode;
    await this.kv.hSet(playerKeys.onboarding(userId), { ...(selected ? { mode: selected } : {}), tutorial: outcome, started: '0', at: new Date(nowMs).toISOString().slice(0, 10) });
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

async function handle(deps: OnboardingHandlerDeps, run: (userId: string) => Promise<OnboardingState>): Promise<HandlerResponse> {
  const log = deps.log ?? ((line: string) => console.info(line));
  const identity = readRequestIdentity(deps.source);
  const decision = deps.limiter.take(rateSubjectFor(identity));
  if (!decision.ok) return failure(429, 'rate_limited', 'Please wait a moment.', { 'Retry-After': String(Math.max(1, Math.ceil(decision.retryAfterMs / 1000))) });
  const competitor = requireCompetitor(identity);
  if (!competitor.ok) return failure(competitor.status, competitor.code, competitor.message);
  try {
    const state = await run(competitor.userId);
    const body: OnboardingResponse = { status: 'ok', ...state };
    return { status: 200, body, headers: NO_STORE };
  } catch {
    log('[onboarding] storage error');
    return failure(503, 'storage_unavailable', 'Your tutorial progress could not be reached right now.', { 'Retry-After': '2' });
  }
}

export function handleGetOnboarding(deps: OnboardingHandlerDeps): Promise<HandlerResponse> {
  return handle(deps, (userId) => deps.store.readState(userId));
}

export async function handleRecordOnboarding(deps: OnboardingHandlerDeps, bodyText: string): Promise<HandlerResponse> {
  const update = parseOnboardingUpdate(bodyText);
  if (!update) return failure(400, 'bad_request', 'Choose a tutorial or record completion or skip.');
  const now = deps.now ?? (() => Date.now());
  return handle(deps, async (userId) => {
    if ('action' in update) return deps.store.start(userId, update.mode);
    await deps.store.record(userId, update.outcome, now(), update.mode);
    return deps.store.readState(userId);
  });
}

// -------------------------------------------------------------------- decision

export type AutoStartInput = {
  /** This browser has a completion record, used for guests and when the account lookup is unavailable. */
  readonly seenOnThisDevice: boolean;
  /** Who is playing: only signed-in players have a server record. */
  readonly identity: 'authenticated' | 'guest' | 'unknown';
  /** What the server said; `unavailable` when it could not be reached. */
  readonly server: TutorialStatus | 'unavailable';
};

/**
 * Whether the tutorial should start by itself. The account record is authoritative when signed in; the device record
 * decides for guests and when the server cannot be reached. A finished or dismissed tutorial ends auto-start. If the server cannot be reached
 * the device record decides (an unreachable server never blocks play, and never nags a returning player twice
 * on the same device).
 */
export function shouldAutoStartTutorial(input: AutoStartInput): boolean {
  if (input.identity === 'authenticated' && input.server !== 'unavailable') {
    return input.server === 'pending';
  }
  return !input.seenOnThisDevice;
}
