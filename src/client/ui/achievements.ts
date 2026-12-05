import type { AchievementId } from '../../shared/stats/achievement-ids';
import type { IconName } from './dom';

/** One recognisable glyph per permanent achievement (Phase 6E). */
export const ACHIEVEMENT_ICONS: Readonly<Record<AchievementId, IconName>> = {
  first_restoration: 'sprout',
  golden_architect: 'medal',
  on_a_roll: 'flame',
  weekly_guardian: 'shield',
  master_architect: 'crown',
  world_guardian: 'globe',
  perfect_efficiency: 'target',
  legendary_restorer: 'star',
};
