import { Hono } from 'hono';
import type { Context } from 'hono';
import { defaultCommunityLimiter, handleCommunity } from '../../shared/community/community-handlers';
import { CommunityService } from '../../shared/community/community-service';
import type { HandlerResponse } from '../../shared/modes/mode-handlers';
import { devvitIdentity } from '../core/identity';
import { devvitProgressKV } from '../core/progress-kv';
import { modeService } from './modes';

/**
 * GET /api/community: the day's community restoration totals (Phase 6F). All logic lives in `shared/community` (unit
 * tested). The service is shared with /api/progress, which writes the counters inside its competitive transaction.
 */

export const communityService = new CommunityService({ kv: devvitProgressKV, launchDate: modeService.launchDate.key });
const deps = { source: devvitIdentity, service: communityService, limiter: defaultCommunityLimiter(() => Date.now()) };

function send(c: Context, response: HandlerResponse): Response {
  for (const [name, value] of Object.entries(response.headers ?? {})) c.header(name, value);
  const status = response.status;
  return c.json(response.body, status === 200 ? 200 : status === 400 ? 400 : status === 403 ? 403 : status === 404 ? 404 : status === 429 ? 429 : status === 503 ? 503 : 500);
}

export const community = new Hono();

community.get('/', async (c) => {
  try {
    return send(c, await handleCommunity(deps, { date: c.req.query('date') }));
  } catch (error) {
    console.error('Community error:', error instanceof Error ? error.message : 'unknown');
    c.header('Cache-Control', 'private, no-store');
    return c.json({ status: 'error', code: 'server_error', message: 'Community totals are temporarily unavailable.' }, 500);
  }
});
