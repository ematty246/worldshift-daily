import { LEADERBOARD_ENDPOINT, parseLeaderboardResponse, type LeaderboardKind, type LeaderboardResponse } from '../../shared/leaderboard/leaderboard';
import { loadMode, type ModeLoadResult } from '../../shared/modes/mode-load';
import { browserFetch } from '../daily/DailyGate';

/**
 * Loads one page of a leaderboard (timeout, one retry for network and server trouble, strict validation). `key` is a
 * date (daily) or ISO week (weekly); null means the current one. The client sends no identity: the server knows who is
 * asking from the Reddit session.
 */
export function loadLeaderboard(kind: LeaderboardKind, key: string | null, page: number): Promise<ModeLoadResult<LeaderboardResponse>> {
  const period = key === null ? '' : `&${kind === 'daily' ? 'date' : 'week'}=${encodeURIComponent(key)}`;
  return loadMode({ fetchImpl: browserFetch, url: `${LEADERBOARD_ENDPOINT}?kind=${kind}${period}&page=${page}`, parse: parseLeaderboardResponse, timeoutMs: 8000, maxAttempts: 2 });
}
