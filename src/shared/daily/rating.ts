/**
 * Performance ratings (Phase 5.3, client-safe).
 *
 * A medal is earned by restoring the world, and graded by how few moves it
 * took. Thresholds come from the generator's *validated* metadata and are
 * sent to the client as three plain numbers; nothing else about how they were
 * derived (and no solution) leaves the server.
 *
 * Honesty rule: "optimal" is claimed only when the minimum was proven exactly.
 * When only a lower bound is known, gold means "matches the best solution we
 * have", and the UI says so.
 */

export const MEDALS = ['gold', 'silver', 'bronze'] as const;
export type Medal = (typeof MEDALS)[number];

export type PerformanceRating = {
  /** Gold: at most this many moves. */
  readonly gold: number;
  /** Silver: at most this many moves. */
  readonly silver: number;
  /** Bronze: any restoration within the budget. Always equals the move budget. */
  readonly bronze: number;
  /** True only when `gold` is a proven minimum, not merely the best known solution. */
  readonly provenOptimal: boolean;
};

export type RatingInput = {
  /** Proven minimum from the generator: exact, or only a lower bound. */
  readonly minimum: { readonly kind: 'exact' | 'at_least'; readonly value: number };
  /** Length of the verified solution (always within the budget). */
  readonly verifiedLength: number;
  readonly moveBudget: number;
};

/**
 * Difficulty-aware by construction: the benchmark is the puzzle's own proven
 * (or best known) solution length, so a long hard puzzle is judged against its
 * own length, not against an easy puzzle's.
 *   gold   = benchmark
 *   silver = benchmark + a third of the spare moves (at least one)
 *   bronze = the move budget
 */
export function computeRating(input: RatingInput): PerformanceRating {
  const budget = Math.max(1, Math.floor(input.moveBudget));
  // A lower bound that the verified solution already meets is a proven minimum too.
  const exact = input.minimum.kind === 'exact' || input.verifiedLength <= input.minimum.value;
  const benchmark = Math.min(budget, Math.max(1, exact ? Math.min(input.minimum.value, input.verifiedLength) : input.verifiedLength));
  const spare = budget - benchmark;
  const gold = benchmark;
  const silver = Math.min(budget, gold + (spare > 0 ? Math.max(1, Math.floor(spare / 3)) : 0));
  return { gold, silver, bronze: budget, provenOptimal: exact };
}

/** The medal for a restored world finished in `movesUsed` moves. */
export function awardMedal(rating: PerformanceRating, movesUsed: number): Medal {
  if (movesUsed <= rating.gold) return 'gold';
  if (movesUsed <= rating.silver) return 'silver';
  return 'bronze';
}

export function medalLabel(medal: Medal): string {
  return medal.charAt(0).toUpperCase() + medal.slice(1);
}

/** The next medal up and how many moves it needs, or null at gold. */
export function nextMedalTarget(rating: PerformanceRating, medal: Medal): { readonly medal: Medal; readonly maxMoves: number } | null {
  if (medal === 'gold') return null;
  if (medal === 'silver') return { medal: 'gold', maxMoves: rating.gold };
  return rating.silver < rating.bronze ? { medal: 'silver', maxMoves: rating.silver } : { medal: 'gold', maxMoves: rating.gold };
}

/** Player-facing description of what gold means, honest about whether it is proven optimal. */
export function goldDescription(rating: PerformanceRating): string {
  const moves = `${rating.gold} move${rating.gold === 1 ? '' : 's'}`;
  return rating.provenOptimal ? `Gold: ${moves} (the proven minimum)` : `Gold: ${moves} or fewer (matches our best known solution)`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseRating(input: unknown, moveBudget: number): { readonly ok: true; readonly rating: PerformanceRating } | { readonly ok: false; readonly reason: string } {
  if (!isRecord(input)) return { ok: false, reason: 'rating is not an object' };
  const keys = Object.keys(input);
  const expected = ['gold', 'silver', 'bronze', 'provenOptimal'];
  if (keys.length !== expected.length || !expected.every((key) => keys.includes(key))) return { ok: false, reason: 'rating has unexpected fields' };
  const { gold, silver, bronze, provenOptimal } = input;
  if (typeof gold !== 'number' || typeof silver !== 'number' || typeof bronze !== 'number' || typeof provenOptimal !== 'boolean') {
    return { ok: false, reason: 'rating has invalid values' };
  }
  const whole = [gold, silver, bronze].every((n) => Number.isInteger(n));
  if (!whole || gold < 1 || !(gold <= silver && silver <= bronze) || bronze !== moveBudget) return { ok: false, reason: 'rating thresholds are inconsistent' };
  return { ok: true, rating: { gold, silver, bronze, provenOptimal } };
}
