import { context, reddit, redis } from '@devvit/web/server';
import type { UiResponse } from '@devvit/web/shared';
import { Hono, type MiddlewareHandler } from 'hono';
import { accountId, active, checkAccount, dayMs, eraseBatch, openSession, privacyQueue, requestErasure, stateKey } from '../core/privacy';
import { requestGrant } from '../core/privacy-write';
import { playerKeys, isoWeekKey } from '../../shared/player/player-keys';
import { DEFAULT_LAUNCH_DATE } from '../../shared/daily/daily-challenge';
import { modeService } from './modes';

export const privacy = new Hono();
export const privacyTasks = new Hono();
const today = Date.now;
const live = async (id: `t2_${string}`) => (await reddit.getUserById(id))?.id === id;

privacy.post('/session', async (c) => {
  c.header('Cache-Control', 'private, no-store');
  const id = context.userId;
  if (!id) return c.json({ token: null });
  if (!accountId(id)) return c.json({ error: 'Invalid identity' }, 403);
  const token = await openSession(redis, id, () => live(id), today());
  return token ? c.json({ token }) : c.json({ error: 'Account unavailable' }, 403);
});

export const protectPlayer: MiddlewareHandler = async (c, next) => {
  const id = context.userId;
  if (!id) return next();
  const token = c.req.header('X-WorldShift-Session');
  if (!accountId(id) || !active(token) || await redis.get(stateKey(id)) !== token)
    return c.json({ error: 'Session ended. Reopen the game.' }, 403);
  return requestGrant.run({ id, token }, next);
};

privacyTasks.post('/request', (c) => c.json<UiResponse>({ showForm: {
  name: 'erasePlayer', form: { title: 'Erase my WorldShift data in this subreddit',
    fields: [{ type: 'string', name: 'confirmation', label: 'Type ERASE to permanently remove your progress, rankings and settings.' }] },
} }));

privacyTasks.post('/confirm', async (c) => {
  const input: unknown = await c.req.json();
  const id = context.userId;
  if (!accountId(id) || !input || typeof input !== 'object' || !('confirmation' in input) || input.confirmation !== 'ERASE')
    return c.json<UiResponse>({ showToast: 'No data was changed.' });
  const accepted = await requestErasure(redis, id, today());
  return c.json<UiResponse>({ showToast: accepted ? 'Erasure queued. Existing game sessions have ended.' : 'Please retry the request.' });
});

privacyTasks.post('/mod-request', (c) => c.json<UiResponse>({ showForm: {
  name: 'eraseConfirmedAccount', form: { title: 'Process a verified account-deletion request',
    fields: [
      { type: 'string', name: 'account', label: 'Deleted Reddit account ID (t2_...)' },
      { type: 'string', name: 'confirmation', label: 'Type CONFIRMED only after independently verifying the account deletion.' },
    ] },
} }));

privacyTasks.post('/mod-confirm', async (c) => {
  const input: unknown = await c.req.json();
  const actor = context.userId;
  const username = context.username;
  if (!actor || !username || !input || typeof input !== 'object' || !('account' in input) || !accountId(input.account)
    || !('confirmation' in input) || input.confirmation !== 'CONFIRMED') return c.json<UiResponse>({ showToast: 'No data was changed.' });
  const moderators = await reddit.getModerators({ subredditName: context.subredditName, username }).all();
  if (!moderators.some((user) => user.id === actor) || await live(input.account))
    return c.json<UiResponse>({ showToast: 'Unable to process this request.' });
  const accepted = await requestErasure(redis, input.account, today());
  return c.json<UiResponse>({ showToast: accepted ? 'Confirmed erasure queued in this installation.' : 'Please retry the request.' });
});

// Walk the legacy display index a page at a time. Recheck the source under WATCH
// so a scan that overlapped erasure cannot reinsert the erased account in the queue.
async function discoverMembers(ids: string[], stillPresent: (id: string) => Promise<boolean>) {
  for (const id of ids) {
    if (!accountId(id) || await redis.get(stateKey(id))) continue;
    const tx = await redis.watch(stateKey(id));
    if (await redis.get(stateKey(id)) || !await stillPresent(id)) {
      await tx.unwatch();
      continue;
    }
    await tx.multi();
    await tx.set(stateKey(id), 'review');
    await tx.zAdd(privacyQueue, { member: id, score: today() });
    await tx.exec();
  }
}

async function discoverLegacy(first: string) {
  const cursorKey = 'ws:privacy:people-cursor';
  const cursor = Number(await redis.get(cursorKey) ?? 0);
  const people = playerKeys.people();
  const page = await redis.hScan(people, cursor, undefined, 12);
  await discoverMembers(page.fieldValues.map(({ field }) => field), async (id) => await redis.hGet(people, id) !== undefined);
  await redis.set(cursorKey, String(page.cursor));

  // Historical ranks/medals can exist even when Reddit supplied no display name.
  const historyKey = 'ws:privacy:legacy-cursor';
  const currentDate = new Date(today()).toISOString().slice(0, 10);
  const [date = first, kind = 'daily', offset = '0'] = (await redis.get(historyKey) ?? first).split('|');
  if (date > currentDate) return;
  const board = kind === 'daily' ? playerKeys.dailyLeaderboard(date) : kind === 'weekly'
    ? playerKeys.weeklyLeaderboard(isoWeekKey(date)) : playerKeys.dailyMedals(date);
  let next: number;
  if (kind === 'medals') {
    const page = await redis.hScan(board, Number(offset), undefined, 12);
    await discoverMembers(page.fieldValues.map(({ field }) => field), async (id) => await redis.hGet(board, id) !== undefined);
    next = page.cursor;
  } else {
    const page = await redis.zScan(board, Number(offset), undefined, 12);
    await discoverMembers(page.members.map(({ member }) => member), async (id) => await redis.zScore(board, id) !== undefined);
    next = page.cursor;
  }
  const nextDate = new Date(Date.parse(date) + dayMs).toISOString().slice(0, 10);
  const advance = kind === 'daily' ? date + '|medals' : kind === 'medals' ? date + '|weekly' : nextDate;
  await redis.set(historyKey, next ? [date, kind, next].join('|') : advance);
}

privacyTasks.post('/sweep', async (c) => {
  const end = today() + 16_000;
  const first = modeService.launchDate.key < DEFAULT_LAUNCH_DATE ? modeService.launchDate.key : DEFAULT_LAUNCH_DATE;
  const due = await redis.zRange(privacyQueue, 0, today(), { by: 'score', limit: { offset: 0, count: 24 } });
  for (const { member: id } of due) {
    if (today() >= end) break;
    if (!accountId(id)) continue;
    let state = await redis.get(stateKey(id));
    try {
      if (state?.startsWith('erase:')) {
        for (let batch = 0; batch < 12 && state?.startsWith('erase:') && today() < end; batch++) {
          if (!await eraseBatch(redis, id, state, first, today())) break;
          state = await redis.get(stateKey(id));
        }
      } else if (state) {
        await checkAccount(redis, id, state, await live(id), today());
      }
    } catch {
      // Retry transient platform failures without interpreting them as deletions.
      const tx = await redis.watch(stateKey(id));
      if (state && await redis.get(stateKey(id)) === state) {
        await tx.multi();
        await tx.zAdd(privacyQueue, { member: id, score: today() + dayMs / 24 });
        await tx.exec();
      } else await tx.unwatch();
      console.warn('WorldShift privacy sweep will retry an account.');
    }
  }
  if (today() < end) await discoverLegacy(first);
  return c.json({});
});
