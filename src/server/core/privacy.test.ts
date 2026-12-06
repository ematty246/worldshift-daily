import assert from 'node:assert/strict';
import { it } from 'node:test';
import { accountId, checkAccount, dayMs, eraseBatch, openSession, privacyQueue, requestErasure, stateKey, watchGrant } from './privacy.ts';
import { playerKeys as keys, isoWeekKey } from '../../shared/player/player-keys.ts';
import { serializeMarker } from '../../shared/community/community-records.ts';

class Database {
  strings = new Map<string, string>();
  fields = new Map<string, Map<string, string>>();
  versions = new Map<string, number>();
  table(key: string) {
    const table = this.fields.get(key) ?? new Map<string, string>();
    this.fields.set(key, table);
    return table;
  }
  async get(key: string) { return this.strings.get(key); }
  async zRange(key: string, start: number, stop: number) {
    return [...(this.fields.get(key)?.keys() ?? [])].slice(start, stop + 1).map((member) => ({ member, score: 0 }));
  }
  async watch(...keys: string[]) {
    const versions = keys.map((key) => this.versions.get(key));
    const ops: (() => void)[] = [];
    const queue = (key: string, f: () => void) => ops.push(() => {
      f();
      this.versions.set(key, 1 + (this.versions.get(key) ?? 0));
    });
    return {
      async multi() {}, async unwatch() {},
      set: async (key: string, value: string) => queue(key, () => this.strings.set(key, value)),
      del: async (...keys: string[]) => keys.forEach((key) => queue(key, () => { this.strings.delete(key); this.fields.delete(key); })),
      zAdd: async (key: string, ...rows: { member: string; score: number }[]) => queue(key, () => rows.forEach((r) => this.table(key).set(r.member, String(r.score)))),
      zRem: async (key: string, members: string[]) => queue(key, () => members.forEach((m) => this.fields.get(key)?.delete(m))),
      hDel: async (key: string, fields: string[]) => queue(key, () => fields.forEach((f) => this.fields.get(key)?.delete(f))),
      hIncrBy: async (key: string, field: string, by: number) => queue(key, () => this.table(key).set(field, String(Number(this.table(key).get(field) ?? 0) + by))),
      exec: async () => {
        if (keys.some((key, i) => this.versions.get(key) !== versions[i])) return [];
        return ops.map((op) => { op(); return 1; });
      },
    };
  }
}

const id = 't2_alice';
const other = 't2_bob';
const date = '2026-12-06';
const now = Date.parse(date);
const week = isoWeekKey(date);

void it('removes only the requested account across private records, shared ranks, medals and totals', async () => {
  const db = new Database();
  for (const user of [id, other]) {
    for (const key of [keys.profile(user), keys.stats(user), keys.onboarding(user), keys.settings(user), keys.session(user),
      keys.streak(user), keys.achievements(user), keys.competitive(user, date), keys.week(user, week)]) db.strings.set(key, 'value');
    for (const mode of ['daily', 'archive', 'practice'] as const) {
      const puzzle = mode === 'practice' ? 'practice-easy-abcdef' : 'daily-' + date;
      db.strings.set(keys.progress(user, mode, puzzle), 'attempt');
      db.strings.set(keys.result(user, mode, puzzle), 'result');
      if (mode === 'practice') db.table(keys.practiceIndex(user)).set(puzzle, '0');
    }
    db.strings.set(keys.communityMarker(user, date), serializeMarker({ participated: true, medal: 'gold' }));
    for (const key of [keys.people(), keys.dailyLeaderboard(date), keys.weeklyLeaderboard(week), keys.dailyMedals(date)]) db.table(key).set(user, 'display');
  }
  db.table(keys.community(date)).set('participants', '2').set('gold', '2');
  await requestErasure(db, id, now);
  await requestErasure(db, id, now);
  const firstCursor = 'erase:' + date;
  assert.ok(await eraseBatch(db, id, firstCursor, date, now));
  assert.equal(await eraseBatch(db, id, firstCursor, date, now), false);
  for (let i = 0; i < 2; i++) await eraseBatch(db, id, 'erase:2026-12-05', date, now);
  assert.equal(db.table(privacyQueue).has(id), false);
  assert.ok([...db.strings.keys(), ...db.fields.keys()].every((k) => !k.includes(id)));
  for (const key of [keys.people(), keys.dailyLeaderboard(date), keys.weeklyLeaderboard(week), keys.dailyMedals(date)]) {
    assert.deepEqual([...db.table(key)], [[other, 'display']]);
  }
  assert.equal(db.table(keys.community(date)).get('gold'), '1');
  assert.equal(db.table(keys.community(date)).get('participants'), '1');
  assert.ok(db.strings.has(keys.stats(other)));
});

void it('rejects queued saves and stale reconciliation across erasure and re-enrolment', async () => {
  const db = new Database();
  const token = await openSession(db, id, async () => true, now);
  assert.ok(token);
  const stale = await watchGrant(db, { id, token }, [keys.stats(id)]);
  await stale.multi();
  await stale.set(keys.stats(id), 'stale');
  await requestErasure(db, id, now);
  assert.deepEqual(await stale.exec(), []);
  assert.equal(await openSession(db, id, async () => true, now), null);
  await eraseBatch(db, id, 'erase:' + date, '2026-12-07', now);
  assert.equal(await openSession(db, id, async () => false, now), null);
  assert.equal(await db.get(stateKey(id)), undefined);
  assert.notEqual(await openSession(db, id, async () => true, now), token);
  await assert.rejects(watchGrant(db, { id, token }, []), /session ended/);
  assert.equal(await db.get(keys.stats(id)), undefined);
});

void it('allows unavailable accounts to recover and requires a repeated missing lookup before automatic erasure', async () => {
  const db = new Database();
  assert.equal(accountId('t2_a:profile'), false);
  await checkAccount(db, id, undefined, false, now);
  const missing = await db.get(stateKey(id));
  await checkAccount(db, id, missing, false, now + dayMs);
  assert.equal(await db.get(stateKey(id)), missing);
  await checkAccount(db, id, missing, true, now + 2 * dayMs);
  const restored = await db.get(stateKey(id));
  assert.match(restored ?? '', /^active:/);
  await checkAccount(db, id, missing, false, now + 31 * dayMs);
  assert.equal(await db.get(stateKey(id)), restored);
  await checkAccount(db, id, restored, false, now + 32 * dayMs);
  await checkAccount(db, id, await db.get(stateKey(id)), false, now + 62 * dayMs);
  assert.match(await db.get(stateKey(id)) ?? '', /^erase:/);
});
