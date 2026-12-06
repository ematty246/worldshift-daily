import { DAILY_DIFFICULTIES, type DailyDifficulty } from '../daily/daily-format.ts';
import { parseAchievementIds, type AchievementId } from '../stats/achievement-ids.ts';
import { MEDALS, type Medal } from '../daily/rating.ts';
import { GAME_MODES, PRACTICE_CODE_PATTERN, type GameMode, type Parsed } from '../modes/modes.ts';
import { TURN_DIRECTIONS, type HistoryEntry, type TurnDirection } from '../puzzle-engine.ts';
import type { PuzzleOutcome } from '../resource-engine.ts';
import { MOVE_BUDGET } from '../world-layout.ts';

/**
 * Client-safe save/resume protocol (Phase 6B).
 *
 * The client saves only the *actions* it played (its current history, after
 * undo and reset have been applied). The server replays them through the
 * authoritative puzzle and resource engines and derives everything else:
 * board, moves used, restoration and medal. Nothing the client reports about
 * the board is ever stored or trusted.
 */

export const PROGRESS_API_VERSION = 1;
export const PROGRESS_ENDPOINT = '/api/progress';
export const PROGRESS_RESUME_ENDPOINT = '/api/progress/resume';
/** The player's earned medals for a list of archive days (`?dates=YYYY-MM-DD,...`). */
export const PROGRESS_MEDALS_ENDPOINT = '/api/progress/medals';
export const MAX_MEDAL_DATES = 100;
/** A full save is at most ten small actions; anything larger is refused before parsing. */
export const MAX_PROGRESS_BODY_BYTES = 4096;
export const MAX_SAVED_ACTIONS = MOVE_BUDGET;
export const MAX_REVISION = 1_000_000;

export type SavedAction =
  | { readonly type: 'MOVE_ISLAND'; readonly islandId: string; readonly to: { readonly row: number; readonly col: number } }
  | { readonly type: 'ROTATE_ISLAND'; readonly islandId: string; readonly direction: TurnDirection };

/** Accepted moves only (undo and reset are already applied), oldest first. */
export function historyToActions(history: readonly HistoryEntry[]): SavedAction[] {
  return history.map((entry) =>
    entry.type === 'MOVE_ISLAND'
      ? { type: 'MOVE_ISLAND', islandId: entry.islandId, to: { row: entry.to.row, col: entry.to.col } }
      : { type: 'ROTATE_ISLAND', islandId: entry.islandId, direction: entry.direction },
  );
}

export function sameActions(a: readonly SavedAction[], b: readonly SavedAction[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** What the server reconstructed from the saved actions. */
export type ProgressSnapshot = {
  readonly mode: GameMode;
  readonly puzzleId: string;
  readonly actions: readonly SavedAction[];
  readonly revision: number;
  readonly movesUsed: number;
  readonly movesRemaining: number;
  readonly restorationPercent: number;
  readonly outcome: PuzzleOutcome;
  readonly updatedAt: string;
};

/** A completed puzzle, kept apart from the attempt so Reset and Play Again never erase it. */
export type CompletedResult = {
  readonly mode: GameMode;
  readonly puzzleId: string;
  /** The first completion: never changes once recorded. */
  readonly medal: Medal;
  readonly movesUsed: number;
  readonly restorationPercent: number;
  readonly completedAt: string;
  /** Distinct completions (a retried save is never counted twice). */
  readonly completions: number;
  readonly bestMovesUsed: number;
  readonly bestMedal: Medal;
};

/**
 * Phase 6C: a player's verified competitive result for one daily challenge (one per player per day).
 * Everything here was computed by the server from replayed actions and the server clock.
 */
export type CompetitiveEntry = {
  readonly date: string;
  readonly puzzleId: string;
  /** The first on-time completion; never changes. */
  readonly firstMovesUsed: number;
  readonly firstMedal: Medal;
  readonly firstCompletedAt: string;
  /** The best on-time completion; only fewer moves replace it. */
  readonly bestMovesUsed: number;
  readonly bestMedal: Medal;
  readonly bestAchievedAt: string;
  readonly improvements: number;
  /** Ranking key for Phase 6D: lower is better (moves first, then the earlier server time). */
  readonly score: number;
};

/** What this save or load means for the daily competition (null outside Today's Challenge). */
export type CompetitiveView = {
  /** End of the challenge's UTC day: completions at or after it are personal only. */
  readonly deadline: string;
  readonly open: boolean;
  readonly entry: CompetitiveEntry | null;
  /** created/improved/unchanged: an on-time completion was verified; late: completed after the deadline; none: no completion in this request. */
  readonly change: 'created' | 'improved' | 'unchanged' | 'late' | 'none';
};

export type ProgressResponse = {
  readonly apiVersion: typeof PROGRESS_API_VERSION;
  readonly progress: ProgressSnapshot | null;
  readonly result: CompletedResult | null;
  readonly competitive: CompetitiveView | null;
  readonly serverTime: string;
};

export type SaveRequest = {
  readonly mode: GameMode;
  readonly puzzleId: string;
  /** The revision this save builds on (0 when nothing has been saved yet). */
  readonly baseRevision: number;
  /** Random per change; a retry reuses it, so the server applies it at most once. */
  readonly opId: string;
  readonly actions: readonly SavedAction[];
};

export type SaveResponse = {
  /** Phase 6E: achievements this save unlocked (usually none). */
  readonly unlocked: readonly AchievementId[];
  readonly apiVersion: typeof PROGRESS_API_VERSION;
  /** `duplicate`: this opId was already applied (a retry); nothing changed. */
  readonly status: 'saved' | 'duplicate';
  readonly progress: ProgressSnapshot;
  readonly result: CompletedResult | null;
  /** True when this save turned an unfinished attempt into a completion. */
  readonly completedNow: boolean;
  readonly competitive: CompetitiveView | null;
  readonly serverTime: string;
};

/** 409: another tab or device saved first. Carries the server's version so the player can choose. */
export type SaveConflict = {
  readonly status: 'error';
  readonly code: 'conflict';
  readonly message: string;
  readonly progress: ProgressSnapshot | null;
};

export type ResumeTarget =
  | { readonly mode: 'archive'; readonly date: string; readonly puzzleId: string; readonly updatedAt: string }
  | { readonly mode: 'practice'; readonly difficulty: DailyDifficulty; readonly code: string; readonly puzzleId: string; readonly updatedAt: string };

export type ResumeResponse = {
  readonly apiVersion: typeof PROGRESS_API_VERSION;
  readonly target: ResumeTarget | null;
  readonly serverTime: string;
};

export type EarnedMedal = { readonly date: string; readonly medal: 'gold' | 'silver' | 'bronze' };

export type MedalsResponse = {
  readonly apiVersion: typeof PROGRESS_API_VERSION;
  /** Only days the player has finished (an unfinished puzzle has no entry). */
  readonly medals: readonly EarnedMedal[];
};

// ------------------------------------------------------------ puzzle ids

export type PuzzleRef =
  | { readonly kind: 'dated'; readonly date: string }
  | { readonly kind: 'practice'; readonly difficulty: DailyDifficulty; readonly code: string };

const DATED_ID = /^daily-(\d{4}-\d{2}-\d{2})$/;
const PRACTICE_ID = /^practice-(easy|medium|hard)-([a-z0-9]{6})$/;

function realDate(key: string): boolean {
  const time = Date.parse(`${key}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === key;
}

/** The puzzle a mode/id pair names, or null when they do not belong together. */
export function parsePuzzleRef(mode: GameMode, puzzleId: string): PuzzleRef | null {
  if (mode === 'practice') {
    const match = PRACTICE_ID.exec(puzzleId);
    const difficulty = DAILY_DIFFICULTIES.find((d) => d === match?.[1]);
    const code = match?.[2];
    if (!difficulty || !code || !PRACTICE_CODE_PATTERN.test(code)) return null;
    return { kind: 'practice', difficulty, code };
  }
  const match = DATED_ID.exec(puzzleId);
  const date = match?.[1];
  return date && realDate(date) ? { kind: 'dated', date } : null;
}

/** 16 random characters for an operation id. */
export function newOpId(): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

// ------------------------------------------------------------ parsing

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function onlyKeys(record: Record<string, unknown>, allowed: readonly string[], where: string): string | null {
  for (const key of Object.keys(record)) if (!allowed.includes(key)) return `${where} has an unexpected field "${key}"`;
  return null;
}

function isIntIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function isMode(value: unknown): value is GameMode {
  return GAME_MODES.some((mode) => mode === value);
}

function isMedal(value: unknown): value is Medal {
  return MEDALS.some((medal) => medal === value);
}

function isOutcome(value: unknown): value is PuzzleOutcome {
  return value === 'playing' || value === 'restored' || value === 'moves_exhausted';
}

function isTurn(value: unknown): value is TurnDirection {
  return TURN_DIRECTIONS.some((turn) => turn === value);
}

function isTime(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value));
}

const ISLAND_ID = /^[a-z][a-z0-9-]{0,39}$/;
const OP_ID = /^[a-f0-9]{16,64}$/;

export function parseSavedAction(input: unknown, index: number): Parsed<SavedAction> {
  const where = `actions[${index}]`;
  if (!isRecord(input)) return { ok: false, reason: `${where} must be an object` };
  const { type, islandId } = input;
  if (typeof islandId !== 'string' || !ISLAND_ID.test(islandId)) return { ok: false, reason: `${where}.islandId is not valid` };
  if (type === 'MOVE_ISLAND') {
    const extra = onlyKeys(input, ['type', 'islandId', 'to'], where);
    if (extra) return { ok: false, reason: extra };
    const to = input['to'];
    if (!isRecord(to) || onlyKeys(to, ['row', 'col'], `${where}.to`) || !isIntIn(to['row'], 0, 15) || !isIntIn(to['col'], 0, 15)) {
      return { ok: false, reason: `${where}.to is not a cell` };
    }
    return { ok: true, value: { type, islandId, to: { row: to['row'], col: to['col'] } } };
  }
  if (type === 'ROTATE_ISLAND') {
    const extra = onlyKeys(input, ['type', 'islandId', 'direction'], where);
    if (extra) return { ok: false, reason: extra };
    const direction = input['direction'];
    if (!isTurn(direction)) return { ok: false, reason: `${where}.direction is not valid` };
    return { ok: true, value: { type, islandId, direction } };
  }
  return { ok: false, reason: `${where}.type must be MOVE_ISLAND or ROTATE_ISLAND` };
}

function parseActions(input: unknown): Parsed<SavedAction[]> {
  if (!Array.isArray(input)) return { ok: false, reason: 'actions must be a list' };
  if (input.length > MAX_SAVED_ACTIONS) return { ok: false, reason: `at most ${MAX_SAVED_ACTIONS} actions can be saved` };
  const actions: SavedAction[] = [];
  for (let i = 0; i < input.length; i += 1) {
    const parsed = parseSavedAction(input[i], i);
    if (!parsed.ok) return parsed;
    actions.push(parsed.value);
  }
  return { ok: true, value: actions };
}

/** Server side: strict validation of a save body (already size-checked). */
export function parseSaveRequest(input: unknown): Parsed<SaveRequest> {
  if (!isRecord(input)) return { ok: false, reason: 'body must be an object' };
  const extra = onlyKeys(input, ['mode', 'puzzleId', 'baseRevision', 'opId', 'actions'], 'body');
  if (extra) return { ok: false, reason: extra };
  const { mode, puzzleId, baseRevision, opId } = input;
  if (!isMode(mode)) return { ok: false, reason: 'mode is not valid' };
  if (typeof puzzleId !== 'string' || puzzleId.length > 64 || !parsePuzzleRef(mode, puzzleId)) return { ok: false, reason: 'puzzleId does not name a puzzle of this mode' };
  if (!isIntIn(baseRevision, 0, MAX_REVISION)) return { ok: false, reason: 'baseRevision is not valid' };
  if (typeof opId !== 'string' || !OP_ID.test(opId)) return { ok: false, reason: 'opId is not valid' };
  const actions = parseActions(input['actions']);
  if (!actions.ok) return actions;
  return { ok: true, value: { mode, puzzleId, baseRevision, opId, actions: actions.value } };
}

export function parseSnapshot(input: unknown): Parsed<ProgressSnapshot> {
  if (!isRecord(input)) return { ok: false, reason: 'progress must be an object' };
  const extra = onlyKeys(input, ['mode', 'puzzleId', 'actions', 'revision', 'movesUsed', 'movesRemaining', 'restorationPercent', 'outcome', 'updatedAt'], 'progress');
  if (extra) return { ok: false, reason: extra };
  const { mode, puzzleId, revision, movesUsed, movesRemaining, restorationPercent, outcome, updatedAt } = input;
  if (!isMode(mode) || typeof puzzleId !== 'string' || !parsePuzzleRef(mode, puzzleId)) return { ok: false, reason: 'progress names no valid puzzle' };
  const actions = parseActions(input['actions']);
  if (!actions.ok) return actions;
  // 0 = a completed board offered from the finished-puzzle record before any attempt is saved.
  if (!isIntIn(revision, 0, MAX_REVISION)) return { ok: false, reason: 'progress.revision is not valid' };
  if (!isIntIn(movesUsed, 0, MAX_SAVED_ACTIONS) || movesUsed !== actions.value.length) return { ok: false, reason: 'progress.movesUsed does not match its actions' };
  if (!isIntIn(movesRemaining, 0, MAX_SAVED_ACTIONS)) return { ok: false, reason: 'progress.movesRemaining is not valid' };
  if (!isIntIn(restorationPercent, 0, 100)) return { ok: false, reason: 'progress.restorationPercent is not valid' };
  if (!isOutcome(outcome) || !isTime(updatedAt)) return { ok: false, reason: 'progress.outcome or updatedAt is not valid' };
  return { ok: true, value: { mode, puzzleId, actions: actions.value, revision, movesUsed, movesRemaining, restorationPercent, outcome, updatedAt } };
}

export function parseResult(input: unknown): Parsed<CompletedResult> {
  if (!isRecord(input)) return { ok: false, reason: 'result must be an object' };
  const extra = onlyKeys(input, ['mode', 'puzzleId', 'medal', 'movesUsed', 'restorationPercent', 'completedAt', 'completions', 'bestMovesUsed', 'bestMedal'], 'result');
  if (extra) return { ok: false, reason: extra };
  const { mode, puzzleId, medal, movesUsed, restorationPercent, completedAt, completions, bestMovesUsed, bestMedal } = input;
  if (!isMode(mode) || typeof puzzleId !== 'string' || !parsePuzzleRef(mode, puzzleId)) return { ok: false, reason: 'result names no valid puzzle' };
  if (!isMedal(medal) || !isMedal(bestMedal)) return { ok: false, reason: 'result medal is not valid' };
  if (!isIntIn(movesUsed, 1, MAX_SAVED_ACTIONS) || !isIntIn(bestMovesUsed, 1, movesUsed)) return { ok: false, reason: 'result moves are not valid' };
  if (!isIntIn(restorationPercent, 0, 100) || !isTime(completedAt) || !isIntIn(completions, 1, MAX_REVISION)) return { ok: false, reason: 'result fields are not valid' };
  return { ok: true, value: { mode, puzzleId, medal, movesUsed, restorationPercent, completedAt, completions, bestMovesUsed, bestMedal } };
}

function nullable<T>(value: unknown, parse: (input: unknown) => Parsed<T>): Parsed<T | null> {
  return value === null ? { ok: true, value: null } : parse(value);
}

const CHANGES = ['created', 'improved', 'unchanged', 'late', 'none'] as const;

export function parseCompetitiveEntry(input: unknown): Parsed<CompetitiveEntry> {
  if (!isRecord(input)) return { ok: false, reason: 'entry must be an object' };
  const extra = onlyKeys(input, ['date', 'puzzleId', 'firstMovesUsed', 'firstMedal', 'firstCompletedAt', 'bestMovesUsed', 'bestMedal', 'bestAchievedAt', 'improvements', 'score'], 'entry');
  if (extra) return { ok: false, reason: extra };
  const { date, puzzleId, firstMovesUsed, firstMedal, firstCompletedAt, bestMovesUsed, bestMedal, bestAchievedAt, improvements, score } = input;
  if (typeof date !== 'string' || puzzleId !== `daily-${date}` || !parsePuzzleRef('daily', puzzleId)) return { ok: false, reason: 'entry names no daily puzzle' };
  if (!isIntIn(firstMovesUsed, 1, MAX_SAVED_ACTIONS) || !isIntIn(bestMovesUsed, 1, firstMovesUsed)) return { ok: false, reason: 'entry moves are not valid' };
  if (!isMedal(firstMedal) || !isMedal(bestMedal) || !isTime(firstCompletedAt) || !isTime(bestAchievedAt)) return { ok: false, reason: 'entry medal or time is not valid' };
  if (!isIntIn(improvements, 0, MAX_SAVED_ACTIONS) || typeof score !== 'number' || !Number.isSafeInteger(score) || score <= 0) return { ok: false, reason: 'entry counters are not valid' };
  return { ok: true, value: { date, puzzleId, firstMovesUsed, firstMedal, firstCompletedAt, bestMovesUsed, bestMedal, bestAchievedAt, improvements, score } };
}

export function parseCompetitiveView(input: unknown): Parsed<CompetitiveView> {
  if (!isRecord(input)) return { ok: false, reason: 'competitive must be an object' };
  const extra = onlyKeys(input, ['deadline', 'open', 'entry', 'change'], 'competitive');
  if (extra) return { ok: false, reason: extra };
  const { deadline, open, change } = input;
  if (!isTime(deadline) || typeof open !== 'boolean') return { ok: false, reason: 'competitive deadline is not valid' };
  const known = CHANGES.find((c) => c === change);
  if (!known) return { ok: false, reason: 'competitive change is not valid' };
  const entry = nullable(input['entry'], parseCompetitiveEntry);
  if (!entry.ok) return entry;
  if ((known === 'created' || known === 'improved' || known === 'unchanged') && !entry.value) return { ok: false, reason: 'a verified completion carries its entry' };
  return { ok: true, value: { deadline, open, entry: entry.value, change: known } };
}

export function parseProgressResponse(input: unknown): Parsed<ProgressResponse> {
  if (!isRecord(input)) return { ok: false, reason: 'response must be an object' };
  const extra = onlyKeys(input, ['apiVersion', 'progress', 'result', 'competitive', 'serverTime'], 'response');
  if (extra) return { ok: false, reason: extra };
  if (input['apiVersion'] !== PROGRESS_API_VERSION) return { ok: false, reason: 'unsupported apiVersion' };
  const progress = nullable(input['progress'], parseSnapshot);
  if (!progress.ok) return progress;
  const result = nullable(input['result'], parseResult);
  if (!result.ok) return result;
  const competitive = nullable(input['competitive'], parseCompetitiveView);
  if (!competitive.ok) return competitive;
  const serverTime = input['serverTime'];
  if (!isTime(serverTime)) return { ok: false, reason: 'serverTime is not a time' };
  return { ok: true, value: { apiVersion: PROGRESS_API_VERSION, progress: progress.value, result: result.value, competitive: competitive.value, serverTime } };
}

export function parseSaveResponse(input: unknown): Parsed<SaveResponse> {
  if (!isRecord(input)) return { ok: false, reason: 'response must be an object' };
  const extra = onlyKeys(input, ['apiVersion', 'status', 'progress', 'result', 'completedNow', 'competitive', 'unlocked', 'serverTime'], 'response');
  if (extra) return { ok: false, reason: extra };
  if (input['apiVersion'] !== PROGRESS_API_VERSION) return { ok: false, reason: 'unsupported apiVersion' };
  const status = input['status'];
  if (status !== 'saved' && status !== 'duplicate') return { ok: false, reason: 'status is not valid' };
  const progress = parseSnapshot(input['progress']);
  if (!progress.ok) return progress;
  const result = nullable(input['result'], parseResult);
  if (!result.ok) return result;
  const completedNow = input['completedNow'];
  const serverTime = input['serverTime'];
  if (typeof completedNow !== 'boolean' || !isTime(serverTime)) return { ok: false, reason: 'completedNow or serverTime is not valid' };
  const competitive = nullable(input['competitive'], parseCompetitiveView);
  if (!competitive.ok) return competitive;
  const unlocked = parseAchievementIds(input['unlocked']);
  if (!unlocked.ok) return unlocked;
  return { ok: true, value: { apiVersion: PROGRESS_API_VERSION, status, progress: progress.value, result: result.value, completedNow, competitive: competitive.value, unlocked: unlocked.value, serverTime } };
}

export function parseSaveConflict(input: unknown): Parsed<SaveConflict> {
  if (!isRecord(input) || input['status'] !== 'error' || input['code'] !== 'conflict') return { ok: false, reason: 'not a conflict' };
  const message = input['message'];
  const progress = nullable(input['progress'], parseSnapshot);
  if (!progress.ok) return progress;
  return { ok: true, value: { status: 'error', code: 'conflict', message: typeof message === 'string' ? message.slice(0, 200) : 'Saved elsewhere.', progress: progress.value } };
}

export function parseMedalsResponse(input: unknown): Parsed<MedalsResponse> {
  if (!isRecord(input)) return { ok: false, reason: 'response must be an object' };
  const extra = onlyKeys(input, ['apiVersion', 'medals'], 'response');
  if (extra) return { ok: false, reason: extra };
  const list = input['medals'];
  if (input['apiVersion'] !== PROGRESS_API_VERSION || !Array.isArray(list) || list.length > MAX_MEDAL_DATES) return { ok: false, reason: 'unsupported response' };
  const medals: EarnedMedal[] = [];
  for (const item of list) {
    if (!isRecord(item) || onlyKeys(item, ['date', 'medal'], 'medal')) return { ok: false, reason: 'medal entry is not valid' };
    const { date, medal } = item;
    if (typeof date !== 'string' || !realDate(date) || (medal !== 'gold' && medal !== 'silver' && medal !== 'bronze')) return { ok: false, reason: 'medal entry is not valid' };
    medals.push({ date, medal });
  }
  return { ok: true, value: { apiVersion: PROGRESS_API_VERSION, medals } };
}

export function parseResumeResponse(input: unknown): Parsed<ResumeResponse> {
  if (!isRecord(input)) return { ok: false, reason: 'response must be an object' };
  const extra = onlyKeys(input, ['apiVersion', 'target', 'serverTime'], 'response');
  if (extra) return { ok: false, reason: extra };
  if (input['apiVersion'] !== PROGRESS_API_VERSION || !isTime(input['serverTime'])) return { ok: false, reason: 'unsupported response' };
  const raw = input['target'];
  const serverTime = String(input['serverTime']);
  if (raw === null) return { ok: true, value: { apiVersion: PROGRESS_API_VERSION, target: null, serverTime } };
  if (!isRecord(raw)) return { ok: false, reason: 'target must be an object' };
  const { mode, puzzleId, updatedAt } = raw;
  if ((mode !== 'archive' && mode !== 'practice') || typeof puzzleId !== 'string' || !isTime(updatedAt)) return { ok: false, reason: 'target is not valid' };
  const ref = parsePuzzleRef(mode, puzzleId);
  if (!ref) return { ok: false, reason: 'target names no valid puzzle' };
  if (mode === 'archive' && ref.kind === 'dated' && raw['date'] === ref.date && !onlyKeys(raw, ['mode', 'date', 'puzzleId', 'updatedAt'], 'target')) {
    return { ok: true, value: { apiVersion: PROGRESS_API_VERSION, target: { mode, date: ref.date, puzzleId, updatedAt }, serverTime } };
  }
  if (mode === 'practice' && ref.kind === 'practice' && raw['difficulty'] === ref.difficulty && raw['code'] === ref.code && !onlyKeys(raw, ['mode', 'difficulty', 'code', 'puzzleId', 'updatedAt'], 'target')) {
    return { ok: true, value: { apiVersion: PROGRESS_API_VERSION, target: { mode, difficulty: ref.difficulty, code: ref.code, puzzleId, updatedAt }, serverTime } };
  }
  return { ok: false, reason: 'target fields do not match its puzzle' };
}

// ------------------------------------------------------------ verification (Phase 6C)

/** What the victory card says about competitive verification. */
export type VerificationView =
  | { readonly kind: 'personal' }
  | { readonly kind: 'guest' }
  | { readonly kind: 'verifying' }
  | { readonly kind: 'verified'; readonly entry: CompetitiveEntry; readonly improved: boolean; readonly late: boolean }
  | { readonly kind: 'late' }
  | { readonly kind: 'failed'; readonly message: string };

export type VerificationInput = {
  readonly mode: GameMode;
  readonly account: 'signed_in' | 'guest' | 'unknown';
  /** The save indicator's state for this puzzle. */
  readonly save: 'off' | 'idle' | 'saving' | 'saved' | 'load-failed' | 'failed' | 'conflict';
  readonly saveMessage: string | null;
  /** The latest competitive view the server returned for this puzzle. */
  readonly competitive: CompetitiveView | null;
};

export function verificationView(input: VerificationInput): VerificationView {
  if (input.mode !== 'daily') return { kind: 'personal' };
  if (input.account === 'guest') return { kind: 'guest' };
  if (input.save === 'failed') return { kind: 'failed', message: input.saveMessage ?? 'The result could not be verified yet.' };
  if (input.save === 'conflict') return { kind: 'failed', message: 'This puzzle was saved elsewhere. Resolve that first to verify your result.' };
  if (input.save === 'saving' || input.account === 'unknown') return { kind: 'verifying' };
  const view = input.competitive;
  if (view?.entry) return { kind: 'verified', entry: view.entry, improved: view.change === 'improved', late: view.change === 'late' };
  if (view && (view.change === 'late' || !view.open)) return { kind: 'late' };
  return { kind: 'verifying' };
}
