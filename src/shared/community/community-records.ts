import { MEDALS, type Medal } from '../daily/rating.ts';
import { playerKeys } from '../player/player-keys.ts';
import type { KvHIncr, ProgressKV } from '../progress/progress-store.ts';
import type { MedalCounts } from './community.ts';

/**
 * SERVER-ONLY storage records for the community totals (Phase 6F).
 *
 * Two keys per UTC day and player:
 *   ws:v1:community:{date}                    hash   participants, gold, silver, bronze   (shared; only incremented)
 *   ws:v1:player:{t2}:community:{date}        string this player's own marker             (private; read-and-write gated)
 *
 * The shared counters are never written directly. A player's marker records what that player has already contributed
 * (took part, and their best medal if they restored the world). Every counter change is the *difference* between the
 * marker before and after, and the marker is part of the same watched transaction as the save, so:
 *   - a retry or duplicate sees the marker already set and changes nothing (no double count);
 *   - two saves racing for one player conflict on the marker and the loser re-reads (no double count);
 *   - a medal improvement moves one count from the old medal to the new one (replaced, never added);
 *   - a winner always has a marker with `participated`, so winners can never outnumber participants.
 * Other players' increments commute, so they need no watching. Participants are the players who made a valid on-time
 * daily action; late completions, guests, archive, practice and the tutorial never reach this code.
 */

const SCHEMA = 1;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export type Marker = { readonly participated: true; readonly medal: Medal | null };

/** `damaged` is never guessed at: it blocks changes for that player-day instead of risking a double count. */
export type MarkerState = { readonly kind: 'absent' } | { readonly kind: 'ok'; readonly marker: Marker } | { readonly kind: 'damaged' };

export function readMarker(raw: string | null): MarkerState {
  if (raw === null) return { kind: 'absent' };
  try {
    const data: unknown = JSON.parse(raw);
    if (!isRecord(data) || data['schema'] !== SCHEMA || data['participated'] !== true) return { kind: 'damaged' };
    const medal = data['medal'];
    if (medal === null) return { kind: 'ok', marker: { participated: true, medal: null } };
    const known = MEDALS.find((m) => m === medal);
    return known ? { kind: 'ok', marker: { participated: true, medal: known } } : { kind: 'damaged' };
  } catch {
    return { kind: 'damaged' };
  }
}

export function serializeMarker(marker: Marker): string {
  return JSON.stringify({ schema: SCHEMA, participated: true, medal: marker.medal });
}

export type ContributionChange = { readonly marker: Marker; readonly hincrs: readonly KvHIncr[] };

/**
 * What this save changes, given what the player has already contributed.
 *   participates  a valid, on-time daily action was just saved
 *   medal         the player's best verified on-time medal for the day, if they have restored the world
 * Returns null when nothing changes (the common case after the first save).
 */
export function contributionChange(date: string, state: MarkerState, input: { readonly participates: boolean; readonly medal: Medal | null }): ContributionChange | null {
  if (state.kind === 'damaged') return null;
  const key = playerKeys.community(date);
  const inc = (field: string, by: number): KvHIncr => ({ key, field, by });
  if (state.kind === 'absent') {
    if (!input.participates && input.medal === null) return null;
    // A restorer is always a participant, even if this is the first thing we know about them.
    return { marker: { participated: true, medal: input.medal }, hincrs: [inc('participants', 1), ...(input.medal ? [inc(input.medal, 1)] : [])] };
  }
  if (input.medal === null || input.medal === state.marker.medal) return null;
  return {
    marker: { participated: true, medal: input.medal },
    hincrs: [...(state.marker.medal ? [inc(state.marker.medal, -1)] : []), inc(input.medal, 1)],
  };
}

// ----------------------------------------------------------------- reads

function whole(value: string | null | undefined): number {
  const n = Number(value ?? '0');
  return Number.isInteger(n) && n > 0 ? n : 0;
}

export type CommunityCounts = { readonly participants: number; readonly restorations: number; readonly medals: MedalCounts };

/** One batched read. Restorations are the medal counts' sum, so they can never disagree with the distribution. */
export async function readCommunityCounts(kv: ProgressKV, date: string): Promise<CommunityCounts> {
  const [participants, gold, silver, bronze] = await kv.hMGet(playerKeys.community(date), ['participants', 'gold', 'silver', 'bronze']);
  const medals = { gold: whole(gold), silver: whole(silver), bronze: whole(bronze) };
  const restorations = medals.gold + medals.silver + medals.bronze;
  // Safety net only: the writes guarantee this, but a display must never show winners without participants.
  return { participants: Math.max(whole(participants), restorations), restorations, medals };
}

/**
 * Whether a stored daily attempt proves a valid on-time action (legacy catch-up): it must name this date's puzzle, hold at
 * least one action, and have been last saved before the day ended (so it was certainly on time). Anything else is not
 * counted: older data is never guessed into participation.
 */
export function attemptShowsParticipation(raw: string | null, date: string, deadlineMs: number): boolean {
  if (raw === null) return false;
  try {
    const data: unknown = JSON.parse(raw);
    if (!isRecord(data) || data['mode'] !== 'daily' || data['puzzleId'] !== `daily-${date}`) return false;
    const actions = data['actions'];
    const updatedAt = data['updatedAt'];
    if (!Array.isArray(actions) || actions.length === 0 || typeof updatedAt !== 'string') return false;
    const at = Date.parse(updatedAt);
    return !Number.isNaN(at) && at < deadlineMs;
  } catch {
    return false;
  }
}
