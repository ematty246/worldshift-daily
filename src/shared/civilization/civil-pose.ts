import type { CivilEntity } from './civil-types.ts';

/** Joint angles (radians) and offsets for a human miniature. Pure so it can be tested. */
export type HumanPose = {
  legL: number;
  legR: number;
  armL: number;
  armR: number;
  /** Forward lean of the whole torso. */
  lean: number;
  /** Body height drop (sitting / bending), in figure heights. */
  drop: number;
  /** Vertical bob while walking, in figure heights. */
  bob: number;
  /** Head turn about the vertical axis. */
  look: number;
};

export function humanPose(e: Pick<CivilEntity, 'phase' | 'walk' | 'work' | 'sit' | 'workStyle' | 'spec'>, out: HumanPose): HumanPose {
  const w = e.walk;
  const swing = Math.sin(e.phase) * 0.75 * w;
  out.legL = swing;
  out.legR = -swing;
  out.armL = -swing * 0.8;
  out.armR = swing * 0.8;
  out.bob = Math.abs(Math.sin(e.phase)) * 0.025 * w;
  out.lean = 0.06 * w;
  out.drop = 0;
  out.look = 0;
  const k = e.work;
  const idle = Math.sin(e.phase * 0.35 + e.spec.seed) * 0.03 * (1 - w);
  out.look = Math.sin(e.phase * 0.2 + e.spec.seed) * 0.4 * (1 - w);
  out.armL += idle;
  out.armR -= idle;
  if (k > 0.01) {
    switch (e.workStyle) {
      case 'swing':
        out.armR = -1.1 + Math.sin(e.phase * 1.4) * 0.7 * k;
        out.armL = -0.8 + Math.sin(e.phase * 1.4 + 0.5) * 0.5 * k;
        out.lean += 0.15 * k;
        break;
      case 'bend':
        out.lean += 0.7 * k;
        out.drop = 0.1 * k;
        out.armL = -0.9 * k + Math.sin(e.phase) * 0.15 * k;
        out.armR = -0.9 * k - Math.sin(e.phase) * 0.15 * k;
        break;
      case 'inspect':
        out.armR = -1.3 * k;
        out.armL = 0.1 * k;
        out.lean += 0.12 * k;
        out.look += Math.sin(e.phase * 0.6) * 0.5 * k;
        break;
      case 'chat':
        out.armR = -0.6 * k + Math.sin(e.phase * 1.1) * 0.4 * k;
        out.armL = 0.05 * k;
        break;
      default:
        break;
    }
  }
  if (e.sit > 0.01) {
    out.drop += 0.3 * e.sit;
    out.legL = out.legL * (1 - e.sit) - 1.5 * e.sit;
    out.legR = out.legR * (1 - e.sit) - 1.5 * e.sit;
    out.armL *= 1 - e.sit * 0.6;
    out.armR *= 1 - e.sit * 0.6;
  }
  return out;
}
