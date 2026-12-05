import type { IslandArchetype } from '../world-types.ts';
import type { IslandBlueprint } from './blueprint-types.ts';
import { aquafallBlueprint } from './blueprints/aquafall.ts';
import { forgeBlueprint } from './blueprints/forge.ts';
import { harvestBlueprint } from './blueprints/harvest.ts';
import { havenBlueprint } from './blueprints/haven.ts';
import { verdantiaBlueprint } from './blueprints/verdantia.ts';
import { voltspireBlueprint } from './blueprints/voltspire.ts';

const FACTORIES: Readonly<Record<IslandArchetype, () => IslandBlueprint>> = {
  residential: havenBlueprint,
  power: voltspireBlueprint,
  water: aquafallBlueprint,
  farm: harvestBlueprint,
  factory: forgeBlueprint,
  forest: verdantiaBlueprint,
};

const cache = new Map<IslandArchetype, IslandBlueprint>();

/** The (immutable, cached) Phase 7A blueprint of an archetype. Seed independent by design. */
export function islandBlueprint(archetype: IslandArchetype): IslandBlueprint {
  let blueprint = cache.get(archetype);
  if (!blueprint) {
    blueprint = FACTORIES[archetype]();
    cache.set(archetype, blueprint);
  }
  return blueprint;
}
