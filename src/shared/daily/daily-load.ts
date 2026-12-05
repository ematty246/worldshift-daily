import { parseDailyChallenge, type DailyChallenge } from './daily-challenge.ts';

/**
 * Client-safe loader for the daily challenge: timeout, bounded retries with
 * backoff, and strict validation. The network is injected so the behaviour is
 * fully unit tested without a browser.
 */

export type FetchResponseLike = { readonly ok: boolean; readonly status: number; json(): Promise<unknown> };
export type FetchLike = (url: string, init: { signal: AbortSignal; cache: 'no-store' }) => Promise<FetchResponseLike>;

export type LoadFailureKind = 'network' | 'timeout' | 'server' | 'invalid';

export type LoadFailure = {
  readonly kind: LoadFailureKind;
  /** Friendly, player-facing explanation. */
  readonly message: string;
  /** Technical detail for diagnostics (never shown as the main message). */
  readonly detail: string;
  readonly attempts: number;
};

export type LoadResult =
  | { readonly ok: true; readonly challenge: DailyChallenge; readonly attempts: number }
  | { readonly ok: false; readonly failure: LoadFailure };

export type LoaderOptions = {
  readonly fetchImpl: FetchLike;
  readonly url?: string;
  readonly timeoutMs?: number;
  readonly maxAttempts?: number;
  readonly backoffMs?: readonly number[];
  readonly sleep?: (ms: number) => Promise<void>;
  /** Called before each retry, so the UI can say "Retrying (2/3)…". */
  readonly onRetry?: (attempt: number, maxAttempts: number) => void;
};

export const DAILY_ENDPOINT = '/api/daily';
const DEFAULT_TIMEOUT_MS = 8000;
const DEFAULT_ATTEMPTS = 3;
const DEFAULT_BACKOFF = [500, 1500] as const;

const MESSAGES: Readonly<Record<LoadFailureKind, string>> = {
  network: 'We could not reach the server. Check your connection and try again.',
  timeout: 'The server took too long to answer. Please try again.',
  server: 'Today’s challenge is temporarily unavailable. Please try again in a moment.',
  invalid: 'The server sent a challenge this version of the game cannot read. Try reloading the post.',
};

function failure(kind: LoadFailureKind, detail: string, attempts: number): LoadResult {
  return { ok: false, failure: { kind, message: MESSAGES[kind], detail, attempts } };
}

/** Network errors, timeouts and 5xx / 408 / 429 are worth retrying; bad data and other 4xx are not. */
function retryable(kind: LoadFailureKind, status: number): boolean {
  if (kind === 'network' || kind === 'timeout') return true;
  return kind === 'server' && (status >= 500 || status === 408 || status === 429);
}

type Attempt = { ok: true; challenge: DailyChallenge } | { ok: false; kind: LoadFailureKind; detail: string; status: number };

async function attemptOnce(options: LoaderOptions): Promise<Attempt> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const response = await options.fetchImpl(options.url ?? DAILY_ENDPOINT, { signal: controller.signal, cache: 'no-store' });
    if (!response.ok) return { ok: false, kind: 'server', detail: `HTTP ${response.status}`, status: response.status };
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      return { ok: false, kind: 'invalid', detail: 'response was not valid JSON', status: 0 };
    }
    const parsed = parseDailyChallenge(body);
    return parsed.ok ? { ok: true, challenge: parsed.challenge } : { ok: false, kind: 'invalid', detail: parsed.reason, status: 0 };
  } catch (error) {
    if (timedOut) return { ok: false, kind: 'timeout', detail: 'request timed out', status: 0 };
    return { ok: false, kind: 'network', detail: error instanceof Error ? error.message : 'request failed', status: 0 };
  } finally {
    clearTimeout(timer);
  }
}

/** Loads and validates today's challenge, retrying transient failures. Never throws. */
export async function loadDailyChallenge(options: LoaderOptions): Promise<LoadResult> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_ATTEMPTS);
  const backoff = options.backoffMs ?? DEFAULT_BACKOFF;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let last: Attempt | null = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const result = await attemptOnce(options);
    if (result.ok) return { ok: true, challenge: result.challenge, attempts: attempt };
    last = result;
    if (!retryable(result.kind, result.status) || attempt === maxAttempts) return failure(result.kind, result.detail, attempt);
    options.onRetry?.(attempt + 1, maxAttempts);
    await sleep(backoff[Math.min(attempt - 1, backoff.length - 1)] ?? 500);
  }
  return failure(last?.kind ?? 'network', last?.detail ?? 'no attempt was made', maxAttempts);
}
