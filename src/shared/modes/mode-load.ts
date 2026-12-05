import type { FetchLike } from '../daily/daily-load.ts';
import type { Parsed } from './modes.ts';

/**
 * Client-safe loader for archive pages, archive puzzles and practice puzzles:
 * timeout, bounded retries and strict validation, like the daily loader, plus
 * the two answers those endpoints add (a rejected request and a rate limit).
 * The network is injected, so every path is unit tested without a browser.
 */

export type ModeFailureKind = 'network' | 'timeout' | 'server' | 'invalid' | 'rejected' | 'rate_limited';

export type ModeFailure = {
  readonly kind: ModeFailureKind;
  /** Friendly, player-facing explanation. */
  readonly message: string;
  readonly detail: string;
  readonly status: number;
  readonly attempts: number;
  /** For a rate limit: how long the server asked us to wait. */
  readonly retryAfterSeconds: number | null;
};

export type ModeLoadResult<T> = { readonly ok: true; readonly value: T; readonly attempts: number } | { readonly ok: false; readonly failure: ModeFailure };

export type ModeLoaderOptions<T> = {
  readonly fetchImpl: FetchLike;
  readonly url: string;
  readonly parse: (input: unknown) => Parsed<T>;
  readonly timeoutMs?: number;
  readonly maxAttempts?: number;
  readonly backoffMs?: readonly number[];
  readonly sleep?: (ms: number) => Promise<void>;
};

const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_ATTEMPTS = 2;
const DEFAULT_BACKOFF = [600] as const;

const MESSAGES: Readonly<Record<Exclude<ModeFailureKind, 'rejected' | 'rate_limited'>, string>> = {
  network: 'We could not reach the server. Check your connection and try again.',
  timeout: 'The server took too long to answer. Please try again.',
  server: 'That puzzle is temporarily unavailable. Please try again in a moment.',
  invalid: 'The server sent a puzzle this version of the game cannot read. Try reloading the post.',
};

type RawAttempt =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly kind: ModeFailureKind; readonly detail: string; readonly status: number; readonly serverMessage: string | null; readonly retryAfter: number | null };

function serverMessage(body: unknown): string | null {
  if (typeof body !== 'object' || body === null || !('message' in body)) return null;
  const { message } = body;
  return typeof message === 'string' && message.length > 0 && message.length <= 200 ? message : null;
}

async function attemptOnce(options: ModeLoaderOptions<unknown>): Promise<RawAttempt> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const response = await options.fetchImpl(options.url, { signal: controller.signal, cache: 'no-store' });
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (!response.ok) {
      const status = response.status;
      const kind: ModeFailureKind = status === 429 ? 'rate_limited' : status >= 500 || status === 408 ? 'server' : 'rejected';
      return { ok: false, kind, detail: `HTTP ${status}`, status, serverMessage: serverMessage(body), retryAfter: null };
    }
    if (body === null) return { ok: false, kind: 'invalid', detail: 'response was not valid JSON', status: 0, serverMessage: null, retryAfter: null };
    return { ok: true, value: body };
  } catch (error) {
    if (timedOut) return { ok: false, kind: 'timeout', detail: 'request timed out', status: 0, serverMessage: null, retryAfter: null };
    return { ok: false, kind: 'network', detail: error instanceof Error ? error.message : 'request failed', status: 0, serverMessage: null, retryAfter: null };
  } finally {
    clearTimeout(timer);
  }
}

function failureFrom(raw: Extract<RawAttempt, { ok: false }>, attempts: number): ModeLoadResult<never> {
  let message: string;
  if (raw.kind === 'rejected') message = raw.serverMessage ?? 'That puzzle cannot be loaded.';
  else if (raw.kind === 'rate_limited') message = raw.serverMessage ?? 'Please wait a moment before generating another puzzle.';
  else message = MESSAGES[raw.kind];
  return { ok: false, failure: { kind: raw.kind, message, detail: raw.detail, status: raw.status, attempts, retryAfterSeconds: raw.retryAfter } };
}

/** Network errors, timeouts and 5xx are retried; rejections, rate limits and bad data are not. */
export async function loadMode<T>(options: ModeLoaderOptions<T>): Promise<ModeLoadResult<T>> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_ATTEMPTS);
  const backoff = options.backoffMs ?? DEFAULT_BACKOFF;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let last: Extract<RawAttempt, { ok: false }> | null = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const raw = await attemptOnce(options);
    if (raw.ok) {
      const parsed = options.parse(raw.value);
      if (parsed.ok) return { ok: true, value: parsed.value, attempts: attempt };
      return failureFrom({ ok: false, kind: 'invalid', detail: parsed.reason, status: 0, serverMessage: null, retryAfter: null }, attempt);
    }
    last = raw;
    const retryable = raw.kind === 'network' || raw.kind === 'timeout' || raw.kind === 'server';
    if (!retryable || attempt === maxAttempts) return failureFrom(raw, attempt);
    await sleep(backoff[Math.min(attempt - 1, backoff.length - 1)] ?? 600);
  }
  return failureFrom(last ?? { ok: false, kind: 'network', detail: 'no attempt was made', status: 0, serverMessage: null, retryAfter: null }, maxAttempts);
}
