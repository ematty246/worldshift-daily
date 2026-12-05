import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createPuzzleState, normalizeRotation, type PuzzleIsland, type PuzzlePort, type PuzzleState } from './puzzle-engine.ts';
import type { PortDirection, PortFlow, ResourceType } from './resource-types.ts';
import { DEFAULT_RESOURCE_CONFIGURATION, validateResourceConfiguration, type IslandResourceProfile, type ResourceConfiguration } from './resource-model.ts';
import { diffSimulations, evaluateOutcome, simulateResources, type ResourceSimulationResult } from './resource-engine.ts';
import { SeededRandom } from './seeded-random.ts';
import { ISLAND_ARCHETYPES, type IslandArchetype, type Rotation } from './world-types.ts';

// ------------------------------------------------------------------ helpers

type Placement = readonly [IslandArchetype, number, number, Rotation?];

function board(placements: readonly Placement[], moveBudget = 10): PuzzleState {
  return createPuzzleState({
    id: 'test',
    seed: 'test',
    moveBudget,
    islands: placements.map(([archetype, row, col, rotation]) => ({ archetype, row, col, rotation: rotation ?? 0 })),
  });
}

const EMPTY_PROFILE: IslandResourceProfile = { requires: {}, bonus: {}, produces: {}, bootstrap: false, note: '' };

function config(overrides: Partial<Record<IslandArchetype, Partial<IslandResourceProfile>>>, base = DEFAULT_RESOURCE_CONFIGURATION): ResourceConfiguration {
  const islands = { ...base.islands };
  for (const archetype of ISLAND_ARCHETYPES) {
    const override = overrides[archetype];
    if (override) islands[archetype] = { ...EMPTY_PROFILE, ...islands[archetype], ...override };
  }
  return { id: 'custom', islands };
}

/** Synthetic island with a hand-made port layout (used where the real ports cannot express a case). */
function synthetic(archetype: IslandArchetype, row: number, col: number, ports: readonly [PortDirection, ResourceType, PortFlow][]): PuzzleIsland {
  const id = `island-${archetype}`;
  return {
    id,
    archetype,
    cell: { row, col },
    rotation: 0,
    ports: ports.map(([direction, resource, flow]): PuzzlePort => ({ id: `${id}:port-${direction}`, resource, localDirection: direction, flow })),
  };
}

function syntheticBoard(islands: readonly PuzzleIsland[]): PuzzleState {
  return { puzzleId: 'synthetic', seed: 'synthetic', gridSize: 3, moveBudget: 10, initialIslands: islands, islands, history: [] };
}

function island(result: ResourceSimulationResult, archetype: IslandArchetype) {
  const report = result.islands.find((r) => r.archetype === archetype);
  assert.ok(report, `no report for ${archetype}`);
  return report;
}

/** Invariants every simulation must satisfy, whatever the board. */
function assertInvariants(puzzle: PuzzleState, cfg: ResourceConfiguration, result: ResourceSimulationResult): void {
  assert.ok(result.restorationPercent >= 0 && result.restorationPercent <= 100);
  assert.equal(result.restorationPercent === 100, result.fullyRestored, '100% exactly when fully restored');
  for (const entry of result.ledger) assert.ok(entry.allocated <= entry.produced, `conservation for ${entry.resource}`);
  const operational = new Set(result.islands.filter((r) => r.operational).map((r) => r.islandId));
  const keys = new Set<string>();
  for (const flow of result.flows) {
    assert.ok(operational.has(flow.fromIsland), 'only operational producers deliver');
    assert.ok(!keys.has(flow.connectionId), 'a bridge carries at most one flow');
    keys.add(flow.connectionId);
    if (flow.purpose === 'bonus') assert.ok(operational.has(flow.toIsland), 'bonus inputs only reach operational islands');
    if (flow.purpose === 'partial') assert.ok(!operational.has(flow.toIsland), 'partial deliveries only reach inactive islands');
  }
  // Per producer and resource, deliveries never exceed capacity.
  for (const report of result.islands) {
    for (const [resource, units] of Object.entries(report.supplied)) {
      const capacity = cfg.islands[report.archetype].produces[resource as ResourceType] ?? 0;
      assert.ok((units ?? 0) <= capacity, `${report.islandId} oversupplies ${resource}`);
    }
  }
  for (const report of result.islands) {
    if (!report.operational) {
      assert.equal(report.stage, null);
      assert.ok(report.state === 'dormant' || report.state === 'recovering');
      continue;
    }
    assert.ok(report.state === 'operational' || report.state === 'flourishing');
    const profile = cfg.islands[report.archetype];
    for (const [resource, need] of Object.entries(profile.requires)) {
      const got = result.flows.filter((f) => f.toIsland === report.islandId && f.resource === resource && f.purpose === 'mandatory').length;
      assert.ok(got >= (need ?? 0), `${report.islandId} active without ${resource}`);
    }
    if (!profile.bootstrap) assert.ok((report.stage ?? 0) >= 1);
  }
  assert.equal(result.operationalCount, operational.size);
  assert.ok(puzzle.islands.length === result.islands.length);
}

// --------------------------------------------------------------------- tests

void describe('resource configuration', () => {
  void it('is valid against the real port metadata', () => {
    assert.deepEqual(validateResourceConfiguration(DEFAULT_RESOURCE_CONFIGURATION), []);
  });

  void it('rejects self-dependency, missing bootstraps and impossible ports', () => {
    const selfish = config({ power: { requires: { electricity: 1 }, bootstrap: false } });
    assert.ok(validateResourceConfiguration(selfish).some((p) => p.includes('requires its own output')));
    const noBoot = config({ power: { bootstrap: false, requires: { materials: 1 } }, forest: { bootstrap: false, requires: { water: 1 } } });
    assert.ok(validateResourceConfiguration(noBoot).some((p) => p.includes('bootstrap')));
    const portless = config({ farm: { requires: { electricity: 1 } } });
    assert.ok(validateResourceConfiguration(portless).some((p) => p.includes('no port')));
  });
});

void describe('bootstrap and delivery', () => {
  void it('a bootstrap island is operational alone and produces without inputs', () => {
    const result = simulateResources(board([['power', 1, 1]]), DEFAULT_RESOURCE_CONFIGURATION);
    const power = island(result, 'power');
    assert.equal(power.operational, true);
    assert.equal(power.stage, 0);
    assert.equal(power.production.electricity, 2);
    assert.deepEqual(result.flows, []);
  });

  void it('delivers along a matched output-to-input bridge and activates the consumer', () => {
    // Aquafall's power input faces south at rotation 0; Voltspire turned once points an output north.
    const puzzle = board([
      ['water', 0, 0, 0],
      ['power', 1, 0, 1],
    ]);
    const result = simulateResources(puzzle, DEFAULT_RESOURCE_CONFIGURATION);
    assert.equal(island(result, 'water').operational, true);
    assert.equal(island(result, 'water').stage, 1);
    assert.deepEqual(
      result.flows.map((f) => [f.resource, f.fromIsland, f.toIsland, f.purpose]),
      [['electricity', 'island-power', 'island-water', 'mandatory']],
    );
    assert.equal(result.connections[0]?.state, 'delivering');
    assertInvariants(puzzle, DEFAULT_RESOURCE_CONFIGURATION, result);
  });

  void it('an inactive producer supplies nothing, and its bridge is awaiting supply', () => {
    // Aquafall (unpowered) faces Harvest's water input; neither can operate.
    const puzzle = board([
      ['water', 1, 0, 0],
      ['farm', 1, 1, 3],
    ]);
    const result = simulateResources(puzzle, DEFAULT_RESOURCE_CONFIGURATION);
    assert.equal(island(result, 'water').operational, false);
    assert.equal(island(result, 'farm').state, 'dormant');
    assert.deepEqual(result.flows, []);
    assert.equal(result.connections.find((c) => c.resource === 'water')?.state, 'awaiting_supply');
  });

  void it('a mismatched bridge never carries resources', () => {
    const puzzle = createPuzzleState({
      id: 't',
      seed: 't',
      islands: [
        { archetype: 'water', row: 1, col: 0 },
        { archetype: 'factory', row: 1, col: 1 },
      ],
    });
    const result = simulateResources(puzzle, DEFAULT_RESOURCE_CONFIGURATION);
    assert.equal(result.connections[0]?.state, 'resource_mismatch');
    assert.deepEqual(result.flows, []);
  });

  void it('a flow conflict (two inputs facing) never carries resources', () => {
    const puzzle = createPuzzleState({
      id: 't',
      seed: 't',
      islands: [
        { archetype: 'factory', row: 1, col: 1 },
        { archetype: 'farm', row: 2, col: 1 },
      ],
    });
    const result = simulateResources(puzzle, DEFAULT_RESOURCE_CONFIGURATION);
    assert.equal(result.connections[0]?.state, 'flow_conflict');
    assert.deepEqual(result.flows, []);
  });
});

/** Forge powered by electricity: used where a test needs two power consumers. */
const POWERED_FORGE = config({ factory: { requires: { electricity: 1 }, bonus: {} } });

void describe('allocation under scarcity', () => {
  // Voltspire in the centre feeds Aquafall (west) and Forge (south) through its two outputs.
  const contested: Placement[] = [
    ['power', 1, 1, 0],
    ['water', 1, 0, 3],
    ['factory', 2, 1, 0],
  ];

  void it('with enough supply both consumers activate', () => {
    const result = simulateResources(board(contested), POWERED_FORGE);
    assert.equal(island(result, 'water').operational, true);
    assert.equal(island(result, 'factory').operational, true);
  });

  void it('with one unit, exactly one consumer activates, chosen by the fixed priority, and the other bridge reports insufficient supply', () => {
    const scarce = config({ power: { produces: { electricity: 1 } } }, POWERED_FORGE);
    const puzzle = board(contested);
    const result = simulateResources(puzzle, scarce);
    assert.equal(island(result, 'water').operational, true, 'Aquafall ranks before Forge');
    assert.equal(island(result, 'factory').operational, false);
    const ledger = result.ledger.find((l) => l.resource === 'electricity');
    assert.deepEqual([ledger?.produced, ledger?.allocated], [1, 1]);
    const forgeLink = result.connections.find((c) => c.to === 'island-factory');
    assert.equal(forgeLink?.state, 'insufficient_supply');
    assertInvariants(puzzle, scarce, result);
  });

  void it('prefers the allocation that restores more islands over island priority', () => {
    // Forge also feeds Haven (materials). Powering Forge restores two islands; powering Aquafall only one.
    const scarce = config({ power: { produces: { electricity: 1 } }, residential: { requires: { materials: 1 }, bonus: {} } }, POWERED_FORGE);
    const puzzle = board([...contested, ['residential', 2, 2, 2]]);
    const result = simulateResources(puzzle, scarce);
    assert.equal(island(result, 'factory').operational, true);
    assert.equal(island(result, 'residential').operational, true);
    assert.equal(island(result, 'water').operational, false);
    assert.deepEqual(result.stages, [['island-power'], ['island-factory'], ['island-residential']]);
    assertInvariants(puzzle, scarce, result);
  });

  void it('is identical however the islands are listed', () => {
    const scarce = config({ power: { produces: { electricity: 1 } } }, POWERED_FORGE);
    const puzzle = board(contested);
    const shuffled: PuzzleState = { ...puzzle, islands: [...puzzle.islands].reverse() };
    assert.deepEqual(simulateResources(shuffled, scarce), simulateResources(puzzle, scarce));
  });
});

void describe('bidirectional ports', () => {
  void it('flow runs from the side that produces to the side that needs it', () => {
    // Verdantia's two-way ecology port (west) faces Aquafall's two-way ecology port (turned to face east).
    const cfg = config({ water: { requires: { ecology: 1 }, bonus: {} } });
    const puzzle = board([
      ['water', 0, 0, 2],
      ['forest', 0, 1, 0],
    ]);
    const result = simulateResources(puzzle, cfg);
    assert.deepEqual(
      result.flows.map((f) => [f.fromIsland, f.toIsland, f.resource]),
      [['island-forest', 'island-water', 'ecology']],
    );
    assert.equal(island(result, 'water').operational, true);
  });

  void it('a two-way port with no demand on the other side stays idle', () => {
    const puzzle = board([
      ['water', 0, 0, 2],
      ['forest', 0, 1, 0],
    ]);
    const result = simulateResources(puzzle, DEFAULT_RESOURCE_CONFIGURATION);
    // Aquafall wants ecology only as a bonus, and it is not operational, so nothing moves.
    assert.deepEqual(result.flows, []);
    assert.equal(result.connections[0]?.state, 'idle');
  });
});

void describe('circular dependencies', () => {
  // A 2x2 loop: each island needs the resource produced by the previous one.
  const loopPorts = (): PuzzleIsland[] => [
    synthetic('power', 0, 0, [
      ['east', 'electricity', 'output'],
      ['south', 'materials', 'input'],
    ]),
    synthetic('water', 0, 1, [
      ['west', 'electricity', 'input'],
      ['south', 'water', 'output'],
    ]),
    synthetic('factory', 1, 1, [
      ['north', 'water', 'input'],
      ['west', 'food', 'output'],
    ]),
    synthetic('farm', 1, 0, [
      ['east', 'food', 'input'],
      ['north', 'materials', 'output'],
    ]),
  ];
  const loopConfig = config({
    power: { requires: { materials: 1 }, produces: { electricity: 1 }, bootstrap: false, bonus: {} },
    water: { requires: { electricity: 1 }, produces: { water: 1 }, bonus: {} },
    factory: { requires: { water: 1 }, produces: { food: 1 }, bonus: {} },
    farm: { requires: { food: 1 }, produces: { materials: 1 }, bonus: {} },
  });

  void it('a cycle with no external source stays entirely inactive (no self-supporting loop)', () => {
    const puzzle = syntheticBoard(loopPorts());
    const result = simulateResources(puzzle, loopConfig);
    assert.equal(result.operationalCount, 0);
    assert.deepEqual(result.flows, []);
    for (const report of result.islands) assert.equal(report.state, 'dormant');
    assertInvariants(puzzle, loopConfig, result);
  });

  void it('the same cycle activates when a bootstrap legitimately supplies one link', () => {
    const islands = loopPorts();
    // Voltspire may also take materials from a bootstrap forest to its west... modelled on its north side.
    const power = islands[0];
    assert.ok(power);
    const fed: PuzzleIsland = { ...power, ports: [...power.ports, { id: 'island-power:port-north', resource: 'materials', localDirection: 'north', flow: 'input' }] };
    const boot = synthetic('forest', -1, 0, [['south', 'materials', 'output']]);
    // Move the whole loop down a row so the bootstrap fits on the board.
    const shift = (i: PuzzleIsland): PuzzleIsland => ({ ...i, cell: { row: i.cell.row + 1, col: i.cell.col } });
    const puzzle = syntheticBoard([shift(fed), ...islands.slice(1).map(shift), shift(boot)]);
    const cfg = config({ forest: { requires: {}, produces: { materials: 1 }, bootstrap: true, bonus: {} } }, loopConfig);
    const result = simulateResources(puzzle, cfg);
    assert.equal(result.operationalCount, 5);
    assert.deepEqual(result.stages, [['island-forest'], ['island-power'], ['island-water'], ['island-factory'], ['island-farm']]);
    // The farm's materials reach Voltspire as an idle loop-back: needed once, never counted twice.
    assert.equal(result.flows.filter((f) => f.toIsland === 'island-power').length, 1);
    assertInvariants(puzzle, cfg, result);
  });
});

void describe('restoration states and shutdown', () => {
  void it('recovering means some but not all mandatory inputs arrive', () => {
    // Haven gets materials from a powered Forge but no food.
    const puzzle = board([
      ['power', 0, 1, 0],
      ['factory', 1, 1, 0],
      ['residential', 1, 2, 2],
    ]);
    const result = simulateResources(puzzle, POWERED_FORGE);
    assert.equal(island(result, 'factory').operational, true);
    const haven = island(result, 'residential');
    assert.equal(haven.state, 'recovering');
    assert.deepEqual(haven.unmet, { electricity: 1, food: 1 });
    assert.equal(result.flows.find((f) => f.toIsland === 'island-residential')?.purpose, 'partial');
    assert.ok(haven.points > 0 && haven.points < 120);
  });

  void it('removing the power source shuts down everything downstream (shutdown cascade)', () => {
    const on = board([
      ['power', 0, 1, 0],
      ['factory', 1, 1, 0],
      ['residential', 1, 2, 2],
    ]);
    const off = board([
      ['power', 0, 0, 0],
      ['factory', 1, 1, 0],
      ['residential', 1, 2, 2],
    ]);
    const before = simulateResources(on, POWERED_FORGE);
    const after = simulateResources(off, POWERED_FORGE);
    const change = diffSimulations(before, after);
    assert.deepEqual(change.deactivated, ['island-factory']);
    assert.ok(change.flowsStopped.length >= 2);
    assert.ok(change.percentDelta < 0);
    assert.equal(island(after, 'residential').state, 'dormant');
  });
});

void describe('property checks on random boards', () => {
  void it('every invariant holds on 400 seeded random six-island boards, deterministically', () => {
    const rng = new SeededRandom('phase-4a-properties');
    let fully = 0;
    for (let n = 0; n < 400; n += 1) {
      const cells = Array.from({ length: 9 }, (_, i) => i);
      for (let i = cells.length - 1; i > 0; i -= 1) {
        const j = rng.int(0, i);
        const tmp = cells[i] ?? 0;
        cells[i] = cells[j] ?? 0;
        cells[j] = tmp;
      }
      const puzzle = board(ISLAND_ARCHETYPES.map((archetype, i): Placement => [archetype, Math.floor((cells[i] ?? 0) / 3), (cells[i] ?? 0) % 3, normalizeRotation(rng.int(0, 3))]));
      const result = simulateResources(puzzle, DEFAULT_RESOURCE_CONFIGURATION);
      assertInvariants(puzzle, DEFAULT_RESOURCE_CONFIGURATION, result);
      assert.ok(result.diagnostics.candidateSetsEvaluated <= 16, 'bounded search: 4 non-bootstrap islands give at most 16 sets');
      assert.deepEqual(simulateResources(puzzle, DEFAULT_RESOURCE_CONFIGURATION), result);
      if (result.fullyRestored) fully += 1;
      if (result.fullyRestored) assert.equal(evaluateOutcome(puzzle, result), 'restored');
    }
    assert.ok(fully < 400, 'random boards are not trivially restored');
  });

  void it('never mutates the puzzle state', () => {
    const puzzle = board([
      ['power', 0, 1, 0],
      ['factory', 1, 1, 0],
    ]);
    const before = JSON.stringify(puzzle);
    simulateResources(puzzle, DEFAULT_RESOURCE_CONFIGURATION);
    assert.equal(JSON.stringify(puzzle), before);
  });
});
