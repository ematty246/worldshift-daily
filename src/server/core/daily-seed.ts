import { createHmac } from 'node:crypto';
import { generateDailyPuzzle, type GenerationSeeds } from '../../shared/daily/daily-generator.ts';
import { toDailyDate } from '../../shared/daily/daily-format.ts';

// This boundary is part of the saved-game format. Freeze it at rollout.
export const FIRST_SECURE_DAY = '2026-12-07';

export async function generateVersionedDaily(dateKey: string, readKey: () => Promise<unknown>) {
  const date = toDailyDate(dateKey);
  if (date.key < FIRST_SECURE_DAY) return generateDailyPuzzle(date.key);

  // SDK exceptions may carry request details. Only propagate a fixed message.
  const value = await readKey().catch(() => undefined);
  if (typeof value !== 'string' || !/^[0-9a-fA-F]{64}$/.test(value)) {
    throw new Error('Daily puzzle key unavailable');
  }
  const key = Buffer.from(value, 'hex');
  const derive = (purpose: string) => createHmac('sha256', key)
    .update(`worldshift:daily:hmac-v1:${purpose}`).digest('hex');
  const seeds: GenerationSeeds = {
    scramble: (day) => derive(`scramble:${day.key}`),
    targets: (block) => derive(`targets:${block}`),
  };
  return generateDailyPuzzle(date.key, {
    seedsForDay: (day) => day.key >= FIRST_SECURE_DAY ? seeds : undefined,
  });
}
