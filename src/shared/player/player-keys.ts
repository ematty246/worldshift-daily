import { GAME_MODES, type GameMode } from '../modes/modes.ts';
import { isRedditUserId } from './identity.ts';

/**
 * SERVER-ONLY Redis key conventions (Phase 6A defines them; Phase 6B+ uses most of them).
 *
 * Scope: Devvit gives every app installation (one subreddit) its own Redis
 * namespace, so these keys are already installation-scoped; nothing here
 * repeats the subreddit. `ws:v1:` versions the layout so a later migration
 * can live beside it.
 *
 * Every segment is validated before a key is built, so an id containing `:`
 * or other separators can never address another player's data. Keys hold the
 * Reddit user id (stable across username changes), never the username.
 *
 *   ws:v1:player:{t2_id}:profile                      hash   created in 6A (createdAt, schema)
 *   ws:v1:player:{t2_id}:progress:{mode}:{puzzleId}   hash   6B  saved actions for one puzzle
 *   ws:v1:player:{t2_id}:onboarding                   hash   first-time tutorial outcome (tutorial = completed | skipped, at = date)
 *   ws:v1:player:{t2_id}:settings                      hash   audio, graphics, motion, environment and weather preferences (one field each; patched, never replaced)
 *   ws:v1:player:{t2_id}:stats                        string 6E best verified result per day + permanent achievement unlocks
 *   ws:v1:leaderboard:daily:{YYYY-MM-DD}              zset   6D daily ranking (member = account id, score = 6C entry score)
 *   ws:v1:leaderboard:daily:{YYYY-MM-DD}:medals       hash   6D member -> medal
 *   ws:v1:leaderboard:people                          hash   6D member -> {username, avatar} (from the trusted context)
 *   ws:v1:player:{t2_id}:week:{YYYY-Www}              string 6D weekly contributions, one best result per date
 *   ws:v1:leaderboard:weekly:{YYYY-Www}               zset   6B+ ISO-week ranking
 *   ws:v1:community:{YYYY-MM-DD}                      hash   6F community totals: participants, gold, silver, bronze
 *   ws:v1:player:{t2_id}:community:{YYYY-MM-DD}       string 6F this player's own contribution marker (gates every increment)
 */

export const KEY_PREFIX = 'ws:v1';

const PUZZLE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const DATE_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;
const WEEK_KEY = /^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/;

function userSegment(userId: string): string {
  if (!isRedditUserId(userId)) throw new Error('A player key needs a Reddit user id (t2_…).');
  return userId;
}

function dateSegment(dateKey: string): string {
  const match = DATE_KEY.exec(dateKey);
  if (!match) throw new Error('A dated key needs a YYYY-MM-DD date.');
  const time = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (new Date(time).toISOString().slice(0, 10) !== dateKey) throw new Error('A dated key needs a real calendar date.');
  return dateKey;
}

export const playerKeys = {
  profile: (userId: string): string => `${KEY_PREFIX}:player:${userSegment(userId)}:profile`,
  progress: (userId: string, mode: GameMode, puzzleId: string): string => {
    if (!GAME_MODES.includes(mode)) throw new Error('Unknown game mode.');
    if (!PUZZLE_ID.test(puzzleId)) throw new Error('A progress key needs a puzzle id.');
    return `${KEY_PREFIX}:player:${userSegment(userId)}:progress:${mode}:${puzzleId}`;
  },
  /** 6B: the completed result for one puzzle, kept apart from the attempt. */
  result: (userId: string, mode: GameMode, puzzleId: string): string => {
    if (!GAME_MODES.includes(mode)) throw new Error('Unknown game mode.');
    if (!PUZZLE_ID.test(puzzleId)) throw new Error('A result key needs a puzzle id.');
    return `${KEY_PREFIX}:player:${userSegment(userId)}:result:${mode}:${puzzleId}`;
  },
  /** 6C: this player's verified competitive entry for one daily challenge (one per player per UTC day). */
  competitive: (userId: string, dateKey: string): string => `${KEY_PREFIX}:player:${userSegment(userId)}:competitive:daily:${dateSegment(dateKey)}`,
  /** 6F: what this player has contributed to one day's community totals (written once per change, gates every increment). */
  communityMarker: (userId: string, dateKey: string): string => `${KEY_PREFIX}:player:${userSegment(userId)}:community:${dateSegment(dateKey)}`,
  /** The first-time tutorial outcome (completed or skipped); it follows the player across devices. */
  onboarding: (userId: string): string => `${KEY_PREFIX}:player:${userSegment(userId)}:onboarding`,
  /** Preferences that follow the player across devices (audio, quality, motion, environment time, weather). */
  settings: (userId: string): string => `${KEY_PREFIX}:player:${userSegment(userId)}:settings`,
  /** 6E: this player's statistics (best verified result per UTC day, permanent unlocks, sync marker). */
  stats: (userId: string): string => `${KEY_PREFIX}:player:${userSegment(userId)}:stats`,
  /** 6D: this player's weekly contributions (one best result per date), the source of their weekly points. */
  week: (userId: string, weekKey: string): string => {
    if (!WEEK_KEY.test(weekKey)) throw new Error('A weekly key needs an ISO week (YYYY-Www).');
    return `${KEY_PREFIX}:player:${userSegment(userId)}:week:${weekKey}`;
  },
  /** 6D: hash of a daily board's medals, member -> medal (the sorted set only holds the score). */
  dailyMedals: (dateKey: string): string => `${KEY_PREFIX}:leaderboard:daily:${dateSegment(dateKey)}:medals`,
  /** 6D: hash member -> {username, avatar}: what boards show. Written only from the trusted Devvit context. */
  people: (): string => `${KEY_PREFIX}:leaderboard:people`,
  /** 6B: sorted set of this player's practice puzzle ids by last save (bounds practice storage). */
  practiceIndex: (userId: string): string => `${KEY_PREFIX}:player:${userSegment(userId)}:practice-index`,
  /** 6B: hash of resume pointers (`last`, `practice:<difficulty>`). */
  session: (userId: string): string => `${KEY_PREFIX}:player:${userSegment(userId)}:session`,
  streak: (userId: string): string => `${KEY_PREFIX}:player:${userSegment(userId)}:streak`,
  achievements: (userId: string): string => `${KEY_PREFIX}:player:${userSegment(userId)}:achievements`,
  dailyLeaderboard: (dateKey: string): string => `${KEY_PREFIX}:leaderboard:daily:${dateSegment(dateKey)}`,
  weeklyLeaderboard: (weekKey: string): string => {
    if (!WEEK_KEY.test(weekKey)) throw new Error('A weekly key needs an ISO week (YYYY-Www).');
    return `${KEY_PREFIX}:leaderboard:weekly:${weekKey}`;
  },
  community: (dateKey: string): string => `${KEY_PREFIX}:community:${dateSegment(dateKey)}`,
} as const;

/** ISO-8601 week of a UTC date, e.g. 2026-12-02 -> "2026-W49". Weeks start on Monday. */
export function isoWeekKey(dateKey: string): string {
  dateSegment(dateKey);
  const date = new Date(`${dateKey}T00:00:00Z`);
  const weekday = date.getUTCDay() === 0 ? 7 : date.getUTCDay();
  // The Thursday of this week decides the ISO year.
  const thursday = new Date(date.getTime() + (4 - weekday) * 86_400_000);
  const year = thursday.getUTCFullYear();
  const week = Math.floor((thursday.getTime() - Date.UTC(year, 0, 1)) / (7 * 86_400_000)) + 1;
  return `${year}-W${String(week).padStart(2, '0')}`;
}
