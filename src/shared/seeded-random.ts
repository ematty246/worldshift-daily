/**
 * Deterministic pseudo-random utilities shared by the client renderer and the
 * (future) server-side daily puzzle generator. Every procedural decision in
 * WorldShift must flow through these helpers so a seed always reproduces the
 * exact same world.
 */

/** FNV-1a 32-bit hash. Stable across platforms. */
export function hashString(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Combines two 32-bit seeds into a new well-mixed seed. */
export function mixSeed(a: number, b: number): number {
  let h = (a ^ 0x9e3779b9) >>> 0;
  h = Math.imul(h ^ (b >>> 0), 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

export class SeededRandom {
  private state: number;

  constructor(seed: number | string) {
    this.state = (typeof seed === 'string' ? hashString(seed) : seed) >>> 0;
    if (this.state === 0) this.state = 0x6d2b79f5;
  }

  /** Mulberry32 – fast, small-state generator with good distribution. */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  range(min: number, max: number): number {
    return min + (max - min) * this.next();
  }

  int(min: number, maxInclusive: number): number {
    return Math.floor(this.range(min, maxInclusive + 1));
  }

  chance(probability: number): boolean {
    return this.next() < probability;
  }

  /** Symmetric jitter in [-amount, amount]. */
  jitter(amount: number): number {
    return (this.next() * 2 - 1) * amount;
  }

  pick<T>(items: readonly T[]): T {
    if (items.length === 0) throw new Error('SeededRandom.pick on empty list');
    const index = Math.min(items.length - 1, Math.floor(this.next() * items.length));
    const item = items[index];
    if (item === undefined) throw new Error('SeededRandom.pick index out of range');
    return item;
  }

  /** Derives an independent child generator so sub-systems never shift each other's sequences. */
  fork(label: string): SeededRandom {
    return new SeededRandom(mixSeed(this.state, hashString(label)));
  }
}
