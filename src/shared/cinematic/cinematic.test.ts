import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createDailyPuzzleState } from '../daily/daily-format.ts';
import { generateDailyPuzzle } from '../daily/daily-generator.ts';
import { applyAction, detectGeometricConnections, type PuzzleAction, type PuzzleState } from '../puzzle-engine.ts';
import { diffSimulations, evaluateBoard } from '../resource-engine.ts';
import { DEFAULT_RESOURCE_CONFIGURATION as CFG } from '../resource-model.ts';
import { type CelebrationSubject, celebrationClipTargets, celebrationHeading, celebrationJitter, celebrationParticipation } from '../civilization/civil-celebration.ts';
import { CAMERA_MODES, CameraModeMachine, canTransition, ownerOf, puzzleInputAllowed } from './camera-modes.ts';
import { CameraSpline, MAX_FRAME_DT, blendShots, boundedDt, createShot, dampFactor, shotPitch, vec } from './camera-path.ts';
import { VICTORY_TIMELINE, VictoryGate, isVictoryTrigger, planVictory, victoryBeatAt, type VictoryPlanInput } from './victory.ts';
import { CELEBRATION_BUDGETS } from './cinematic-hooks.ts';

function accept(state: PuzzleState, action: PuzzleAction): PuzzleState {
  const result = applyAction(state, action);
  assert.ok(result.ok, `action rejected: ${JSON.stringify(action)}`);
  return result.state;
}

/** A real daily puzzle played to its verified solution: the last action completes the restoration. */
function solvedLine(date = '2027-03-14'): { before: PuzzleState; after: PuzzleState; last: PuzzleAction } {
  const { puzzle, secret } = generateDailyPuzzle(date);
  let state = createDailyPuzzleState(puzzle);
  const actions = secret.solution;
  for (let i = 0; i < actions.length - 1; i += 1) state = accept(state, actions[i] as PuzzleAction);
  const last = actions[actions.length - 1] as PuzzleAction;
  return { before: state, after: accept(state, last), last };
}

function planInputFor(before: PuzzleState, after: PuzzleState, replay = false): VictoryPlanInput {
  const a = evaluateBoard(before, CFG);
  const b = evaluateBoard(after, CFG);
  const transition = diffSimulations(a.simulation, b.simulation);
  const previous = new Set(detectGeometricConnections(before).filter((c) => c.kind === 'matched').map((c) => c.id));
  const newlyMatched = detectGeometricConnections(after)
    .filter((c) => c.kind === 'matched' && !previous.has(c.id))
    .map((c) => c.id);
  return {
    connections: b.simulation.connections,
    flowsStarted: transition.flowsStarted,
    stateChanges: transition.stateChanges,
    islands: b.simulation.islands.map((r) => ({ id: r.islandId, archetype: r.archetype, state: r.state, stage: r.stage })),
    newlyMatched,
    replay,
  };
}

void describe('camera mode machine', () => {
  void it('gives each mode exactly one owner and blocks puzzle input outside the orbit view', () => {
    for (const mode of CAMERA_MODES) {
      assert.equal(ownerOf(mode), mode === 'overview' || mode === 'inspect' ? 'orbit' : 'director');
      assert.equal(puzzleInputAllowed(mode), ownerOf(mode) === 'orbit');
    }
  });

  void it('only allows the cinematic to return to the overview', () => {
    for (const to of CAMERA_MODES) assert.equal(canTransition('cinematic', to), to === 'overview', to);
    assert.ok(canTransition('overview', 'cinematic'));
    assert.ok(canTransition('tour', 'explore') && canTransition('explore', 'tour'));
  });

  void it('rejects invalid transitions without changing state, and forced returns always land on the overview', () => {
    const machine = new CameraModeMachine();
    const seen: string[] = [];
    machine.subscribe((c) => seen.push(`${c.from}>${c.to}`));
    assert.ok(machine.request('cinematic', null, 'victory'));
    assert.equal(machine.request('tour', 'island-farm'), false);
    assert.equal(machine.mode, 'cinematic');
    assert.equal(machine.puzzleInputAllowed, false);
    machine.forceOverview('reset');
    assert.equal(machine.mode, 'overview');
    assert.equal(machine.islandId, null);
    assert.ok(machine.request('explore', 'island-farm'));
    assert.equal(machine.owner, 'director');
    assert.deepEqual(seen, ['overview>cinematic', 'cinematic>overview', 'overview>explore']);
  });
});

void describe('camera paths', () => {
  void it('bounds frame time so a stall never jumps the camera', () => {
    assert.equal(boundedDt(5), MAX_FRAME_DT);
    assert.equal(boundedDt(-1), 0);
    assert.equal(boundedDt(Number.NaN), 0);
    assert.equal(boundedDt(0.016), 0.016);
  });

  void it('damps independently of frame rate', () => {
    let a = 0;
    let b = 0;
    for (let i = 0; i < 60; i += 1) a += (1 - a) * dampFactor(6, 1 / 60);
    for (let i = 0; i < 30; i += 1) b += (1 - b) * dampFactor(6, 1 / 30);
    assert.ok(Math.abs(a - b) < 1e-9);
  });

  void it('passes through every control point and blends shots smoothly without overshoot', () => {
    const spline = new CameraSpline([vec(0, 1, 0), vec(2, 1.5, 1), vec(4, 1, 0)]);
    const out = vec(0, 0, 0);
    spline.sample(0, 0, out);
    assert.deepEqual(out, { x: 0, y: 1, z: 0 });
    spline.sample(1, 1, out);
    assert.ok(Math.abs(out.x - 4) < 1e-9 && Math.abs(out.y - 1) < 1e-9);
    const a = createShot();
    const b = { eye: vec(10, 5, 0), look: vec(0, 0, 0), fov: 60 };
    let previous = -1;
    for (let t = 0; t <= 1.0001; t += 0.05) {
      const s = blendShots(a, b, t);
      assert.ok(s.eye.x >= previous - 1e-9 && s.eye.x <= 10 + 1e-9);
      previous = s.eye.x;
    }
    assert.ok(shotPitch(b) < 0, 'looking down');
  });
});

void describe('victory trigger', () => {
  const base = { source: 'action' as const, action: 'MOVE_ISLAND' as const, victoryAchieved: true, tutorialActive: false, cameraMode: 'overview' as const };

  void it('fires only for a player move or turn that completes the restoration in the orbit view', () => {
    assert.ok(isVictoryTrigger(base));
    assert.ok(isVictoryTrigger({ ...base, action: 'ROTATE_ISLAND', cameraMode: 'inspect' }));
    assert.equal(isVictoryTrigger({ ...base, source: 'replace', action: null }), false, 'loading or resuming');
    assert.equal(isVictoryTrigger({ ...base, action: 'UNDO' }), false);
    assert.equal(isVictoryTrigger({ ...base, victoryAchieved: false }), false);
    assert.equal(isVictoryTrigger({ ...base, tutorialActive: true }), false);
    for (const mode of ['cinematic', 'tour', 'explore'] as const) assert.equal(isVictoryTrigger({ ...base, cameraMode: mode }), false, mode);
  });

  void it('plays at most once per completion and re-arms after undo, reset or Play Again', () => {
    const gate = new VictoryGate(false);
    assert.ok(gate.observe({ ...base, restored: true }));
    assert.equal(gate.observe({ ...base, restored: true }), false, 'no duplicate');
    assert.equal(gate.observe({ ...base, action: 'UNDO', victoryAchieved: false, restored: false }), false);
    assert.ok(gate.isArmed, 'undo re-arms');
    assert.ok(gate.observe({ ...base, restored: true }));
  });

  void it('never fires for a board that arrives already restored (saved progress)', () => {
    const loaded = new VictoryGate(true);
    assert.equal(loaded.observe({ ...base, source: 'replace', action: null, restored: true }), false);
    const resumed = new VictoryGate(false);
    assert.equal(resumed.observe({ ...base, source: 'replace', action: null, victoryAchieved: true, restored: true }), false);
    assert.equal(resumed.isArmed, false, 'disarmed silently');
  });

  void it('fires for the real last move of a generated daily puzzle', () => {
    const { before, after, last } = solvedLine();
    const transition = diffSimulations(evaluateBoard(before, CFG).simulation, evaluateBoard(after, CFG).simulation);
    assert.ok(transition.victoryAchieved);
    const gate = new VictoryGate(evaluateBoard(before, CFG).outcome === 'restored');
    assert.ok(gate.observe({ source: 'action', action: last.type, victoryAchieved: true, tutorialActive: false, cameraMode: 'overview', restored: true }));
  });
});

void describe('victory choreography', () => {
  const { before, after } = solvedLine();
  const input = planInputFor(before, after);

  void it('animates only delivering bridges from the simulation, in dependency order', () => {
    const plan = planVictory(input);
    const delivering = new Map(input.connections.filter((c) => c.state === 'delivering').map((c) => [c.connectionId, c]));
    assert.ok(plan.pulses.length > 0);
    for (const pulse of plan.pulses) {
      const report = delivering.get(pulse.connectionId);
      assert.ok(report, `${pulse.connectionId} is a real delivering bridge`);
      assert.equal(pulse.from, report.from);
      assert.equal(pulse.to, report.to);
      assert.equal(pulse.resource, report.resource);
    }
    const stage = new Map(input.islands.map((i) => [i.id, i.stage ?? 99]));
    const ordered = plan.pulses.filter((p) => !p.final);
    for (let i = 1; i < ordered.length; i += 1) {
      const a = ordered[i - 1];
      const b = ordered[i];
      if (!a || !b) continue;
      if ((stage.get(a.from) ?? 99) < (stage.get(b.from) ?? 99)) assert.ok(a.delay < b.delay, 'earlier producers pulse first');
    }
  });

  void it('highlights the final connection first and never invents one', () => {
    const plan = planVictory(input);
    for (const id of plan.finalConnections) assert.ok(input.newlyMatched.includes(id));
    for (const pulse of plan.pulses) {
      if (pulse.final) assert.equal(pulse.delay, 0.15);
      else assert.ok(pulse.delay >= VICTORY_TIMELINE.highlightEnd && pulse.delay < VICTORY_TIMELINE.cascadeEnd);
    }
    const none = planVictory({ ...input, newlyMatched: ['not-a-connection'] });
    assert.deepEqual(none.finalConnections, []);
  });

  void it('wakes islands from real state changes and never shuts down working islands', () => {
    const plan = planVictory(input);
    const changes = new Map(input.stateChanges.map((c) => [c.islandId, c]));
    for (const beat of plan.islands) {
      const change = changes.get(beat.islandId);
      assert.ok(change);
      assert.equal(beat.to, change.to);
    }
    for (const id of plan.celebrate) {
      const state = input.islands.find((i) => i.id === id)?.state;
      assert.ok(state === 'operational' || state === 'flourishing');
    }
  });

  void it('replays from the current state without claiming anything changed, and changes no input', () => {
    const frozen = JSON.stringify(input);
    const replay = planVictory({ ...input, replay: true });
    assert.ok(replay.replay);
    assert.deepEqual(replay.finalConnections, []);
    assert.ok(replay.islands.every((beat) => beat.from === null));
    assert.ok(replay.pulses.length >= planVictory(input).pulses.length);
    assert.equal(JSON.stringify(input), frozen);
  });

  void it('keeps the documented 8-second beat structure', () => {
    assert.equal(planVictory(input).duration, VICTORY_TIMELINE.total);
    assert.deepEqual(
      [0.5, 2, 4, 6, 7.5, 9].map(victoryBeatAt),
      ['highlight', 'cascade', 'celebrate', 'reveal', 'settle', 'done'],
    );
    assert.ok(CELEBRATION_BUDGETS.low < CELEBRATION_BUDGETS.medium && CELEBRATION_BUDGETS.medium < CELEBRATION_BUDGETS.high);
  });
});

void describe('character celebration', () => {
  const human = (id: string, extra: Partial<{ walk: number; state: string; presence: number }> = {}): CelebrationSubject => ({
    spec: { id, kind: 'human' as const },
    walk: extra.walk ?? 0,
    state: extra.state ?? 'idle',
    presence: extra.presence ?? 1,
  });

  void it('leaves walking, seated, hidden people and vehicles alone', () => {
    const check = (e: ReturnType<typeof human>): number => celebrationParticipation(e, 1);
    assert.ok(check(human('a')) > 0);
    assert.equal(check(human('b', { walk: 0.9 })), 0);
    assert.equal(check(human('c', { state: 'sit' })), 0);
    assert.equal(check(human('d', { presence: 0.2 })), 0);
  });

  void it('staggers people deterministically and returns to the schedule at zero strength', () => {
    assert.equal(celebrationJitter('person-1'), celebrationJitter('person-1'));
    assert.notEqual(celebrationJitter('person-1'), celebrationJitter('person-2'));
    const base = { Idle: 1 };
    assert.equal(celebrationClipTargets(base, ['Idle', 'Wave'], 0, 'x'), base);
    assert.equal(celebrationHeading(0.4, 0, 0, 1, 1, 0), 0.4);
    const waving = celebrationClipTargets(base, ['Idle', 'Wave'], 1, 'person-1');
    const sum = Object.values(waving).reduce((s, v) => s + (v ?? 0), 0);
    assert.ok(Math.abs(sum - 1) < 1e-9, 'weights stay normalised');
    assert.equal(celebrationClipTargets(base, ['Idle'], 1, 'person-1'), base, 'no Wave clip, no wave');
  });
});
