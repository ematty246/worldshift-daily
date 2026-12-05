import type { ClipName, ClipWeights } from './civil-models.ts';
import type { CivilEntity } from './civil-types.ts';

/**
 * Phase 7E: a short, cosmetic celebration layered over the existing
 * animation. It never touches the simulation: walking people keep walking
 * (no sliding feet), seated people stay seated, and everyone returns to the
 * normal schedule when the strength fades back to zero. People with a `Wave`
 * clip wave at staggered moments; the rest turn toward the gathering.
 */

/** Deterministic 0‒1 value per entity (so the crowd never moves in sync). */
export function celebrationJitter(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10007) / 10007;
}

/** Share of the celebration this person takes part in at the island's strength (0‒1), with a staggered start. */
/** The few fields the celebration reads (any CivilEntity fits). */
export type CelebrationSubject = { readonly spec: Pick<CivilEntity['spec'], 'id' | 'kind'>; readonly walk: number; readonly state: string; readonly presence: number };

export function celebrationParticipation(e: CelebrationSubject, strength: number): number {
  if (e.spec.kind !== 'human' || strength <= 0 || e.presence < 0.5) return 0;
  // Walking and sitting people are left alone so feet never slide and nobody pops out of a chair.
  if (e.walk > 0.4 || e.state === 'sit') return 0;
  const offset = celebrationJitter(e.spec.id) * 0.45;
  const t = Math.min(1, Math.max(0, (strength - offset) / 0.35));
  return t * t * (3 - 2 * t);
}

/** Blends the normal clip weights toward waving for participants that have the clip. Returns `base` untouched otherwise. */
export function celebrationClipTargets(base: ClipWeights, clips: readonly ClipName[], participation: number, id: string): ClipWeights {
  if (participation <= 0 || !clips.includes('Wave')) return base;
  // About a third of the crowd only turns and watches; waving people pause between waves.
  const jitter = celebrationJitter(id);
  if (jitter > 0.68) return base;
  const out: ClipWeights = {};
  for (const [name, weight] of Object.entries(base)) {
    if (weight !== undefined && (name === 'Idle' || name === 'Walk' || name === 'Interact' || name === 'Wave' || name === 'Eating' || name === 'Flying' || name === 'SitIdle')) out[name] = weight * (1 - participation);
  }
  out.Wave = (out.Wave ?? 0) + participation;
  return out;
}

/** Heading that turns a participant part of the way toward a gathering point (island-local x/z). */
export function celebrationHeading(heading: number, x: number, z: number, towardX: number, towardZ: number, participation: number): number {
  if (participation <= 0) return heading;
  const dx = towardX - x;
  const dz = towardZ - z;
  if (Math.hypot(dx, dz) < 1e-3) return heading;
  // Models face local +Z at heading 0 (rotation.y = heading).
  const wanted = Math.atan2(dx, dz);
  let delta = (wanted - heading) % (Math.PI * 2);
  if (delta > Math.PI) delta -= Math.PI * 2;
  if (delta < -Math.PI) delta += Math.PI * 2;
  return heading + delta * 0.8 * participation;
}
