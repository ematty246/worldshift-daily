import { settings } from '@devvit/web/server';
import { generateVersionedDaily } from './daily-seed.ts';

export function generateReleasedDaily(date: string) {
  return generateVersionedDaily(date, () => settings.get('dailySeedKeyV1'));
}
