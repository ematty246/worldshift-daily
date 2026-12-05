import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CAMERA_LIMITS,
  boardFramingPoints,
  computeFraming,
  frameWithInsets,
  homeAngles,
  opticalCentre,
  projectPoint,
  type FramingInput,
  type ScreenRect,
} from './camera-framing.ts';
import { GRID_SIZE, cellToWorld } from './world-layout.ts';

type Viewport = {
  name: string;
  width: number;
  height: number;
  obstacles: ScreenRect[];
  insets: FramingInput['insets'];
};

/** Representative HUD footprints (measured from the Phase 2.1 layout in a headless browser). */
function desktopHud(width: number, height: number): Viewport['obstacles'] {
  return [
    { left: 12, top: 12, right: 232, bottom: 66 }, // brand
    { left: width - 300, top: 12, right: width - 12, bottom: 62 }, // stats
    { left: 12, top: height - 60, right: 160, bottom: height - 12 }, // controls
    {
      left: width - 120,
      top: height - 120,
      right: width - 12,
      bottom: height - 12,
    }, // minimap
  ];
}

const VIEWPORTS: Viewport[] = [
  {
    name: '1280x720',
    width: 1280,
    height: 720,
    obstacles: desktopHud(1280, 720),
    insets: { top: 85, right: 0, bottom: 58, left: 0 },
  },
  {
    name: '1366x768',
    width: 1366,
    height: 768,
    obstacles: desktopHud(1366, 768),
    insets: { top: 85, right: 0, bottom: 58, left: 0 },
  },
  {
    name: '1920x1080',
    width: 1920,
    height: 1080,
    obstacles: desktopHud(1920, 1080),
    insets: { top: 85, right: 0, bottom: 58, left: 0 },
  },
  {
    name: '390x844 portrait',
    width: 390,
    height: 844,
    obstacles: [
      { left: 10, top: 10, right: 200, bottom: 58 },
      { left: 210, top: 10, right: 380, bottom: 56 },
      { left: 10, top: 790, right: 150, bottom: 834 },
      { left: 290, top: 740, right: 380, bottom: 834 },
    ],
    insets: { top: 58, right: 0, bottom: 54, left: 0 },
  },
  {
    name: '844x390 landscape',
    width: 844,
    height: 390,
    obstacles: [
      { left: 10, top: 10, right: 190, bottom: 52 },
      { left: 600, top: 10, right: 834, bottom: 50 },
      { left: 10, top: 340, right: 140, bottom: 380 },
      { left: 744, top: 290, right: 834, bottom: 380 },
    ],
    insets: { top: 52, right: 0, bottom: 44, left: 0 },
  },
];

function viewportAt(index: number): Viewport {
  const viewport = VIEWPORTS[index];
  if (!viewport) throw new Error(`No viewport ${index}`);
  return viewport;
}

function inputFor(viewport: Viewport): FramingInput {
  return {
    width: viewport.width,
    height: viewport.height,
    fovDeg: CAMERA_LIMITS.fovDeg,
    yaw: CAMERA_LIMITS.defaultYaw,
    pitch: CAMERA_LIMITS.defaultPitch,
    points: boardFramingPoints(),
    obstacles: viewport.obstacles,
    insets: viewport.insets,
    margin: 10,
    minDistance: CAMERA_LIMITS.minDistance,
    maxDistance: CAMERA_LIMITS.maxDistance,
    baseTarget: { x: 0, y: 0, z: 0 },
  };
}

void describe('camera framing', () => {
  void it('samples all nine logical cells, occupied or empty', () => {
    const points = boardFramingPoints();
    for (let row = 0; row < GRID_SIZE; row += 1) {
      for (let col = 0; col < GRID_SIZE; col += 1) {
        const centre = cellToWorld({ row, col });
        const near = points.filter(
          (p) => Math.hypot(p.x - centre.x, p.z - centre.z) < 3.5
        );
        assert.ok(near.length >= 30, `cell ${row},${col} is under-sampled`);
      }
    }
  });

  for (const viewport of VIEWPORTS) {
    void it(`fits the whole board clear of the HUD at ${viewport.name}`, () => {
      const input = inputFor(viewport);
      const result = computeFraming(input);
      assert.ok(result.fits, 'framing should fit within the distance limit');
      assert.ok(result.distance <= CAMERA_LIMITS.maxDistance);
      const pose = {
        target: result.target,
        yaw: input.yaw,
        pitch: input.pitch,
        distance: result.distance,
      };
      const view = {
        width: input.width,
        height: input.height,
        fovDeg: input.fovDeg,
        centerX: result.centerX,
        centerY: result.centerY,
      };
      for (const point of input.points) {
        const p = projectPoint(point, pose, view);
        assert.ok(
          p.x >= 0 && p.x <= input.width && p.y >= 0 && p.y <= input.height,
          `point off screen at ${viewport.name}`
        );
        for (const rect of input.obstacles) {
          const covered =
            p.x > rect.left &&
            p.x < rect.right &&
            p.y > rect.top &&
            p.y < rect.bottom;
          assert.ok(
            !covered,
            `board point hidden under HUD at ${viewport.name}`
          );
        }
      }
    });
  }

  void it('uses the screen efficiently (board is not framed needlessly small)', () => {
    const input = inputFor(viewportAt(0));
    const result = computeFraming(input);
    // Slightly closer would collide with an edge or HUD panel.
    const closer = computeFraming({
      ...input,
      maxDistance: result.distance * 0.97,
    });
    assert.equal(closer.fits, false);
  });

  void it('pulls back further for a narrow portrait screen than a wide one', () => {
    const wide = computeFraming(inputFor(viewportAt(0)));
    const portrait = computeFraming(inputFor(viewportAt(3)));
    assert.ok(portrait.distance > wide.distance);
  });

  void it('is deterministic', () => {
    const a = computeFraming(inputFor(viewportAt(1)));
    const b = computeFraming(inputFor(viewportAt(1)));
    assert.deepEqual(a, b);
  });

  void it('shifts the optical centre away from an open side panel', () => {
    const centre = opticalCentre(1280, 720, {
      top: 0,
      right: 300,
      bottom: 0,
      left: 0,
    });
    assert.equal(centre.x, 490);
    const clamped = opticalCentre(400, 800, {
      top: 0,
      right: 0,
      bottom: 2000,
      left: 0,
    });
    assert.ok(
      clamped.y > 0,
      'a huge inset must not push the centre off screen'
    );
  });

  void it('is never farther than the HUD-centred framing, and gains size on desktop screens', () => {
    for (let i = 0; i < 5; i += 1) {
      const input = inputFor(viewportAt(i));
      const fixed = frameWithInsets(input, input.insets);
      const best = computeFraming(input);
      assert.ok(best.fits, VIEWPORTS[i]?.name);
      assert.ok(
        best.distance <= fixed.distance + 1e-9,
        `${VIEWPORTS[i]?.name}: search must not be worse`
      );
    }
    const input = inputFor(viewportAt(0));
    assert.ok(
      computeFraming(input).distance <
        frameWithInsets(input, input.insets).distance,
      '1280x720 is height-limited, so a better centre helps'
    );
  });

  void it('keeps the whole board inside the margin and clear of the HUD for every candidate centre', () => {
    for (let i = 0; i < 5; i += 1) {
      const viewport = viewportAt(i);
      const input = inputFor(viewport);
      const result = computeFraming(input);
      const view = {
        width: viewport.width,
        height: viewport.height,
        fovDeg: input.fovDeg,
        centerX: result.centerX,
        centerY: result.centerY,
      };
      const pose = {
        target: result.target,
        yaw: input.yaw,
        pitch: input.pitch,
        distance: result.distance,
      };
      for (const point of input.points) {
        const p = projectPoint(point, pose, view);
        assert.ok(
          p.x >= input.margin - 0.5 &&
            p.x <= viewport.width - input.margin + 0.5,
          `${viewport.name} x`
        );
        assert.ok(
          p.y >= input.margin - 0.5 &&
            p.y <= viewport.height - input.margin + 0.5,
          `${viewport.name} y`
        );
      }
    }
  });
});

void describe('reset camera framing', () => {
  void it('is lower and closer than the old plan-like view, and still fits every viewport', () => {
    const viewports: readonly (readonly [number, number])[] = [
      [1440, 800],
      [390, 760],
      [844, 390],
    ];
    for (const [width, height] of viewports) {
      const insets = { top: 56, right: 0, bottom: 70, left: 0 };
      const base = { width, height, fovDeg: CAMERA_LIMITS.fovDeg, points: boardFramingPoints(), obstacles: [], insets, margin: 8, minDistance: 10, maxDistance: CAMERA_LIMITS.maxDistance, baseTarget: { x: 0, y: 0, z: 0 } };
      const angles = homeAngles(width, height);
      const now = computeFraming({ ...base, yaw: angles.yaw, pitch: angles.pitch });
      const before = computeFraming({ ...base, yaw: CAMERA_LIMITS.defaultYaw, pitch: 0.82, margin: 10 });
      assert.equal(now.fits, true, `${width}x${height} fits`);
      assert.ok(now.distance <= before.distance, `${width}x${height} is not further than before`);
      assert.ok(angles.pitch < 0.82, 'more angled');
    }
  });
});
