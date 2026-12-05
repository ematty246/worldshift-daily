import { DAILY_DIFFICULTIES, type DailyDifficulty } from '../daily/daily-format.ts';
import { ARCHIVE_PAGE_SIZE, archiveCount } from './modes.ts';
import type { ModeService } from './mode-service.ts';
import type { RateSubject } from './rate-limit.ts';

/**
 * SERVER-ONLY request handling for /api/archive and /api/practice, written as
 * plain functions (query in, status + body out) so it is unit tested without a
 * web framework. The Hono routes are thin wrappers.
 *
 * Nothing here reads a date from a practice request, and the archive only
 * serves finished days: see `ModeService`.
 */

export type HandlerResponse = {
  readonly status: number;
  readonly body: unknown;
  readonly headers?: Readonly<Record<string, string>>;
};

const MAX_PAGE = 100_000;

function error(status: number, code: string, message: string, headers?: Readonly<Record<string, string>>): HandlerResponse {
  return { status, body: { status: 'error', code, message }, headers: { 'Cache-Control': 'no-store', ...headers } };
}

function parseDifficulty(value: string | null | undefined): DailyDifficulty | null {
  return DAILY_DIFFICULTIES.find((difficulty) => difficulty === value) ?? null;
}

export async function handleArchiveList(service: ModeService, pageParam: string | null | undefined): Promise<HandlerResponse> {
  let page = 0;
  if (pageParam !== null && pageParam !== undefined && pageParam !== '') {
    if (!/^\d{1,5}$/.test(pageParam)) return error(400, 'invalid_page', 'That page number is not valid.');
    page = Number(pageParam);
    if (page > MAX_PAGE) return error(400, 'invalid_page', 'That page number is not valid.');
  }
  const body = service.archivePage(page);
  // A page past the end is a client mistake worth saying so; the first page is always fine (it may simply be empty).
  if (page > 0 && page * ARCHIVE_PAGE_SIZE >= Math.max(1, archiveCount(service.launchDate, Date.parse(body.serverTime)))) {
    return error(404, 'no_such_page', 'There are no more archived challenges.');
  }
  return { status: 200, body, headers: { 'Cache-Control': 'no-store' } };
}

/** `subject` is required for player requests (the route always passes the trusted one). */
export async function handleArchiveChallenge(service: ModeService, dateParam: string, subject?: RateSubject): Promise<HandlerResponse> {
  const result = await service.archiveChallenge(dateParam, subject);
  if (!result.ok) {
    return error(result.status, result.code, result.message, result.status === 429 ? { 'Retry-After': String(result.retryAfterSeconds) } : undefined);
  }
  // Finished days never change, but the response carries the server clock, so keep it uncached.
  return { status: 200, body: result.challenge, headers: { 'Cache-Control': 'no-store' } };
}

export async function handlePractice(
  service: ModeService,
  query: { readonly difficulty?: string | null | undefined; readonly code?: string | null | undefined },
  subject: string | RateSubject,
): Promise<HandlerResponse> {
  const difficulty = parseDifficulty(query.difficulty);
  if (!difficulty) return error(400, 'invalid_difficulty', 'Choose easy, medium or hard.');
  const result = await service.practice(difficulty, query.code ? query.code : null, subject);
  if (!result.ok) {
    return error(result.status, result.code, result.message, result.retryAfterSeconds ? { 'Retry-After': String(result.retryAfterSeconds) } : undefined);
  }
  return { status: 200, body: result.challenge, headers: { 'Cache-Control': 'no-store' } };
}
