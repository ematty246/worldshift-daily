import type { Medal } from '../daily/rating.ts';
import { MEDALS } from '../daily/rating.ts';
import type { CompetitiveEntry } from './progress.ts';

/**
 * SERVER-ONLY: the stored form of a player's competitive entry (Phase 6C) and its defensive reader. Shared by the
 * progress service (which writes it) and the leaderboard service (which reconciles from it).
 */

export const ENTRY_SCHEMA = 1;
export type StoredEntry = CompetitiveEntry & { readonly schema: typeof ENTRY_SCHEMA };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isMedal(value: unknown): value is Medal {
  return MEDALS.some((medal) => medal === value);
}

/** Anything unexpected is treated as "no entry": a damaged record can never put a player on a board. */
export function readEntry(raw: string | null, date: string): StoredEntry | null {
  if (raw === null) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(data) || data['schema'] !== ENTRY_SCHEMA || data['date'] !== date || data['puzzleId'] !== `daily-${date}`) return null;
  const { firstMovesUsed, firstMedal, firstCompletedAt, bestMovesUsed, bestMedal, bestAchievedAt, improvements, score } = data;
  if (!isMedal(firstMedal) || !isMedal(bestMedal)) return null;
  if (typeof firstMovesUsed !== 'number' || typeof bestMovesUsed !== 'number' || typeof improvements !== 'number' || typeof score !== 'number') return null;
  if (typeof firstCompletedAt !== 'string' || typeof bestAchievedAt !== 'string') return null;
  if (!Number.isInteger(bestMovesUsed) || bestMovesUsed < 1 || bestMovesUsed > 10 || !Number.isSafeInteger(score) || score <= 0) return null;
  return { schema: ENTRY_SCHEMA, date, puzzleId: `daily-${date}`, firstMovesUsed, firstMedal, firstCompletedAt, bestMovesUsed, bestMedal, bestAchievedAt, improvements, score };
}

export function publicEntry(stored: StoredEntry | null): CompetitiveEntry | null {
  if (!stored) return null;
  const { date, puzzleId, firstMovesUsed, firstMedal, firstCompletedAt, bestMovesUsed, bestMedal, bestAchievedAt, improvements, score } = stored;
  return { date, puzzleId, firstMovesUsed, firstMedal, firstCompletedAt, bestMovesUsed, bestMedal, bestAchievedAt, improvements, score };
}

/** Score = moves * this + the server time (ms) the best was achieved: moves dominate, time breaks ties. */
export const SCORE_MOVE_WEIGHT = 10_000_000_000_000;

export function competitiveScore(movesUsed: number, achievedAtMs: number): number {
  return movesUsed * SCORE_MOVE_WEIGHT + achievedAtMs;
}

/** The move count packed into a daily score (used by the leaderboards, which store only the score). */
export function movesOfScore(score: number): number {
  return Math.floor(score / SCORE_MOVE_WEIGHT);
}
