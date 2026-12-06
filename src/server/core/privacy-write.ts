import { AsyncLocalStorage } from 'node:async_hooks';
import { redis } from '@devvit/web/server';
import { watchGrant } from './privacy';

export const requestGrant = new AsyncLocalStorage<{ id: string; token: string }>();

export async function watchPlayerWrites(keys: readonly string[]) {
  const grant = requestGrant.getStore();
  if (!grant) throw new Error('Missing player session');
  return watchGrant(redis, grant, keys);
}

export async function playerWrite(apply: (tx: Awaited<ReturnType<typeof redis.watch>>) => Promise<unknown>) {
  const tx = await watchPlayerWrites([]);
  await tx.multi();
  await apply(tx);
  if (!(await tx.exec()).length) throw new Error('Player session changed');
}
