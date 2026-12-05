/** The eight permanent achievements (Phase 6E). A leaf module (no imports) so the save protocol can name them. */
export const ACHIEVEMENT_IDS = ['first_restoration', 'golden_architect', 'on_a_roll', 'weekly_guardian', 'master_architect', 'world_guardian', 'perfect_efficiency', 'legendary_restorer'] as const;
export type AchievementId = (typeof ACHIEVEMENT_IDS)[number];

export function isAchievementId(value: unknown): value is AchievementId {
  return ACHIEVEMENT_IDS.some((id) => id === value);
}

/** A short, duplicate-free list of known ids (the `unlocked` field of a save response). */
export function parseAchievementIds(input: unknown): { readonly ok: true; readonly value: AchievementId[] } | { readonly ok: false; readonly reason: string } {
  if (!Array.isArray(input) || input.length > ACHIEVEMENT_IDS.length) return { ok: false, reason: 'unlocked must be a short list' };
  const ids: AchievementId[] = [];
  for (const id of input) {
    if (!isAchievementId(id) || ids.includes(id)) return { ok: false, reason: 'unlocked names an unknown or repeated achievement' };
    ids.push(id);
  }
  return { ok: true, value: ids };
}
