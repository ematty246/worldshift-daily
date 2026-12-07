import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { islandBlueprint } from '../island-design/island-blueprints.ts';
import type { IslandArchetype } from '../world-types.ts';
import { buildWalkWorld, clearance, walk } from './island-walk.ts';
import { collectibleLocations } from './collectible-locations.ts';

const archetypes: readonly IslandArchetype[] = ['residential', 'power', 'water', 'farm', 'factory', 'forest'];

void describe('exterior-only building exploration', () => {
  for (const archetype of archetypes) void it(`${archetype} keeps ordinary buildings solid and collectibles outdoors`, () => {
    const bp = islandBlueprint(archetype), world = buildWalkWorld(bp, 1234);
    assert.ok(world.boxes.some(box => bp.structures.some(s => s.id === box.id)), 'ordinary structures retain whole-building collision');
    assert.equal('interiorDoors' in world, false, 'no interactive ordinary door state exists');
    const structure = bp.structures.find(s => s.kind !== 'watchtower');
    assert.ok(structure);
    const p = { x: structure.x, z: structure.z };
    const before = clearance(world, p.x, p.z);
    assert.ok(before < 0, 'building interior footprint is blocked by its solid shell');
    walk(world, p, 0.1, 0);
    assert.ok(clearance(world, p.x, p.z) >= 0 || Math.hypot(p.x-structure.x,p.z-structure.z) >= Math.min(structure.width,structure.depth)/2, 'walker cannot enter the building');
    const locations = collectibleLocations(`island-${archetype}`, world);
    assert.ok(locations.length > 0);
    assert.ok(locations.every(location => location.environment === 'outdoor'));
    assert.equal(collectibleLocations(`island-${archetype}`, world), locations, 'cached outdoor registry is reused');
  });
});
