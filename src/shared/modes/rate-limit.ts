/**
 * Small, bounded token-bucket limiter (server-only helper).
 *
 * Each key (a player) has a bucket that refills steadily; a separate global
 * bucket caps total work. The number of tracked keys is bounded, and the
 * least recently seen key is dropped first, so memory cannot grow without limit.
 */

export type RateLimitOptions = {
  /** Burst size per key. */
  readonly capacity: number;
  /** Tokens added per second. */
  readonly refillPerSecond: number;
  /** Maximum tracked keys (default 1000). */
  readonly maxKeys?: number;
  readonly now?: () => number;
};

export type RateDecision = { readonly ok: true } | { readonly ok: false; readonly retryAfterMs: number };

type Bucket = { tokens: number; updated: number };

export class TokenBuckets {
  private readonly buckets = new Map<string, Bucket>();
  private readonly capacity: number;
  private readonly refill: number;
  private readonly maxKeys: number;
  private readonly now: () => number;

  constructor(options: RateLimitOptions) {
    this.capacity = Math.max(1, options.capacity);
    this.refill = Math.max(0.001, options.refillPerSecond);
    this.maxKeys = Math.max(1, options.maxKeys ?? 1000);
    this.now = options.now ?? (() => Date.now());
  }

  get size(): number {
    return this.buckets.size;
  }

  /** Spends one token for `key` if available. */
  take(key: string): RateDecision {
    const nowMs = this.now();
    const existing = this.buckets.get(key);
    const bucket: Bucket = existing ?? { tokens: this.capacity, updated: nowMs };
    const elapsed = Math.max(0, nowMs - bucket.updated) / 1000;
    bucket.tokens = Math.min(this.capacity, bucket.tokens + elapsed * this.refill);
    bucket.updated = nowMs;
    // Refresh recency, then enforce the bound.
    this.buckets.delete(key);
    this.buckets.set(key, bucket);
    while (this.buckets.size > this.maxKeys) {
      const oldest = this.buckets.keys().next();
      if (oldest.done) break;
      this.buckets.delete(oldest.value);
    }
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return { ok: true };
    }
    return { ok: false, retryAfterMs: Math.ceil(((1 - bucket.tokens) / this.refill) * 1000) };
  }
}

/**
 * Who a request is charged to. Built on the server from the trusted Devvit
 * request context only (see `shared/player/identity.ts`), never from anything
 * the client sends. `anonymous` requests also share one pool, so rotating an
 * anonymous key cannot multiply anyone's allowance.
 */
export type RateSubject = { readonly key: string; readonly anonymous: boolean };

/**
 * The key for logged-out visitors Reddit gives no logged-out id for. They are indistinguishable, so a
 * per-player bucket would let a few of them lock out every other guest: they are limited by the shared
 * anonymous pool (and the global bucket) only.
 */
export const SHARED_ANONYMOUS_KEY = 'anonymous';

function subjectOf(subject: string | RateSubject): RateSubject {
  return typeof subject === 'string' ? { key: subject, anonymous: false } : subject;
}

/**
 * Every applicable limit must pass: the per-key bucket, then (anonymous
 * requests only) the shared anonymous pool, then the global bucket. A later
 * bucket is charged only when the earlier ones allow the request.
 */
export class RateLimiter {
  private readonly perKey: TokenBuckets;
  private readonly global: TokenBuckets;
  private readonly anonymousPool: TokenBuckets | null;

  constructor(perKey: RateLimitOptions, global: RateLimitOptions, anonymousPool?: RateLimitOptions) {
    this.perKey = new TokenBuckets(perKey);
    this.global = new TokenBuckets({ ...global, maxKeys: 1 });
    this.anonymousPool = anonymousPool ? new TokenBuckets({ ...anonymousPool, maxKeys: 1 }) : null;
  }

  take(subject: string | RateSubject): RateDecision {
    const { key, anonymous } = subjectOf(subject);
    const pooledOnly = anonymous && key === SHARED_ANONYMOUS_KEY && this.anonymousPool !== null;
    if (!pooledOnly) {
      const own = this.perKey.take(key);
      if (!own.ok) return own;
    }
    if (anonymous && this.anonymousPool) {
      const pool = this.anonymousPool.take('anonymous');
      if (!pool.ok) return pool;
    }
    return this.global.take('all');
  }
}
