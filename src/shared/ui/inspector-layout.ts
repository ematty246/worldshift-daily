import type {
  IslandResourceProfile,
  ResourceAmounts,
} from '../resource-model.ts';
import type { IslandReport } from '../resource-engine.ts';
import {
  RESOURCE_TYPES,
  type PortDirection,
  type PortStatus,
  type ResourceType,
} from '../resource-types.ts';

/**
 * Phase 7G.1.2: what the desktop island inspector shows. The inspector is one continuous scrolling column of
 * sections; these pure helpers decide which sections exist and what each resource line says, so the layout rules
 * (restored puzzle hides the move and turn controls, undo brings them back) are unit tested without a browser.
 */

export const INSPECTOR_SECTION_IDS = [
  'status',
  'required',
  'bonus',
  'production',
  'connections',
  'controls',
  'visit',
  'about',
] as const;
export type InspectorSectionId = (typeof INSPECTOR_SECTION_IDS)[number];

export type InspectorPuzzleState = {
  /** Every island works (the puzzle is solved). */
  readonly restored: boolean;
  /** Moves are still available (false once the budget is spent). */
  readonly canAct: boolean;
};

export type InspectorControls = {
  /** Move pad and turn buttons are shown at all. Hidden once the world is restored. */
  readonly showPuzzleControls: boolean;
  /** Shown, but every move/turn button is disabled (out of moves). */
  readonly puzzleControlsEnabled: boolean;
  /** Focus-camera, Guided tour and Explore are always available. */
  readonly showCameraAndVisits: true;
};

/**
 * Restored: the large disabled control groups are dropped (Focus, Guided tour and Explore remain). Active, including
 * after Undo or Reset returns the puzzle to play: move and turn controls are back, enabled while moves remain.
 */
export function inspectorControls(
  state: InspectorPuzzleState
): InspectorControls {
  return {
    showPuzzleControls: !state.restored,
    puzzleControlsEnabled: !state.restored && state.canAct,
    showCameraAndVisits: true,
  };
}

export type ResourceLine = {
  readonly resource: ResourceType;
  /** Units the island wants (required or bonus) or makes (production). */
  readonly amount: number;
  /** Units arriving now (required/bonus) or being supplied to neighbours (production). */
  readonly current: number;
  /** required/bonus: fully met. production: the island is producing. */
  readonly met: boolean;
};

function lines(
  amounts: ResourceAmounts,
  current: ResourceAmounts,
  producing: boolean | null
): readonly ResourceLine[] {
  return RESOURCE_TYPES.filter((resource) => (amounts[resource] ?? 0) > 0).map(
    (resource) => {
      const amount = amounts[resource] ?? 0;
      const got = current[resource] ?? 0;
      return {
        resource,
        amount,
        current: got,
        met: producing === null ? got >= amount : producing,
      };
    }
  );
}

export type InspectorResources = {
  readonly required: readonly ResourceLine[];
  readonly bonus: readonly ResourceLine[];
  readonly production: readonly ResourceLine[];
  /** One-line rationale for the island's rules. */
  readonly note: string;
  readonly bootstrap: boolean;
};

/** Required, bonus and production lines from the island's rules and its cached simulation report. */
export function inspectorResources(
  profile: IslandResourceProfile,
  report: IslandReport
): InspectorResources {
  return {
    required: lines(profile.requires, report.receivedRequired, null),
    bonus: lines(profile.bonus, report.receivedBonus, null),
    production: lines(profile.produces, report.supplied, report.operational),
    note: profile.note,
    bootstrap: profile.bootstrap,
  };
}

/** Sections present for an island, in display order. Empty resource sections are left out. */
export function inspectorSections(
  resources: InspectorResources | null,
  state: InspectorPuzzleState
): readonly InspectorSectionId[] {
  const controls = inspectorControls(state);
  const out: InspectorSectionId[] = ['status'];
  if (resources && resources.required.length > 0) out.push('required');
  if (resources && resources.bonus.length > 0) out.push('bonus');
  if (resources && resources.production.length > 0) out.push('production');
  out.push('connections');
  if (controls.showPuzzleControls) out.push('controls');
  out.push('visit', 'about');
  return out;
}

/** The inspector's two pages: what to do first, then everything to read. */
export type InspectorPages = {
  /** Page 1 (default for every selection): move and turn (while the puzzle is in play), then visit. */
  readonly actions: readonly InspectorSectionId[];
  /** Page 2 (More information): About first, then every remaining section in its existing order. */
  readonly info: readonly InspectorSectionId[];
};

export const INSPECTOR_ACTION_SECTIONS: readonly InspectorSectionId[] = ['controls', 'visit'];

/** Splits `inspectorSections` into the two pages without dropping or duplicating anything. */
export function inspectorPages(sections: readonly InspectorSectionId[]): InspectorPages {
  const actions = sections.filter((id) => INSPECTOR_ACTION_SECTIONS.includes(id));
  const rest = sections.filter((id) => !INSPECTOR_ACTION_SECTIONS.includes(id) && id !== 'about');
  return { actions, info: sections.includes('about') ? ['about', ...rest] : rest };
}

export type ConnectionTone = 'flowing' | 'linked' | 'open' | 'blocked';

const TONES: Readonly<Record<PortStatus, ConnectionTone>> = {
  connected: 'flowing',
  available: 'linked',
  inactive: 'open',
  incompatible: 'blocked',
};

export function connectionTone(status: PortStatus): ConnectionTone {
  return TONES[status];
}

export const DIRECTION_ARROWS: Readonly<Record<PortDirection, string>> = {
  north: '↑',
  east: '→',
  south: '↓',
  west: '←',
};
