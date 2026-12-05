import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyAction,
  countMatchedConnections,
  createPuzzleState,
  derivePortStatuses,
  detectGeometricConnections,
  getEffectivePortDirection,
  getEmptyCells,
  getIsland,
  getIslandAtCell,
  getMovesUsed,
  getPuzzleStatus,
  getRemainingMoves,
  getValidMoves,
  normalizeRotation,
  replayActions,
  resetPuzzle,
  undoAction,
  validateAction,
  validatePuzzleState,
  type PuzzleAction,
  type PuzzleState,
} from './puzzle-engine.ts';
import { PROTOTYPE_PUZZLE, TUTORIAL_ACTIONS, createPrototypePuzzle } from './puzzles.ts';

function accept(state: PuzzleState, action: PuzzleAction): PuzzleState {
  const result = applyAction(state, action);
  assert.ok(result.ok, `expected ${action.type} to be accepted`);
  return result.state;
}

function snapshot(state: PuzzleState): string {
  return JSON.stringify(state);
}

function spendAllMoves(state: PuzzleState): PuzzleState {
  let current = state;
  while (getRemainingMoves(current) > 0) {
    current = accept(current, { type: 'ROTATE_ISLAND', islandId: 'island-forest', direction: 'clockwise' });
  }
  return current;
}

void describe('prototype puzzle', () => {
  const state = createPrototypePuzzle();

  void it('has six islands, three empty cells and ten moves', () => {
    assert.equal(state.islands.length, 6);
    assert.equal(getEmptyCells(state).length, 3);
    assert.equal(getRemainingMoves(state), 10);
    assert.equal(getMovesUsed(state), 0);
    assert.equal(getPuzzleStatus(state), 'playing');
    assert.deepEqual(validatePuzzleState(state), []);
  });

  void it('is serialisable and deterministic', () => {
    assert.equal(snapshot(createPrototypePuzzle()), snapshot(state));
    assert.deepEqual(JSON.parse(snapshot(state)), state);
  });

  void it('rejects invalid configurations', () => {
    assert.throws(() =>
      createPuzzleState({
        ...PROTOTYPE_PUZZLE,
        islands: [
          { archetype: 'power', row: 0, col: 0 },
          { archetype: 'water', row: 0, col: 0 },
        ],
      }),
    );
    assert.throws(() => createPuzzleState({ ...PROTOTYPE_PUZZLE, islands: [{ archetype: 'power', row: 3, col: 0 }] }));
  });
});

void describe('movement', () => {
  const start = createPrototypePuzzle();

  void it('moves an island into an adjacent empty cell and spends one move', () => {
    const next = accept(start, { type: 'MOVE_ISLAND', islandId: 'island-power', to: { row: 0, col: 1 } });
    assert.deepEqual(getIsland(next, 'island-power')?.cell, { row: 0, col: 1 });
    assert.equal(getRemainingMoves(next), 9);
    assert.equal(getIslandAtCell(next, { row: 0, col: 2 }), undefined);
  });

  const cases: [string, PuzzleAction, string][] = [
    ['diagonal onto an island', { type: 'MOVE_ISLAND', islandId: 'island-power', to: { row: 1, col: 1 } }, 'diagonal_move'],
    ['diagonal onto an empty cell', { type: 'MOVE_ISLAND', islandId: 'island-farm', to: { row: 1, col: 2 } }, 'diagonal_move'],
    ['a move above the board', { type: 'MOVE_ISLAND', islandId: 'island-power', to: { row: -1, col: 2 } }, 'out_of_bounds'],
    ['a move past the last column', { type: 'MOVE_ISLAND', islandId: 'island-power', to: { row: 0, col: 3 } }, 'out_of_bounds'],
    ['a fractional cell', { type: 'MOVE_ISLAND', islandId: 'island-power', to: { row: 0.5, col: 2 } }, 'out_of_bounds'],
    ['an occupied cell', { type: 'MOVE_ISLAND', islandId: 'island-residential', to: { row: 1, col: 0 } }, 'cell_occupied'],
    ['multiple cells', { type: 'MOVE_ISLAND', islandId: 'island-residential', to: { row: 0, col: 2 } }, 'too_far'],
    ['the same cell', { type: 'MOVE_ISLAND', islandId: 'island-power', to: { row: 0, col: 2 } }, 'same_cell'],
    ['an unknown island', { type: 'MOVE_ISLAND', islandId: 'island-nope', to: { row: 0, col: 1 } }, 'unknown_island'],
    ['rotating an unknown island', { type: 'ROTATE_ISLAND', islandId: 'island-nope', direction: 'clockwise' }, 'unknown_island'],
  ];
  for (const [label, action, reason] of cases) {
    void it(`rejects ${label} without consuming a move`, () => {
      const before = snapshot(start);
      const result = applyAction(start, action);
      assert.equal(result.ok, false);
      if (!result.ok) {
        assert.equal(result.reason, reason);
        assert.ok(result.message.length > 0);
      }
      assert.equal(snapshot(start), before, 'original state must not change');
      assert.equal(getRemainingMoves(start), 10);
      assert.equal(validateAction(start, action)?.reason, reason);
    });
  }

  void it('cannot swap two islands', () => {
    const result = applyAction(start, { type: 'MOVE_ISLAND', islandId: 'island-water', to: { row: 1, col: 1 } });
    assert.ok(!result.ok && result.reason === 'cell_occupied');
  });

  void it('lists only orthogonal, in-bounds, empty destinations', () => {
    const moves = getValidMoves(start, 'island-factory');
    assert.deepEqual(
      moves.map((move) => `${move.direction}:${move.cell.row},${move.cell.col}`),
      ['north:0,1', 'east:1,2'],
    );
    assert.deepEqual(
      getValidMoves(start, 'island-residential').map((move) => move.direction),
      ['east'],
    );
    assert.deepEqual(getValidMoves(start, 'island-missing'), []);
    for (const island of start.islands) {
      for (const move of getValidMoves(start, island.id)) {
        assert.equal(applyAction(start, { type: 'MOVE_ISLAND', islandId: island.id, to: move.cell }).ok, true);
      }
    }
  });
});

void describe('rotation', () => {
  const start = createPrototypePuzzle();

  void it('rotates clockwise and anticlockwise, spending a move each', () => {
    const cw = accept(start, { type: 'ROTATE_ISLAND', islandId: 'island-farm', direction: 'clockwise' });
    assert.equal(getIsland(cw, 'island-farm')?.rotation, 1);
    const ccw = accept(start, { type: 'ROTATE_ISLAND', islandId: 'island-farm', direction: 'anticlockwise' });
    assert.equal(getIsland(ccw, 'island-farm')?.rotation, 3);
    assert.equal(getRemainingMoves(cw), 9);
  });

  void it('normalises after a full turn', () => {
    let state = start;
    for (let i = 0; i < 4; i += 1) {
      state = accept(state, { type: 'ROTATE_ISLAND', islandId: 'island-farm', direction: 'clockwise' });
    }
    assert.equal(getIsland(state, 'island-farm')?.rotation, 0);
    assert.equal(normalizeRotation(-1), 3);
    assert.equal(normalizeRotation(9), 1);
  });

  void it('turns ports clockwise on the board', () => {
    const port = { localDirection: 'north' } as const;
    assert.equal(getEffectivePortDirection(port, 0), 'north');
    assert.equal(getEffectivePortDirection(port, 1), 'east');
    assert.equal(getEffectivePortDirection(port, 3), 'west');
  });

  void it('keeps the original port metadata untouched', () => {
    const turned = accept(start, { type: 'ROTATE_ISLAND', islandId: 'island-power', direction: 'clockwise' });
    assert.deepEqual(getIsland(turned, 'island-power')?.ports, getIsland(start, 'island-power')?.ports);
  });

  void it('rejects an invalid turn direction', () => {
    const bad = { type: 'ROTATE_ISLAND', islandId: 'island-power', direction: 'sideways' } as unknown as PuzzleAction;
    const result = applyAction(start, bad);
    assert.ok(!result.ok && result.reason === 'invalid_turn');
  });
});

void describe('move budget, undo and reset', () => {
  const start = createPrototypePuzzle();

  void it('blocks every move and rotation once the budget is spent', () => {
    const spent = spendAllMoves(start);
    assert.equal(getRemainingMoves(spent), 0);
    assert.equal(getPuzzleStatus(spent), 'out_of_moves');
    const blocked: PuzzleAction[] = [
      { type: 'MOVE_ISLAND', islandId: 'island-power', to: { row: 0, col: 1 } },
      { type: 'ROTATE_ISLAND', islandId: 'island-power', direction: 'clockwise' },
    ];
    for (const action of blocked) {
      const result = applyAction(spent, action);
      assert.ok(!result.ok && result.reason === 'out_of_moves');
    }
    assert.deepEqual(getValidMoves(spent, 'island-power'), []);
    assert.equal(getMovesUsed(spent), 10);
  });

  void it('undoes a move and refunds exactly one move', () => {
    const moved = accept(start, { type: 'MOVE_ISLAND', islandId: 'island-power', to: { row: 0, col: 1 } });
    const undone = accept(moved, { type: 'UNDO' });
    assert.equal(snapshot(undone), snapshot(start));
    assert.equal(getRemainingMoves(undone), 10);
  });

  void it('undoes a rotation, including after the budget is exhausted', () => {
    const spent = spendAllMoves(start);
    const undone = accept(spent, { type: 'UNDO' });
    assert.equal(getRemainingMoves(undone), 1);
    assert.equal(getIsland(undone, 'island-forest')?.rotation, 1);
    assert.equal(getPuzzleStatus(undone), 'playing');
  });

  void it('undoes a mixed sequence in reverse order', () => {
    let state = start;
    state = accept(state, { type: 'MOVE_ISLAND', islandId: 'island-power', to: { row: 0, col: 1 } });
    state = accept(state, { type: 'ROTATE_ISLAND', islandId: 'island-residential', direction: 'anticlockwise' });
    state = accept(state, { type: 'MOVE_ISLAND', islandId: 'island-power', to: { row: 0, col: 2 } });
    for (let i = 0; i < 3; i += 1) state = accept(state, { type: 'UNDO' });
    assert.equal(snapshot(state), snapshot(start));
  });

  void it('rejects undo with no history', () => {
    const result = undoAction(start);
    assert.ok(!result.ok && result.reason === 'nothing_to_undo');
    assert.ok(!applyAction(start, { type: 'UNDO' }).ok);
  });

  void it('resets the board and the budget', () => {
    let state = start;
    state = accept(state, { type: 'MOVE_ISLAND', islandId: 'island-power', to: { row: 0, col: 1 } });
    state = accept(state, { type: 'ROTATE_ISLAND', islandId: 'island-farm', direction: 'clockwise' });
    assert.equal(snapshot(accept(state, { type: 'RESET' })), snapshot(start));
    assert.equal(snapshot(resetPuzzle(spendAllMoves(start))), snapshot(start));
  });

  void it('never mutates the state it was given', () => {
    const before = snapshot(start);
    let state = start;
    state = accept(state, { type: 'MOVE_ISLAND', islandId: 'island-power', to: { row: 0, col: 1 } });
    state = accept(state, { type: 'UNDO' });
    accept(state, { type: 'RESET' });
    assert.equal(snapshot(start), before);
  });
});

void describe('replay', () => {
  const start = createPrototypePuzzle();
  const script: PuzzleAction[] = [
    { type: 'MOVE_ISLAND', islandId: 'island-power', to: { row: 0, col: 1 } },
    { type: 'ROTATE_ISLAND', islandId: 'island-residential', direction: 'anticlockwise' },
    { type: 'UNDO' },
    { type: 'MOVE_ISLAND', islandId: 'island-factory', to: { row: 1, col: 2 } },
  ];

  void it('reproduces identical states', () => {
    const a = replayActions(start, script);
    const b = replayActions(start, script);
    assert.ok(a.ok && b.ok);
    assert.equal(snapshot(a.state), snapshot(b.state));
    assert.equal(getMovesUsed(a.state), 2);
  });

  void it('reports the first rejected action', () => {
    const first: PuzzleAction = { type: 'MOVE_ISLAND', islandId: 'island-power', to: { row: 0, col: 1 } };
    const result = replayActions(start, [first, { type: 'MOVE_ISLAND', islandId: 'island-power', to: { row: 2, col: 2 } }]);
    assert.ok(!result.ok);
    if (!result.ok) {
      assert.equal(result.failedAt, 1);
      assert.equal(result.rejection.reason, 'too_far');
    }
  });

  void it('rejects a replay that overspends the budget', () => {
    const many: PuzzleAction[] = Array.from({ length: 11 }, () => ({ type: 'ROTATE_ISLAND', islandId: 'island-forest', direction: 'clockwise' }));
    const result = replayActions(start, many);
    assert.ok(!result.ok && result.failedAt === 10 && result.rejection.reason === 'out_of_moves');
  });
});

void describe('geometric connections', () => {
  const start = createPrototypePuzzle();

  void it('finds the facing ports of the starting layout and classifies them', () => {
    const connections = detectGeometricConnections(start);
    assert.equal(connections.length, 4);
    assert.equal(countMatchedConnections(start), 0);
    const kinds = Object.fromEntries(connections.map((c) => [c.id, c.kind]));
    assert.equal(kinds['island-factory:port-south|island-farm:port-north'], 'flow_conflict');
    assert.equal(kinds['island-factory:port-west|island-water:port-east'], 'resource_mismatch');
  });

  void it('is independent of island ordering and reports each pair once', () => {
    const reversed: PuzzleState = { ...start, islands: [...start.islands].reverse() };
    assert.deepEqual(detectGeometricConnections(reversed), detectGeometricConnections(start));
    const ids = detectGeometricConnections(start).map((c) => c.id);
    assert.equal(new Set(ids).size, ids.length);
  });

  void it('connects matching resources with compatible flow', () => {
    const next = accept(start, { type: 'MOVE_ISLAND', islandId: 'island-power', to: { row: 0, col: 1 } });
    const matched = detectGeometricConnections(next).find((c) => c.kind === 'matched');
    assert.equal(matched?.id, 'island-factory:port-north|island-power:port-south');
    assert.equal(matched?.a.resource, 'electricity');
  });

  void it('treats a bidirectional port as compatible with either flow', () => {
    const next = accept(start, { type: 'ROTATE_ISLAND', islandId: 'island-farm', direction: 'anticlockwise' });
    const link = detectGeometricConnections(next).find((c) => c.id === 'island-farm:port-south|island-forest:port-west');
    assert.equal(link?.kind, 'matched');
  });

  void it('never connects ports that do not face each other', () => {
    for (const connection of detectGeometricConnections(start)) {
      const a = getIsland(start, connection.a.islandId);
      const b = getIsland(start, connection.b.islandId);
      assert.ok(a && b);
      const portA = a.ports.find((port) => port.id === connection.a.portId);
      const portB = b.ports.find((port) => port.id === connection.b.portId);
      assert.ok(portA && portB);
      const facingA = getEffectivePortDirection(portA, a.rotation);
      const facingB = getEffectivePortDirection(portB, b.rotation);
      assert.equal(facingA, connection.direction);
      assert.notEqual(facingA, facingB);
    }
  });

  void it('derives port statuses for rendering', () => {
    const next = accept(start, { type: 'MOVE_ISLAND', islandId: 'island-power', to: { row: 0, col: 1 } });
    const statuses = derivePortStatuses(next);
    assert.equal(statuses.get('island-power:port-south'), 'connected');
    assert.equal(statuses.get('island-power:port-west'), 'incompatible');
    assert.equal(statuses.get('island-forest:port-north'), 'inactive');
    assert.equal(
      statuses.size,
      next.islands.reduce((count, island) => count + island.ports.length, 0),
    );
  });

  void it('updates connections after undo', () => {
    const moved = accept(start, { type: 'MOVE_ISLAND', islandId: 'island-power', to: { row: 0, col: 1 } });
    assert.ok(countMatchedConnections(moved) > 0);
    assert.equal(countMatchedConnections(accept(moved, { type: 'UNDO' })), 0);
  });
});

void describe('tutorial script', () => {
  void it('is legal and creates a new matched connection with every step', () => {
    let state = createPrototypePuzzle();
    let matched = countMatchedConnections(state);
    for (const action of TUTORIAL_ACTIONS) {
      state = accept(state, action);
      const now = countMatchedConnections(state);
      assert.ok(now > matched, `${action.type} should add a matched connection`);
      matched = now;
    }
    assert.equal(getRemainingMoves(state), 8);
  });
});
