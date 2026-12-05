// Benchmark for the Phase 5.1 daily generator: `npm run bench:daily [days]`.
// Reports cold start (first puzzle, including the cached backward search),
// warm per-puzzle times, heap growth, attempts and difficulty statistics.
import { generateDailyPuzzle } from '../src/shared/daily/daily-generator.ts';
import { DAILY_DIFFICULTIES, type DailyDifficulty } from '../src/shared/daily/daily-format.ts';

const days = Number(process.argv[2] ?? 365);
const first = Date.UTC(2026, 11, 1);
const DAY_MS = 86_400_000;

const heapBefore = process.memoryUsage().heapUsed;
const coldStart = performance.now();
const coldResult = generateDailyPuzzle(new Date(first));
const coldMs = performance.now() - coldStart;
const heapAfterCold = process.memoryUsage().heapUsed;

const times: number[] = [];
const attempts: number[] = [];
const minimums: Record<DailyDifficulty, number[]> = { easy: [], medium: [], hard: [] };
const verified: Record<DailyDifficulty, number[]> = { easy: [], medium: [], hard: [] };
let exact = 0;
let fallbacks = 0;
/** Records one puzzle in the difficulty statistics. Every day is counted, including the cold-start day. */
const record = (generation: typeof coldResult): void => {
  const { puzzle, secret } = generation;
  attempts.push(secret.attempts);
  minimums[puzzle.difficulty].push(secret.minimumSolution.value);
  verified[puzzle.difficulty].push(secret.verifiedSolutionLength);
  if (secret.minimumSolution.kind === 'exact') exact += 1;
  if (secret.usedFallback) fallbacks += 1;
};
// The cold-start puzzle is timed separately (it pays for the search table) but still counted below.
record(coldResult);
for (let d = 1; d < days; d += 1) {
  const t = performance.now();
  const generation = generateDailyPuzzle(new Date(first + d * DAY_MS));
  times.push(performance.now() - t);
  record(generation);
}
const counted = DAILY_DIFFICULTIES.reduce((n, tier) => n + minimums[tier].length, 0);
if (counted !== days) throw new Error(`Difficulty statistics cover ${counted} puzzles, expected ${days}`);
const heapEnd = process.memoryUsage().heapUsed;
const sorted = [...times].sort((a, b) => a - b);
const pct = (p: number): string => (sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0).toFixed(1);
const mean = (xs: number[]): string => (xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length)).toFixed(2);
const histogram = (xs: number[]): string => {
  const h = new Map<number, number>();
  for (const x of xs) h.set(x, (h.get(x) ?? 0) + 1);
  return [...h.entries()].sort((a, b) => a[0] - b[0]).map(([k, v]) => `${k}:${v}`).join(' ');
};

console.log(`Daily generator benchmark (${days} days from 2026-12-01, Node ${process.version})`);
console.log(`cold start (first puzzle incl. backward search): ${coldMs.toFixed(0)} ms, heap +${((heapAfterCold - heapBefore) / 1048576).toFixed(1)} MB`);
console.log(`warm per puzzle (days 2-${days}): mean ${mean(times)} ms, p50 ${pct(50)} ms, p95 ${pct(95)} ms, max ${pct(100)} ms`);
console.log(`heap after ${days} days: +${((heapEnd - heapBefore) / 1048576).toFixed(1)} MB over baseline`);
console.log(`attempts: mean ${mean(attempts)}, max ${Math.max(...attempts)}; fallbacks used: ${fallbacks}; exact minimums: ${exact}/${days}`);
for (const tier of DAILY_DIFFICULTIES) {
  console.log(`${tier.padEnd(6)} days ${String(minimums[tier].length).padStart(3)} | proven minimum ${histogram(minimums[tier])} (mean ${mean(minimums[tier])}) | verified solution ${histogram(verified[tier])}`);
}
