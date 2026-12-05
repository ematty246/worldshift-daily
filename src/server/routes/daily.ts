import { Hono } from 'hono';
import type { ApiErrorResponse, DailyChallenge } from '../../shared/daily/daily-challenge';
import { DailyService } from '../../shared/daily/daily-service';

/**
 * GET /api/daily: today's challenge (UTC) with public puzzle data only.
 *
 * - No query parameters are read: a client cannot ask for another date, so
 *   tomorrow's pre-generated puzzle is never reachable early.
 * - The response is `no-store`: it carries the server clock the client uses
 *   for its countdown.
 * - Generation is cached and de-duplicated in `DailyService`.
 */

function readLaunchDate(): string | undefined {
  try {
    return process.env['WORLDSHIFT_LAUNCH_DATE'];
  } catch {
    return undefined;
  }
}

export const dailyService = new DailyService({ launchDate: readLaunchDate() });

export const daily = new Hono();

daily.get('/', async (c) => {
  try {
    const challenge = await dailyService.getRatedChallenge();
    c.header('Cache-Control', 'no-store');
    return c.json<DailyChallenge>(challenge);
  } catch (error) {
    console.error('Daily challenge error:', error);
    c.header('Cache-Control', 'no-store');
    return c.json<ApiErrorResponse>({ status: 'error', message: 'Today’s challenge could not be prepared.' }, 500);
  }
});

/** Pre-generates today and tomorrow in the background after startup. Failures are logged, never fatal. */
export function warmDailyChallenges(): void {
  setTimeout(() => {
    dailyService.warm().catch((error: unknown) => console.error('Daily warm-up failed:', error));
  }, 0);
}
