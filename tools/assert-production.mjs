// Refuses to continue (exit 1) if the developer preview could end up in a published build.
// Used by `npm run launch` after `devvit upload` has produced dist/.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const problems = [];
const flag = (process.env.WORLDSHIFT_DEV_PREVIEW ?? '').trim().toLowerCase();
if (flag === '1' || flag === 'true') problems.push('WORLDSHIFT_DEV_PREVIEW is set in this shell.');

const dir = join(import.meta.dirname, '..', 'dist', 'client');
if (!existsSync(join(dir, 'game.html')) || !existsSync(join(dir, 'game.js'))) {
  problems.push('Missing production game bundle. Run npm run build first.');
}
if (existsSync(dir)) {
  for (const name of readdirSync(dir, { recursive: true })) {
    if (!name.endsWith('.js')) continue;
    if (name.startsWith('DevPanel')) problems.push(`dist/client/${name} exists (developer preview chunk).`);
    const text = readFileSync(join(dir, name), 'utf8');
    if (text.includes('__worldshiftDebug') || text.includes('not gameplay')) problems.push(`dist/client/${name} contains developer preview code.`);
    // Daily puzzle solutions and generation metadata are server-only (Phase 5.1).
    if (['worldshift-daily-private-v1', 'RESTORED_BOARDS_V1', 'dailySeedKeyV1', 'worldshift:daily:hmac-v1'].some((marker) => text.includes(marker))) problems.push(`dist/client/${name} contains private daily-puzzle generation code.`);
  }
}

// Source maps list every bundled source file. Private (server-only) modules must never be among them.
const PRIVATE_SOURCES = ['daily-generator', 'daily-service', 'daily-interfaces', 'restored-boards', 'solution-distance', 'daily/fallbacks', 'fixtures/restoration', 'practice-generator', 'mode-service', 'mode-handlers', 'rate-limit', 'mode-interfaces', 'player/identity', 'player-keys', 'profile-store', 'player-handlers', 'player-interfaces', 'progress-service', 'progress-store', 'progress-handlers', 'puzzle-source', 'competitive-record', 'leaderboard-service', 'leaderboard-handlers', 'leaderboard-records', 'stats-service', 'stats-handlers', 'stats-records', 'community-service', 'community-handlers', 'community-records'];
if (existsSync(dir)) {
  for (const name of readdirSync(dir, { recursive: true })) {
    if (!name.endsWith('.map')) continue;
    try {
      const map = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      const sources = Array.isArray(map.sources) ? map.sources : [];
      for (const source of sources) {
        if (typeof source === 'string' && (source.includes('/src/server/') || PRIVATE_SOURCES.some((fragment) => source.includes(fragment)))) {
          problems.push(`dist/client/${name} bundles the private module ${source}.`);
        }
      }
    } catch {
      problems.push(`dist/client/${name} could not be inspected.`);
    }
  }
}

if (problems.length > 0) {
  console.error('\nRefusing to publish a developer-preview build:\n - ' + problems.join('\n - ') + '\nRun a normal `npm run build` without the flag first.\n');
  process.exit(1);
}
console.log('Production check passed: developer preview is not in the bundle.');
