import { toDailyDate } from '../daily/daily-format.ts';
import type { DailyService } from '../daily/daily-service.ts';
import { computeRating } from '../daily/rating.ts';
import type { ModeService } from '../modes/mode-service.ts';
import { MOVE_BUDGET } from '../world-layout.ts';
import type { PuzzleLookup, PuzzleSource } from './progress-service.ts';

/**
 * SERVER-ONLY: the canonical puzzle for a saved attempt, from the same
 * deterministic generators and bounded caches that serve the game.
 *
 *   daily     any day from launch to today may be loaded; only today and
 *             yesterday may be saved (yesterday so a board still open at UTC
 *             midnight can be finished). Older days live in the Archive.
 *   archive   finished days only (launch <= date < today), as for /api/archive.
 *   practice  any valid code (regenerated deterministically, cached).
 *
 * A different date is a different puzzle id and so a different key: today's
 * puzzle can never overwrite yesterday's progress.
 */
export function createPuzzleSource(deps: { readonly daily: DailyService; readonly modes: ModeService }): PuzzleSource {
  return {
    async resolve(mode, ref, _puzzleId, purpose, nowMs): Promise<PuzzleLookup> {
      if (mode === 'practice') {
        if (ref.kind !== 'practice') return { ok: false, status: 400, code: 'invalid_puzzle', message: 'That is not a practice puzzle.' };
        const generation = await deps.modes.getPractice(ref.difficulty, ref.code);
        return { ok: true, puzzle: generation.puzzle, rating: generation.rating };
      }
      if (ref.kind !== 'dated') return { ok: false, status: 400, code: 'invalid_puzzle', message: 'That is not a daily puzzle.' };
      if (mode === 'archive') {
        const archived = await deps.modes.archiveChallenge(ref.date);
        if (!archived.ok) return { ok: false, status: archived.status === 429 ? 403 : archived.status, code: archived.code, message: archived.message };
        return { ok: true, puzzle: archived.challenge.puzzle, rating: archived.challenge.rating };
      }
      const day = toDailyDate(ref.date).dayNumber;
      const today = toDailyDate(new Date(nowMs)).dayNumber;
      if (day > today) return { ok: false, status: 403, code: 'future_date', message: 'That challenge has not started yet.' };
      if (day < deps.modes.launchDate.dayNumber) return { ok: false, status: 404, code: 'before_launch', message: 'There was no challenge on that date.' };
      if (purpose === 'save' && day < today - 1) return { ok: false, status: 403, code: 'daily_closed', message: 'That daily challenge has ended. You can replay it from the Puzzle Archive.' };
      const { puzzle, secret } = await deps.daily.getGeneration(ref.date);
      return { ok: true, puzzle, rating: computeRating({ minimum: secret.minimumSolution, verifiedLength: secret.verifiedSolutionLength, moveBudget: MOVE_BUDGET }) };
    },
  };
}
