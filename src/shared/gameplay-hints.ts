import type { IslandReport, ResourceSimulationResult } from './resource-engine.ts';
import type { IslandResourceProfile } from './resource-model.ts';
import { RESOURCE_INFO, RESOURCE_TYPES } from './resource-types.ts';

export type GameplayHintInput = {
  readonly restored: boolean;
  readonly movesRemaining: number;
  readonly selected: {
    readonly name: string;
    readonly report: IslandReport;
    readonly profile: IslandResourceProfile;
  } | null;
  readonly simulation: ResourceSimulationResult;
};

export const CLUE_INACTIVITY_MS = 8000;

export type ClueEligibilityInput = {
  readonly tutorial: boolean;
  readonly intro: boolean;
  readonly cinematic: boolean;
  readonly exploration: boolean;
  readonly modal: boolean;
  readonly restored: boolean;
  readonly exhausted: boolean;
  readonly movesRemaining: number;
};

export function canShowPuzzleClue(input: ClueEligibilityInput): boolean {
  return !input.tutorial && !input.intro && !input.cinematic && !input.exploration && !input.modal &&
    !input.restored && !input.exhausted && input.movesRemaining > 0;
}

export function clueSnapshotMatches(captured: string, current: string): boolean {
  return captured === current;
}

export function shouldShowGameplayGuidance(restored: boolean): boolean {
  return !restored;
}

function listResources(resources: readonly (typeof RESOURCE_TYPES)[number][]): string {
  if (resources.length < 2) return resources[0] ? RESOURCE_INFO[resources[0]].label : '';
  const labels = resources.map((resource) => RESOURCE_INFO[resource].label);
  const last = labels.pop();
  return `${labels.join(', ')} and ${last ?? ''}`;
}

export function contextualGameplayHint(input: GameplayHintInput): string | null {
  if (input.restored) return null;
  if (input.movesRemaining <= 3) return 'Running low on moves? Undo refunds your last move.';
  if (!input.selected) return 'Select an island to discover what resources it needs.';

  const { name, report, profile } = input.selected;
  const unmet = RESOURCE_TYPES.filter((resource) => (report.unmet[resource] ?? 0) > 0);
  if (unmet.length > 0) return `${name} still needs ${listResources(unmet)}.`;

  const neededOutputs = RESOURCE_TYPES.filter(
    (resource) => (profile.produces[resource] ?? 0) > 0 &&
      input.simulation.islands.some((island) => island.islandId !== report.islandId && (island.unmet[resource] ?? 0) > 0),
  );
  if (neededOutputs.length > 0) {
    return `${name} produces ${listResources(neededOutputs)}. Connect its output to islands that still need them.`;
  }

  const missingBonuses = RESOURCE_TYPES.filter(
    (resource) => (profile.bonus[resource] ?? 0) > (report.receivedBonus[resource] ?? 0),
  );
  if (report.operational && missingBonuses.length > 0) {
    return `${name} is operational. Optional ${listResources(missingBonuses)} can help it flourish.`;
  }
  if (report.operational) return `${name} has its required supplies. Check other islands for unmet needs.`;

  const outputs = RESOURCE_TYPES.filter((resource) => (profile.produces[resource] ?? 0) > 0);
  if (outputs.length > 0) return `${name} produces ${listResources(outputs)} when supplied.`;
  return 'Rotate islands so matching resource ports face each other.';
}
