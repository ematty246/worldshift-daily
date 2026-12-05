import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SeededRandom, hashString, mixSeed } from './seeded-random.ts';

void describe('SeededRandom', () => {
  void it('reproduces identical sequences for identical seeds', () => {
    const a = new SeededRandom('aquafall');
    const b = new SeededRandom('aquafall');
    for (let i = 0; i < 500; i += 1) assert.equal(a.next(), b.next());
  });

  void it('produces different sequences for different seeds', () => {
    const a = new SeededRandom(1);
    const b = new SeededRandom(2);
    const seqA = Array.from({ length: 8 }, () => a.next());
    const seqB = Array.from({ length: 8 }, () => b.next());
    assert.notDeepEqual(seqA, seqB);
  });

  void it('stays within [0, 1) and honours ranges', () => {
    const rng = new SeededRandom(42);
    for (let i = 0; i < 2000; i += 1) {
      const value = rng.next();
      assert.ok(value >= 0 && value < 1);
      const int = rng.int(3, 7);
      assert.ok(int >= 3 && int <= 7 && Number.isInteger(int));
    }
  });

  void it('forks independent but deterministic streams', () => {
    const forkA = new SeededRandom(7).fork('trees');
    const forkB = new SeededRandom(7).fork('trees');
    const forkC = new SeededRandom(7).fork('rocks');
    const a = forkA.next();
    assert.equal(a, forkB.next());
    assert.notEqual(a, forkC.next());
  });

  void it('hashes strings stably', () => {
    assert.equal(hashString('worldshift'), hashString('worldshift'));
    assert.notEqual(hashString('worldshift'), hashString('worldshifT'));
    assert.equal(mixSeed(1, 2), mixSeed(1, 2));
  });
});
