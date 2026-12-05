/**
 * Quality-dependent decoration density (Phase 7A, ready for Phase 7H).
 * Every instanced decoration set declares the tier it belongs to; the active
 * graphics quality decides which tiers are drawn. Merged architecture is
 * always `core`, so gameplay readability never depends on the quality tier.
 */

export const DETAIL_TIERS = ['core', 'detail', 'fine'] as const;
export type DetailTier = (typeof DETAIL_TIERS)[number];

export type GraphicsQuality = 'low' | 'medium' | 'high';

export const VISIBLE_DETAIL: Readonly<Record<GraphicsQuality, readonly DetailTier[]>> = {
  low: ['core'],
  medium: ['core', 'detail'],
  high: ['core', 'detail', 'fine'],
};

export function isDetailVisible(tier: DetailTier, quality: GraphicsQuality): boolean {
  return VISIBLE_DETAIL[quality].includes(tier);
}

/** Relative decoration budget per quality, for systems that scale counts rather than toggle sets. */
export const DECORATION_DENSITY: Readonly<Record<GraphicsQuality, number>> = { low: 0.35, medium: 0.7, high: 1 };
