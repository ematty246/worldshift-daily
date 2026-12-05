import { oppositeDirection, rotateDirection, type PortDirection, type PortFlow, type ResourceType } from './resource-types.ts';
import { ARCHETYPE_DEFINITIONS, GRID_SIZE, MOVE_BUDGET, isCellInGrid, portIdFor } from './world-layout.ts';
import type { GridCell, IslandArchetype, Rotation } from './world-types.ts';
import { ISLAND_ARCHETYPES } from './world-types.ts';

/**
 * Pure, deterministic puzzle engine. No rendering, DOM, Devvit or randomness:
 * the same actions always produce the same state, so the identical code can
 * validate a replay on the server later.
 *
 * Presentation state (selection, hover, camera, animation progress) is
 * deliberately absent. Everything here is plain, serialisable data and every
 * transition returns a new state.
 */

export const TURN_DIRECTIONS = ['clockwise', 'anticlockwise'] as const;
export type TurnDirection = (typeof TURN_DIRECTIONS)[number];

/** Immutable port definition in an island's own (unrotated) frame. */
export type PuzzlePort = {
  readonly id: string;
  readonly resource: ResourceType;
  readonly localDirection: PortDirection;
  readonly flow: PortFlow;
};

export type PuzzleIsland = {
  readonly id: string;
  readonly archetype: IslandArchetype;
  readonly cell: GridCell;
  /** Clockwise quarter turns, always normalised to 0-3. */
  readonly rotation: Rotation;
  readonly ports: readonly PuzzlePort[];
};

/** Author-facing description of a puzzle's starting layout. */
export type PuzzleConfig = {
  readonly id: string;
  /** Reference to the generator seed (or a label for handcrafted puzzles). */
  readonly seed: string;
  readonly gridSize?: number;
  readonly moveBudget?: number;
  readonly islands: readonly { readonly archetype: IslandArchetype; readonly row: number; readonly col: number; readonly rotation?: Rotation }[];
};

/** Everything that changes a board, expressed as the minimum needed to reverse it. */
export type MoveRecord = { readonly type: 'MOVE_ISLAND'; readonly islandId: string; readonly from: GridCell; readonly to: GridCell };
export type RotateRecord = { readonly type: 'ROTATE_ISLAND'; readonly islandId: string; readonly direction: TurnDirection };
export type HistoryEntry = MoveRecord | RotateRecord;

export type PuzzleStatus = 'playing' | 'out_of_moves';

export type PuzzleState = {
  readonly puzzleId: string;
  readonly seed: string;
  readonly gridSize: number;
  readonly moveBudget: number;
  /** The starting layout, kept so Reset never needs the config. */
  readonly initialIslands: readonly PuzzleIsland[];
  readonly islands: readonly PuzzleIsland[];
  /** Accepted actions, oldest first. Moves used = history length. */
  readonly history: readonly HistoryEntry[];
};

export type PuzzleAction =
  | { readonly type: 'MOVE_ISLAND'; readonly islandId: string; readonly to: GridCell }
  | { readonly type: 'ROTATE_ISLAND'; readonly islandId: string; readonly direction: TurnDirection }
  | { readonly type: 'UNDO' }
  | { readonly type: 'RESET' };

export const REJECTION_REASONS = [
  'unknown_island',
  'out_of_moves',
  'out_of_bounds',
  'same_cell',
  'diagonal_move',
  'too_far',
  'cell_occupied',
  'invalid_turn',
  'nothing_to_undo',
] as const;
export type RejectionReason = (typeof REJECTION_REASONS)[number];

export type Rejection = { readonly ok: false; readonly reason: RejectionReason; readonly message: string };
export type Accepted = { readonly ok: true; readonly state: PuzzleState; readonly consumedMove: boolean };
export type ActionResult = Accepted | Rejection;

export const REJECTION_MESSAGES: Readonly<Record<RejectionReason, string>> = {
  unknown_island: 'That island is not part of this puzzle.',
  out_of_moves: 'No moves left. Undo or reset to try again.',
  out_of_bounds: 'That cell is outside the board.',
  same_cell: 'The island is already there.',
  diagonal_move: 'Islands can only move up, down, left or right.',
  too_far: 'Islands move one cell at a time.',
  cell_occupied: 'That cell is already occupied.',
  invalid_turn: 'Islands turn clockwise or anticlockwise.',
  nothing_to_undo: 'There is nothing to undo.',
};

function reject(reason: RejectionReason): Rejection {
  return { ok: false, reason, message: REJECTION_MESSAGES[reason] };
}

export function normalizeRotation(turns: number): Rotation {
  const value = ((Math.trunc(turns) % 4) + 4) % 4;
  return value === 1 ? 1 : value === 2 ? 2 : value === 3 ? 3 : 0;
}

export function cellsEqual(a: GridCell, b: GridCell): boolean {
  return a.row === b.row && a.col === b.col;
}

export function cellKey(cell: GridCell): string {
  return `${cell.row},${cell.col}`;
}

// ----------------------------------------------------------------- Creation

export function createPuzzleState(config: PuzzleConfig): PuzzleState {
  const gridSize = config.gridSize ?? GRID_SIZE;
  const islands: PuzzleIsland[] = config.islands.map((entry) => {
    const id = `island-${entry.archetype}`;
    return {
      id,
      archetype: entry.archetype,
      cell: { row: entry.row, col: entry.col },
      rotation: normalizeRotation(entry.rotation ?? 0),
      ports: ARCHETYPE_DEFINITIONS[entry.archetype].ports.map((port) => ({
        id: portIdFor(id, port.direction),
        resource: port.resource,
        localDirection: port.direction,
        flow: port.flow,
      })),
    };
  });
  const state: PuzzleState = {
    puzzleId: config.id,
    seed: config.seed,
    gridSize,
    moveBudget: config.moveBudget ?? MOVE_BUDGET,
    initialIslands: islands,
    islands,
    history: [],
  };
  const problems = validatePuzzleState(state);
  if (problems.length > 0) throw new Error(`Invalid puzzle "${config.id}": ${problems.join('; ')}`);
  return state;
}

/** Returns human-readable problems. An empty list means the state is internally consistent. */
export function validatePuzzleState(state: PuzzleState): string[] {
  const problems: string[] = [];
  const check = (label: string, islands: readonly PuzzleIsland[]): void => {
    const ids = new Set<string>();
    const cells = new Set<string>();
    for (const island of islands) {
      if (ids.has(island.id)) problems.push(`${label}: duplicate island ${island.id}`);
      ids.add(island.id);
      if (!ISLAND_ARCHETYPES.includes(island.archetype)) problems.push(`${label}: unknown archetype on ${island.id}`);
      if (!isCellInGrid(island.cell, state.gridSize)) problems.push(`${label}: ${island.id} is outside the board`);
      const key = cellKey(island.cell);
      if (cells.has(key)) problems.push(`${label}: cell ${key} holds two islands`);
      cells.add(key);
      if (![0, 1, 2, 3].includes(island.rotation)) problems.push(`${label}: invalid rotation on ${island.id}`);
    }
  };
  if (!Number.isInteger(state.gridSize) || state.gridSize < 2) problems.push('grid size must be an integer of at least 2');
  if (!Number.isInteger(state.moveBudget) || state.moveBudget < 0) problems.push('move budget must be a non-negative integer');
  if (state.history.length > state.moveBudget) problems.push('history exceeds the move budget');
  check('initial', state.initialIslands);
  check('current', state.islands);
  if (state.islands.length > state.gridSize * state.gridSize) problems.push('more islands than cells');
  return problems;
}

// ------------------------------------------------------------------ Queries

export function getMovesUsed(state: PuzzleState): number {
  return state.history.length;
}

export function getRemainingMoves(state: PuzzleState): number {
  return Math.max(0, state.moveBudget - state.history.length);
}

export function getPuzzleStatus(state: PuzzleState): PuzzleStatus {
  return getRemainingMoves(state) === 0 ? 'out_of_moves' : 'playing';
}

export function getIsland(state: PuzzleState, islandId: string): PuzzleIsland | undefined {
  return state.islands.find((island) => island.id === islandId);
}

export function getIslandAtCell(state: PuzzleState, cell: GridCell): PuzzleIsland | undefined {
  return state.islands.find((island) => cellsEqual(island.cell, cell));
}

export function getEmptyCells(state: PuzzleState): GridCell[] {
  const empty: GridCell[] = [];
  for (let row = 0; row < state.gridSize; row += 1) {
    for (let col = 0; col < state.gridSize; col += 1) {
      if (!getIslandAtCell(state, { row, col })) empty.push({ row, col });
    }
  }
  return empty;
}

export type MoveOption = { readonly direction: PortDirection; readonly cell: GridCell };

const STEPS: readonly { direction: PortDirection; dRow: number; dCol: number }[] = [
  { direction: 'north', dRow: -1, dCol: 0 },
  { direction: 'east', dRow: 0, dCol: 1 },
  { direction: 'south', dRow: 1, dCol: 0 },
  { direction: 'west', dRow: 0, dCol: -1 },
];

/** Legal destinations for an island right now. Empty when the budget is spent or the island is unknown. */
export function getValidMoves(state: PuzzleState, islandId: string): MoveOption[] {
  const island = getIsland(state, islandId);
  if (!island || getRemainingMoves(state) === 0) return [];
  const options: MoveOption[] = [];
  for (const step of STEPS) {
    const cell = { row: island.cell.row + step.dRow, col: island.cell.col + step.dCol };
    if (isCellInGrid(cell, state.gridSize) && !getIslandAtCell(state, cell)) options.push({ direction: step.direction, cell });
  }
  return options;
}

/** The side an island port faces on the board once the island's rotation is applied. */
export function getEffectivePortDirection(port: Pick<PuzzlePort, 'localDirection'>, rotation: Rotation): PortDirection {
  return rotateDirection(port.localDirection, rotation);
}

// ----------------------------------------------------------------- Actions

/** Checks an action without applying it. Returns null when it would be accepted. */
export function validateAction(state: PuzzleState, action: PuzzleAction): Rejection | null {
  switch (action.type) {
    case 'RESET':
      return null;
    case 'UNDO':
      return state.history.length === 0 ? reject('nothing_to_undo') : null;
    case 'ROTATE_ISLAND': {
      if (!getIsland(state, action.islandId)) return reject('unknown_island');
      if (!TURN_DIRECTIONS.includes(action.direction)) return reject('invalid_turn');
      return getRemainingMoves(state) === 0 ? reject('out_of_moves') : null;
    }
    case 'MOVE_ISLAND': {
      const island = getIsland(state, action.islandId);
      if (!island) return reject('unknown_island');
      if (getRemainingMoves(state) === 0) return reject('out_of_moves');
      const to = action.to;
      if (!Number.isInteger(to.row) || !Number.isInteger(to.col) || !isCellInGrid(to, state.gridSize)) return reject('out_of_bounds');
      const dRow = Math.abs(to.row - island.cell.row);
      const dCol = Math.abs(to.col - island.cell.col);
      if (dRow === 0 && dCol === 0) return reject('same_cell');
      if (dRow === 1 && dCol === 1) return reject('diagonal_move');
      if (dRow + dCol !== 1) return reject('too_far');
      return getIslandAtCell(state, to) ? reject('cell_occupied') : null;
    }
  }
}

function withIsland(state: PuzzleState, islandId: string, update: (island: PuzzleIsland) => PuzzleIsland): PuzzleIsland[] {
  return state.islands.map((island) => (island.id === islandId ? update(island) : island));
}

function turnBy(direction: TurnDirection): number {
  return direction === 'clockwise' ? 1 : 3;
}

function invert(direction: TurnDirection): TurnDirection {
  return direction === 'clockwise' ? 'anticlockwise' : 'clockwise';
}

/** Undoes the most recent action, refunding its move. */
export function undoAction(state: PuzzleState): ActionResult {
  const last = state.history[state.history.length - 1];
  if (!last) return reject('nothing_to_undo');
  const history = state.history.slice(0, -1);
  const islands =
    last.type === 'MOVE_ISLAND'
      ? withIsland(state, last.islandId, (island) => ({ ...island, cell: { ...last.from } }))
      : withIsland(state, last.islandId, (island) => ({ ...island, rotation: normalizeRotation(island.rotation + turnBy(invert(last.direction))) }));
  return { ok: true, state: { ...state, islands, history }, consumedMove: false };
}

/** Restores the starting board and the full move budget. */
export function resetPuzzle(state: PuzzleState): PuzzleState {
  return { ...state, islands: state.initialIslands, history: [] };
}

/** Applies one action. Rejections never change the state or consume a move. */
export function applyAction(state: PuzzleState, action: PuzzleAction): ActionResult {
  const rejection = validateAction(state, action);
  if (rejection) return rejection;
  switch (action.type) {
    case 'RESET':
      return { ok: true, state: resetPuzzle(state), consumedMove: false };
    case 'UNDO':
      return undoAction(state);
    case 'MOVE_ISLAND': {
      const island = getIsland(state, action.islandId);
      if (!island) return reject('unknown_island');
      const record: MoveRecord = { type: 'MOVE_ISLAND', islandId: island.id, from: { ...island.cell }, to: { ...action.to } };
      return {
        ok: true,
        state: { ...state, islands: withIsland(state, island.id, (current) => ({ ...current, cell: { ...action.to } })), history: [...state.history, record] },
        consumedMove: true,
      };
    }
    case 'ROTATE_ISLAND': {
      const record: RotateRecord = { type: 'ROTATE_ISLAND', islandId: action.islandId, direction: action.direction };
      return {
        ok: true,
        state: {
          ...state,
          islands: withIsland(state, action.islandId, (current) => ({ ...current, rotation: normalizeRotation(current.rotation + turnBy(action.direction)) })),
          history: [...state.history, record],
        },
        consumedMove: true,
      };
    }
  }
}

export type ReplayResult =
  | { readonly ok: true; readonly state: PuzzleState }
  | { readonly ok: false; readonly failedAt: number; readonly rejection: Rejection; readonly state: PuzzleState };

/** Replays actions from a state; stops at the first rejection (for server-side validation). */
export function replayActions(initial: PuzzleState, actions: readonly PuzzleAction[]): ReplayResult {
  let state = initial;
  for (let index = 0; index < actions.length; index += 1) {
    const action = actions[index];
    if (!action) continue;
    const result = applyAction(state, action);
    if (!result.ok) return { ok: false, failedAt: index, rejection: result, state };
    state = result.state;
  }
  return { ok: true, state };
}

// ------------------------------------------------------------ Connections

export type ConnectionKind = 'matched' | 'resource_mismatch' | 'flow_conflict';

export type PortRef = { readonly islandId: string; readonly portId: string; readonly resource: ResourceType; readonly flow: PortFlow };

export type GeometricConnection = {
  /** Stable id: the two port ids in sorted order. */
  readonly id: string;
  readonly a: PortRef;
  readonly b: PortRef;
  /** Direction from `a`'s island towards `b`'s island. */
  readonly direction: PortDirection;
  readonly kind: ConnectionKind;
};

function flowsCompatible(a: PortFlow, b: PortFlow): boolean {
  if (a === 'bidirectional' || b === 'bidirectional') return true;
  return a !== b;
}

export function classifyConnection(a: Pick<PuzzlePort, 'resource' | 'flow'>, b: Pick<PuzzlePort, 'resource' | 'flow'>): ConnectionKind {
  if (a.resource !== b.resource) return 'resource_mismatch';
  return flowsCompatible(a.flow, b.flow) ? 'matched' : 'flow_conflict';
}

function toRef(island: PuzzleIsland, port: PuzzlePort): PortRef {
  return { islandId: island.id, portId: port.id, resource: port.resource, flow: port.flow };
}

/**
 * Finds every pair of ports that face each other across a shared edge of two
 * neighbouring islands. This is purely geometric (Phase 3): it says what is
 * aligned, not what is powered. Resource flow arrives in Phase 4.
 */
export function detectGeometricConnections(state: PuzzleState): GeometricConnection[] {
  const connections: GeometricConnection[] = [];
  for (const island of state.islands) {
    for (const step of STEPS) {
      // Visit each neighbouring pair once, from its north/west member.
      if (step.direction === 'south' || step.direction === 'west') continue;
      const neighbour = getIslandAtCell(state, { row: island.cell.row + step.dRow, col: island.cell.col + step.dCol });
      if (!neighbour) continue;
      const facing = oppositeDirection(step.direction);
      const mine = island.ports.find((port) => getEffectivePortDirection(port, island.rotation) === step.direction);
      const theirs = neighbour.ports.find((port) => getEffectivePortDirection(port, neighbour.rotation) === facing);
      if (!mine || !theirs) continue;
      const ids = [mine.id, theirs.id].sort();
      connections.push({
        id: `${ids[0]}|${ids[1]}`,
        a: toRef(island, mine),
        b: toRef(neighbour, theirs),
        direction: step.direction,
        kind: classifyConnection(mine, theirs),
      });
    }
  }
  return connections.sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
}

export type PortLinkStatus = 'inactive' | 'connected' | 'incompatible';

/** Per-port status derived from the connections, for the 3D port rings and inspector. */
export function derivePortStatuses(state: PuzzleState, connections = detectGeometricConnections(state)): Map<string, PortLinkStatus> {
  const statuses = new Map<string, PortLinkStatus>();
  for (const island of state.islands) for (const port of island.ports) statuses.set(port.id, 'inactive');
  for (const connection of connections) {
    const status: PortLinkStatus = connection.kind === 'matched' ? 'connected' : 'incompatible';
    statuses.set(connection.a.portId, status);
    statuses.set(connection.b.portId, status);
  }
  return statuses;
}

export function countMatchedConnections(state: PuzzleState): number {
  return detectGeometricConnections(state).filter((connection) => connection.kind === 'matched').length;
}
