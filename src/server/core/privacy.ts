import { randomUUID } from 'node:crypto';
import type { redis } from '@devvit/web/server';
import { readMarker } from '../../shared/community/community-records.ts';
import { isoWeekKey, playerKeys as keys } from '../../shared/player/player-keys.ts';

type RedisTransaction = Awaited<ReturnType<typeof redis.watch>>;
type Command = 'set' | 'del' | 'zAdd' | 'zRem' | 'hDel' | 'hIncrBy';
type Transaction = Pick<RedisTransaction, 'multi' | 'exec'> & {
  unwatch(): Promise<unknown>;
} & { [K in Command]: (...args: Parameters<RedisTransaction[K]>) => Promise<unknown> };
type Storage = Pick<typeof redis, 'get' | 'zRange'> & { watch(...keys: string[]): Promise<Transaction> };
export const privacyQueue = 'ws:privacy:due';
export const dayMs = 86_400_000;
export const accountId = (value: unknown): value is `t2_${string}` =>
  typeof value === 'string' && /^t2_[a-z0-9]{1,24}$/.test(value);
export function stateKey(id: string) {
  if (!accountId(id)) throw new Error('Invalid account');
  return 'ws:privacy:state:' + id;
}
export const active = (state: string | undefined): state is `active:${string}` => !!state?.startsWith('active:');

export async function watchGrant<T extends { unwatch(): Promise<unknown> }>(
  db: { watch(...keys: string[]): Promise<T>; get(key: string): Promise<string | undefined> },
  grant: { id: string; token: string }, keys: readonly string[],
) {
  const fence = stateKey(grant.id);
  const tx = await db.watch(fence, ...keys);
  if (!active(grant.token) || await db.get(fence) !== grant.token) {
    await tx.unwatch();
    throw new Error('Player session ended');
  }
  return tx;
}

async function commit(db: Storage, id: string, expected: string | undefined, apply: (tx: Transaction) => Promise<void>) {
  const key = stateKey(id);
  const tx = await db.watch(key);
  if (await db.get(key) !== expected) {
    await tx.unwatch();
    return false;
  }
  await tx.multi();
  await apply(tx);
  return (await tx.exec()).length > 0;
}

function schedule(db: Storage, id: string, before: string | undefined, after: string, due: number) {
  return commit(db, id, before, async (tx) => {
    await tx.set(stateKey(id), after);
    if (after.startsWith('erase:')) await tx.hDel(keys.people(), [id]);
    await tx.zAdd(privacyQueue, { member: id, score: due });
  });
}

export async function openSession(db: Storage, id: string, exists: () => Promise<boolean>, now: number) {
  const old = await db.get(stateKey(id));
  if (active(old)) return old;
  if (old?.startsWith('erase:')) return null;
  // Watch across the identity lookup as well, including an absent -> erased -> absent race.
  const tx = await db.watch(stateKey(id));
  if (await db.get(stateKey(id)) !== old || !await exists()) {
    await tx.unwatch();
    return null;
  }
  const token = 'active:' + randomUUID();
  await tx.multi();
  await tx.set(stateKey(id), token);
  await tx.zAdd(privacyQueue, { member: id, score: now + dayMs });
  if ((await tx.exec()).length) return token;
  const current = await db.get(stateKey(id));
  return active(current) ? current : null;
}

export async function requestErasure(db: Storage, id: string, now: number) {
  const old = await db.get(stateKey(id));
  if (old?.startsWith('erase:')) return true;
  return schedule(db, id, old, 'erase:' + new Date(now).toISOString().slice(0, 10), now);
}

export async function checkAccount(db: Storage, id: string, old: string | undefined, exists: boolean, now: number) {
  if (old?.startsWith('erase:')) return;
  if (exists) {
    await schedule(db, id, old, active(old) ? old : 'active:' + randomUUID(), now + dayMs);
    return;
  }
  // Reddit also hides suspended users. Allow 30 days for a successful lookup to recover.
  const since = old?.startsWith('missing:') ? Number(old.slice(8)) : now;
  const expired = now - since >= 30 * dayMs;
  await schedule(db, id, old, expired ? 'erase:' + new Date(now).toISOString().slice(0, 10) : 'missing:' + since, expired ? now : now + dayMs);
}

export async function eraseBatch(db: Storage, id: string, cursor: string, firstDate: string, now: number) {
  if (!cursor.startsWith('erase:')) throw new Error('Invalid erasure state');
  const date = cursor.slice(6);
  if (date >= firstDate) {
    const week = isoWeekKey(date);
    const puzzle = 'daily-' + date;
    const markerKey = keys.communityMarker(id, date);
    const marker = readMarker((await db.get(markerKey)) ?? null);
    return commit(db, id, cursor, async (tx) => {
      await tx.del(markerKey, keys.competitive(id, date), keys.week(id, week),
        keys.progress(id, 'daily', puzzle), keys.result(id, 'daily', puzzle),
        keys.progress(id, 'archive', puzzle), keys.result(id, 'archive', puzzle));
      await tx.zRem(keys.dailyLeaderboard(date), [id]);
      await tx.zRem(keys.weeklyLeaderboard(week), [id]);
      await tx.hDel(keys.dailyMedals(date), [id]);
      if (marker.kind === 'ok') {
        await tx.hIncrBy(keys.community(date), 'participants', -1);
        if (marker.marker.medal) await tx.hIncrBy(keys.community(date), marker.marker.medal, -1);
      }
      const previous = new Date(Date.parse(date) - dayMs).toISOString().slice(0, 10);
      await tx.set(stateKey(id), 'erase:' + previous);
      await tx.zAdd(privacyQueue, { member: id, score: now });
    });
  }
  const index = keys.practiceIndex(id);
  const practice = await db.zRange(index, 0, 19, { by: 'rank' });
  return commit(db, id, cursor, async (tx) => {
    if (practice.length) {
      for (const { member } of practice) {
        if (/^[a-z0-9][a-z0-9-]{0,63}$/.test(member))
          await tx.del(keys.progress(id, 'practice', member), keys.result(id, 'practice', member));
      }
      await tx.zRem(index, practice.map(({ member }) => member));
      await tx.zAdd(privacyQueue, { member: id, score: now });
      return;
    }
    await tx.hDel(keys.people(), [id]);
    await tx.del(keys.profile(id), keys.onboarding(id), keys.settings(id), keys.session(id), keys.stats(id), `ws:v1:player:${id}:daily-lives`,
      keys.streak(id), keys.achievements(id), index, stateKey(id));
    await tx.zRem(privacyQueue, [id]);
  });
}
