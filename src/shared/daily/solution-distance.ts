import { neighbourBoards, type BoardKey } from './board-key.ts';

/**
 * Proven minimum solution length by meet-in-the-middle, with fixed bounds.
 *
 * - Backward: distances from every fully restored board, up to BACKWARD_DEPTH
 *   actions (all actions are reversible, so this is also distance-to-victory).
 *   About 74,000 keys for depth 4. Built once per catalogue and cached.
 * - Forward: from the puzzle start, up to FORWARD_DEPTH actions.
 *
 * Any solution of length m <= FORWARD_DEPTH + BACKWARD_DEPTH passes through a
 * board at forward depth max(0, m - BACKWARD_DEPTH) that the backward map
 * contains, so the minimum found is exact up to that bound. If nothing meets,
 * the minimum is proven to be larger than the bound.
 */
export const BACKWARD_DEPTH = 4;
export const FORWARD_DEPTH = 4;
export const PROVABLE_LIMIT = BACKWARD_DEPTH + FORWARD_DEPTH;

export type MinimumSolution =
  | { readonly kind: 'exact'; readonly value: number }
  /** No solution of length <= PROVABLE_LIMIT exists; the true minimum is at least `value`. */
  | { readonly kind: 'at_least'; readonly value: number };

const cache = new Map<string, Map<BoardKey, number>>();

/** Distance-to-victory for every board within BACKWARD_DEPTH of a restored board. */
export function backwardDistances(restored: readonly BoardKey[]): Map<BoardKey, number> {
  const cacheKey = [...restored].sort().join(',');
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  const distances = new Map<BoardKey, number>();
  let frontier = [...restored];
  for (const key of frontier) distances.set(key, 0);
  for (let depth = 1; depth <= BACKWARD_DEPTH; depth += 1) {
    const next: BoardKey[] = [];
    for (const key of frontier) {
      for (const neighbour of neighbourBoards(key)) {
        if (distances.has(neighbour)) continue;
        distances.set(neighbour, depth);
        next.push(neighbour);
      }
    }
    frontier = next;
  }
  cache.set(cacheKey, distances);
  return distances;
}

/** Exact minimum number of actions to any restored board, or a proven lower bound. */
export function measureMinimumSolution(start: BoardKey, restored: readonly BoardKey[]): MinimumSolution {
  const back = backwardDistances(restored);
  let best = Number.POSITIVE_INFINITY;
  const seen = new Set<BoardKey>([start]);
  let layer: BoardKey[] = [start];
  for (let depth = 0; depth <= FORWARD_DEPTH; depth += 1) {
    for (const key of layer) {
      const remaining = back.get(key);
      if (remaining !== undefined && depth + remaining < best) best = depth + remaining;
    }
    // Nothing deeper can beat a solution already this short.
    if (depth + 1 >= best || depth === FORWARD_DEPTH) break;
    const next: BoardKey[] = [];
    for (const key of layer) {
      for (const neighbour of neighbourBoards(key)) {
        if (seen.has(neighbour)) continue;
        seen.add(neighbour);
        next.push(neighbour);
      }
    }
    layer = next;
  }
  return Number.isFinite(best) ? { kind: 'exact', value: best } : { kind: 'at_least', value: PROVABLE_LIMIT + 1 };
}
