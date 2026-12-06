import { isRedditUserId } from './identity.ts';
import { playerKeys } from './player-keys.ts';

/**
 * SERVER-ONLY player profile storage (Phase 6A).
 *
 * A profile records only that WorldShift has seen a Reddit account, and when.
 * It deliberately stores no username (Reddit owns that, and it can change), no
 * avatar and no statistics: there is no gameplay persistence until Phase 6B.
 */

export const PROFILE_SCHEMA = 1;

export type PlayerProfile = {
  readonly userId: string;
  /** ISO timestamp of the first visit WorldShift recorded. */
  readonly createdAt: string;
  readonly schema: typeof PROFILE_SCHEMA;
};

export type PlayerProfileStore = {
  get(userId: string): Promise<PlayerProfile | null>;
  /** Idempotent: the first call creates the profile, later calls return it unchanged. */
  getOrCreate(userId: string, nowMs: number): Promise<PlayerProfile>;
};

/** The subset of Devvit's `redis` client this store needs (injectable for tests). */
export type ProfileRedis = {
  hGetAll(key: string): Promise<Record<string, string>>;
  hSetNX(key: string, field: string, value: string): Promise<unknown>;
};

function fromHash(userId: string, hash: Record<string, string>): PlayerProfile | null {
  const createdAt = hash['createdAt'];
  if (typeof createdAt !== 'string' || Number.isNaN(Date.parse(createdAt))) return null;
  return { userId, createdAt: new Date(Date.parse(createdAt)).toISOString(), schema: PROFILE_SCHEMA };
}

function requireUserId(userId: string): void {
  if (!isRedditUserId(userId)) throw new Error('Profiles are keyed by Reddit user id.');
}

export class RedisProfileStore implements PlayerProfileStore {
  private readonly redis: ProfileRedis;

  constructor(redis: ProfileRedis) {
    this.redis = redis;
  }

  async get(userId: string): Promise<PlayerProfile | null> {
    requireUserId(userId);
    return fromHash(userId, await this.redis.hGetAll(playerKeys.profile(userId)));
  }

  async getOrCreate(userId: string, nowMs: number): Promise<PlayerProfile> {
    const existing = await this.get(userId);
    if (existing) return existing;
    const key = playerKeys.profile(userId);
    // HSETNX: if two requests race, the first timestamp wins and both read it back.
    await this.redis.hSetNX(key, 'createdAt', new Date(nowMs).toISOString());
    await this.redis.hSetNX(key, 'schema', String(PROFILE_SCHEMA));
    const created = await this.get(userId);
    if (!created) throw new Error('The profile could not be created.');
    return created;
  }
}

/** In-memory store for tests and local tools. Bounded so it can never grow without limit. */
export class MemoryProfileStore implements PlayerProfileStore {
  private readonly profiles = new Map<string, PlayerProfile>();
  private readonly capacity: number;

  constructor(capacity = 1000) {
    this.capacity = Math.max(1, capacity);
  }

  get size(): number {
    return this.profiles.size;
  }

  get(userId: string): Promise<PlayerProfile | null> {
    if (!isRedditUserId(userId)) return Promise.reject(new Error('Profiles are keyed by Reddit user id.'));
    return Promise.resolve(this.profiles.get(userId) ?? null);
  }

  getOrCreate(userId: string, nowMs: number): Promise<PlayerProfile> {
    if (!isRedditUserId(userId)) return Promise.reject(new Error('Profiles are keyed by Reddit user id.'));
    const existing = this.profiles.get(userId);
    if (existing) return Promise.resolve(existing);
    const profile: PlayerProfile = { userId, createdAt: new Date(nowMs).toISOString(), schema: PROFILE_SCHEMA };
    this.profiles.set(userId, profile);
    while (this.profiles.size > this.capacity) {
      const oldest = this.profiles.keys().next();
      if (oldest.done) break;
      this.profiles.delete(oldest.value);
    }
    return Promise.resolve(profile);
  }
}
