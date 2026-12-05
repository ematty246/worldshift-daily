import { RESOURCE_TYPES, type ResourceType } from './resource-types.ts';
import { ARCHETYPE_DEFINITIONS } from './world-layout.ts';
import { ISLAND_ARCHETYPES, type IslandArchetype } from './world-types.ts';

/** Small integer quantities. Each bridge carries exactly one unit. */
export type ResourceAmounts = Readonly<Partial<Record<ResourceType, number>>>;

export type IslandResourceProfile = {
  /** Inputs that must all arrive for the island to be operational. */
  readonly requires: ResourceAmounts;
  /** Optional inputs. They never gate activation; meeting them all makes an operational island flourish. */
  readonly bonus: ResourceAmounts;
  /** Units produced per resource while operational (or always, for a bootstrap). */
  readonly produces: ResourceAmounts;
  /** Operational without inputs (renewable or self-sustaining). Bootstraps have no mandatory requirements. */
  readonly bootstrap: boolean;
  /** One-line rationale shown in documentation and diagnostics. */
  readonly note: string;
};

export type ResourceConfiguration = {
  readonly id: string;
  readonly islands: Readonly<Record<IslandArchetype, IslandResourceProfile>>;
};

/**
 * The Phase 4A resource rules. They use only the ports that already exist in
 * `ARCHETYPE_DEFINITIONS`: every requirement and bonus is one of the island's
 * input (or two-way) ports, and every production is one of its output (or
 * two-way) ports. No port, direction or role was changed.
 *
 * Why some inputs are bonuses: if every input port were mandatory the board
 * would need 11 island-to-island deliveries, but six islands on a 3x3 grid can
 * share at most 7 edges. The mandatory set below is the one the constraint
 * search (see `docs/phase-4a-resource-model.md`) found fully restorable.
 */
export const DEFAULT_RESOURCE_CONFIGURATION: ResourceConfiguration = {
  id: 'resources-v1',
  islands: {
    power: {
      requires: {},
      bonus: { materials: 1 },
      produces: { electricity: 2 },
      bootstrap: true,
      note: 'Wind and sun need no inputs. Materials keep the turbines in repair (bonus).',
    },
    forest: {
      requires: {},
      bonus: { water: 1 },
      produces: { ecology: 2 },
      bootstrap: true,
      note: 'The ancient forest sustains itself. Water helps it thrive (bonus).',
    },
    water: {
      requires: { electricity: 1 },
      bonus: { ecology: 1 },
      produces: { water: 2 },
      bootstrap: false,
      note: 'Pumps and filters need power. Wetland filtration from the forest is a bonus.',
    },
    factory: {
      requires: { water: 1 },
      bonus: { electricity: 1 },
      produces: { materials: 2 },
      bootstrap: false,
      note: 'The clean foundry runs on process and cooling water. Extra power speeds the lines (bonus).',
    },
    farm: {
      requires: { ecology: 1 },
      bonus: { water: 1 },
      produces: { food: 2 },
      bootstrap: false,
      note: 'Crops need living soil and pollinators from the forest. Irrigation raises yields (bonus).',
    },
    residential: {
      requires: { electricity: 1, food: 1, materials: 1 },
      bonus: { water: 1 },
      produces: {},
      bootstrap: false,
      note: 'Homes need power, food and building materials. Running water is a comfort (bonus).',
    },
  },
};

/** Problems with a configuration; empty when valid. Checked against the real port metadata. */
export function validateResourceConfiguration(config: ResourceConfiguration): string[] {
  const problems: string[] = [];
  let bootstraps = 0;
  for (const archetype of ISLAND_ARCHETYPES) {
    const profile = config.islands[archetype];
    const ports = ARCHETYPE_DEFINITIONS[archetype].ports;
    if (profile.bootstrap) bootstraps += 1;
    const requiredUnits = RESOURCE_TYPES.reduce((n, r) => n + (profile.requires[r] ?? 0), 0);
    if (profile.bootstrap && requiredUnits > 0) problems.push(`${archetype}: a bootstrap island cannot have mandatory requirements`);
    if (!profile.bootstrap && requiredUnits === 0) problems.push(`${archetype}: a non-bootstrap island needs at least one requirement`);
    for (const resource of RESOURCE_TYPES) {
      for (const [label, map] of [
        ['requires', profile.requires],
        ['bonus', profile.bonus],
        ['produces', profile.produces],
      ] as const) {
        const units = map[resource];
        if (units !== undefined && (!Number.isInteger(units) || units < 0)) problems.push(`${archetype}.${label}.${resource} must be a non-negative integer`);
      }
      const need = (profile.requires[resource] ?? 0) + (profile.bonus[resource] ?? 0);
      const receivePorts = ports.filter((p) => p.resource === resource && p.flow !== 'output').length;
      if (need > 0 && receivePorts === 0) problems.push(`${archetype} needs ${resource} but has no port that can receive it`);
      if ((profile.requires[resource] ?? 0) > receivePorts) problems.push(`${archetype} requires more ${resource} than it has ports for`);
      const make = profile.produces[resource] ?? 0;
      const sendPorts = ports.filter((p) => p.resource === resource && p.flow !== 'input').length;
      if (make > 0 && sendPorts === 0) problems.push(`${archetype} produces ${resource} but has no port that can send it`);
      if (make > 0 && (profile.requires[resource] ?? 0) > 0) problems.push(`${archetype} requires its own output ${resource}`);
    }
  }
  if (bootstraps === 0) problems.push('at least one bootstrap producer is required');
  return problems;
}
