import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { humanPose, type HumanPose } from './civil-pose.ts';
import { rosterFor } from './civil-roster.ts';

const spec = rosterFor('residential', 'p', 3).find((s) => s.kind === 'human');
if (!spec) throw new Error('roster has no human');
const blank = (): HumanPose => ({ legL: 0, legR: 0, armL: 0, armR: 0, lean: 0, drop: 0, bob: 0, look: 0 });
const base = { phase: Math.PI / 2, walk: 0, work: 0, sit: 0, workStyle: 'stand' as const, spec };

void describe('human pose', () => {
  void it('swings arms and legs in opposition while walking', () => {
    const p = humanPose({ ...base, walk: 1 }, blank());
    assert.ok(Math.abs(p.legL) > 0.5);
    assert.ok(Math.abs(p.legL + p.legR) < 1e-9);
    assert.ok(p.armL * p.legL < 0, 'arm swings against the same-side leg');
  });
  void it('does not swing legs when standing', () => {
    const p = humanPose(base, blank());
    assert.equal(Math.abs(p.legL), 0);
    assert.equal(Math.abs(p.legR), 0);
    assert.equal(Math.abs(p.bob), 0);
  });
  void it('sits by folding the legs and lowering the body', () => {
    const p = humanPose({ ...base, sit: 1 }, blank());
    assert.ok(p.drop > 0.2);
    assert.ok(p.legL < -1);
  });
  void it('working styles differ and stay finite', () => {
    const styles = ['swing', 'bend', 'inspect', 'chat'] as const;
    const arms = styles.map((workStyle) => humanPose({ ...base, work: 1, workStyle }, blank()).armR);
    for (const a of arms) assert.ok(Number.isFinite(a));
    assert.ok(new Set(arms.map((a) => a.toFixed(2))).size > 1);
  });
});
