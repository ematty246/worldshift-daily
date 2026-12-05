import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { CAMERA_LIMITS, opticalCentre, projectPoint, type Vec3 } from './camera-framing.ts';
import { FOCUS_FILL_X, FOCUS_FILL_Y, frameFocus, type FocusFrameInput } from './focus-framing.ts';
import { FocusMode } from './focus-mode.ts';
import { COOLDOWN_WINDOWS, FAST_FPS, INITIAL_ADAPTER_STATE, RATIO_STEP, SLOW_FPS, adaptStep, type AdapterContext, type AdapterState } from './quality-adapter.ts';

/** An island's bounds: about 6 wide, from the underside of its rock up to a tall tower. */
function islandAt(cx: number, cz: number, halfWidth = 3, bottom = -4, top = 5): Vec3[] {
  const points: Vec3[] = [];
  for (const x of [cx - halfWidth, cx + halfWidth]) for (const y of [bottom, top]) for (const z of [cz - halfWidth, cz + halfWidth]) points.push({ x, y, z });
  return points;
}

const PORTRAIT = { width: 390, height: 844, insets: { top: 64, right: 0, bottom: 150, left: 0 } };
const LANDSCAPE = { width: 844, height: 390, insets: { top: 50, right: 0, bottom: 60, left: 0 } };

function input(screen: typeof PORTRAIT, points: readonly Vec3[], yaw = 0.3, pitch = 0.7): FocusFrameInput {
  return { ...screen, fovDeg: CAMERA_LIMITS.fovDeg, yaw, pitch, points, fractionX: FOCUS_FILL_X, fractionY: FOCUS_FILL_Y, minDistance: CAMERA_LIMITS.minDistance, maxDistance: CAMERA_LIMITS.maxDistance };
}

function projectedBounds(i: FocusFrameInput, result: ReturnType<typeof frameFocus>): { minX: number; maxX: number; minY: number; maxY: number } {
  const centre = opticalCentre(i.width, i.height, i.insets);
  const view = { width: i.width, height: i.height, fovDeg: i.fovDeg, centerX: centre.x, centerY: centre.y };
  const pose = { target: result.target, yaw: i.yaw, pitch: i.pitch, distance: result.distance };
  const projected = i.points.map((point) => projectPoint(point, pose, view));
  return { minX: Math.min(...projected.map((p) => p.x)), maxX: Math.max(...projected.map((p) => p.x)), minY: Math.min(...projected.map((p) => p.y)), maxY: Math.max(...projected.map((p) => p.y)) };
}

void describe('Focus Camera framing (from the island geometry only)', () => {
  for (const [name, screen] of [['portrait', PORTRAIT], ['landscape', LANDSCAPE]] as const) {
    void it(`${name}: the island fills the usable width (98%) or height (95%) and is centred in it`, () => {
      const i = input(screen, islandAt(10, -6));
      const result = frameFocus(i);
      assert.equal(result.fits, true);
      const usableW = screen.width - screen.insets.left - screen.insets.right;
      const usableH = screen.height - screen.insets.top - screen.insets.bottom;
      const tight = Math.max(result.fillX / FOCUS_FILL_X, result.fillY / FOCUS_FILL_Y);
      assert.ok(tight <= 1.005, `never larger than the allowed share (${tight})`);
      assert.ok(tight >= 0.97, `a close-up: the tighter axis is used fully (${tight})`);
      const b = projectedBounds(i, result);
      const centre = opticalCentre(screen.width, screen.height, screen.insets);
      assert.ok(Math.abs((b.minX + b.maxX) / 2 - centre.x) < 1.5, 'centred horizontally in the usable area');
      assert.ok(Math.abs((b.minY + b.maxY) / 2 - centre.y) < 1.5, 'centred vertically in the usable area');
      // Nothing is clipped: every corner (tower tops, underside, waterfalls) is inside the usable viewport.
      assert.ok(b.minX >= screen.insets.left && b.maxX <= screen.width - screen.insets.right);
      assert.ok(b.minY >= screen.insets.top && b.maxY <= screen.height - screen.insets.bottom);
      assert.ok(usableW > 0 && usableH > 0);
    });
  }

  void it('the framing depends on the island geometry alone: a taller island is framed from further away', () => {
    const squat = frameFocus(input(LANDSCAPE, islandAt(0, 0, 3, -1, 2)));
    const tower = frameFocus(input(LANDSCAPE, islandAt(0, 0, 3, -4, 9)));
    assert.ok(tower.distance > squat.distance, 'a tall tower needs more room than a flat island');
    // Where the island is on the board only moves the target; the distance is the same.
    const far = frameFocus(input(LANDSCAPE, islandAt(30, 22, 3, -4, 9)));
    assert.ok(Math.abs(far.distance - tower.distance) < 0.05);
    assert.ok(Math.abs(far.target.x - 30) < 4 && Math.abs(far.target.z - 22) < 4);
  });

  void it('is stable: framing again from the same inputs gives the same camera (no drift when repeated)', () => {
    const i = input(PORTRAIT, islandAt(-8, 9));
    const first = frameFocus(i);
    for (let n = 0; n < 20; n += 1) {
      const again = frameFocus(i);
      assert.deepEqual(again, first);
    }
  });

  void it('re-frames for a rotated screen: the island fits both orientations', () => {
    const points = islandAt(4, 4);
    for (const screen of [PORTRAIT, LANDSCAPE, PORTRAIT, LANDSCAPE]) {
      const i = input(screen, points);
      const result = frameFocus(i);
      assert.equal(result.fits, true);
      assert.ok(Math.max(result.fillX / FOCUS_FILL_X, result.fillY / FOCUS_FILL_Y) <= 1.005);
    }
  });

  void it('keeps the island whole at the camera limits: a huge island is never clipped, a tiny one is not pushed past the near limit', () => {
    const huge = input(PORTRAIT, islandAt(0, 0, 60, -30, 60));
    const big = frameFocus(huge);
    assert.ok(big.distance <= CAMERA_LIMITS.maxDistance + 1e-9);
    const tiny = frameFocus(input(LANDSCAPE, islandAt(0, 0, 0.2, -0.2, 0.3)));
    assert.ok(tiny.distance >= CAMERA_LIMITS.minDistance - 1e-9);
    assert.ok(Number.isFinite(tiny.target.x) && Number.isFinite(tiny.target.y) && Number.isFinite(tiny.target.z));
  });

  void it('respects the camera yaw and pitch (a manual orbit before focusing is kept)', () => {
    for (const [yaw, pitch] of [[0.1, 0.6], [1.2, 0.9], [-0.8, 1.1], [3, 0.4]] as const) {
      const i = input(LANDSCAPE, islandAt(6, -3), yaw, pitch);
      const result = frameFocus(i);
      assert.ok(Math.max(result.fillX / FOCUS_FILL_X, result.fillY / FOCUS_FILL_Y) <= 1.005, `yaw ${yaw} pitch ${pitch}`);
    }
  });
});

void describe('Focus Camera close-up (the reference screenshot)', () => {
  /** An island footprint (a ring at ground level) with a tower: the points the client frames on. */
  function footprint(cx: number, cz: number, radius: number, top: number): Vec3[] {
    const points: Vec3[] = [];
    for (let i = 0; i < 24; i += 1) points.push({ x: cx + Math.cos((i / 24) * Math.PI * 2) * radius, y: 0.3, z: cz + Math.sin((i / 24) * Math.PI * 2) * radius });
    for (let i = 0; i < 4; i += 1) points.push({ x: cx + Math.cos(i * 1.57 + 0.78) * radius * 0.6, y: top, z: cz + Math.sin(i * 1.57 + 0.78) * radius * 0.6 });
    return points;
  }

  void it('portrait: the island terrain fills 95 to 100% of the usable width, centred', () => {
    for (const [cx, cz, radius, top] of [[-10, -10, 2.5, 5], [0, 0, 2.5, 3.5], [10, 10, 2.2, 5]] as const) {
      const i = input(PORTRAIT, footprint(cx, cz, radius, top), 0.1, 0.78);
      const result = frameFocus(i);
      assert.ok(result.fillX >= 0.95 && result.fillX <= 1.0, `fillX ${result.fillX}`);
      const b = projectedBounds(i, result);
      const centre = opticalCentre(PORTRAIT.width, PORTRAIT.height, PORTRAIT.insets);
      assert.ok(Math.abs((b.minX + b.maxX) / 2 - centre.x) < 1.5);
    }
  });

  void it('each island gets its own distance from its own dimensions (a wider footprint is framed from further away)', () => {
    const small = frameFocus(input(PORTRAIT, footprint(0, 0, 2.0, 4), 0.1, 0.78));
    const wide = frameFocus(input(PORTRAIT, footprint(0, 0, 2.5, 4), 0.1, 0.78));
    assert.ok(wide.distance > small.distance);
    assert.ok(Math.abs(wide.distance / small.distance - 2.5 / 2.0) < 0.1, 'distance follows the width in portrait');
  });

  void it('landscape: the same close-up from the available height, and the tower is kept in', () => {
    const i = input(LANDSCAPE, footprint(4, -4, 2.5, 6), 0.15, 0.58);
    const result = frameFocus(i);
    assert.ok(result.fillY >= 0.93 && result.fillY <= 0.951, `fillY ${result.fillY}`);
    const b = projectedBounds(i, result);
    assert.ok(b.minY >= LANDSCAPE.insets.top - 0.5 && b.maxY <= LANDSCAPE.height - LANDSCAPE.insets.bottom + 0.5);
  });

  void it('is much closer than the old 80% framing of the whole bounding box (no zooming out for the surroundings)', () => {
    const box = islandAt(0, 0, 3.5, -4, 6);
    const old = frameFocus({ ...input(PORTRAIT, box, 0.1, 0.78), fractionX: 0.8, fractionY: 0.8 });
    const now = frameFocus(input(PORTRAIT, footprint(0, 0, 2.5, 6), 0.1, 0.78));
    assert.ok(now.distance < old.distance * 0.75, `${now.distance} vs ${old.distance}`);
  });

  void it('the framing is the same however big a radial ring would be: only geometry points are inputs', () => {
    const points = footprint(2, 2, 2.4, 5);
    assert.deepEqual(frameFocus(input(PORTRAIT, points)), frameFocus(input(PORTRAIT, points)));
    assert.deepEqual(Object.keys(input(PORTRAIT, points)).sort(), ['fovDeg', 'fractionX', 'fractionY', 'height', 'insets', 'maxDistance', 'minDistance', 'pitch', 'points', 'width', 'yaw']);
  });
});

void describe('Focus Camera mode state', () => {
  void it('starts off: the ring is allowed and taps select', () => {
    const mode = new FocusMode<string>();
    assert.equal(mode.active, false);
    assert.equal(mode.ringAllowed, true);
    assert.equal(mode.selectionLocked, false);
  });

  void it('entering hides the ring and locks island taps; exiting returns the view from before and shows the ring again', () => {
    const mode = new FocusMode<{ distance: number }>();
    assert.equal(mode.enter('voltspire', { distance: 31 }), true);
    assert.equal(mode.ringAllowed, false, 'the ring is hidden');
    assert.equal(mode.selectionLocked, true, 'tapping the island cannot reopen it');
    assert.equal(mode.islandId, 'voltspire');
    assert.deepEqual(mode.exit(), { distance: 31 });
    assert.equal(mode.ringAllowed, true);
    assert.equal(mode.selectionLocked, false);
    assert.equal(mode.exit(), null, 'leaving twice restores nothing twice');
  });

  void it('can be entered and left repeatedly without drift: every round trip returns the view it started from', () => {
    const mode = new FocusMode<number>();
    for (let n = 0; n < 100; n += 1) {
      assert.equal(mode.enter('a', n), true);
      assert.equal(mode.enter('a', 9999), false, 'a second tap on Focus changes nothing');
      assert.equal(mode.exit(), n, 'the first remembered view comes back');
      assert.equal(mode.active, false);
    }
  });

  void it('works for every island, one after another', () => {
    const mode = new FocusMode<string>();
    for (const island of ['power', 'water', 'food', 'housing', 'research', 'factory']) {
      assert.equal(mode.enter(island, `view-${island}`), true);
      assert.equal(mode.islandId, island);
      assert.equal(mode.exit(), `view-${island}`);
    }
  });

  void it('ends when another island (or none) is selected, but not for the same island', () => {
    const mode = new FocusMode<string>();
    mode.enter('a', 'v');
    assert.equal(mode.selectionChanged('a'), false);
    assert.equal(mode.selectionChanged('b'), true);
    assert.equal(mode.selectionChanged(null), true);
    mode.exit();
    assert.equal(mode.selectionChanged('b'), false, 'nothing to end when it is off');
  });
});

void describe('adaptive render resolution (the blur fix)', () => {
  const context = (over: Partial<AdapterContext> = {}): AdapterContext => ({ ratio: 2, floor: 1.25, cap: 2, canLowerTier: true, ...over });

  function run(fpsList: readonly number[], start: AdapterContext): { ratio: number; actions: string[]; state: AdapterState } {
    let state = INITIAL_ADAPTER_STATE;
    let ratio = start.ratio;
    const actions: string[] = [];
    for (const fps of fpsList) {
      const step = adaptStep(state, fps, { ...start, ratio });
      state = step.state;
      ratio = step.ratio;
      if (step.action !== 'none') actions.push(step.action);
    }
    return { ratio, actions, state };
  }

  void it('a steady 30 to 45 fps is left alone (a phone that holds 30+ keeps full sharpness)', () => {
    for (const fps of [32, 36, 40, 45, 49]) assert.deepEqual(run(Array<number>(30).fill(fps), context()).actions, [], `${fps} fps`);
  });

  void it('one or two slow windows (a heavy zoomed-out frame, a hiccup) never soften the picture', () => {
    assert.deepEqual(run([20, 20, 60, 20, 20, 60, 20, 20], context()).actions, []);
  });

  void it('a sustained slow run lowers the resolution one step at a time, then pauses before judging again', () => {
    const result = run([20, 20, 20], context());
    assert.deepEqual(result.actions, ['lowerResolution']);
    assert.equal(result.ratio, 2 - RATIO_STEP);
    assert.equal(result.state.cooldown, COOLDOWN_WINDOWS);
    // During the pause the next slow windows do not count.
    const paused = run([20, 20, 20, 20, 20], context());
    assert.deepEqual(paused.actions, ['lowerResolution']);
  });

  void it('never goes below the sharp floor; only then does it give up detail by lowering the tier', () => {
    const slow = Array<number>(60).fill(15);
    const result = run(slow, context({ ratio: 1.5 }));
    assert.ok(result.ratio >= 1.25 - 1e-9, `ratio ${result.ratio} stays at or above the floor`);
    assert.equal(result.actions[0], 'lowerResolution');
    assert.ok(result.actions.includes('lowerTier'));
    assert.ok(result.actions.indexOf('lowerTier') > result.actions.indexOf('lowerResolution'));
    const noTier = run(slow, context({ ratio: 1.25, canLowerTier: false }));
    assert.deepEqual(noTier.actions, []);
    assert.equal(noTier.ratio, 1.25);
  });

  void it('sharpness comes back when there is headroom (it no longer needs 57 fps), with hysteresis', () => {
    const recovered = run(Array<number>(12).fill(FAST_FPS + 5), context({ ratio: 1.25 }));
    assert.ok(recovered.actions.includes('raiseResolution'));
    assert.ok(recovered.ratio > 1.25 && recovered.ratio <= 2);
    // The band between slow and fast changes nothing in either direction.
    assert.deepEqual(run(Array<number>(30).fill((SLOW_FPS + FAST_FPS) / 2), context({ ratio: 1.5 })).actions, []);
    // Never above the cap.
    assert.ok(run(Array<number>(60).fill(60), context({ ratio: 1.5 })).ratio <= 2);
  });

  void it('does not flip-flop: alternating slow and fast windows change nothing', () => {
    const pattern: number[] = [];
    for (let n = 0; n < 40; n += 1) pattern.push(n % 2 === 0 ? 20 : 60);
    assert.deepEqual(run(pattern, context({ ratio: 1.75 })).actions, []);
  });
});

void describe('Focus Camera mode is wired into the phone HUD (source checks; the DOM itself is verified on a device)', () => {
  const hud = readFileSync(new URL('../client/ui/GameHUD.ts', import.meta.url), 'utf8');

  void it('the radial Focus button enters Focus mode (not the old camera move that left the ring up)', () => {
    const radial = hud.slice(hud.indexOf('this.radial = new RadialControls('), hud.indexOf('this.focusExit = h('));
    assert.ok(radial.includes('onFocus: (id) => this.enterFocus(id)'));
  });

  void it('the ring is suppressed while the mode is on, immediately on entry', () => {
    assert.ok(hud.includes('!this.focusMode.ringAllowed ||'));
    const enter = hud.slice(hud.indexOf('private enterFocus('), hud.indexOf('private leaveFocus('));
    assert.ok(enter.includes('this.radial.setSuppressed(true)') && enter.includes('this.world.selection.setLocked(true)'));
  });

  void it('Reset Camera (button and R key) and Escape leave the mode; the Exit button restores the earlier view', () => {
    assert.equal(hud.split('this.leaveFocus(false);').length - 1 >= 4, true, 'reset button, R key, selection change and input switch all leave the mode');
    assert.ok(hud.includes('if (this.focusMode.active) this.leaveFocus(true);'));
    assert.ok(/this\.leaveFocus\(true\);\s*\}\);/.test(hud), 'the exit button restores the remembered camera');
  });

  void it('entering and leaving never touch the puzzle (no move, rotate, undo or restart in either method)', () => {
    const block = hud.slice(hud.indexOf('private enterFocus('), hud.indexOf('/** Every frame while an island is selected'));
    for (const forbidden of ['game.move', 'game.rotate', 'game.undo', 'moveIsland', 'replacePuzzle', 'game.reset']) assert.ok(!block.includes(forbidden), forbidden);
  });
});
