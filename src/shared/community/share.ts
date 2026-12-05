import { difficultyLabel } from '../daily/daily-challenge.ts';
import { DAILY_DIFFICULTIES, type DailyDifficulty } from '../daily/daily-format.ts';
import { MEDALS, medalLabel, type Medal } from '../daily/rating.ts';
import { isRealDate } from '../leaderboard/leaderboard.ts';
import type { Parsed } from '../modes/modes.ts';
import { MAX_SAVED_ACTIONS } from '../progress/progress.ts';

/**
 * Spoiler-free result sharing (Phase 6F). Pure functions.
 *
 * A share message is built ONLY from a short list of summary values: the challenge number and date, the difficulty,
 * the verified best move count, the medal and the restoration percentage. It has no input that could carry island
 * positions, rotations, an action list, a solution, an account id or another player's data, and the symbolic line only
 * counts moves, so it shows how efficient the run was but nothing about how it was solved.
 */

export const SHARE_MAX_LENGTH = 400;

export type ShareInput = {
  readonly challengeNumber: number;
  /** UTC date of the challenge, YYYY-MM-DD. */
  readonly date: string;
  readonly difficulty: DailyDifficulty;
  /** The verified best move count (from the server). */
  readonly moves: number;
  readonly moveBudget: number;
  readonly medal: Medal;
  readonly restoredPercent: number;
  /** A link to the game post, or null when none is known. */
  readonly link: string | null;
};

export type ShareMessage = {
  /** The full text to copy or share, links included. */
  readonly text: string;
  /** The same result without the emoji line, for screen readers and plain-text fields. */
  readonly plain: string;
};

const MEDAL_EMOJI: Readonly<Record<Medal, string>> = { gold: '🥇', silver: '🥈', bronze: '🥉' };
const USED = '🟩';
const UNUSED = '⬛';

const POST_ID = /^t3_[a-z0-9]{4,12}$/;
const SUBREDDIT = /^[A-Za-z0-9_]{3,21}$/;

/**
 * A reddit.com link to the current post from the Devvit client context, or null when it is not a well-formed post id.
 * Only the post id and subreddit name from the official context are used; nothing is taken from the page URL.
 */
export function safePostLink(postId: string | null | undefined, subredditName: string | null | undefined): string | null {
  if (typeof postId !== 'string' || !POST_ID.test(postId)) return null;
  const id = postId.slice(3);
  if (typeof subredditName === 'string' && SUBREDDIT.test(subredditName)) return `https://www.reddit.com/r/${subredditName}/comments/${id}/`;
  return `https://www.reddit.com/comments/${id}/`;
}

export function validateShareInput(input: ShareInput): Parsed<ShareInput> {
  if (!Number.isInteger(input.challengeNumber) || input.challengeNumber < 1 || input.challengeNumber > 100_000) return { ok: false, reason: 'challenge number is not valid' };
  if (!isRealDate(input.date)) return { ok: false, reason: 'date is not valid' };
  if (!DAILY_DIFFICULTIES.some((d) => d === input.difficulty)) return { ok: false, reason: 'difficulty is not valid' };
  if (!Number.isInteger(input.moveBudget) || input.moveBudget < 1 || input.moveBudget > MAX_SAVED_ACTIONS) return { ok: false, reason: 'move budget is not valid' };
  if (!Number.isInteger(input.moves) || input.moves < 1 || input.moves > input.moveBudget) return { ok: false, reason: 'moves are not valid' };
  if (!MEDALS.some((m) => m === input.medal)) return { ok: false, reason: 'medal is not valid' };
  if (!Number.isInteger(input.restoredPercent) || input.restoredPercent < 0 || input.restoredPercent > 100) return { ok: false, reason: 'restoration percentage is not valid' };
  if (input.link !== null && !/^https:\/\/www\.reddit\.com\/(r\/[A-Za-z0-9_]{3,21}\/)?comments\/[a-z0-9]{4,12}\/$/.test(input.link)) return { ok: false, reason: 'link is not a reddit.com post link' };
  return { ok: true, value: input };
}

function shortDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** Null when any input is not valid, so a bad value can never produce a half-trusted message. */
export function buildShareMessage(input: ShareInput): ShareMessage | null {
  const checked = validateShareInput(input);
  if (!checked.ok) return null;
  const { challengeNumber, date, difficulty, moves, moveBudget, medal, restoredPercent, link } = checked.value;
  const header = `WorldShift Daily #${challengeNumber} · ${shortDate(date)} · ${difficultyLabel(difficulty)}`;
  const summary = `${medalLabel(medal)} · ${moves}/${moveBudget} moves · ${restoredPercent}% restored`;
  const plain = `${header}\n${summary}\nVerified on Reddit`;
  const lines = [header, `${MEDAL_EMOJI[medal]} ${summary}`, USED.repeat(moves) + UNUSED.repeat(moveBudget - moves), 'Verified on Reddit'];
  if (link) lines.push(link);
  const text = lines.join('\n');
  return text.length <= SHARE_MAX_LENGTH ? { text, plain: link ? `${plain}\n${link}` : plain } : null;
}
