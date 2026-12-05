/**
 * SERVER-ONLY key-value port for progress storage (Phase 6B).
 *
 * The production adapter (`src/server/core/progress-kv.ts`) maps this onto
 * Devvit Redis; tests use `MemoryProgressKV`, which models the same optimistic
 * transaction semantics (WATCH / MULTI / EXEC) and can inject failures.
 */

export type KvWrite = { readonly key: string; readonly value: string; readonly ttlSeconds: number | null };

export type KvZAdd = { readonly key: string; readonly member: string; readonly score: number };
export type KvHSet = { readonly key: string; readonly field: string; readonly value: string };
/** Atomic counter change (Phase 6F). Commutative, so concurrent players' increments never need to be serialised. */
export type KvHIncr = { readonly key: string; readonly field: string; readonly by: number };

/**
 * What a transaction plan decides after reading the watched keys: write these, or write nothing.
 * Strings, sorted-set members and hash fields are committed together (Phase 6D keeps leaderboard rows in step
 * with the competitive entry that justifies them).
 */
export type KvPlan = {
  readonly writes: readonly KvWrite[];
  readonly zadds?: readonly KvZAdd[];
  readonly hsets?: readonly KvHSet[];
  readonly hincrs?: readonly KvHIncr[];
} | null;

export type KvRanked = { readonly member: string; readonly score: number };

export type TransactOutcome = 'committed' | 'aborted' | 'conflict';

export type ProgressKV = {
  get(key: string): Promise<string | null>;
  /**
   * Optimistic transaction: watches `keys`, reads them, asks `plan` what to write, then writes everything
   * atomically. `conflict` means another writer changed a watched key in between (nothing was written).
   */
  transact(keys: readonly string[], plan: (values: readonly (string | null)[]) => KvPlan): Promise<TransactOutcome>;
  hGet(key: string, field: string): Promise<string | null>;
  hSet(key: string, values: Readonly<Record<string, string>>): Promise<void>;
  zAdd(key: string, member: string, score: number): Promise<void>;
  /** Members ordered by score, lowest (oldest) first. */
  zMembers(key: string): Promise<readonly string[]>;
  zRem(key: string, members: readonly string[]): Promise<void>;
  del(keys: readonly string[]): Promise<void>;
  expire(key: string, seconds: number): Promise<void>;
  /** Phase 6D bounded reads. Nothing here scans: callers pass explicit keys, members or rank windows. */
  mGet(keys: readonly string[]): Promise<readonly (string | null)[]>;
  hMGet(key: string, fields: readonly string[]): Promise<readonly (string | null)[]>;
  zScore(key: string, member: string): Promise<number | null>;
  /** Zero-based rank, best (lowest score) first. Equal scores are ordered by member. */
  zRank(key: string, member: string): Promise<number | null>;
  zCard(key: string): Promise<number>;
  /** Members from rank `start` to `stop` inclusive, best first. */
  zRangeByRank(key: string, start: number, stop: number): Promise<readonly KvRanked[]>;
};

type Entry = { value: string; version: number; expiresAt: number | null };

/**
 * In-memory `ProgressKV` for tests. Every key carries a version so a transaction can detect that a watched
 * key changed between its read and its commit, exactly like Redis WATCH.
 */
export class MemoryProgressKV implements ProgressKV {
  readonly strings = new Map<string, Entry>();
  readonly hashes = new Map<string, Map<string, string>>();
  readonly zsets = new Map<string, Map<string, number>>();
  private versions = 0;
  private failures = 0;
  /** Runs after a transaction has read its keys and before it commits (to simulate a concurrent writer). */
  beforeCommit: (() => Promise<void> | void) | null = null;
  readonly now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  /** The next `count` operations throw, as if Redis were unreachable. */
  failNext(count: number): void {
    this.failures = count;
  }

  private check(): void {
    if (this.failures > 0) {
      this.failures -= 1;
      throw new Error('Redis unavailable (simulated)');
    }
  }

  private live(key: string): Entry | null {
    const entry = this.strings.get(key);
    if (!entry) return null;
    if (entry.expiresAt !== null && entry.expiresAt <= this.now()) {
      this.strings.delete(key);
      return null;
    }
    return entry;
  }

  ttlOf(key: string): number | null {
    const entry = this.live(key);
    return entry?.expiresAt === null || entry === null ? null : Math.round((entry.expiresAt - this.now()) / 1000);
  }

  get(key: string): Promise<string | null> {
    this.check();
    return Promise.resolve(this.live(key)?.value ?? null);
  }

  /** Direct write (used by tests to play "another device"). */
  set(key: string, value: string, ttlSeconds: number | null = null): void {
    this.versions += 1;
    this.strings.set(key, { value, version: this.versions, expiresAt: ttlSeconds === null ? null : this.now() + ttlSeconds * 1000 });
  }

  async transact(keys: readonly string[], plan: (values: readonly (string | null)[]) => KvPlan): Promise<TransactOutcome> {
    this.check();
    const seen = keys.map((key) => this.live(key)?.version ?? 0);
    const decided = plan(keys.map((key) => this.live(key)?.value ?? null));
    if (!decided) return 'aborted';
    if (this.beforeCommit) await this.beforeCommit();
    this.check();
    if (keys.some((key, i) => (this.live(key)?.version ?? 0) !== seen[i])) return 'conflict';
    for (const write of decided.writes) this.set(write.key, write.value, write.ttlSeconds);
    for (const add of decided.zadds ?? []) this.putZ(add.key, add.member, add.score);
    for (const entry of decided.hsets ?? []) this.putH(entry.key, entry.field, entry.value);
    for (const step of decided.hincrs ?? []) this.putH(step.key, step.field, String((Number(this.hashes.get(step.key)?.get(step.field) ?? '0') || 0) + step.by));
    return 'committed';
  }

  private putZ(key: string, member: string, score: number): void {
    const set = this.zsets.get(key) ?? new Map<string, number>();
    set.set(member, score);
    this.zsets.set(key, set);
  }

  private putH(key: string, field: string, value: string): void {
    const hash = this.hashes.get(key) ?? new Map<string, string>();
    hash.set(field, value);
    this.hashes.set(key, hash);
  }

  private sorted(key: string): [string, number][] {
    return [...(this.zsets.get(key)?.entries() ?? [])].sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  }

  mGet(keys: readonly string[]): Promise<readonly (string | null)[]> {
    this.check();
    return Promise.resolve(keys.map((key) => this.live(key)?.value ?? null));
  }

  hMGet(key: string, fields: readonly string[]): Promise<readonly (string | null)[]> {
    this.check();
    return Promise.resolve(fields.map((field) => this.hashes.get(key)?.get(field) ?? null));
  }

  zScore(key: string, member: string): Promise<number | null> {
    this.check();
    return Promise.resolve(this.zsets.get(key)?.get(member) ?? null);
  }

  zRank(key: string, member: string): Promise<number | null> {
    this.check();
    const index = this.sorted(key).findIndex(([name]) => name === member);
    return Promise.resolve(index < 0 ? null : index);
  }

  zCard(key: string): Promise<number> {
    this.check();
    return Promise.resolve(this.zsets.get(key)?.size ?? 0);
  }

  zRangeByRank(key: string, start: number, stop: number): Promise<readonly KvRanked[]> {
    this.check();
    return Promise.resolve(this.sorted(key).slice(start, stop + 1).map(([member, score]) => ({ member, score })));
  }

  hGet(key: string, field: string): Promise<string | null> {
    this.check();
    return Promise.resolve(this.hashes.get(key)?.get(field) ?? null);
  }

  hSet(key: string, values: Readonly<Record<string, string>>): Promise<void> {
    this.check();
    const hash = this.hashes.get(key) ?? new Map<string, string>();
    for (const [field, value] of Object.entries(values)) hash.set(field, value);
    this.hashes.set(key, hash);
    return Promise.resolve();
  }

  zAdd(key: string, member: string, score: number): Promise<void> {
    this.check();
    const set = this.zsets.get(key) ?? new Map<string, number>();
    set.set(member, score);
    this.zsets.set(key, set);
    return Promise.resolve();
  }

  zMembers(key: string): Promise<readonly string[]> {
    this.check();
    const set = this.zsets.get(key);
    if (!set) return Promise.resolve([]);
    return Promise.resolve([...set.entries()].sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1)).map(([member]) => member));
  }

  zRem(key: string, members: readonly string[]): Promise<void> {
    this.check();
    const set = this.zsets.get(key);
    for (const member of members) set?.delete(member);
    return Promise.resolve();
  }

  del(keys: readonly string[]): Promise<void> {
    this.check();
    for (const key of keys) {
      this.strings.delete(key);
      this.hashes.delete(key);
      this.zsets.delete(key);
    }
    return Promise.resolve();
  }

  expire(key: string, seconds: number): Promise<void> {
    this.check();
    const entry = this.live(key);
    if (entry) entry.expiresAt = this.now() + seconds * 1000;
    return Promise.resolve();
  }

  /** Keys currently stored (strings, hashes and sorted sets), for storage-bound tests. */
  keys(): string[] {
    return [...this.strings.keys()].filter((key) => this.live(key) !== null).concat([...this.hashes.keys()], [...this.zsets.keys()]);
  }
}
