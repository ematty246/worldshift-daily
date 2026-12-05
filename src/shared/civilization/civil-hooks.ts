import type { EntityKind, QualityTier, WorkStyle } from './civil-types.ts';

/**
 * Typed seams for later phases. Phase 7C only *defines* these (and reports
 * the 7H diagnostics); it implements none of the behaviours.
 */

/** Phase 7D – weather. Activity multipliers and where people shelter from rain. */
export type CivilWeatherInput = {
  /** 0 clear → 1 heavy rain. */
  readonly rain: number;
  /** 0 calm → 1 storm wind (wildlife should perch, butterflies vanish). */
  readonly wind: number;
};
export type RainShelter = { readonly islandId: string; readonly x: number; readonly y: number; readonly z: number; readonly radius: number; readonly structureId: string | null };
export type CivilWeatherResponse = {
  /** Multiplier applied to the schedule level per entity kind (1 = unchanged). */
  readonly activityScale: Readonly<Record<EntityKind, number>>;
  readonly shelters: readonly RainShelter[];
};

/** Phase 7E – celebrations, gatherings and cinematics. */
export type CivilCelebration = {
  readonly islandId: string;
  readonly kind: 'celebrate' | 'gather' | 'cinematic';
  /** Gathering centre, island-local. */
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  /** 0‒1 share of present humans who join. */
  readonly share: number;
};

/** Phase 7F – audio anchors and worker/machinery metadata. */
export type CivilAudioAnchor = {
  readonly entityId: string;
  readonly islandId: string;
  readonly kind: 'footstep' | 'vehicle' | 'wildlife';
  /** Island-local position (convert with `IslandView.toWorld`). */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** 0‒1 current loudness proxy (walk blend / speed). */
  readonly intensity: number;
};
export type CivilWorkerInfo = {
  readonly entityId: string;
  readonly role: string;
  readonly activity: WorkStyle;
  /** Machinery or structure being worked, when known. */
  readonly target: string | null;
};

/** Phase 7H – pooling, budgets, sim frequency, animation detail and diagnostics. */
export type CivilBudget = { readonly humans: number; readonly vehicles: number; readonly wildlife: number };
export type CivilAnimationDetail = 'full' | 'simplified' | 'static';
export type CivilTuning = {
  readonly tier: QualityTier;
  readonly budget: CivilBudget;
  /** Seconds between simulation steps (0 = every frame). */
  readonly stepSeconds: number;
  readonly animationDetail: CivilAnimationDetail;
};
export type CivilDiagnostics = {
  readonly tier: QualityTier;
  readonly wanted: CivilBudget;
  readonly visibleEntities: number;
  readonly instances: number;
  readonly drawCalls: number;
  readonly simSteps: number;
};
