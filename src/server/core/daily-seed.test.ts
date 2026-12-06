import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { it } from 'node:test';
import { generateVersionedDaily, FIRST_SECURE_DAY } from './daily-seed.ts';
import { createDailyPuzzleState, dailySeed, toDailyDate } from '../../shared/daily/daily-format.ts';
import { DIFFICULTY_RULES, verifySolution } from '../../shared/daily/daily-generator.ts';
import { DailyService } from '../../shared/daily/daily-service.ts';
import { ModeService } from '../../shared/modes/mode-service.ts';
import { DEFAULT_RESOURCE_CONFIGURATION } from '../../shared/resource-model.ts';
import { MOVE_BUDGET } from '../../shared/world-layout.ts';

const fixtureKey = (label: string) => createHash('sha256').update('test fixture ' + label).digest('hex');
const generate = (date: string) => generateVersionedDaily(date, async () => fixtureKey('A'));

void it('reproduces every launch-week release and private replay from the pre-migration revision', async () => {
  const generations = [];
  for (const day of [2, 3, 4, 5, 6]) {
    generations.push(await generateVersionedDaily(`2026-12-0${day}`, () => assert.fail('legacy requested a key')));
  }
  const digest = createHash('sha256').update(JSON.stringify(generations)).digest('hex');
  assert.equal(digest, 'ae7d9655f3abdb242085eb450e342a47b9f345ecc472d1664197dec97a8929dd');
});

void it('fails closed with a fixed error and recovers on the next request', async () => {
  for (const value of [undefined, '', 'bad', 'x'.repeat(64)]) {
    await assert.rejects(generateVersionedDaily(FIRST_SECURE_DAY, async () => value), { message: 'Daily puzzle key unavailable' });
  }
  let available = false;
  const service = new DailyService({ generate: (day) => generateVersionedDaily(day, async () => {
    if (!available) throw new Error('sensitive upstream details');
    return fixtureKey('A');
  }) });
  await assert.rejects(service.getGeneration(FIRST_SECURE_DAY), { message: 'Daily puzzle key unavailable' });
  available = true;
  assert.equal((await service.getGeneration(FIRST_SECURE_DAY)).puzzle.date, FIRST_SECURE_DAY);
});

void it('keys the weekly boards while preserving tiers, move limits and verified replays', async () => {
  const tiers = [];
  const startsA = [];
  const startsB = [];
  for (let offset = 0; offset < 7; offset++) {
    const day = toDailyDate(new Date(Date.parse(FIRST_SECURE_DAY) + offset * 86_400_000));
    const { puzzle, secret } = await generate(day.key);
    tiers.push(puzzle.difficulty);
    startsA.push(secret.startBoard);
    startsB.push((await generateVersionedDaily(day.key, async () => fixtureKey('B'))).secret.startBoard);
    assert.equal(puzzle.seed, dailySeed(day));
    assert.equal(puzzle.moveBudget, MOVE_BUDGET);
    const [min, max] = DIFFICULTY_RULES[puzzle.difficulty].minimum;
    assert.ok(secret.minimumSolution.value >= min && secret.minimumSolution.value <= max);
    assert.ok(verifySolution(createDailyPuzzleState(puzzle), secret.solution, DEFAULT_RESOURCE_CONFIGURATION).ok);
  }
  assert.notDeepEqual(startsA, startsB);
  assert.deepEqual(tiers, ['easy', 'easy', 'medium', 'medium', 'medium', 'hard', 'hard']);
});

void it('replays the public daily from a fresh archive instance without exposing key material or solver data', async () => {
  const now = Date.parse(FIRST_SECURE_DAY);
  const daily = new DailyService({ now: () => now, generate });
  const live = await daily.getRatedChallenge();
  const archive = new ModeService({ now: () => now + 86_400_000, generateDaily: generate });
  const result = await archive.archiveChallenge(FIRST_SECURE_DAY);
  assert.ok(result.ok);
  assert.deepEqual(result.challenge.puzzle, live.puzzle);
  assert.deepEqual(result.challenge.rating, live.rating);
  for (const response of [live, result.challenge]) {
    assert.doesNotMatch(JSON.stringify(response), /[0-9a-f]{64}|solution|targetBoard|startBoard|attempts|worldshift-daily-private/i);
  }
});
