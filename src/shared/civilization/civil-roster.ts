import { SeededRandom, hashString } from '../seeded-random.ts';
import type { IslandArchetype } from '../world-types.ts';
import { buildCivilPlan } from './civil-plan.ts';
import type { EntityKind, EntitySpec, Look, QualityTier, ScheduleCategory, VehicleKind } from './civil-types.ts';

/** Clothing palettes (sRGB hex) by occupation. A look picks an index. */
export const SHIRT_COLORS: Readonly<Record<string, readonly number[]>> = {
  resident: [0xd9604c, 0x4c8fd9, 0xe6c04a, 0x6bb26b, 0xb868c4, 0xf0f0e6],
  engineer: [0xf2f2ec, 0xf08a24, 0xf2f2ec, 0xf5b324],
  technician: [0x2fb3a8, 0x3a86d4, 0x2fb3a8, 0xe8e8e0],
  farmer: [0x4f8f4a, 0xb85a3a, 0x3f6fb0, 0xd8b040],
  worker: [0xf08a24, 0xf5c518, 0xf08a24, 0xd9d9d0],
  caretaker: [0x3e7c45, 0x6a8f3a, 0x3e7c45, 0x8a6a3a],
  visitor: [0xc4503a, 0x3a7cc4, 0xd4a83a, 0x7a52a8],
};
export const PANTS_COLORS: readonly number[] = [0x2f3b52, 0x4a3b2c, 0x3b4a3a, 0x58606c, 0x6b5a46, 0x232b3a];
export const HAIR_COLORS: readonly number[] = [0x2a1d14, 0x0e0e12, 0xc9a24a, 0x9a9a9a];
export const SKIN_COLORS: readonly [number, number] = [0xf0c4a0, 0x8c5a3c];
export const VEHICLE_COLORS: Readonly<Record<VehicleKind, readonly number[]>> = {
  car: [0xc0392b, 0x2f6fb5, 0xe8e2d0, 0x3f8f5a],
  van: [0xf0f0ea, 0xf0f0ea, 0x3a7fb0],
  tractor: [0x3f9a45, 0xc23a2c],
  pickup: [0xd9a42a, 0x3a7fb0],
  truck: [0xe8e2d0, 0xe37b24, 0x3a6fa8],
  forklift: [0xf2b01e],
  cart: [0xe8e8e0, 0x2fb3a8],
};
export const DEER_COLORS: readonly number[] = [0x9a6a3c, 0x8a5c34, 0xa87a48];
export const BIRD_COLORS: Readonly<Record<IslandArchetype, readonly number[]>> = {
  residential: [0x6a7fa8, 0xb8b0a0, 0xc46a4a],
  power: [0xe8e8e8, 0x9aa4b0],
  water: [0x8a9aac, 0xd8d8d0],
  farm: [0x4a4a52, 0xb89a5a, 0x7a6a8a],
  factory: [0x24242c, 0x30303a],
  forest: [0x4a7ab0, 0xc8a050, 0x8a4a3a],
};
export const BUTTERFLY_COLORS: readonly number[] = [0xf2a33a, 0xf06aa0, 0x6aa8f0, 0xf2e24a];

type HumanDef = { readonly role: string; readonly category: ScheduleCategory; readonly count: number };
type VehicleDef = { readonly kind: VehicleKind; readonly category: ScheduleCategory; readonly tier: QualityTier; readonly route: string };
type WildDef = { readonly kind: 'bird' | 'butterfly' | 'deer'; readonly tier: QualityTier; readonly route?: string };

const HUMANS: Readonly<Record<IslandArchetype, readonly HumanDef[]>> = {
  residential: [{ role: 'resident', category: 'resident', count: 9 }],
  power: [
    { role: 'engineer', category: 'maintenance', count: 4 },
    { role: 'technician', category: 'maintenance', count: 2 },
  ],
  water: [
    { role: 'technician', category: 'maintenance', count: 4 },
    { role: 'caretaker', category: 'caretaker', count: 1 },
  ],
  farm: [{ role: 'farmer', category: 'farm', count: 7 }],
  factory: [
    { role: 'worker', category: 'industry', count: 6 },
    { role: 'engineer', category: 'maintenance', count: 1 },
    { role: 'technician', category: 'maintenance', count: 1 },
  ],
  forest: [
    { role: 'caretaker', category: 'caretaker', count: 3 },
    { role: 'visitor', category: 'caretaker', count: 2 },
  ],
};

const VEHICLES: Readonly<Record<IslandArchetype, readonly VehicleDef[]>> = {
  residential: [
    { kind: 'car', category: 'traffic', tier: 'low', route: 'vehicle-loop' },
    { kind: 'van', category: 'traffic', tier: 'medium', route: 'vehicle-loop' },
    { kind: 'car', category: 'traffic', tier: 'high', route: 'vehicle-loop' },
  ],
  power: [
    { kind: 'van', category: 'maintenance-vehicle', tier: 'low', route: 'service-route' },
    { kind: 'cart', category: 'maintenance-vehicle', tier: 'high', route: 'turbine-walk' },
  ],
  water: [{ kind: 'cart', category: 'maintenance-vehicle', tier: 'medium', route: 'service-cart' }],
  farm: [
    { kind: 'tractor', category: 'farm-vehicle', tier: 'low', route: 'tractor-ns' },
    { kind: 'tractor', category: 'farm-vehicle', tier: 'medium', route: 'tractor-ew' },
    { kind: 'pickup', category: 'farm-vehicle', tier: 'high', route: 'barn-yard' },
  ],
  factory: [
    { kind: 'truck', category: 'industrial-vehicle', tier: 'low', route: 'truck-route' },
    { kind: 'truck', category: 'industrial-vehicle', tier: 'medium', route: 'truck-route' },
    { kind: 'forklift', category: 'industrial-vehicle', tier: 'high', route: 'warehouse-lane' },
  ],
  forest: [],
};

const WILDLIFE: Readonly<Record<IslandArchetype, readonly WildDef[]>> = {
  residential: [
    { kind: 'bird', tier: 'low' },
    { kind: 'butterfly', tier: 'medium' },
    { kind: 'bird', tier: 'high' },
    { kind: 'bird', tier: 'high' },
    { kind: 'butterfly', tier: 'high' },
  ],
  power: [
    { kind: 'bird', tier: 'low' },
    { kind: 'bird', tier: 'medium' },
    { kind: 'bird', tier: 'high' },
  ],
  water: [
    { kind: 'bird', tier: 'low' },
    { kind: 'butterfly', tier: 'medium' },
    { kind: 'bird', tier: 'high' },
  ],
  farm: [
    { kind: 'bird', tier: 'low' },
    { kind: 'butterfly', tier: 'medium' },
    { kind: 'bird', tier: 'high' },
    { kind: 'butterfly', tier: 'high' },
  ],
  factory: [
    { kind: 'bird', tier: 'low' },
    { kind: 'bird', tier: 'medium' },
  ],
  forest: [
    { kind: 'deer', tier: 'low', route: 'deer-run' },
    { kind: 'deer', tier: 'medium', route: 'fox-trail' },
    { kind: 'butterfly', tier: 'high' },
    { kind: 'butterfly', tier: 'high' },
    { kind: 'bird', tier: 'high' },
    { kind: 'bird', tier: 'high' },
    { kind: 'bird', tier: 'high' },
  ],
};

const VEHICLE_SPEED: Readonly<Record<VehicleKind, number>> = { car: 0.34, van: 0.3, tractor: 0.17, pickup: 0.24, truck: 0.26, forklift: 0.2, cart: 0.18 };

function humanTier(index: number): QualityTier {
  return index < 2 ? 'low' : index < 4 ? 'medium' : 'high';
}

function shuffled(count: number, rng: SeededRandom): number[] {
  const order = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i -= 1) {
    const j = rng.int(0, i);
    const a = order[i] ?? 0;
    order[i] = order[j] ?? 0;
    order[j] = a;
  }
  return order;
}

function lookFor(role: string, rng: SeededRandom): Look {
  const shirts = SHIRT_COLORS[role]?.length ?? 4;
  const hat = role === 'engineer' || role === 'worker' ? 1 : role === 'farmer' ? 2 : role === 'caretaker' ? 3 : role === 'technician' ? 1 : 0;
  return { shirt: rng.int(0, shirts - 1), pants: rng.int(0, PANTS_COLORS.length - 1), hat: hat === 0 && rng.chance(0.25) ? 3 : hat, skin: rng.chance(0.3) ? rng.range(0.5, 1) : rng.range(0, 0.35), hair: rng.int(0, 3), size: 1 + rng.jitter(0.08) };
}

/** Deterministic roster of everything that can live on one island (at the highest tier). */
export function rosterFor(archetype: IslandArchetype, islandId: string, islandSeed: number): EntitySpec[] {
  const plan = buildCivilPlan(archetype);
  const root = new SeededRandom(`civil:${archetype}:${islandSeed}`);
  const specs: EntitySpec[] = [];
  const doors = plan.entrances.filter((e) => e.routeId !== null);
  const add = (spec: Omit<EntitySpec, 'seed' | 'archetype' | 'islandId'>): void => {
    specs.push({ ...spec, archetype, islandId, seed: hashString(spec.id) });
  };

  const humans = HUMANS[archetype].flatMap((def) => Array.from({ length: def.count }, () => def));
  const humanRanks = shuffled(humans.length, root.fork('human-ranks'));
  humans.forEach((def, i) => {
    const rng = root.fork(`human-${i}`);
    const home = doors.length > 0 ? (doors[i % doors.length] ?? null) : null;
    add({
      id: `${islandId}:human:${i}`,
      kind: 'human',
      category: def.category,
      role: def.role,
      vehicleKind: null,
      tier: humanTier(i),
      rank: ((humanRanks[i] ?? i) + 0.5) / humans.length,
      look: lookFor(def.role, rng),
      speed: 0.13 + rng.range(0, 0.04),
      routes: plan.walkRoutes,
      homeEntrance: home?.structureId ?? null,
      zone: 0,
    });
  });

  const vehicles = VEHICLES[archetype];
  const vehicleRanks = shuffled(vehicles.length, root.fork('vehicle-ranks'));
  vehicles.forEach((def, i) => {
    const rng = root.fork(`vehicle-${i}`);
    const palette = VEHICLE_COLORS[def.kind];
    add({
      id: `${islandId}:vehicle:${i}`,
      kind: 'vehicle',
      category: def.category,
      role: def.kind,
      vehicleKind: def.kind,
      tier: def.tier,
      rank: ((vehicleRanks[i] ?? i) + 0.5) / Math.max(1, vehicles.length),
      look: { shirt: rng.int(0, palette.length - 1), pants: 0, hat: 0, skin: 0, hair: 0, size: 1 },
      speed: VEHICLE_SPEED[def.kind] * (1 + rng.jitter(0.1)),
      routes: [def.route],
      homeEntrance: null,
      zone: 0,
    });
  });

  const wildlife = WILDLIFE[archetype];
  const wildRanks = shuffled(wildlife.length, root.fork('wild-ranks'));
  wildlife.forEach((def, i) => {
    const rng = root.fork(`wild-${i}`);
    const zones = Math.max(1, plan.insectZones.length);
    add({
      id: `${islandId}:${def.kind}:${i}`,
      kind: def.kind,
      category: def.kind,
      role: def.kind,
      vehicleKind: null,
      tier: def.tier,
      rank: ((wildRanks[i] ?? i) + 0.5) / wildlife.length,
      look: { shirt: rng.int(0, 3), pants: 0, hat: 0, skin: 0, hair: 0, size: 1 + rng.jitter(0.1) },
      speed: def.kind === 'bird' ? 0.5 + rng.range(0, 0.15) : def.kind === 'deer' ? 0.11 : 0.12,
      routes: def.route ? [def.route] : [],
      homeEntrance: null,
      zone: i % zones,
    });
  });
  return specs;
}

export function countByKind(specs: readonly EntitySpec[], tier: QualityTier): Record<'humans' | 'vehicles' | 'wildlife', number> {
  const order: readonly QualityTier[] = ['low', 'medium', 'high'];
  const limit = order.indexOf(tier);
  const out = { humans: 0, vehicles: 0, wildlife: 0 };
  for (const s of specs) {
    if (order.indexOf(s.tier) > limit) continue;
    const kind: EntityKind = s.kind;
    if (kind === 'human') out.humans += 1;
    else if (kind === 'vehicle') out.vehicles += 1;
    else out.wildlife += 1;
  }
  return out;
}
