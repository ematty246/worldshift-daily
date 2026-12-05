import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ARCHETYPE_DEFINITIONS,
  GRID_SIZE,
  cellToWorld,
  createFoundationWorld,
  isCellInGrid,
  validateWorld,
  worldDirectionOf,
} from './world-layout.ts';
import { ISLAND_ARCHETYPES, RESTORATION_STATES } from './world-types.ts';
import { PORT_DIRECTIONS, RESOURCE_TYPES, oppositeDirection, rotateDirection } from './resource-types.ts';

void describe('foundation world', () => {
  const world = createFoundationWorld();

  void it('creates all six archetypes exactly once', () => {
    assert.equal(world.islands.length, 6);
    const archetypes = world.islands.map((island) => island.archetype).sort();
    assert.deepEqual(archetypes, [...ISLAND_ARCHETYPES].sort());
  });

  void it('uses unique island and port ids', () => {
    const ids = world.islands.map((island) => island.id);
    assert.equal(new Set(ids).size, ids.length);
    const portIds = world.islands.flatMap((island) => island.ports.map((port) => port.id));
    assert.equal(new Set(portIds).size, portIds.length);
  });

  void it('places islands on valid, distinct cells with three empty anchors', () => {
    for (const island of world.islands) assert.ok(isCellInGrid(island.cell), island.id);
    const keys = world.islands.map((island) => `${island.cell.row},${island.cell.col}`);
    assert.equal(new Set(keys).size, keys.length);
    assert.equal(world.emptyCells.length, GRID_SIZE * GRID_SIZE - 6);
    for (const cell of world.emptyCells) assert.ok(!keys.includes(`${cell.row},${cell.col}`));
  });

  void it('passes full validation', () => {
    assert.deepEqual(validateWorld(world), []);
  });

  void it('detects overlapping islands', () => {
    const broken = createFoundationWorld();
    const [first, second] = broken.islands;
    assert.ok(first && second);
    second.cell = { ...first.cell };
    assert.ok(validateWorld(broken).some((problem) => problem.includes('occupied twice')));
  });

  void it('has valid port metadata on every island', () => {
    for (const island of world.islands) {
      assert.ok(island.ports.length >= 2, `${island.id} needs ports`);
      assert.equal(island.ports.length, ARCHETYPE_DEFINITIONS[island.archetype].ports.length);
      for (const port of island.ports) {
        assert.ok(RESOURCE_TYPES.includes(port.resource));
        assert.ok(PORT_DIRECTIONS.includes(port.localDirection));
        assert.ok(port.id.startsWith(island.id));
      }
    }
  });

  void it('starts every island dormant and supports all four restoration states', () => {
    assert.deepEqual([...RESTORATION_STATES], ['dormant', 'recovering', 'operational', 'flourishing']);
    for (const island of world.islands) assert.equal(island.restoration, 'dormant');
  });

  void it('is reproducible for the same seed and differs for another seed', () => {
    const again = createFoundationWorld();
    assert.deepEqual(again, world);
    const other = createFoundationWorld('another-day');
    assert.notDeepEqual(
      other.islands.map((island) => island.seed),
      world.islands.map((island) => island.seed),
    );
  });
});

void describe('grid geometry', () => {
  void it('centres the grid on the origin', () => {
    const centre = cellToWorld({ row: 1, col: 1 });
    assert.equal(centre.x, 0);
    assert.equal(centre.z, 0);
    const north = cellToWorld({ row: 0, col: 1 });
    assert.ok(north.z < 0, 'row 0 is north (−Z)');
  });

  void it('rotates port directions clockwise', () => {
    assert.equal(rotateDirection('north', 1), 'east');
    assert.equal(rotateDirection('west', 1), 'north');
    assert.equal(rotateDirection('east', -1), 'north');
    assert.equal(oppositeDirection('south'), 'north');
    const port = createFoundationWorld().islands[0]?.ports[0];
    assert.ok(port);
    assert.equal(worldDirectionOf(port, 2), oppositeDirection(port.localDirection));
  });
});
