import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { createServer, getServerPort } from '@devvit/web/server';
import { daily, warmDailyChallenges } from './routes/daily';
import { archive, practice, warmArchive } from './routes/modes';
import { forms } from './routes/forms';
import { player } from './routes/player';
import { community } from './routes/community';
import { leaderboard } from './routes/leaderboard';
import { progress } from './routes/progress';
import { stats } from './routes/stats';
import { onboarding } from './routes/onboarding';
import { settings } from './routes/settings';
import { menu } from './routes/menu';
import { triggers } from './routes/triggers';

const app = new Hono();
const internal = new Hono();

internal.route('/menu', menu);
internal.route('/form', forms);
internal.route('/triggers', triggers);

app.route('/api/daily', daily);
app.route('/api/archive', archive);
app.route('/api/practice', practice);
app.route('/api/player', player);
app.route('/api/progress', progress);
app.route('/api/leaderboard', leaderboard);
app.route('/api/stats', stats);
app.route('/api/onboarding', onboarding);
app.route('/api/settings', settings);
app.route('/api/community', community);
// The template's /api/init, /api/increment and /api/decrement counter routes (routes/api.ts) are no longer
// mounted: nothing in the game used them, and /increment allowed unauthenticated, unlimited Redis writes.
app.route('/internal', internal);

serve({
  fetch: app.fetch,
  createServer,
  port: getServerPort(),
});

warmDailyChallenges();
warmArchive();
