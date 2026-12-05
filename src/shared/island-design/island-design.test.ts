import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ARCHETYPE_DEFINITIONS, ISLAND_RADIUS, cellToWorld, worldDirectionOf } from '../world-layout.ts';
import { ISLAND_ARCHETYPES, RESTORATION_STATES, type Rotation } from '../world-types.ts';
import type { PortDirection } from '../resource-types.ts';
import { BOARD_TOP_Y } from '../camera-framing.ts';
import { WATCHTOWER_TOP_LIMIT } from './watchtower.ts';
import { islandBlueprint } from './island-blueprints.ts';
import { NAV_SAFE_MARGIN, activeBays, distanceToFootprint, validateBlueprint } from './blueprint-validation.ts';
import {
  AQUAFALL_SPILL_ANGLE,
  PORT_BAY_CENTERS,
  PORT_BAY_CLEARANCE,
  PORT_BAY_RADIUS,
  TERRAIN_DESIGNS,
  createIslandShape,
  surfaceHeight,
  worstCaseRadius,
} from './island-terrain.ts';
import { headingToWorld, islandToWorld, worldToIsland } from './island-space.ts';
import { DECORATION_DENSITY, DETAIL_TIERS, VISIBLE_DETAIL, isDetailVisible } from './detail-levels.ts';
import { CALM_WEATHER, DEFAULT_LIGHTING, wetSurface } from './environment.ts';
import { EMISSIVE_GROUPS } from './blueprint-types.ts';
import { cropOf } from './blueprints/harvest.ts';

const ROTATIONS: readonly Rotation[] = [0, 1, 2, 3];
const LOCAL_DIRECTION: Readonly<Record<PortDirection, { x: number; z: number }>> = {
  north: { x: 0, z: -1 },
  east: { x: 1, z: 0 },
  south: { x: 0, z: 1 },
  west: { x: -1, z: 0 },
};

void describe('Phase 7A island blueprints', () => {
  for (const archetype of ISLAND_ARCHETYPES) {
    void describe(archetype, () => {
      const bp = islandBlueprint(archetype);

      void it('passes every layout, water, navigation and anchor rule', () => {
        assert.deepEqual(validateBlueprint(bp), []);
      });

      void it('is seed independent and cached, so metadata always matches the geometry', () => {
        assert.equal(islandBlueprint(archetype), bp);
        assert.equal(bp.archetype, archetype);
        assert.equal(bp.terrain, TERRAIN_DESIGNS[archetype]);
      });

      void it('keeps every port bay flat and free of structures, so ports and bridges are unchanged', () => {
        for (const port of ARCHETYPE_DEFINITIONS[archetype].ports) {
          const bay = PORT_BAY_CENTERS.find((b) => b.direction === port.direction);
          assert.ok(bay, port.direction);
          assert.ok(Math.abs(surfaceHeight(bp.terrain, bay.x, bay.z)) < 1e-9, `${port.direction} bay is level`);
          for (const s of bp.structures) {
            assert.ok(distanceToFootprint(s, bay.x, bay.z) > PORT_BAY_CLEARANCE * 0.5, `${s.id} stays out of the ${port.direction} bay`);
          }
        }
        assert.equal(activeBays(archetype).length, ARCHETYPE_DEFINITIONS[archetype].ports.length);
      });

      void it('keeps structures on the island and below the board camera ceiling', () => {
        for (const s of bp.structures) {
          assert.ok(Math.hypot(s.x, s.z) < ISLAND_RADIUS, s.id);
          assert.ok(s.y + s.height <= (s.kind === 'watchtower' ? WATCHTOWER_TOP_LIMIT : BOARD_TOP_Y), `${s.id} height`);
        }
      });

      void it('publishes walkable navigation inside the safe area', () => {
        const nav = bp.navigation;
        assert.ok(nav.paths.length >= 3, 'has paths');
        assert.ok(nav.paths.some((p) => p.kind === 'pedestrian'), 'has pedestrian paths');
        assert.ok(nav.paths.some((p) => p.kind === 'wildlife'), 'has wildlife paths');
        assert.ok(nav.spawns.length > 0 && nav.activities.length > 0 && nav.gatherings.length > 0);
        for (const path of nav.paths) {
          for (const p of path.points) {
            const shape = worstCaseRadius(bp.terrain, Math.atan2(p.z, p.x));
            assert.ok(Math.hypot(p.x, p.z) <= shape * NAV_SAFE_MARGIN + 0.35, `${path.id} stays on the island`);
          }
        }
        for (const spawn of nav.spawns) assert.ok(Math.abs(spawn.position.y - surfaceHeight(bp.terrain, spawn.position.x, spawn.position.z)) < 1e-9, `${spawn.id} sits on the ground`);
      });

      void it('gives every entrance-bearing building an entrance anchor and obstacle', () => {
        for (const s of bp.structures.filter((x) => x.entrance)) {
          assert.ok(bp.navigation.entrances.some((e) => e.structureId === s.id), `${s.id} entrance`);
        }
        for (const s of bp.structures) assert.ok(bp.navigation.obstacles.some((o) => o.id === s.id), `${s.id} obstacle`);
      });

      void it('prepares lighting, effect, cinematic and audio anchors for later phases', () => {
        assert.ok(bp.lights.length > 0);
        for (const light of bp.lights) assert.ok(EMISSIVE_GROUPS.includes(light.group), light.id);
        for (const effect of bp.effects) assert.ok(Math.hypot(effect.position.x, effect.position.z) <= bp.effectBounds.radius, effect.id);
        assert.ok(bp.cinematic.landmarks.length > 0);
        for (const id of bp.cinematic.landmarks) assert.ok(bp.structures.some((s) => s.id === id), id);
        assert.ok(bp.cinematic.reveal.length > 0 && bp.cinematic.celebration.length > 0);
        assert.ok(bp.audio.length > 0);
      });

      void it('connects every water course and pipe to real bodies or ports', () => {
        const ids = new Set(bp.water.bodies.map((b) => b.id));
        for (const c of bp.water.courses) {
          assert.ok(ids.has(c.from) && ids.has(c.to), c.id);
          for (let i = 1; i < c.points.length; i += 1) {
            const a = c.points[i - 1];
            const b = c.points[i];
            assert.ok(a && b && b.y <= a.y + 1e-9, `${c.id} never flows uphill`);
          }
        }
        for (const p of bp.water.pipes) {
          for (const end of [p.from, p.to]) assert.ok(ids.has(end) || end.startsWith('port:'), `${p.id} → ${end}`);
        }
      });

      void it('produces perimeters that never shrink inside the validated worst case', () => {
        for (const seed of [1, 7, 42, 1234, 99991, 2 ** 31 - 1]) {
          const shape = createIslandShape(bp.terrain, seed);
          for (let i = 0; i < 64; i += 1) {
            const theta = (i / 64) * Math.PI * 2;
            assert.ok(shape.radiusAt(theta) >= worstCaseRadius(bp.terrain, theta) - 1e-9);
          }
          for (const bay of PORT_BAY_CENTERS) {
            assert.ok(Math.abs(shape.radiusAt(Math.atan2(bay.z, bay.x)) - Math.hypot(bay.x, bay.z) / 0.9) < 1e-9, 'port anchor stays exact');
          }
        }
      });
    });
  }
});

void describe('Aquafall waterfall system', () => {
  const bp = islandBlueprint('water');
  const body = (id: string) => {
    const found = bp.water.bodies.find((b) => b.id === id);
    assert.ok(found, id);
    return found;
  };

  void it('falls from the reservoir through the mid pool into a basin built into the cliff', () => {
    const reservoir = body('reservoir');
    const mid = body('mid-pool');
    const basin = body('lower-basin');
    assert.ok(reservoir.level > mid.level && mid.level > basin.level);
    assert.equal(basin.inCliff, true);
    assert.ok(bp.water.courses.some((c) => c.from === 'reservoir' && c.to === 'mid-pool'));
    assert.ok(bp.water.courses.some((c) => c.from === 'mid-pool' && c.to === 'lower-basin'));
  });

  void it('never pours water into empty space: every course ends inside its target body', () => {
    for (const c of bp.water.courses) {
      const target = body(c.to);
      const end = c.points[c.points.length - 1];
      assert.ok(end);
      assert.ok(Math.hypot(end.x - target.x, end.z - target.z) <= target.radius, `${c.id} lands in ${c.to}`);
      assert.ok(Math.abs(end.y - target.level) < 0.02, `${c.id} meets the surface`);
    }
  });

  void it('tucks the lower basin against the cliff at the calm spill angle', () => {
    const basin = body('lower-basin');
    const angle = Math.atan2(basin.z, basin.x);
    assert.ok(Math.abs(Math.atan2(Math.sin(angle - AQUAFALL_SPILL_ANGLE), Math.cos(angle - AQUAFALL_SPILL_ANGLE))) < 0.05);
    const rim = createIslandShape(bp.terrain, 12345).radiusAt(AQUAFALL_SPILL_ANGLE);
    assert.ok(Math.hypot(basin.x, basin.z) - basin.radius < rim, 'basin overlaps the cliff face');
    assert.ok(basin.level < 0, 'basin hangs below the turf');
  });

  void it('recirculates the basin back to the reservoir through visible pipes and a pump', () => {
    const loop = bp.water.pipes.find((p) => p.from === 'lower-basin' && p.to === 'reservoir');
    assert.ok(loop, 'recirculation pipe');
    assert.ok(bp.structures.some((s) => s.kind === 'pump-house'));
    const start = loop.points[0];
    const end = loop.points[loop.points.length - 1];
    assert.ok(start && end && end.y > start.y, 'pipe climbs back up');
  });

  void it('exposes waterfall and splash effect anchors', () => {
    assert.ok(bp.effects.some((e) => e.kind === 'waterfall'));
    assert.ok(bp.effects.some((e) => e.kind === 'splash'));
    assert.ok(bp.audio.some((a) => a.kind === 'waterfall'));
  });
});

void describe('island-local transforms', () => {
  const cell = { col: 2, row: 0 };

  void it('round-trips island-local points through every rotation', () => {
    for (const rotation of ROTATIONS) {
      const p = { x: 0.73, y: 0.4, z: -1.21 };
      const back = worldToIsland(islandToWorld(p, cell, rotation), cell, rotation);
      assert.ok(Math.abs(back.x - p.x) < 1e-9 && Math.abs(back.z - p.z) < 1e-9 && back.y === p.y);
    }
  });

  void it('agrees with gameplay port rotation, so anchors stay aligned when islands turn', () => {
    const centre = cellToWorld(cell);
    for (const archetype of ISLAND_ARCHETYPES) {
      for (const port of ARCHETYPE_DEFINITIONS[archetype].ports) {
        const local = LOCAL_DIRECTION[port.direction];
        for (const rotation of ROTATIONS) {
          const world = islandToWorld({ x: local.x * PORT_BAY_RADIUS, y: 0, z: local.z * PORT_BAY_RADIUS }, cell, rotation);
          const expected = LOCAL_DIRECTION[worldDirectionOf({ id: 'p', localDirection: port.direction, resource: port.resource, flow: port.flow, status: 'inactive' }, rotation)];
          assert.ok(Math.abs((world.x - centre.x) / PORT_BAY_RADIUS - expected.x) < 1e-9);
          assert.ok(Math.abs((world.z - centre.z) / PORT_BAY_RADIUS - expected.z) < 1e-9);
        }
      }
    }
  });

  void it('rotates headings with the island', () => {
    assert.equal(headingToWorld(0.3, 0), 0.3);
    assert.ok(Math.abs(headingToWorld(0.3, 1) - (0.3 - Math.PI / 2)) < 1e-12);
  });
});

void describe('graphics quality, restoration and environment hooks', () => {
  void it('nests detail tiers so higher quality only ever adds decoration', () => {
    assert.deepEqual(VISIBLE_DETAIL.low, ['core']);
    for (const tier of DETAIL_TIERS) {
      if (isDetailVisible(tier, 'low')) assert.ok(isDetailVisible(tier, 'medium'));
      if (isDetailVisible(tier, 'medium')) assert.ok(isDetailVisible(tier, 'high'));
      assert.ok(isDetailVisible(tier, 'high'));
    }
    assert.ok(DECORATION_DENSITY.low < DECORATION_DENSITY.medium && DECORATION_DENSITY.medium <= DECORATION_DENSITY.high);
  });

  void it('keeps the four restoration states the visuals respond to', () => {
    assert.deepEqual([...RESTORATION_STATES], ['dormant', 'recovering', 'operational', 'flourishing']);
  });

  void it('defaults lighting to the existing look and leaves dry surfaces unchanged', () => {
    assert.equal(DEFAULT_LIGHTING.sunIntensity, 2.45);
    assert.equal(DEFAULT_LIGHTING.emissiveBoost, 1);
    assert.deepEqual(wetSurface(0.8, CALM_WEATHER.wetness), { roughness: 0.8, darken: 1 });
    const wet = wetSurface(0.8, 1);
    assert.ok(wet.roughness < 0.8 && wet.darken < 1);
    assert.deepEqual(wetSurface(0.8, 5), wet, 'wetness is clamped');
  });

  void it('parses crop kinds from field structures', () => {
    assert.equal(cropOf('field:wheat'), 'wheat');
    assert.equal(cropOf('barn'), null);
    const farm = islandBlueprint('farm');
    const crops = new Set(farm.structures.map((s) => cropOf(s.kind)).filter((c) => c !== null));
    assert.ok(crops.size >= 5, 'several different crop types');
  });
});
