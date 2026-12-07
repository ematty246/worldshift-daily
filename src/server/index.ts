import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { createServer, getServerPort } from '@devvit/web/server';
import { daily } from './routes/daily';
import { archive, practice } from './routes/modes';
import { privacy, privacyTasks, protectPlayer } from './routes/privacy';
import { player } from './routes/player';
import { community } from './routes/community';
import { leaderboard } from './routes/leaderboard';
import { progress } from './routes/progress';
import { stats } from './routes/stats';
import { onboarding } from './routes/onboarding';
import { settings } from './routes/settings';
import { menu } from './routes/menu';
import { triggers } from './routes/triggers';
import { clues } from './routes/clues';

const app = new Hono();
const internal = new Hono();

internal.route('/menu', menu);
internal.route('/privacy', privacyTasks);
internal.route('/triggers', triggers);

app.route('/api/daily', daily);
app.route('/api/archive', archive);
app.route('/api/practice', practice);
app.route('/api/privacy', privacy);
for (const route of ['player', 'progress', 'leaderboard', 'community', 'stats', 'settings', 'onboarding', 'clue']) {
  // The route roots (for example GET /api/player and GET /api/progress) are
  // used directly by the client; protect them as well as any nested paths.
  app.use('/api/' + route, protectPlayer);
  app.use('/api/' + route + '/*', protectPlayer);
}
app.route('/api/player', player);
app.route('/api/progress', progress);
app.route('/api/leaderboard', leaderboard);
app.route('/api/stats', stats);
app.route('/api/onboarding', onboarding);
app.route('/api/settings', settings);
app.route('/api/community', community);
app.route('/api/clue', clues);
// The template's /api/init, /api/increment and /api/decrement counter routes (routes/api.ts) are no longer
// mounted: nothing in the game used them, and /increment allowed unauthenticated, unlimited Redis writes.
app.route('/internal', internal);

serve({
  fetch: app.fetch,
  createServer,
  port: getServerPort(),
});
