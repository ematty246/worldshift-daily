import { applyAction, createPuzzleState, type PuzzleAction, type PuzzleConfig, type PuzzleState } from '../../shared/puzzle-engine.ts';
import { diffSimulations, evaluateBoard } from '../../shared/resource-engine.ts';
import { DEFAULT_RESOURCE_CONFIGURATION } from '../../shared/resource-model.ts';
import { RESOURCE_INFO, RESOURCE_TYPES, type ResourceType } from '../../shared/resource-types.ts';
import { RESTORED_BOARDS_V1 } from '../../shared/daily/restored-boards.ts';
import { actionBetween, encodeBoard, ISLAND_ORDER, neighbourBoards, type BoardKey } from '../../shared/daily/board-key.ts';
import { BACKWARD_DEPTH, FORWARD_DEPTH, backwardDistances } from '../../shared/daily/solution-distance.ts';

export type VerifiedClue = { readonly status: 'clue'; readonly text: string; readonly islandIds: readonly string[]; readonly resource?: ResourceType };
export type ClueSearchResult = VerifiedClue | { readonly status: 'unsolvable' } | { readonly status: 'unavailable' };
type Parent = { readonly previous: BoardKey | null; readonly depth: number };

const NODE_LIMIT = 180_000;
const TIME_LIMIT_MS = 300;
const ISLAND_NAMES: Readonly<Record<string, string>> = {
  residential: 'Haven', power: 'Voltspire', water: 'Aquafall', farm: 'Harvest', factory: 'Forge', forest: 'Verdantia',
};

function reconstruct(end: BoardKey, forward: Map<BoardKey, Parent>, backward: ReadonlyMap<BoardKey, number>): BoardKey[] | null {
  const left: BoardKey[] = [];
  let key: BoardKey | null = end;
  while (key !== null) {
    left.push(key);
    key = forward.get(key)?.previous ?? null;
  }
  left.reverse();
  const right: BoardKey[] = [];
  key = end;
  let distance = backward.get(end);
  while (distance !== undefined && distance > 0) {
    if (key === null) return null;
    const currentKey: BoardKey = key;
    const currentDistance = distance;
    const next: BoardKey | undefined = neighbourBoards(currentKey).find((candidate) => backward.get(candidate) === currentDistance - 1);
    if (!next) return null;
    right.push(next);
    key = next;
    distance -= 1;
  }
  if (distance === undefined) return null;
  return [...left, ...right];
}

function verifiedPath(start: PuzzleState, boards: readonly BoardKey[]): PuzzleAction[] | null {
  const path: PuzzleAction[] = [];
  let state = start;
  for (let index = 1; index < boards.length; index += 1) {
    const from = boards[index - 1];
    const to = boards[index];
    if (!from || !to) return null;
    const action = actionBetween(from, to);
    const result = applyAction(state, action);
    if (!result.ok) return null;
    state = result.state;
    const fullyRestored = evaluateBoard(state, DEFAULT_RESOURCE_CONFIGURATION).simulation.fullyRestored;
    if (fullyRestored && index !== boards.length - 1) return null;
    path.push(action);
  }
  return evaluateBoard(state, DEFAULT_RESOURCE_CONFIGURATION).simulation.fullyRestored ? path : null;
}

function verifiedKnownPath(current: PuzzleState, candidate: readonly PuzzleAction[], remaining: number): PuzzleAction[] | null {
  if (candidate.length < 1 || candidate.length > remaining) return null;
  let state = current;
  for (let index = 0; index < candidate.length; index += 1) {
    const action = candidate[index];
    if (!action) return null;
    const result = applyAction(state, action);
    if (!result.ok) return null;
    state = result.state;
    const fullyRestored = evaluateBoard(state, DEFAULT_RESOURCE_CONFIGURATION).simulation.fullyRestored;
    if (fullyRestored && index !== candidate.length - 1) return null;
  }
  return evaluateBoard(state, DEFAULT_RESOURCE_CONFIGURATION).simulation.fullyRestored ? [...candidate] : null;
}

function safeClue(start: PuzzleState, first: Exclude<PuzzleAction, { type: 'UNDO' | 'RESET' }>): VerifiedClue {
  const island = start.islands.find((candidate) => candidate.id === first.islandId);
  const primaryName = ISLAND_NAMES[island?.archetype ?? ''] ?? 'island';
  const next = applyAction(start, first);
  const flow = next.ok
    ? diffSimulations(evaluateBoard(start, DEFAULT_RESOURCE_CONFIGURATION).simulation, evaluateBoard(next.state, DEFAULT_RESOURCE_CONFIGURATION).simulation).flowsStarted[0]
    : undefined;
  const related = flow ? [...new Set([flow.fromIsland, flow.toIsland])] : [first.islandId];
  const names = related.map((id) => {
    const candidate = start.islands.find((entry) => entry.id === id);
    return ISLAND_NAMES[candidate?.archetype ?? ''] ?? 'island';
  });
  const required = island ? RESOURCE_TYPES.find((type) => (DEFAULT_RESOURCE_CONFIGURATION.islands[island.archetype].requires[type] ?? 0) > 0) : undefined;
  const resource = flow?.resource ?? required;
  const text = first.type === 'MOVE_ISLAND'
    ? flow
      ? `Examine ${names[0] ?? primaryName}'s connection with ${names[1] ?? 'a nearby island'}.`
      : `Consider ${primaryName}'s position relative to its resource connections.`
    : `Focus on ${primaryName}'s ${resource ? `${RESOURCE_INFO[resource].label.toLowerCase()} ` : ''}port alignment.`;
  return { status: 'clue', text, islandIds: related, ...(resource ? { resource } : {}) };
}

/** Finds a path within the remaining budget. Timeouts are always reported as unavailable, never unsolvable. */
export function findVerifiedClue(current: PuzzleState, remaining: number, now: () => number = Date.now, knownPath: readonly PuzzleAction[] = []): ClueSearchResult {
  if (!Number.isInteger(remaining) || remaining < 1 || remaining > 10) return { status: 'unavailable' };
  const known = verifiedKnownPath(current, knownPath, remaining);
  if (known?.[0] && known[0].type !== 'UNDO' && known[0].type !== 'RESET') return safeClue(current, known[0]);
  const started = now();
  const startKey = encodeBoard(
    ISLAND_ORDER.map((archetype) => {
      const island = current.islands.find((candidate) => candidate.archetype === archetype);
      return island ? island.cell.row * 3 + island.cell.col : 0;
    }),
    ISLAND_ORDER.map((archetype) => current.islands.find((candidate) => candidate.archetype === archetype)?.rotation ?? 0),
  );
  const back = backwardDistances(RESTORED_BOARDS_V1);
  if (now() - started > TIME_LIMIT_MS) return { status: 'unavailable' };
  let nodes = 0;

  const forward = new Map<BoardKey, Parent>([[startKey, { previous: null, depth: 0 }]]);
  let frontier = [startKey];
  const forwardDepth = Math.max(0, remaining - BACKWARD_DEPTH);
  let meeting: BoardKey | null = (back.get(startKey) ?? Infinity) <= remaining ? startKey : null;
  for (let depth = 1; !meeting && depth <= forwardDepth; depth += 1) {
    const next: BoardKey[] = [];
    for (const key of frontier) {
      for (const candidate of neighbourBoards(key)) {
        if (forward.has(candidate)) continue;
        forward.set(candidate, { previous: key, depth });
        next.push(candidate);
        if (++nodes > NODE_LIMIT || now() - started > TIME_LIMIT_MS) return { status: 'unavailable' };
        const distance = back.get(candidate);
        if (distance !== undefined && depth + distance <= remaining) { meeting = candidate; break; }
      }
      if (meeting) break;
    }
    frontier = next;
  }

  // The distance table reaches only four actions from a restored board and
  // the forward search is deliberately capped at four. Together that proves
  // absence only for budgets up to eight. At nine or ten moves, reaching the
  // node/time cap (or exhausting this shallower search) says nothing about the
  // unexplored layers, so never report those boards as unsolvable.
  if (!meeting) return remaining <= FORWARD_DEPTH + BACKWARD_DEPTH ? { status: 'unsolvable' } : { status: 'unavailable' };
  const boards = reconstruct(meeting, forward, back);
  if (!boards) return { status: 'unavailable' };
  const actions = verifiedPath(current, boards);
  if (!actions || actions.length < 1 || actions.length > remaining) return { status: 'unavailable' };
  const first = actions[0];
  if (!first || first.type === 'UNDO' || first.type === 'RESET') return { status: 'unavailable' };
  return safeClue(current, first);
}

export function replayClueHistory(config: PuzzleConfig, actions: readonly PuzzleAction[]): PuzzleState | null {
  let state = createPuzzleState(config);
  for (let index = 0; index < actions.length; index += 1) {
    const action = actions[index];
    if (!action) return null;
    const result = applyAction(state, action);
    if (!result.ok) return null;
    state = result.state;
    if (evaluateBoard(state, DEFAULT_RESOURCE_CONFIGURATION).simulation.fullyRestored && index !== actions.length - 1) return null;
  }
  return state;
}
