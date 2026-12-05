import { DAILY_DIFFICULTIES } from '../daily/daily-format.ts';
import type { HandlerResponse } from '../modes/mode-handlers.ts';
import { GAME_MODES } from '../modes/modes.ts';
import { RateLimiter } from '../modes/rate-limit.ts';
import { rateSubjectFor, readDisplay, readRequestIdentity, requireCompetitor, type IdentitySource } from '../player/identity.ts';
import { MAX_MEDAL_DATES, MAX_PROGRESS_BODY_BYTES, PROGRESS_API_VERSION, parsePuzzleRef, parseSaveRequest, type MedalsResponse, type ProgressResponse, type ResumeResponse, type SaveConflict, type SaveResponse } from './progress.ts';
import type { ProgressService } from './progress-service.ts';

/**
 * SERVER-ONLY request handling for /api/progress (Phase 6B), as plain
 * functions so every path is unit tested without Hono or Reddit.
 *
 *   GET  /api/progress?mode=&puzzleId=     saved attempt + completed result for one puzzle
 *   POST /api/progress                     save the current actions (JSON body, at most 4 KB)
 *   GET  /api/progress/resume[?difficulty=]  the unfinished archive/practice puzzle to reopen
 *
 * The player is always the trusted Devvit identity. Only signed-in Reddit
 * accounts have progress (401 for guests, who keep playing unsaved). Nothing
 * in a query or body can name another player.
 */

export type ProgressHandlerDeps = {
  readonly source: IdentitySource;
  readonly service: ProgressService;
  readonly limiter: RateLimiter;
  readonly now?: () => number;
  readonly log?: (line: string) => void;
};

/** Saves follow moves, which the client coalesces: per player a burst of 30, then 3/s; overall 300, then 60/s. */
export function defaultProgressLimiter(now: () => number): RateLimiter {
  return new RateLimiter({ capacity: 30, refillPerSecond: 3, maxKeys: 4000, now }, { capacity: 300, refillPerSecond: 60, now }, { capacity: 30, refillPerSecond: 5, now });
}

const NO_STORE = { 'Cache-Control': 'private, no-store' } as const;

function error(status: number, code: string, message: string, extra?: Readonly<Record<string, string>>): HandlerResponse {
  return { status, body: { status: 'error', code, message }, headers: { ...NO_STORE, ...extra } };
}

type Gate = { readonly ok: true; readonly userId: string } | { readonly ok: false; readonly response: HandlerResponse };

function gate(deps: ProgressHandlerDeps): Gate {
  const identity = readRequestIdentity(deps.source);
  const decision = deps.limiter.take(rateSubjectFor(identity));
  if (!decision.ok) {
    return { ok: false, response: error(429, 'rate_limited', 'Saving very quickly. Please wait a moment.', { 'Retry-After': String(Math.max(1, Math.ceil(decision.retryAfterMs / 1000))) }) };
  }
  const competitor = requireCompetitor(identity);
  if (!competitor.ok) {
    const message = competitor.code === 'login_required' ? 'Log in to Reddit to save your progress. You can keep playing without saving.' : competitor.message;
    return { ok: false, response: error(competitor.status, competitor.code, message) };
  }
  return { ok: true, userId: competitor.userId };
}

function serverTime(deps: ProgressHandlerDeps): string {
  return new Date((deps.now ?? (() => Date.now()))()).toISOString();
}

export async function handleLoadProgress(deps: ProgressHandlerDeps, query: { readonly mode?: string | null | undefined; readonly puzzleId?: string | null | undefined }): Promise<HandlerResponse> {
  const allowed = gate(deps);
  if (!allowed.ok) return allowed.response;
  const mode = GAME_MODES.find((m) => m === query.mode);
  const puzzleId = query.puzzleId;
  if (!mode || typeof puzzleId !== 'string' || puzzleId.length > 64) return error(400, 'invalid_query', 'Name a mode and a puzzle.');
  const loaded = await deps.service.load(allowed.userId, mode, puzzleId, readDisplay(deps.source));
  if (!loaded.ok) return error(loaded.status, loaded.code, loaded.message);
  const body: ProgressResponse = { apiVersion: PROGRESS_API_VERSION, progress: loaded.progress, result: loaded.result, competitive: loaded.competitive, serverTime: serverTime(deps) };
  return { status: 200, body, headers: NO_STORE };
}

export async function handleSaveProgress(deps: ProgressHandlerDeps, rawBody: string | null): Promise<HandlerResponse> {
  const allowed = gate(deps);
  if (!allowed.ok) return allowed.response;
  if (rawBody === null || rawBody.length === 0) return error(400, 'invalid_body', 'The save was empty.');
  if (new TextEncoder().encode(rawBody).length > MAX_PROGRESS_BODY_BYTES) return error(413, 'too_large', 'That save is larger than any valid puzzle attempt.');
  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return error(400, 'invalid_body', 'The save was not valid JSON.');
  }
  const request = parseSaveRequest(json);
  if (!request.ok) return error(400, 'invalid_body', `The save was not valid: ${request.reason}.`);
  const saved = await deps.service.save(allowed.userId, request.value, readDisplay(deps.source));
  const log = deps.log ?? ((line: string) => console.info(line));
  if (!saved.ok) {
    log(`[progress] save mode=${request.value.mode} result=${saved.code}`);
    if (saved.status === 409 && saved.code === 'conflict' && 'progress' in saved) {
      const body: SaveConflict = { status: 'error', code: 'conflict', message: saved.message, progress: saved.progress };
      return { status: 409, body, headers: NO_STORE };
    }
    const retryAfter = saved.status === 503 ? '2' : saved.status === 429 && 'retryAfterSeconds' in saved && saved.retryAfterSeconds ? String(saved.retryAfterSeconds) : null;
    return error(saved.status, saved.code, saved.message, retryAfter ? { 'Retry-After': retryAfter } : undefined);
  }
  log(`[progress] save mode=${request.value.mode} result=${saved.status} revision=${saved.progress.revision} completed=${saved.completedNow ? 'yes' : 'no'}`);
  const body: SaveResponse = { apiVersion: PROGRESS_API_VERSION, status: saved.status, progress: saved.progress, result: saved.result, completedNow: saved.completedNow, competitive: saved.competitive, unlocked: saved.unlocked, serverTime: serverTime(deps) };
  return { status: 200, body, headers: NO_STORE };
}

export async function handleMedals(deps: ProgressHandlerDeps, query: { readonly dates?: string | null | undefined }): Promise<HandlerResponse> {
  const allowed = gate(deps);
  if (!allowed.ok) return allowed.response;
  const dates = (query.dates ?? '').split(',').filter((date) => date !== '');
  if (dates.length === 0 || dates.length > MAX_MEDAL_DATES || dates.some((date) => parsePuzzleRef('archive', `daily-${date}`) === null)) return error(400, 'invalid_dates', 'Name up to 100 archive dates.');
  const medals = await deps.service.medals(allowed.userId, dates);
  if (!medals) return error(503, 'storage_unavailable', 'Medals could not be loaded right now.');
  const body: MedalsResponse = { apiVersion: PROGRESS_API_VERSION, medals };
  return { status: 200, body, headers: NO_STORE };
}

export async function handleResume(deps: ProgressHandlerDeps, query: { readonly difficulty?: string | null | undefined }): Promise<HandlerResponse> {
  const allowed = gate(deps);
  if (!allowed.ok) return allowed.response;
  let difficulty = null;
  if (query.difficulty !== undefined && query.difficulty !== null && query.difficulty !== '') {
    difficulty = DAILY_DIFFICULTIES.find((d) => d === query.difficulty) ?? null;
    if (!difficulty) return error(400, 'invalid_difficulty', 'Choose easy, medium or hard.');
  }
  const target = await deps.service.resume(allowed.userId, difficulty);
  const body: ResumeResponse = { apiVersion: PROGRESS_API_VERSION, target, serverTime: serverTime(deps) };
  return { status: 200, body, headers: NO_STORE };
}
