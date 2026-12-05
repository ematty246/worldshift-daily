import { hashString, mixSeed } from './seeded-random.ts';
import {
  PORT_DIRECTIONS,
  RESOURCE_TYPES,
  PORT_FLOWS,
  PORT_STATUSES,
  rotateDirection,
  type PortDirection,
} from './resource-types.ts';
import {
  ISLAND_ARCHETYPES,
  RESTORATION_STATES,
  type ArchetypeDefinition,
  type GridCell,
  type IslandArchetype,
  type IslandState,
  type PortSpec,
  type Rotation,
  type WorldState,
} from './world-types.ts';

export const GRID_SIZE = 3;
export const MOVE_BUDGET = 10;

/** Distance between neighbouring cell centres in world units. */
export const CELL_SPACING = 6.6;
/** Nominal island radius at the cardinal edges. All archetypes share this footprint. */
export const ISLAND_RADIUS = 2.35;
/** Distance from island centre to a port attachment point. */
export const PORT_RADIUS = ISLAND_RADIUS + 0.12;

export const ARCHETYPE_DEFINITIONS: Readonly<Record<IslandArchetype, ArchetypeDefinition>> = {
  residential: {
    archetype: 'residential',
    name: 'Haven',
    title: 'Residential District',
    purpose: 'Shelters the population and draws on every network.',
    description:
      'Terraced cottages around a shared plaza. When the grid returns, windows warm, streetlights wake and the gardens bloom again.',
    ports: [
      { resource: 'electricity', direction: 'north', flow: 'input' },
      { resource: 'water', direction: 'west', flow: 'input' },
      { resource: 'food', direction: 'south', flow: 'input' },
      { resource: 'materials', direction: 'east', flow: 'input' },
    ],
  },
  power: {
    archetype: 'power',
    name: 'Voltspire',
    title: 'Renewable Power Station',
    purpose: 'Generates clean electricity from wind and sun.',
    description:
      'Wind turbines, tilted solar arrays and a battery hall feed a compact substation. Restored, its rotors spin up and conduits glow amber.',
    ports: [
      { resource: 'electricity', direction: 'west', flow: 'output' },
      { resource: 'electricity', direction: 'south', flow: 'output' },
      { resource: 'materials', direction: 'east', flow: 'input' },
    ],
  },
  water: {
    archetype: 'water',
    name: 'Aquafall',
    title: 'Water Works',
    purpose: 'Collects, purifies and distributes fresh water.',
    description:
      'A spring-fed reservoir spills over the edge into the sky. Pumps, filters and tanks clear the water and push it down the pipes.',
    ports: [
      { resource: 'water', direction: 'north', flow: 'output' },
      { resource: 'water', direction: 'east', flow: 'output' },
      { resource: 'electricity', direction: 'south', flow: 'input' },
      { resource: 'ecology', direction: 'west', flow: 'bidirectional' },
    ],
  },
  farm: {
    archetype: 'farm',
    name: 'Harvest',
    title: 'Agricultural Terraces',
    purpose: 'Grows the food that keeps civilisation fed.',
    description:
      'Wheat, greens and orchard rows around a barn, silo and greenhouse. Water revives the irrigation channels and the fields turn green.',
    ports: [
      { resource: 'water', direction: 'north', flow: 'input' },
      { resource: 'food', direction: 'east', flow: 'output' },
      { resource: 'food', direction: 'west', flow: 'output' },
      { resource: 'ecology', direction: 'south', flow: 'input' },
    ],
  },
  factory: {
    archetype: 'factory',
    name: 'Forge',
    title: 'Fabrication Works',
    purpose: 'Turns raw resources into the materials that rebuild the world.',
    description:
      'A clean foundry with warehouses, tanks and conveyor lines. Powered up, its lights come on and the machinery starts to move.',
    ports: [
      { resource: 'electricity', direction: 'north', flow: 'input' },
      { resource: 'materials', direction: 'east', flow: 'output' },
      { resource: 'materials', direction: 'west', flow: 'output' },
      { resource: 'water', direction: 'south', flow: 'input' },
    ],
  },
  forest: {
    archetype: 'forest',
    name: 'Verdantia',
    title: 'Ancient Forest',
    purpose: 'Keeps the world in ecological balance.',
    description:
      'Mixed woodland of pines, oaks and birches over mossy stone. As it heals, the canopy thickens and wildflowers return.',
    ports: [
      { resource: 'ecology', direction: 'north', flow: 'output' },
      { resource: 'ecology', direction: 'west', flow: 'bidirectional' },
      { resource: 'water', direction: 'east', flow: 'input' },
    ],
  },
};

/** Foundation layout: six islands, three empty anchors. */
const FOUNDATION_LAYOUT: readonly { archetype: IslandArchetype; row: number; col: number; rotation: Rotation }[] =
  [
    { archetype: 'residential', row: 0, col: 0, rotation: 0 },
    { archetype: 'power', row: 0, col: 2, rotation: 0 },
    { archetype: 'water', row: 1, col: 0, rotation: 0 },
    { archetype: 'factory', row: 1, col: 1, rotation: 0 },
    { archetype: 'farm', row: 2, col: 1, rotation: 0 },
    { archetype: 'forest', row: 2, col: 2, rotation: 0 },
  ];

export function islandIdFor(archetype: IslandArchetype): string {
  return `island-${archetype}`;
}

export function portIdFor(islandId: string, direction: PortDirection): string {
  return `${islandId}:port-${direction}`;
}

/** Builds the logical Phase 2 world. Pure and deterministic for a given seed. */
export function createFoundationWorld(seed = 'worldshift-foundation'): WorldState {
  const baseSeed = hashString(seed);
  const islands: IslandState[] = FOUNDATION_LAYOUT.map((entry) => {
    const def = ARCHETYPE_DEFINITIONS[entry.archetype];
    const id = islandIdFor(entry.archetype);
    const ports: PortSpec[] = def.ports.map((port) => ({
      id: portIdFor(id, port.direction),
      resource: port.resource,
      localDirection: port.direction,
      flow: port.flow,
      status: 'inactive',
    }));
    return {
      id,
      archetype: entry.archetype,
      name: def.name,
      seed: mixSeed(baseSeed, hashString(id)),
      cell: { row: entry.row, col: entry.col },
      rotation: entry.rotation,
      restoration: 'dormant',
      ports,
    };
  });

  const emptyCells: GridCell[] = [];
  for (let row = 0; row < GRID_SIZE; row += 1) {
    for (let col = 0; col < GRID_SIZE; col += 1) {
      if (!islands.some((island) => island.cell.row === row && island.cell.col === col)) {
        emptyCells.push({ row, col });
      }
    }
  }

  return { seed, gridSize: GRID_SIZE, islands, emptyCells, moveBudget: MOVE_BUDGET };
}

/** Logical cell → world-space XZ centre. Row 0 is north (−Z). */
export function cellToWorld(cell: GridCell, gridSize = GRID_SIZE): { x: number; z: number } {
  const half = (gridSize - 1) / 2;
  return { x: (cell.col - half) * CELL_SPACING, z: (cell.row - half) * CELL_SPACING };
}

/** World-facing direction of a port after the island rotation has been applied. */
export function worldDirectionOf(port: PortSpec, rotation: Rotation): PortDirection {
  return rotateDirection(port.localDirection, rotation);
}

export function isCellInGrid(cell: GridCell, gridSize = GRID_SIZE): boolean {
  return (
    Number.isInteger(cell.row) &&
    Number.isInteger(cell.col) &&
    cell.row >= 0 &&
    cell.col >= 0 &&
    cell.row < gridSize &&
    cell.col < gridSize
  );
}

/** Returns a list of human-readable problems. An empty list means the world is valid. */
export function validateWorld(world: WorldState): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  const occupied = new Set<string>();
  const portIds = new Set<string>();

  for (const island of world.islands) {
    if (ids.has(island.id)) problems.push(`Duplicate island id ${island.id}`);
    ids.add(island.id);
    if (!ISLAND_ARCHETYPES.includes(island.archetype)) problems.push(`Unknown archetype on ${island.id}`);
    if (!RESTORATION_STATES.includes(island.restoration)) problems.push(`Invalid restoration on ${island.id}`);
    if (!isCellInGrid(island.cell, world.gridSize)) problems.push(`${island.id} is outside the grid`);
    const key = `${island.cell.row},${island.cell.col}`;
    if (occupied.has(key)) problems.push(`Cell ${key} is occupied twice`);
    occupied.add(key);
    if (![0, 1, 2, 3].includes(island.rotation)) problems.push(`Invalid rotation on ${island.id}`);

    const directions = new Set<PortDirection>();
    for (const port of island.ports) {
      if (portIds.has(port.id)) problems.push(`Duplicate port id ${port.id}`);
      portIds.add(port.id);
      if (!RESOURCE_TYPES.includes(port.resource)) problems.push(`Invalid resource on ${port.id}`);
      if (!PORT_DIRECTIONS.includes(port.localDirection)) problems.push(`Invalid direction on ${port.id}`);
      if (!PORT_FLOWS.includes(port.flow)) problems.push(`Invalid flow on ${port.id}`);
      if (!PORT_STATUSES.includes(port.status)) problems.push(`Invalid status on ${port.id}`);
      if (directions.has(port.localDirection)) problems.push(`${island.id} has two ports facing ${port.localDirection}`);
      directions.add(port.localDirection);
    }
  }

  for (const cell of world.emptyCells) {
    if (!isCellInGrid(cell, world.gridSize)) problems.push(`Empty cell ${cell.row},${cell.col} is outside the grid`);
    const key = `${cell.row},${cell.col}`;
    if (occupied.has(key)) problems.push(`Empty cell ${key} overlaps an island or another empty cell`);
    occupied.add(key);
  }

  if (occupied.size !== world.gridSize * world.gridSize) {
    problems.push(`Grid coverage mismatch: ${occupied.size} of ${world.gridSize * world.gridSize} cells described`);
  }
  return problems;
}
