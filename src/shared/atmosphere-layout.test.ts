import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BELOW_BOARD_CEILING,
  cloudFootprint,
  cloudPositionAt,
  cloudTop,
  generateCloudPlacements,
  generateRockPlacements,
  isCloudSafe,
  maxCameraHorizontalReach,
  safeOuterRadius,
  type CloudPlacement,
} from './atmosphere-layout.ts';
import { BOARD_MIN_Y, BOARD_TOP_Y, CAMERA_LIMITS } from './camera-framing.ts';
import { CELL_SPACING, ISLAND_RADIUS } from './world-layout.ts';

const BOARD_HALF = CELL_SPACING + ISLAND_RADIUS + 0.6;

/** Segment / axis-aligned box intersection (slab test). */
function segmentHitsBox(
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number },
  min: { x: number; y: number; z: number },
  max: { x: number; y: number; z: number },
): boolean {
  let t0 = 0;
  let t1 = 1;
  for (const axis of ['x', 'y', 'z'] as const) {
    const d = b[axis] - a[axis];
    if (Math.abs(d) < 1e-9) {
      if (a[axis] < min[axis] || a[axis] > max[axis]) return false;
      continue;
    }
    let near = (min[axis] - a[axis]) / d;
    let far = (max[axis] - a[axis]) / d;
    if (near > far) [near, far] = [far, near];
    t0 = Math.max(t0, near);
    t1 = Math.min(t1, far);
    if (t0 > t1) return false;
  }
  return true;
}

void describe('atmosphere layout', () => {
  for (const density of [0.45, 0.75, 1]) {
    void it(`keeps every cloud out of the board's sight lines at density ${density}`, () => {
      const clouds = generateCloudPlacements('worldshift-atmosphere', density);
      assert.ok(clouds.length > 10, 'atmosphere should not be empty');
      for (const cloud of clouds) assert.ok(isCloudSafe(cloud), `unsafe cloud in layer ${cloud.layer}`);
    });
  }

  void it('never places a cloud at terrain height near the board', () => {
    for (const cloud of generateCloudPlacements('worldshift-atmosphere', 1)) {
      // Nothing (even below the board) sits inside the board footprint, where it would show through empty cells.
      assert.ok(cloud.radius - cloudFootprint(cloud) > BOARD_HALF, 'cloud under the board footprint');
      const atTerrainHeight = cloudTop(cloud) > BOARD_MIN_Y - 1;
      if (atTerrainHeight) assert.ok(cloud.radius - cloudFootprint(cloud) > safeOuterRadius());
    }
  });

  void it('keeps every cloud out of sight lines across the orbit range over time', () => {
    const clouds = generateCloudPlacements('worldshift-atmosphere', 1);
    const boardPoints = [
      { x: -BOARD_HALF, z: -BOARD_HALF },
      { x: BOARD_HALF, z: BOARD_HALF },
      { x: 0, z: 0 },
      { x: BOARD_HALF, z: -BOARD_HALF },
    ].flatMap((p) => [
      { ...p, y: BOARD_TOP_Y },
      { ...p, y: BOARD_MIN_Y },
    ]);
    for (let yawStep = 0; yawStep < 12; yawStep += 1) {
      for (const pitch of [CAMERA_LIMITS.pitchMin, 0.8, CAMERA_LIMITS.pitchMax]) {
        for (const distance of [12, 40, CAMERA_LIMITS.maxDistance]) {
          const yaw = (yawStep / 12) * Math.PI * 2;
          const eye = {
            x: Math.cos(pitch) * Math.sin(yaw) * distance,
            y: Math.sin(pitch) * distance,
            z: Math.cos(pitch) * Math.cos(yaw) * distance,
          };
          for (const time of [0, 120, 900]) {
            for (const cloud of clouds) {
              const c = cloudPositionAt(cloud, time);
              const r = cloudFootprint(cloud);
              const hy = cloudTop(cloud) - cloud.y;
              const min = { x: c.x - r, y: c.y - hy, z: c.z - r };
              const max = { x: c.x + r, y: c.y + hy, z: c.z + r };
              for (const target of boardPoints) {
                assert.ok(!segmentHitsBox(eye, target, min, max), `cloud ${cloud.layer} blocks the view`);
              }
            }
          }
        }
      }
    }
  });

  void it('rejects a cloud drifting across the board at terrain height', () => {
    const bad: CloudPlacement = {
      layer: 'horizon',
      radius: 20,
      angle: 0,
      y: 0,
      scale: 2,
      stretchY: 1,
      stretchZ: 1,
      yaw: 0,
      angularSpeed: 0.01,
      phase: 0,
    };
    assert.equal(isCloudSafe(bad), false);
    assert.equal(isCloudSafe({ ...bad, y: BELOW_BOARD_CEILING - 3 }), true);
  });

  void it('keeps distant rock formations away from the play area', () => {
    const rocks = generateRockPlacements('worldshift-atmosphere');
    assert.ok(rocks.length >= 4 && rocks.length <= 8, 'only a handful of distant silhouettes');
    for (const rock of rocks) {
      const horizontal = Math.hypot(rock.x, rock.z);
      assert.ok(horizontal > BOARD_HALF * 8, 'rock too close to the board');
      if (rock.y > BELOW_BOARD_CEILING) assert.ok(horizontal > maxCameraHorizontalReach());
    }
  });
});
