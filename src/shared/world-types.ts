import type { PortDirection, PortFlow, PortStatus, ResourceType } from './resource-types.ts';

export const ISLAND_ARCHETYPES = ['residential', 'power', 'water', 'farm', 'factory', 'forest'] as const;
export type IslandArchetype = (typeof ISLAND_ARCHETYPES)[number];

export const RESTORATION_STATES = ['dormant', 'recovering', 'operational', 'flourishing'] as const;
export type RestorationState = (typeof RESTORATION_STATES)[number];

/** Number of 90° clockwise turns applied to an island. */
export type Rotation = 0 | 1 | 2 | 3;

export type GridCell = {
  readonly row: number;
  readonly col: number;
};

/** Port definition in the island's own (unrotated) frame. */
export type PortSpec = {
  readonly id: string;
  readonly resource: ResourceType;
  /** Direction before the island rotation is applied. */
  readonly localDirection: PortDirection;
  readonly flow: PortFlow;
  status: PortStatus;
};

export type IslandState = {
  readonly id: string;
  readonly archetype: IslandArchetype;
  readonly name: string;
  /** Deterministic seed driving the island's procedural geometry. */
  readonly seed: number;
  cell: GridCell;
  rotation: Rotation;
  restoration: RestorationState;
  readonly ports: PortSpec[];
};

export type WorldState = {
  readonly seed: string;
  readonly gridSize: number;
  readonly islands: IslandState[];
  readonly emptyCells: GridCell[];
  /** Move budget for the (future) daily puzzle. */
  readonly moveBudget: number;
};

export type ArchetypeDefinition = {
  readonly archetype: IslandArchetype;
  readonly name: string;
  readonly title: string;
  readonly purpose: string;
  readonly description: string;
  readonly ports: readonly {
    readonly resource: ResourceType;
    readonly direction: PortDirection;
    readonly flow: PortFlow;
  }[];
};

/**
 * Visual states for empty grid cells. Phase 2.1 implements the visuals only;
 * Phase 3 decides which cells are valid, invalid or selected destinations.
 */
export const EMPTY_CELL_STATES = ['neutral', 'hovered', 'valid', 'invalid', 'selected'] as const;
export type EmptyCellState = (typeof EMPTY_CELL_STATES)[number];
