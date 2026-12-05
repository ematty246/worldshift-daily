import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  RADIAL_ACTION_IDS,
  RADIAL_RING_ORDER,
  buildRadialGeometry,
  isUsableProjection,
  ndcToOverlay,
  positionChanged,
  minRadiusFor,
  placeRadial,
  slotsOverlap,
  usesRadialControls,
  type RadialGeometry,
  type Rect,
} from './radial-layout.ts';

const LABEL = { labelWidth: 150, labelHeight: 44 } as const;
const PORTRAIT: Rect = { left: 8, top: 96, right: 382, bottom: 700 };
const LANDSCAPE: Rect = { left: 8, top: 52, right: 836, bottom: 316 };
const TIGHT: Rect = { left: 8, top: 48, right: 560, bottom: 268 };

function geometry(islandRadius: number, free: Rect): RadialGeometry {
  return buildRadialGeometry({ islandRadius, free, ...LABEL });
}

function within(g: RadialGeometry, anchor: { x: number; y: number }, offset: { x: number; y: number }, free: Rect): boolean {
  const eps = 0.5;
  return (
    anchor.x + offset.x + g.bounds.left >= free.left - eps &&
    anchor.x + offset.x + g.bounds.right <= free.right + eps &&
    anchor.y + offset.y + g.bounds.top >= free.top - eps &&
    anchor.y + offset.y + g.bounds.bottom <= free.bottom + eps
  );
}

void describe('radial menu: one circle of ten', () => {
  void it('has exactly ten operations in the specified clockwise order, starting from the top', () => {
    assert.deepEqual(RADIAL_RING_ORDER, ['up', 'cw', 'right', 'focus', 'explore', 'down', 'tour', 'info', 'left', 'ccw']);
    const g = geometry(50, PORTRAIT);
    assert.equal(g.slots.length, 10);
    assert.equal(new Set(g.slots.map((slot) => slot.id)).size, 10);
    assert.deepEqual(g.slots.map((slot) => slot.id), [...RADIAL_RING_ORDER]);
    const first = g.slots[0];
    assert.ok(first && Math.abs(first.x) < 0.01 && first.y < 0, 'the first button is at the top');
  });

  void it('goes clockwise on screen: each next button is further round, at an even 36 degrees', () => {
    const g = geometry(50, PORTRAIT);
    const angles = g.slots.map((slot) => (Math.atan2(slot.y, slot.x) * 180) / Math.PI);
    for (let i = 1; i < angles.length; i += 1) {
      const step = (((angles[i] ?? 0) - (angles[i - 1] ?? 0)) % 360 + 360) % 360;
      assert.ok(Math.abs(step - 36) < 0.01, `step ${i} is ${step}`);
    }
  });

  void it('is symmetrical: every button sits on the same circle around the island', () => {
    for (const radius of [30, 50, 70, 90]) {
      const g = geometry(radius, PORTRAIT);
      for (const slot of g.slots) assert.ok(Math.abs(Math.hypot(slot.x, slot.y) - g.radius) < 0.01);
    }
  });

  void it('puts the compass moves and the two turns where a player expects them', () => {
    const g = geometry(50, PORTRAIT);
    const at = (id: string) => g.slots.find((slot) => slot.id === id);
    const [up, down, left, right, cw, ccw] = ['up', 'down', 'left', 'right', 'cw', 'ccw'].map(at);
    assert.ok(up && down && left && right && cw && ccw);
    assert.ok(up.y < down.y && left.x < right.x);
    assert.ok(cw.x > 0 && cw.y < 0, 'clockwise is upper right, beside Move up');
    assert.ok(ccw.x < 0 && ccw.y < 0, 'anticlockwise is upper left, beside Move up');
  });

  void it('never overlaps two touch targets, at any island size or free area', () => {
    for (const free of [PORTRAIT, LANDSCAPE, TIGHT]) {
      for (let radius = 20; radius <= 160; radius += 5) {
        const g = geometry(radius, free);
        for (let i = 0; i < g.slots.length; i += 1) {
          for (let j = i + 1; j < g.slots.length; j += 1) {
            const a = g.slots[i];
            const b = g.slots[j];
            assert.ok(a && b);
            assert.equal(slotsOverlap(a, b, g.hit), false, `radius ${radius}: ${a.id}/${b.id} at hit ${g.hit}`);
          }
        }
      }
    }
  });

  void it('keeps visible buttons 32 to 36 px and touch targets at least 36 px (44 when there is room)', () => {
    for (const free of [PORTRAIT, LANDSCAPE, TIGHT]) {
      for (let radius = 20; radius <= 160; radius += 10) {
        const g = geometry(radius, free);
        assert.ok(g.visible >= 32 && g.visible <= 36, `visible ${g.visible}`);
        assert.ok(g.hit >= 36 && g.hit <= 44 && g.hit >= g.visible, `hit ${g.hit}`);
      }
    }
    assert.equal(geometry(50, PORTRAIT).hit, 44);
  });

  void it('keeps the island clearly inside the circle whenever the room allows', () => {
    for (const radius of [30, 45, 60, 75]) {
      const g = geometry(radius, PORTRAIT);
      assert.ok(g.fits);
      assert.ok(radius <= g.maxIslandRadius + 0.01, `island ${radius} inside circle (max ${g.maxIslandRadius})`);
      assert.ok(g.radius - g.visible / 2 > radius, 'the buttons clear the island rim');
    }
  });

  void it('grows with the island but never past the screen: the radius is dynamic', () => {
    const small = geometry(30, PORTRAIT);
    const large = geometry(70, PORTRAIT);
    assert.ok(large.radius > small.radius);
    const huge = geometry(400, LANDSCAPE);
    assert.ok(huge.bounds.bottom - huge.bounds.top <= LANDSCAPE.bottom - LANDSCAPE.top + 0.5, 'a huge island cannot make the menu taller than the screen');
    assert.ok(huge.maxIslandRadius < 400, 'and it reports that the island is too big, so the camera eases back');
  });

  void it('shrinks the touch targets on a short landscape screen so the whole circle still fits', () => {
    const roomy = geometry(50, PORTRAIT);
    const short = geometry(50, TIGHT);
    assert.ok(short.hit <= roomy.hit);
    assert.equal(short.fits, true);
    assert.ok(short.bounds.bottom - short.bounds.top <= TIGHT.bottom - TIGHT.top + 0.5);
    assert.ok(minRadiusFor(44) > minRadiusFor(36));
  });

  void it('puts the name and description above the circle, clear of every button', () => {
    for (const free of [PORTRAIT, LANDSCAPE]) {
      const g = geometry(50, free);
      const labelBottom = g.label.y + LABEL.labelHeight / 2;
      const top = g.slots.find((slot) => slot.id === 'up');
      assert.ok(top);
      const gap = top.y - g.visible / 2 - labelBottom;
      assert.ok(gap >= 0 && gap <= 4, `the label sits right on the circle (gap ${gap})`);
      assert.ok(g.label.y < 0 && Math.abs(g.label.x) < 0.01);
      for (const slot of g.slots) assert.ok(labelBottom <= slot.y - g.visible / 2 + 0.5 || Math.abs(slot.x) > LABEL.labelWidth / 2 + g.visible / 2, `${slot.id} clear of the label`);
    }
  });

  void it('mutes only the puzzle operations once restored: the six that change the board', () => {
    assert.deepEqual([...RADIAL_ACTION_IDS].sort(), ['ccw', 'cw', 'down', 'left', 'right', 'up']);
  });
});

void describe('radial menu: placement and viewport', () => {
  void it('centres the circle on the island when it is well inside the free area', () => {
    const g = geometry(50, PORTRAIT);
    const placement = placeRadial(g, { x: 195, y: 420 }, PORTRAIT);
    assert.deepEqual(placement.offset, { x: 0, y: 0 });
    assert.deepEqual(placement.overflow, { x: 0, y: 0 });
  });

  void it('keeps the whole menu inside the viewport for islands near every edge and corner', () => {
    const g = geometry(50, PORTRAIT);
    for (const x of [60, 100, 195, 290, 330]) {
      for (const y of [150, 200, 420, 600, 650]) {
        const placement = placeRadial(g, { x, y }, PORTRAIT);
        if (placement.overflow.x === 0 && placement.overflow.y === 0) assert.ok(within(g, { x, y }, placement.offset, PORTRAIT), `${x},${y}`);
      }
    }
  });

  void it('never slides the circle so far that the island leaves it; the rest is reported for the camera', () => {
    const g = geometry(50, PORTRAIT);
    const edge = { x: 10, y: 120 };
    const placement = placeRadial(g, edge, PORTRAIT);
    const limit = g.radius - g.visible / 2 - 4;
    assert.ok(Math.abs(placement.offset.x) <= limit + 0.01 && Math.abs(placement.offset.y) <= limit + 0.01);
    assert.ok(placement.overflow.x > 0 || placement.overflow.y > 0, 'island at the very corner: the camera must help');
    // After the camera has eased the island inward by the overflow, the menu fits completely.
    const eased = { x: edge.x + placement.overflow.x, y: edge.y + placement.overflow.y };
    const again = placeRadial(g, eased, PORTRAIT);
    assert.deepEqual(again.overflow, { x: 0, y: 0 });
    assert.ok(within(g, eased, again.offset, PORTRAIT));
  });

  void it('works in landscape: fits in the short free band at any position', () => {
    for (const x of [100, 300, 420, 700]) {
      for (const y of [150, 184, 220]) {
        const g = geometry(45, LANDSCAPE);
        const placement = placeRadial(g, { x, y }, LANDSCAPE);
        assert.ok(g.fits);
        assert.ok(within(g, { x, y }, placement.offset, LANDSCAPE), `${x},${y}`);
      }
    }
  });

  void it('follows the island exactly while it stays inside the free area (smooth camera moves)', () => {
    const g = geometry(50, PORTRAIT);
    for (let x = 190; x <= 200; x += 1) assert.deepEqual(placeRadial(g, { x, y: 400 }, PORTRAIT).offset, { x: 0, y: 0 });
  });

  void it('reports a menu that cannot fit at all, so the camera can zoom out', () => {
    const nook: Rect = { left: 0, top: 0, right: 90, bottom: 90 };
    const g = geometry(50, nook);
    assert.equal(g.fits, false);
  });
});

void describe('device detection for radial controls', () => {
  void it('phones use the radial controls in portrait and landscape', () => {
    assert.equal(usesRadialControls({ touchPrimary: true, width: 390, height: 844 }), true);
    assert.equal(usesRadialControls({ touchPrimary: true, width: 844, height: 390 }), true);
    assert.equal(usesRadialControls({ touchPrimary: true, width: 932, height: 430 }), true);
  });

  void it('desktop keeps the desktop inspector, even in a narrow window', () => {
    assert.equal(usesRadialControls({ touchPrimary: false, width: 1440, height: 900 }), false);
    assert.equal(usesRadialControls({ touchPrimary: false, width: 600, height: 800 }), false);
    assert.equal(usesRadialControls({ touchPrimary: false, width: 900, height: 420 }), false);
  });

  void it('tablets keep the desktop layout', () => {
    assert.equal(usesRadialControls({ touchPrimary: true, width: 820, height: 1180 }), false);
    assert.equal(usesRadialControls({ touchPrimary: true, width: 1180, height: 820 }), false);
  });
});

void describe('radial menu: root cause of the top-left bug, and the coordinate system', () => {
  void it('the first placement always counts as a change (comparing against NaN used to skip it and leave the menu at 0,0)', () => {
    assert.equal(positionChanged(Number.NaN, Number.NaN, 195, 400, 0.25), true);
    assert.equal(positionChanged(Number.NaN, 10, 195, 400, 0.25), true);
    assert.equal(positionChanged(195, 400, 195.1, 400.1, 0.25), false);
    assert.equal(positionChanged(195, 400, 196, 400, 0.25), true);
    assert.equal(positionChanged(195, 400, 195, 401, 0.25), true);
  });

  void it('projects the centre of the screen to the centre of the overlay, never to the page origin', () => {
    const stage = { left: 0, top: 0, width: 390, height: 844 };
    assert.deepEqual(ndcToOverlay(0, 0, stage, { left: 0, top: 0 }), { x: 195, y: 422 });
    const corner = ndcToOverlay(-1, 1, stage, { left: 0, top: 0 });
    assert.deepEqual(corner, { x: 0, y: 0 });
    const island = ndcToOverlay(0.2, -0.1, stage, { left: 0, top: 0 });
    assert.ok(island.x > 195 && island.y > 422, 'right of and below the centre');
  });

  void it('takes the stage offset off exactly once when the overlay and the stage sit at different page positions', () => {
    const stage = { left: 30, top: 80, width: 300, height: 600 };
    // Same box: no shift. Overlay at the stage's own corner: no shift. Overlay 10 px further in: everything moves 10 px less.
    assert.deepEqual(ndcToOverlay(0, 0, stage, { left: 30, top: 80 }), { x: 150, y: 300 });
    assert.deepEqual(ndcToOverlay(0, 0, stage, { left: 40, top: 90 }), { x: 140, y: 290 });
    assert.deepEqual(ndcToOverlay(0, 0, stage, { left: 0, top: 0 }), { x: 180, y: 380 });
  });

  void it('works in CSS pixels whatever the device pixel ratio: only the CSS box matters', () => {
    // A 3x phone: the canvas backing store is 1170 x 2532 but its CSS box is 390 x 844. The result must not change.
    const css = ndcToOverlay(0.5, 0.25, { left: 0, top: 0, width: 390, height: 844 }, { left: 0, top: 0 });
    assert.deepEqual(css, { x: 292.5, y: 316.5 });
  });

  void it('portrait and landscape: the circle centre is the island centre, and all ten buttons share it', () => {
    for (const stage of [{ left: 0, top: 0, width: 390, height: 844 }, { left: 0, top: 0, width: 844, height: 390 }, { left: 0, top: 0, width: 932, height: 430 }]) {
      const island = ndcToOverlay(0.1, -0.05, stage, { left: 0, top: 0 });
      const free: Rect = { left: 8, top: 56, right: stage.width - 8, bottom: stage.height - 60 };
      const g = geometry(45, free);
      const placement = placeRadial(g, island, free);
      assert.deepEqual(placement.offset, { x: 0, y: 0 }, `${stage.width}x${stage.height}: a mid-screen island is not shifted`);
      const centre = { x: island.x + placement.offset.x, y: island.y + placement.offset.y };
      // Every button: centre + r * (cos, sin) of its own angle, the same circle for all ten.
      g.slots.forEach((slot, index) => {
        const angle = ((-90 + index * 36) * Math.PI) / 180;
        assert.ok(Math.abs(slot.x - g.radius * Math.cos(angle)) < 1e-9 && Math.abs(slot.y - g.radius * Math.sin(angle)) < 1e-9);
        const screen = { x: centre.x + slot.x, y: centre.y + slot.y };
        assert.ok(Math.abs(Math.hypot(screen.x - island.x, screen.y - island.y) - g.radius) < 1e-9, 'on the circle around the island');
        assert.ok(screen.x > 0 && screen.y > 0, 'never near the page origin');
        assert.ok(screen.x - g.hit / 2 >= free.left - 0.5 && screen.x + g.hit / 2 <= free.right + 0.5);
        assert.ok(screen.y - g.hit / 2 >= free.top - 0.5 && screen.y + g.hit / 2 <= free.bottom + 0.5);
      });
    }
  });

  void it('hides instead of drawing at (0, 0) for any projection that is not a usable point on screen', () => {
    const size = { width: 390, height: 844 };
    const good = { x: 200, y: 400, radius: 50, visible: true };
    assert.equal(isUsableProjection(good, size), true);
    for (const bad of [
      { ...good, visible: false },
      { ...good, x: Number.NaN },
      { ...good, y: Number.POSITIVE_INFINITY },
      { ...good, radius: Number.NaN },
      { ...good, radius: 0 },
      { ...good, x: -5 },
      { ...good, x: 395 },
      { ...good, y: -1 },
      { ...good, y: 900 },
    ]) {
      assert.equal(isUsableProjection(bad, size), false, JSON.stringify(bad));
    }
    assert.equal(isUsableProjection(good, { width: 0, height: 0 }), false, 'before the first layout there is nothing to draw on');
  });

  void it('the ten buttons are always on the circle, restored or not: the six puzzle ones are only disabled, never removed', () => {
    for (const free of [PORTRAIT, LANDSCAPE]) {
      const g = geometry(50, free);
      assert.equal(g.slots.length, 10);
      for (const id of RADIAL_ACTION_IDS) assert.ok(g.slots.some((slot) => slot.id === id), id);
      for (const id of ['info', 'focus', 'explore', 'tour'] as const) assert.ok(g.slots.some((slot) => slot.id === id), id);
    }
  });
});
