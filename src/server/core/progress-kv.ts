import { playerWrite, watchPlayerWrites } from './privacy-write';
import { redis } from '@devvit/web/server';
import type { KvPlan, ProgressKV, TransactOutcome } from '../../shared/progress/progress-store';

/**
 * Devvit Redis implementation of `ProgressKV`. Devvit scopes Redis to the app
 * installation, so every key is per subreddit.
 *
 * `transact` is an optimistic transaction (the Devvit SDK's `watch` / `multi`
 * / `exec`): the watched keys are read, the plan decides the writes, and EXEC
 * applies them only if no watched key changed in between. EXEC answering with
 * fewer results than queued writes (or failing) is treated as a lost race; the
 * service then re-reads and decides again.
 */
export const devvitProgressKV: ProgressKV = {
  async get(key) {
    return (await redis.get(key)) ?? null;
  },
  async transact(keys, plan: (values: readonly (string | null)[]) => KvPlan): Promise<TransactOutcome> {
    const tx = await watchPlayerWrites(keys);
    const values = await Promise.all(keys.map(async (key) => (await redis.get(key)) ?? null));
    const decided = plan(values);
    if (!decided) {
      await tx.unwatch();
      return 'aborted';
    }
    await tx.multi();
    for (const write of decided.writes) {
      await tx.set(write.key, write.value, write.ttlSeconds === null ? undefined : { expiration: new Date(Date.now() + write.ttlSeconds * 1000) });
    }
    const queued = decided.writes.length + (decided.zadds?.length ?? 0) + (decided.hsets?.length ?? 0) + (decided.hincrs?.length ?? 0);
    for (const add of decided.zadds ?? []) await tx.zAdd(add.key, { member: add.member, score: add.score });
    for (const entry of decided.hsets ?? []) await tx.hSet(entry.key, { [entry.field]: entry.value });
    for (const step of decided.hincrs ?? []) await tx.hIncrBy(step.key, step.field, step.by);
    try {
      const results = await tx.exec();
      return Array.isArray(results) && results.length >= queued ? 'committed' : 'conflict';
    } catch (error) {
      console.warn('[progress] EXEC did not apply (treated as a lost race):', error instanceof Error ? error.message : 'unknown');
      return 'conflict';
    }
  },
  async hGet(key, field) {
    return (await redis.hGet(key, field)) ?? null;
  },
  async hSet(key, values) {
    await playerWrite((tx) => tx.hSet(key, { ...values }));
  },
  async zAdd(key, member, score) {
    await playerWrite((tx) => tx.zAdd(key, { member, score }));
  },
  async zMembers(key) {
    const entries = await redis.zRange(key, 0, -1, { by: 'rank' });
    return entries.map((entry) => entry.member);
  },
  async zRem(key, members) {
    if (members.length > 0) await playerWrite((tx) => tx.zRem(key, [...members]));
  },
  async del(keys) {
    if (keys.length > 0) await playerWrite((tx) => tx.del(...keys));
  },
  async expire(key, seconds) {
    await playerWrite((tx) => tx.expire(key, seconds));
  },
  async mGet(keys) {
    return keys.length === 0 ? [] : await redis.mGet([...keys]);
  },
  async hMGet(key, fields) {
    return fields.length === 0 ? [] : await redis.hMGet(key, [...fields]);
  },
  async zScore(key, member) {
    return (await redis.zScore(key, member)) ?? null;
  },
  async zRank(key, member) {
    return (await redis.zRank(key, member)) ?? null;
  },
  async zCard(key) {
    return await redis.zCard(key);
  },
  async zRangeByRank(key, start, stop) {
    const entries = await redis.zRange(key, start, stop, { by: 'rank' });
    return entries.map((entry) => ({ member: entry.member, score: entry.score }));
  },
};
