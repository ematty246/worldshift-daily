import { Hono } from 'hono';
import type { Context } from 'hono';
import { MAX_PROGRESS_BODY_BYTES } from '../../shared/progress/progress';
import { defaultProgressLimiter, handleLoadProgress, handleMedals, handleResume, handleSaveProgress } from '../../shared/progress/progress-handlers';
import type { HandlerResponse } from '../../shared/modes/mode-handlers';
import { ProgressService } from '../../shared/progress/progress-service';
import { devvitIdentity } from '../core/identity';
import { devvitProgressKV } from '../core/progress-kv';
import { puzzleSource } from '../core/puzzles';
import { communityService } from './community';
import { leaderboardService } from './leaderboard';
import { statsService } from './stats';

/**
 * /api/progress: automatic save and resume (Phase 6B). The logic lives in
 * `shared/progress` (unit tested); these routes read the request and write the
 * response. The player is the trusted Devvit identity, never the body.
 */

const service = new ProgressService({ kv: devvitProgressKV, puzzles: puzzleSource, leaderboard: leaderboardService, stats: statsService, community: communityService });
const deps = { source: devvitIdentity, service, limiter: defaultProgressLimiter(() => Date.now()) };

function send(c: Context, response: HandlerResponse): Response {
  for (const [name, value] of Object.entries(response.headers ?? {})) c.header(name, value);
  const status = response.status;
  return c.json(
    response.body,
    status === 200 ? 200 : status === 400 ? 400 : status === 401 ? 401 : status === 403 ? 403 : status === 404 ? 404 : status === 409 ? 409 : status === 413 ? 413 : status === 422 ? 422 : status === 429 ? 429 : status === 503 ? 503 : 500,
  );
}

function failure(c: Context, error: unknown): Response {
  console.error('Progress error:', error instanceof Error ? error.message : 'unknown');
  c.header('Cache-Control', 'private, no-store');
  return c.json({ status: 'error', code: 'server_error', message: 'Progress is temporarily unavailable.' }, 500);
}

export const progress = new Hono();

progress.get('/', async (c) => {
  try {
    return send(c, await handleLoadProgress(deps, { mode: c.req.query('mode'), puzzleId: c.req.query('puzzleId') }));
  } catch (error) {
    return failure(c, error);
  }
});

progress.get('/medals', async (c) => {
  try {
    return send(c, await handleMedals(deps, { dates: c.req.query('dates') }));
  } catch (error) {
    return failure(c, error);
  }
});

progress.get('/resume', async (c) => {
  try {
    return send(c, await handleResume(deps, { difficulty: c.req.query('difficulty') }));
  } catch (error) {
    return failure(c, error);
  }
});

progress.post('/', async (c) => {
  try {
    // Refuse oversized bodies before reading them.
    const declared = Number(c.req.header('content-length') ?? '0');
    if (declared > MAX_PROGRESS_BODY_BYTES) return send(c, { status: 413, body: { status: 'error', code: 'too_large', message: 'That save is too large.' }, headers: { 'Cache-Control': 'private, no-store' } });
    return send(c, await handleSaveProgress(deps, await c.req.text()));
  } catch (error) {
    return failure(c, error);
  }
});
