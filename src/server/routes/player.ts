import { Hono } from 'hono';
import { redis } from '@devvit/web/server';
import { defaultPlayerLimiter, handleCurrentPlayer } from '../../shared/player/player-handlers';
import { RedisProfileStore } from '../../shared/player/profile-store';
import { devvitIdentity } from '../core/identity';

/**
 * GET /api/player: the current Reddit player (or anonymous), with a minimal
 * WorldShift profile. Identity is derived on the server only; see
 * `shared/player/identity.ts`. The response never includes the Reddit user id.
 */

const limiter = defaultPlayerLimiter(() => Date.now());
const profiles = new RedisProfileStore(redis);

export const player = new Hono();

player.get('/', async (c) => {
  try {
    const response = await handleCurrentPlayer({ source: devvitIdentity, profiles, limiter });
    for (const [name, value] of Object.entries(response.headers ?? {})) c.header(name, value);
    return c.json(response.body, response.status === 200 ? 200 : response.status === 429 ? 429 : 503);
  } catch (error) {
    console.error('Player profile error:', error);
    c.header('Cache-Control', 'private, no-store');
    return c.json({ status: 'error', code: 'server_error', message: 'Your profile could not be loaded.' }, 500);
  }
});
