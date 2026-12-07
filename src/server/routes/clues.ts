import { Hono } from 'hono';
import { parsePuzzleRef } from '../../shared/progress/progress.ts';
import type { PuzzleAction } from '../../shared/puzzle-engine.ts';
import { dailyPuzzleConfig } from '../../shared/daily/daily-format.ts';
import { MOVE_BUDGET } from '../../shared/world-layout.ts';
import { DEFAULT_RESOURCE_CONFIGURATION } from '../../shared/resource-model.ts';
import { RateLimiter } from '../../shared/modes/rate-limit.ts';
import { currentRateSubject } from '../core/identity.ts';
import { puzzleSource } from '../core/puzzles.ts';
import { findVerifiedClue, replayClueHistory } from '../core/clue-solver.ts';
import { dailyService } from './daily.ts';
import { modeService } from './modes.ts';

const limiter = new RateLimiter(
  { capacity: 4, refillPerSecond: 0.2, maxKeys: 2000 },
  { capacity: 40, refillPerSecond: 10 },
  { capacity: 20, refillPerSecond: 2 },
);
const results = new Map<string, ClueResponse>();
const inflight = new Map<string, Promise<ClueResponse>>();
type ClueResponse = { readonly status: 'clue'; readonly text: string; readonly islandIds: readonly string[]; readonly resource?: string } | { readonly status: 'unsolvable' } | { readonly status: 'unavailable' };

function record(input: unknown): input is Record<string, unknown> {
  return input !== null && typeof input === 'object' && !Array.isArray(input);
}

function readAction(input: unknown): PuzzleAction | null {
  if (!record(input)) return null;
  const value = input;
  if (value['type'] === 'ROTATE_ISLAND' && typeof value['islandId'] === 'string' && (value['direction'] === 'clockwise' || value['direction'] === 'anticlockwise')) {
    return { type: 'ROTATE_ISLAND', islandId: value['islandId'], direction: value['direction'] };
  }
  if (value['type'] === 'MOVE_ISLAND' && typeof value['islandId'] === 'string' && value['to'] && typeof value['to'] === 'object') {
    if (!record(value['to'])) return null;
    const to = value['to'];
    if (Number.isInteger(to['row']) && Number.isInteger(to['col'])) return { type: 'MOVE_ISLAND', islandId: value['islandId'], to: { row: Number(to['row']), col: Number(to['col']) } };
  }
  return null;
}

export const clues = new Hono();
clues.post('/', async (c) => {
  c.header('Cache-Control', 'private, no-store');
  if (!limiter.take(currentRateSubject()).ok) return c.json({ status: 'unavailable', message: 'Clues are temporarily unavailable. Keep playing or try again later.' }, 429);
  const declared = Number(c.req.header('content-length') ?? '0');
  if (declared > 4096) return c.json({ status: 'unavailable', message: 'Clues are temporarily unavailable.' }, 413);
  let raw: unknown;
  try { raw = await c.req.json(); } catch { return c.json({ status: 'unavailable', message: 'Clues are temporarily unavailable.' }, 400); }
  if (!record(raw)) return c.json({ status: 'unavailable', message: 'Clues are temporarily unavailable.' }, 400);
  const body = raw;
  const mode = body['mode'];
  const puzzleId = body['puzzleId'];
  const rawActions = body['actions'];
  if ((mode !== 'daily' && mode !== 'archive' && mode !== 'practice') || typeof puzzleId !== 'string' || puzzleId.length > 64 || !Array.isArray(rawActions) || rawActions.length >= MOVE_BUDGET) {
    return c.json({ status: 'unavailable', message: 'Clues are temporarily unavailable.' }, 400);
  }
  const ref = parsePuzzleRef(mode, puzzleId);
  const legalActions: PuzzleAction[] = [];
  for (const rawAction of rawActions) {
    const action = readAction(rawAction);
    if (!action) return c.json({ status: 'unavailable', message: 'Clues are temporarily unavailable.' }, 400);
    legalActions.push(action);
  }
  if (!ref) return c.json({ status: 'unavailable', message: 'Clues are temporarily unavailable.' }, 400);
  const key = `${mode}:${puzzleId}:${JSON.stringify(legalActions)}`;
  const cached = results.get(key);
  if (cached) return c.json(cached);
  const running = inflight.get(key);
  if (running) return c.json(await running);
  if (inflight.size >= 12) return c.json({ status: 'unavailable', message: 'Clues are temporarily unavailable. Keep playing or try again later.' }, 429);
  const compute = (async (): Promise<ClueResponse> => {
    try {
      const lookup = await puzzleSource.resolve(mode, ref, puzzleId, 'load', Date.now());
      if (!lookup.ok) return { status: 'unavailable' };
      if (lookup.puzzle.resourceRules !== DEFAULT_RESOURCE_CONFIGURATION.id) return { status: 'unavailable' };
      const initial = dailyPuzzleConfig(lookup.puzzle);
      const current = replayClueHistory(initial, legalActions);
      if (!current) return { status: 'unavailable' };
      const remaining = MOVE_BUDGET - legalActions.length;
      const knownPath = mode === 'practice' && ref.kind === 'practice'
        ? (await modeService.getPractice(ref.difficulty, ref.code)).secret.solution
        : ref.kind === 'dated' && mode === 'archive'
          ? (await modeService.getArchiveGeneration(ref.date)).secret.solution
          : ref.kind === 'dated'
            ? (await dailyService.getGeneration(ref.date)).secret.solution
          : [];
      const result = findVerifiedClue(current, remaining, Date.now, knownPath);
      if (result.status === 'clue' || result.status === 'unsolvable') {
        results.set(key, result);
        while (results.size > 256) {
          const oldest = results.keys().next();
          if (oldest.done) break;
          results.delete(oldest.value);
        }
      }
      return result;
    } catch (error) {
      console.error('Clue computation failed:', error instanceof Error ? error.message : 'unknown');
      return { status: 'unavailable' };
    }
  })();
  inflight.set(key, compute);
  try { return c.json(await compute); }
  finally { inflight.delete(key); }
});
