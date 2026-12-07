import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { islandBlueprint } from '../island-design/island-blueprints.ts';
import type { IslandArchetype } from '../world-types.ts';
import { interiorsOf } from './interiors.ts';
import { INTERIOR_ENTER_RADIUS, INTERIOR_EXIT_RADIUS, updateVisibleInteriors } from './interior-visibility.ts';

void describe('lazy interior visibility', () => {
  for (const archetype of ['residential', 'power', 'water', 'farm', 'factory', 'forest'] as const satisfies readonly IslandArchetype[]) {
    void it(`${archetype} only activates nearby interiors and retains visibility through the hysteresis band`, () => {
      const rooms = interiorsOf(islandBlueprint(archetype));
      const first = rooms[0];
      assert.ok(first);
      const visible = new Set<string>();
      updateVisibleInteriors(rooms, visible, first.structure.x, first.structure.z, true);
      assert.ok(visible.has(first.structure.id));
      const between = INTERIOR_ENTER_RADIUS + (INTERIOR_EXIT_RADIUS - INTERIOR_ENTER_RADIUS) / 2;
      updateVisibleInteriors(rooms, visible, first.structure.x + between, first.structure.z, true);
      assert.ok(visible.has(first.structure.id), 'keeps an active room visible in the hysteresis band');
      updateVisibleInteriors(rooms, visible, first.structure.x + INTERIOR_EXIT_RADIUS + 0.02, first.structure.z, true);
      assert.ok(!visible.has(first.structure.id), 'hides after crossing the exit threshold');
      updateVisibleInteriors(rooms, visible, first.structure.x, first.structure.z, false);
      assert.equal(visible.size, 0, 'puzzle and non-exploration modes hide all detailed interiors');
    });
  }
});
