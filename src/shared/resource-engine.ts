import { detectGeometricConnections, getRemainingMoves, type GeometricConnection, type PuzzleIsland, type PuzzleState } from './puzzle-engine.ts';
import { RESOURCE_TYPES, type PortFlow, type ResourceType } from './resource-types.ts';
import type { ResourceAmounts, ResourceConfiguration } from './resource-model.ts';
import { ISLAND_ARCHETYPES, type IslandArchetype, type RestorationState } from './world-types.ts';

/**
 * Deterministic resource simulation (Phase 4A).
 *
 * A matched geometric connection is only a *potential* path. Resources move
 * along it only when an active producer has spare capacity and the other side
 * demands that resource. The engine is pure: no rendering, timing, DOM or
 * randomness, and it never mutates its inputs.
 *
 * Model in one paragraph: every island has mandatory requirements, optional
 * bonus inputs and production capacities (small integers). Each bridge carries
 * one unit. Bootstrap islands produce without inputs. An island is *active*
 * (operational) when every mandatory requirement is delivered by active
 * producers whose own support traces back to a bootstrap without cycles.
 * Active islands produce; inactive islands produce nothing.
 *
 * Allocation policy (see `chooseActiveSet`): the engine picks the largest set
 * of islands that can be operational at the same time, so the result never
 * depends on the order a greedy pass happens to visit islands. Ties are broken
 * by a fixed island priority. Leftover capacity then goes, in a fixed order, to
 * partial deliveries for inactive islands and to bonus inputs.
 */

/** Fixed tie-break order, also the order results are reported in. */
export const ISLAND_PRIORITY: readonly IslandArchetype[] = ISLAND_ARCHETYPES;

export type FlowPurpose = 'mandatory' | 'bonus' | 'partial';

/** One unit of resource moving across one bridge. */
export type ResourceFlow = {
  /** Stable key: connection id plus direction. */
  readonly key: string;
  readonly connectionId: string;
  readonly resource: ResourceType;
  readonly fromIsland: string;
  readonly toIsland: string;
  readonly fromPort: string;
  readonly toPort: string;
  readonly units: number;
  /** Mandatory support, bonus input, or partial progress towards an inactive island. */
  readonly purpose: FlowPurpose;
};

export type ConnectionFlowState =
  /** Matched and carrying resources. */
  | 'delivering'
  /** Matched, but the producing side is not operational yet. */
  | 'awaiting_supply'
  /** Matched and the producer is operational, but its capacity is already allocated elsewhere. */
  | 'insufficient_supply'
  /** Matched, but nothing needs to move (no demand, or demand already met). */
  | 'idle'
  /** Facing ports of different resources (from geometry). */
  | 'resource_mismatch'
  /** Facing ports of the same resource but incompatible roles, e.g. two inputs (from geometry). */
  | 'flow_conflict';

export type ConnectionReport = {
  readonly connectionId: string;
  readonly resource: ResourceType;
  readonly state: ConnectionFlowState;
  /** Island ids in delivery direction when one is defined (producer first). */
  readonly from: string | null;
  readonly to: string | null;
};

export type IslandReport = {
  readonly islandId: string;
  readonly archetype: IslandArchetype;
  readonly bootstrap: boolean;
  readonly operational: boolean;
  readonly state: RestorationState;
  /** Activation wave: 0 for bootstraps, then 1 + the latest supplier. Null when inactive. */
  readonly stage: number | null;
  readonly required: ResourceAmounts;
  readonly receivedRequired: ResourceAmounts;
  readonly unmet: ResourceAmounts;
  readonly bonus: ResourceAmounts;
  readonly receivedBonus: ResourceAmounts;
  /** Capacity available while operational (zero otherwise). */
  readonly production: ResourceAmounts;
  readonly supplied: ResourceAmounts;
  /** 0-120 points used for the restoration percentage. */
  readonly points: number;
};

export type ResourceLedger = { readonly resource: ResourceType; readonly produced: number; readonly allocated: number };

export type ResourceSimulationResult = {
  readonly configurationId: string;
  readonly islands: readonly IslandReport[];
  readonly flows: readonly ResourceFlow[];
  readonly connections: readonly ConnectionReport[];
  readonly ledger: readonly ResourceLedger[];
  /** Island ids grouped by activation wave, earliest first. */
  readonly stages: readonly (readonly string[])[];
  readonly operationalCount: number;
  readonly restorationPercent: number;
  /** All islands operational. */
  readonly fullyRestored: boolean;
  readonly diagnostics: {
    readonly candidateSetsEvaluated: number;
    readonly assignmentsExplored: number;
  };
};

/** Points per fully operational island; partial progress earns at most half. */
export const ISLAND_POINTS = 120;
const PARTIAL_POINTS = 60;
/** Hard cap on allocation search steps. The six-island board stays far below it. */
const SEARCH_LIMIT = 200_000;

type Endpoint = { readonly island: PuzzleIsland; readonly portId: string; readonly flow: PortFlow };

type Channel = {
  readonly connection: GeometricConnection;
  readonly resource: ResourceType;
  readonly from: Endpoint;
  readonly to: Endpoint;
  readonly key: string;
};

function amount(map: ResourceAmounts, resource: ResourceType): number {
  return map[resource] ?? 0;
}

function priorityOf(island: PuzzleIsland): number {
  return ISLAND_PRIORITY.indexOf(island.archetype);
}

function canSend(config: ResourceConfiguration, end: Endpoint, resource: ResourceType): boolean {
  return end.flow !== 'input' && amount(config.islands[end.island.archetype].produces, resource) > 0;
}

function demandKind(config: ResourceConfiguration, end: Endpoint, resource: ResourceType): 'mandatory' | 'bonus' | null {
  if (end.flow === 'output') return null;
  const profile = config.islands[end.island.archetype];
  if (amount(profile.requires, resource) > 0) return 'mandatory';
  if (amount(profile.bonus, resource) > 0) return 'bonus';
  return null;
}

/**
 * Orients each matched connection. Output-to-input is fixed by the ports. A
 * bidirectional port flows from the side that produces the resource to the
 * side that needs it; if both could, the side that needs it as a mandatory
 * input receives, and a remaining tie goes from the north/west island.
 */
function orientChannels(config: ResourceConfiguration, puzzle: PuzzleState, connections: readonly GeometricConnection[]): Channel[] {
  const byId = new Map(puzzle.islands.map((island) => [island.id, island]));
  const channels: Channel[] = [];
  for (const connection of connections) {
    if (connection.kind !== 'matched') continue;
    const islandA = byId.get(connection.a.islandId);
    const islandB = byId.get(connection.b.islandId);
    if (!islandA || !islandB) continue;
    const a: Endpoint = { island: islandA, portId: connection.a.portId, flow: connection.a.flow };
    const b: Endpoint = { island: islandB, portId: connection.b.portId, flow: connection.b.flow };
    const resource = connection.a.resource;
    const ab = canSend(config, a, resource) ? demandKind(config, b, resource) : null;
    const ba = canSend(config, b, resource) ? demandKind(config, a, resource) : null;
    let forward: boolean | null = null;
    if (ab && ba) forward = ab === 'mandatory' || ba !== 'mandatory';
    else if (ab) forward = true;
    else if (ba) forward = false;
    if (forward === null) continue;
    const from = forward ? a : b;
    const to = forward ? b : a;
    channels.push({ connection, resource, from, to, key: `${connection.id}>${from.island.id}` });
  }
  return channels;
}

type Demand = { readonly island: PuzzleIsland; readonly resource: ResourceType; readonly units: number; readonly candidates: readonly Channel[] };

type Allocation = { readonly active: ReadonlySet<string>; readonly used: ReadonlyMap<string, Channel> };

/**
 * Finds whether every island in `active` can be operational at once: each
 * mandatory unit assigned to a distinct bridge from an active producer with
 * spare capacity, and the support relation acyclic (so no group of islands can
 * hold itself up without a bootstrap). Deterministic depth-first search.
 */
function findSupport(
  config: ResourceConfiguration,
  islands: readonly PuzzleIsland[],
  channels: readonly Channel[],
  active: ReadonlySet<string>,
  budget: { steps: number },
): Map<string, Channel> | null {
  const demands: Demand[] = [];
  for (const island of islands) {
    if (!active.has(island.id)) continue;
    const profile = config.islands[island.archetype];
    for (const resource of RESOURCE_TYPES) {
      const units = amount(profile.requires, resource);
      if (units <= 0) continue;
      const candidates = channels.filter((c) => c.to.island.id === island.id && c.resource === resource && active.has(c.from.island.id));
      if (candidates.length < units) return null;
      demands.push({ island, resource, units, candidates });
    }
  }
  const capacity = new Map<string, number>();
  const used = new Map<string, Channel>();
  const supporters = new Map<string, Set<string>>();

  const acyclic = (): boolean => {
    const state = new Map<string, number>();
    const visit = (id: string): boolean => {
      const mark = state.get(id);
      if (mark === 1) return false;
      if (mark === 2) return true;
      state.set(id, 1);
      for (const next of supporters.get(id) ?? []) if (!visit(next)) return false;
      state.set(id, 2);
      return true;
    };
    for (const id of active) if (!visit(id)) return false;
    return true;
  };

  const assign = (index: number, unit: number, start: number): boolean => {
    budget.steps += 1;
    if (budget.steps > SEARCH_LIMIT) throw new Error('Resource allocation search exceeded its bound');
    const demand = demands[index];
    if (!demand) return acyclic();
    if (unit === demand.units) return assign(index + 1, 0, 0);
    for (let k = start; k < demand.candidates.length; k += 1) {
      const channel = demand.candidates[k];
      if (!channel || used.has(channel.key)) continue;
      const producer = channel.from.island;
      const cap = capacity.get(`${producer.id}:${channel.resource}`) ?? amount(config.islands[producer.archetype].produces, channel.resource);
      if (cap <= 0) continue;
      capacity.set(`${producer.id}:${channel.resource}`, cap - 1);
      used.set(channel.key, channel);
      const set = supporters.get(demand.island.id) ?? new Set<string>();
      const added = !set.has(producer.id);
      set.add(producer.id);
      supporters.set(demand.island.id, set);
      if (assign(index, unit + 1, k + 1)) return true;
      if (added) set.delete(producer.id);
      used.delete(channel.key);
      capacity.set(`${producer.id}:${channel.resource}`, cap);
    }
    return false;
  };
  return assign(0, 0, 0) ? used : null;
}

/**
 * Chooses which islands are operational: the largest set that can be supported
 * simultaneously (bootstraps always included), ties broken in favour of the
 * fixed island priority. Exhaustive over subsets, which is exact and tiny for
 * six islands (at most 64 candidate sets).
 */
function chooseActiveSet(
  config: ResourceConfiguration,
  islands: readonly PuzzleIsland[],
  channels: readonly Channel[],
  diagnostics: { sets: number; steps: { steps: number } },
): Allocation {
  const bootstraps = islands.filter((island) => config.islands[island.archetype].bootstrap).map((island) => island.id);
  const others = islands.filter((island) => !config.islands[island.archetype].bootstrap);
  const subsets: PuzzleIsland[][] = [];
  for (let mask = 0; mask < 1 << others.length; mask += 1) subsets.push(others.filter((_, i) => (mask & (1 << i)) !== 0));
  const rank = (subset: PuzzleIsland[]): string =>
    subset
      .map((island) => priorityOf(island))
      .sort((x, y) => x - y)
      .map((p) => String(p).padStart(2, '0'))
      .join(',');
  subsets.sort((x, y) => y.length - x.length || (rank(x) < rank(y) ? -1 : rank(x) > rank(y) ? 1 : 0));
  for (const subset of subsets) {
    diagnostics.sets += 1;
    const active = new Set([...bootstraps, ...subset.map((island) => island.id)]);
    const used = findSupport(config, islands, channels, active, diagnostics.steps);
    if (used) return { active, used };
  }
  // The empty subset always succeeds, so this is unreachable; kept for type completeness.
  return { active: new Set(bootstraps), used: new Map() };
}

function addTo(map: Partial<Record<ResourceType, number>>, resource: ResourceType, units: number): void {
  map[resource] = (map[resource] ?? 0) + units;
}

/** Simulates resource production, allocation and activation for a board. Pure and deterministic. */
export function simulateResources(puzzle: PuzzleState, config: ResourceConfiguration): ResourceSimulationResult {
  const islands = [...puzzle.islands].sort((x, y) => priorityOf(x) - priorityOf(y) || (x.id < y.id ? -1 : 1));
  const connections = detectGeometricConnections(puzzle);
  const channels = orientChannels(config, puzzle, connections).sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
  const diagnostics = { sets: 0, steps: { steps: 0 } };
  const { active, used } = chooseActiveSet(config, islands, channels, diagnostics);

  // ---- Capacity bookkeeping ----
  const remaining = new Map<string, number>();
  for (const island of islands) {
    if (!active.has(island.id)) continue;
    for (const resource of RESOURCE_TYPES) remaining.set(`${island.id}:${resource}`, amount(config.islands[island.archetype].produces, resource));
  }
  const flows: ResourceFlow[] = [];
  const usedKeys = new Set<string>();
  const deliver = (channel: Channel, purpose: FlowPurpose): void => {
    const slot = `${channel.from.island.id}:${channel.resource}`;
    remaining.set(slot, (remaining.get(slot) ?? 0) - 1);
    usedKeys.add(channel.key);
    flows.push({
      key: channel.key,
      connectionId: channel.connection.id,
      resource: channel.resource,
      fromIsland: channel.from.island.id,
      toIsland: channel.to.island.id,
      fromPort: channel.from.portId,
      toPort: channel.to.portId,
      units: 1,
      purpose,
    });
  };
  for (const channel of used.values()) deliver(channel, 'mandatory');

  const receivedRequired = new Map<string, Partial<Record<ResourceType, number>>>();
  const receivedBonus = new Map<string, Partial<Record<ResourceType, number>>>();
  for (const island of islands) {
    receivedRequired.set(island.id, {});
    receivedBonus.set(island.id, {});
  }
  for (const flow of flows) addTo(receivedRequired.get(flow.toIsland) ?? {}, flow.resource, 1);

  const spare = (channel: Channel): boolean =>
    !usedKeys.has(channel.key) && active.has(channel.from.island.id) && (remaining.get(`${channel.from.island.id}:${channel.resource}`) ?? 0) > 0;

  // ---- Leftover capacity, in a fixed order: partial progress first, then bonus inputs ----
  for (const island of islands) {
    if (active.has(island.id)) continue;
    const got = receivedRequired.get(island.id) ?? {};
    for (const resource of RESOURCE_TYPES) {
      const need = amount(config.islands[island.archetype].requires, resource);
      for (const channel of channels) {
        if (amount(got, resource) >= need) break;
        if (channel.to.island.id !== island.id || channel.resource !== resource || !spare(channel)) continue;
        deliver(channel, 'partial');
        addTo(got, resource, 1);
      }
    }
  }
  for (const island of islands) {
    if (!active.has(island.id)) continue;
    const got = receivedBonus.get(island.id) ?? {};
    for (const resource of RESOURCE_TYPES) {
      const want = amount(config.islands[island.archetype].bonus, resource);
      for (const channel of channels) {
        if (amount(got, resource) >= want) break;
        if (channel.to.island.id !== island.id || channel.resource !== resource || !spare(channel)) continue;
        if (demandKind(config, channel.to, resource) !== 'bonus') continue;
        deliver(channel, 'bonus');
        addTo(got, resource, 1);
      }
    }
  }
  flows.sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));

  // ---- Activation stages from the mandatory support relation ----
  const stage = new Map<string, number>();
  for (const island of islands) if (active.has(island.id) && config.islands[island.archetype].bootstrap) stage.set(island.id, 0);
  for (let pass = 0; pass <= islands.length; pass += 1) {
    for (const island of islands) {
      if (!active.has(island.id) || stage.has(island.id)) continue;
      const suppliers = flows.filter((f) => f.purpose === 'mandatory' && f.toIsland === island.id).map((f) => stage.get(f.fromIsland));
      if (suppliers.every((s) => s !== undefined)) stage.set(island.id, 1 + Math.max(...suppliers.map((s) => s ?? 0)));
    }
  }

  // ---- Island reports and restoration ----
  const supplied = new Map<string, Partial<Record<ResourceType, number>>>();
  for (const flow of flows) {
    const map = supplied.get(flow.fromIsland) ?? {};
    addTo(map, flow.resource, 1);
    supplied.set(flow.fromIsland, map);
  }
  const reports: IslandReport[] = islands.map((island) => {
    const profile = config.islands[island.archetype];
    const operational = active.has(island.id);
    const got = receivedRequired.get(island.id) ?? {};
    const gotBonus = receivedBonus.get(island.id) ?? {};
    const unmet: Partial<Record<ResourceType, number>> = {};
    let requiredUnits = 0;
    let receivedUnits = 0;
    for (const resource of RESOURCE_TYPES) {
      const need = amount(profile.requires, resource);
      requiredUnits += need;
      receivedUnits += Math.min(need, amount(got, resource));
      if (need > amount(got, resource)) unmet[resource] = need - amount(got, resource);
    }
    const bonusMet = RESOURCE_TYPES.every((resource) => amount(gotBonus, resource) >= amount(profile.bonus, resource));
    const state: RestorationState = operational ? (bonusMet ? 'flourishing' : 'operational') : receivedUnits > 0 ? 'recovering' : 'dormant';
    const points = operational ? ISLAND_POINTS : requiredUnits === 0 ? 0 : Math.floor((PARTIAL_POINTS * receivedUnits) / requiredUnits);
    return {
      islandId: island.id,
      archetype: island.archetype,
      bootstrap: profile.bootstrap,
      operational,
      state,
      stage: stage.get(island.id) ?? null,
      required: { ...profile.requires },
      receivedRequired: got,
      unmet,
      bonus: { ...profile.bonus },
      receivedBonus: gotBonus,
      production: operational ? { ...profile.produces } : {},
      supplied: supplied.get(island.id) ?? {},
      points,
    };
  });

  // ---- Connection states ----
  const flowByConnection = new Map(flows.map((flow) => [flow.connectionId, flow]));
  const channelByConnection = new Map(channels.map((channel) => [channel.connection.id, channel]));
  const connectionReports: ConnectionReport[] = connections.map((connection) => {
    const resource = connection.a.resource;
    if (connection.kind !== 'matched') return { connectionId: connection.id, resource, state: connection.kind, from: null, to: null };
    const flow = flowByConnection.get(connection.id);
    if (flow) return { connectionId: connection.id, resource, state: 'delivering', from: flow.fromIsland, to: flow.toIsland };
    const channel = channelByConnection.get(connection.id);
    if (!channel) return { connectionId: connection.id, resource, state: 'idle', from: null, to: null };
    const ends = { from: channel.from.island.id, to: channel.to.island.id };
    if (!active.has(channel.from.island.id)) return { connectionId: connection.id, resource, state: 'awaiting_supply', ...ends };
    const report = reports.find((r) => r.islandId === channel.to.island.id);
    const kind = demandKind(config, channel.to, resource);
    const stillWants =
      report !== undefined &&
      (kind === 'mandatory' ? amount(report.unmet, resource) > 0 : kind === 'bonus' ? amount(report.receivedBonus, resource) < amount(report.bonus, resource) : false);
    const exhausted = (remaining.get(`${channel.from.island.id}:${resource}`) ?? 0) <= 0;
    return { connectionId: connection.id, resource, state: stillWants && exhausted ? 'insufficient_supply' : 'idle', ...ends };
  });

  // ---- Ledger (conservation is asserted, never assumed) ----
  const ledger: ResourceLedger[] = RESOURCE_TYPES.map((resource) => {
    const produced = islands.filter((i) => active.has(i.id)).reduce((n, i) => n + amount(config.islands[i.archetype].produces, resource), 0);
    const allocated = flows.filter((f) => f.resource === resource).reduce((n, f) => n + f.units, 0);
    if (allocated > produced) throw new Error(`Conservation violated for ${resource}: ${allocated} allocated, ${produced} produced`);
    return { resource, produced, allocated };
  });

  const stages: string[][] = [];
  for (const report of reports) {
    if (report.stage === null) continue;
    (stages[report.stage] ??= []).push(report.islandId);
  }

  const operationalCount = reports.filter((r) => r.operational).length;
  const totalPoints = reports.reduce((n, r) => n + r.points, 0);
  const fullyRestored = reports.length > 0 && operationalCount === reports.length;
  const percent = fullyRestored ? 100 : Math.min(99, Math.floor((totalPoints * 100) / (reports.length * ISLAND_POINTS)));

  return {
    configurationId: config.id,
    islands: reports,
    flows,
    connections: connectionReports,
    ledger,
    stages: stages.filter((s) => s !== undefined),
    operationalCount,
    restorationPercent: percent,
    fullyRestored,
    diagnostics: { candidateSetsEvaluated: diagnostics.sets, assignmentsExplored: diagnostics.steps.steps },
  };
}

// ------------------------------------------------------------------ Outcome

export type PuzzleOutcome = 'playing' | 'restored' | 'moves_exhausted';

/**
 * Derived outcome (never stored, so it cannot disagree with the puzzle state).
 * Victory takes precedence: if the last legal move restores everything, the
 * outcome is `restored` even though no moves remain.
 */
export function evaluateOutcome(puzzle: PuzzleState, simulation: ResourceSimulationResult): PuzzleOutcome {
  if (simulation.fullyRestored) return 'restored';
  return getRemainingMoves(puzzle) === 0 ? 'moves_exhausted' : 'playing';
}

export type BoardEvaluation = { readonly simulation: ResourceSimulationResult; readonly outcome: PuzzleOutcome };

export function evaluateBoard(puzzle: PuzzleState, config: ResourceConfiguration): BoardEvaluation {
  const simulation = simulateResources(puzzle, config);
  return { simulation, outcome: evaluateOutcome(puzzle, simulation) };
}

// -------------------------------------------------------------- Transitions

export type IslandStateChange = { readonly islandId: string; readonly from: RestorationState; readonly to: RestorationState };

export type CascadeTransition = {
  /** Newly operational islands grouped by activation wave (for restoration-wave animation). */
  readonly activationStages: readonly (readonly string[])[];
  readonly activated: readonly string[];
  readonly deactivated: readonly string[];
  readonly stateChanges: readonly IslandStateChange[];
  readonly flowsStarted: readonly ResourceFlow[];
  readonly flowsStopped: readonly ResourceFlow[];
  readonly percentBefore: number;
  readonly percentAfter: number;
  readonly percentDelta: number;
  readonly victoryAchieved: boolean;
  readonly victoryLost: boolean;
};

/** What changed between two simulations, in a deterministic order, for Phase 4B effects. */
export function diffSimulations(before: ResourceSimulationResult, after: ResourceSimulationResult): CascadeTransition {
  const prev = new Map(before.islands.map((r) => [r.islandId, r]));
  const activatedReports = after.islands.filter((r) => r.operational && !prev.get(r.islandId)?.operational);
  const activated = activatedReports.map((r) => r.islandId);
  const deactivated = after.islands.filter((r) => !r.operational && prev.get(r.islandId)?.operational).map((r) => r.islandId);
  const stateChanges: IslandStateChange[] = [];
  for (const report of after.islands) {
    const old = prev.get(report.islandId);
    if (old && old.state !== report.state) stateChanges.push({ islandId: report.islandId, from: old.state, to: report.state });
  }
  const groups = new Map<number, string[]>();
  for (const report of activatedReports) {
    const s = report.stage ?? 0;
    groups.set(s, [...(groups.get(s) ?? []), report.islandId]);
  }
  const activationStages = [...groups.entries()].sort((x, y) => x[0] - y[0]).map(([, ids]) => ids);
  const flowId = (f: ResourceFlow): string => `${f.key}:${f.purpose}`;
  const beforeFlows = new Set(before.flows.map(flowId));
  const afterFlows = new Set(after.flows.map(flowId));
  return {
    activationStages,
    activated,
    deactivated,
    stateChanges,
    flowsStarted: after.flows.filter((f) => !beforeFlows.has(flowId(f))),
    flowsStopped: before.flows.filter((f) => !afterFlows.has(flowId(f))),
    percentBefore: before.restorationPercent,
    percentAfter: after.restorationPercent,
    percentDelta: after.restorationPercent - before.restorationPercent,
    victoryAchieved: !before.fullyRestored && after.fullyRestored,
    victoryLost: before.fullyRestored && !after.fullyRestored,
  };
}
