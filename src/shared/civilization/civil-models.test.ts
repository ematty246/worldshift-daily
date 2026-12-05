import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { ARCHETYPES_FOR_TESTS } from './civil-models.test-support.ts';
import {
  LOD_THRESHOLDS, MODELS, MODEL_IDS, SKINNED_BUDGET, VEHICLE_BUDGET,
  blendWeights, chooseLod, clipTargets, modelFor, walkTimeScale,
} from './civil-models.ts';
import { rosterFor } from './civil-roster.ts';

const specs = ARCHETYPES_FOR_TESTS.flatMap((a) => rosterFor(a, 'models', 7));
const humanSpec = specs.find((s) => s.kind === 'human');
const deerSpec = specs.find((s) => s.kind === 'deer');
const birdSpec = specs.find((s) => s.kind === 'bird');
if (!humanSpec || !deerSpec || !birdSpec) throw new Error('roster incomplete');

const entity = (spec: typeof humanSpec, over: Record<string, unknown> = {}) => ({ spec, state: 'walk', walk: 1, work: 0, sit: 0, workStyle: 'stand' as const, ...over });

void describe('model assignment', () => {
  void it('every bundled model file exists, is small and is a valid GLB', () => {
    let total = 0;
    for (const id of MODEL_IDS) {
      const path = `src/client/public/models/${MODELS[id].file}`;
      assert.ok(existsSync(path), `${path} missing`);
      const bytes = readFileSync(path);
      assert.equal(bytes.readUInt32LE(0), 0x46546c67, `${id} is not a GLB`);
      assert.ok(statSync(path).size < 700 * 1024, `${id} is larger than 700 KB`);
      total += statSync(path).size;
    }
    assert.ok(total < 6 * 1024 * 1024, 'bundled models exceed 6 MB');
  });

  void it('maps every roster entity except butterflies to a real model of the right kind', () => {
    for (const s of specs) {
      if (s.kind === 'butterfly') continue;
      const c = modelFor(s);
      const kind = MODELS[c.model].kind;
      if (s.kind === 'human') assert.equal(kind, 'human', s.id);
      if (s.kind === 'vehicle') assert.equal(kind, 'vehicle', s.id);
      if (s.kind === 'deer') assert.equal(kind, 'animal', s.id);
    }
  });

  void it('is deterministic and varies models within a role', () => {
    assert.deepEqual(modelFor(humanSpec), modelFor(humanSpec));
    const used = new Set(specs.filter((s) => s.kind === 'human').map((s) => modelFor(s).model));
    assert.ok(used.size >= 5, `only ${used.size} human models in use`);
  });

  void it('gives industrial and technical roles the hard-hat worker', () => {
    const workers = specs.filter((s) => s.kind === 'human' && (s.role === 'worker' || s.role === 'engineer'));
    assert.ok(workers.some((s) => modelFor(s).model === 'worker'));
  });
});

void describe('level of detail', () => {
  const t = LOD_THRESHOLDS;
  void it('selects the nearest level by distance', () => {
    assert.equal(chooseLod(2, t.lod0 * 0.5), 0);
    assert.equal(chooseLod(2, (t.lod0 + t.lod1) / 2), 1);
    assert.equal(chooseLod(0, t.lod1 * 2), 2);
  });
  void it('has hysteresis so entities on a boundary do not flicker', () => {
    const edge = t.lod0;
    assert.equal(chooseLod(0, edge * 1.05), 0);
    assert.equal(chooseLod(1, edge * 0.95), 1);
    assert.equal(chooseLod(1, edge * 1.05), 1);
  });
  void it('budgets grow with graphics quality', () => {
    assert.ok(SKINNED_BUDGET.low < SKINNED_BUDGET.medium && SKINNED_BUDGET.medium < SKINNED_BUDGET.high);
    assert.ok(VEHICLE_BUDGET.low < VEHICLE_BUDGET.high);
  });
});

void describe('animation selection', () => {
  const all = MODELS.worker.clips;
  void it('walks while moving and idles while stopped', () => {
    assert.deepEqual(clipTargets(entity(humanSpec), all), { Walk: 1 });
    assert.deepEqual(clipTargets(entity(humanSpec, { state: 'pause', walk: 0 }), all), { Idle: 1 });
  });
  void it('plays Interact for working and never a clip the model lacks', () => {
    assert.deepEqual(clipTargets(entity(humanSpec, { state: 'work', walk: 0, work: 1, workStyle: 'swing' }), all), { Interact: 1 });
    assert.deepEqual(clipTargets(entity(humanSpec, { state: 'work', walk: 0, work: 1, workStyle: 'swing' }), MODELS.man1.clips), { Idle: 1 });
  });
  void it('uses SitIdle only when the model has it', () => {
    assert.deepEqual(clipTargets(entity(humanSpec, { state: 'sit', walk: 0, sit: 1 }), ['Idle', 'Walk', 'SitIdle']), { SitIdle: 1 });
    assert.deepEqual(clipTargets(entity(humanSpec, { state: 'sit', walk: 0, sit: 1 }), ['Idle', 'Walk']), { Idle: 1 });
  });
  void it('animals graze, walk and fly with the matching clips', () => {
    assert.deepEqual(clipTargets(entity(deerSpec, { state: 'graze', walk: 0 }), MODELS.deer.clips), { Eating: 1 });
    assert.deepEqual(clipTargets(entity(deerSpec), MODELS.deer.clips), { Walk: 1 });
    assert.deepEqual(clipTargets(entity(birdSpec, { state: 'fly' }), MODELS.eagle.clips), { Flying: 1 });
    assert.deepEqual(clipTargets(entity(birdSpec, { state: 'perch' }), MODELS.eagle.clips), { Idle: 1 });
  });
  void it('walk playback speed follows ground speed and stays bounded', () => {
    assert.ok(walkTimeScale(0.2, 0.1) > walkTimeScale(0.1, 0.1));
    assert.equal(walkTimeScale(100, 0.1), 2.5);
    assert.equal(walkTimeScale(0, 0.1), 0.2);
    assert.equal(walkTimeScale(1, 0), 1);
  });
  void it('cross-fades weights toward the target and settles exactly', () => {
    const w: Record<string, number> = { Idle: 1 };
    for (let i = 0; i < 120; i += 1) blendWeights(w, { Walk: 1 }, 1 / 60);
    assert.equal(w.Walk, 1);
    assert.equal(w.Idle, 0);
    const mid: Record<string, number> = { Idle: 1 };
    blendWeights(mid, { Walk: 1 }, 1 / 60);
    assert.ok((mid.Walk ?? 0) > 0 && (mid.Walk ?? 0) < 1);
  });
});
