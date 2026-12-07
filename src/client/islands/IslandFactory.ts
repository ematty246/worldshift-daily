import * as THREE from 'three';
import type { IslandArchetype, IslandState } from '../../shared/world-types';
import { ISLAND_RADIUS } from '../../shared/world-layout';
import type { IslandBlueprint } from '../../shared/island-design/blueprint-types';
import { islandBlueprint } from '../../shared/island-design/island-blueprints';
import { createIslandShape, surfaceHeight } from '../../shared/island-design/island-terrain';
import { PortRenderer } from '../resources/PortRenderer';
import { generateFloatingTerrain, generateShardOffsets, type Depression } from '../world/FloatingTerrain';
import type { GeometryPool } from '../utils/GeometryPool';
import { IslandMaterials, type MaterialKey, type SharedMaterials } from '../utils/MaterialPool';
import { IslandKit, type ArchetypeBuilder } from './IslandKit';
import { IslandView } from './IslandView';
import { interiorTerrainCutouts } from '../../shared/exploration/interiors';
import { residentialIsland } from './ResidentialIsland';
import { powerIsland } from './PowerIsland';
import { waterIsland } from './WaterIsland';
import { farmIsland } from './FarmIsland';
import { factoryIsland } from './FactoryIsland';
import { forestIsland } from './ForestIsland';

const BUILDERS: Readonly<Record<IslandArchetype, ArchetypeBuilder>> = {
  residential: residentialIsland,
  power: powerIsland,
  water: waterIsland,
  farm: farmIsland,
  factory: factoryIsland,
  forest: forestIsland,
};

/**
 * Ground-hugging paving and tiny glowing details never throw a visible shadow;
 * skipping them in the shadow pass saves a draw call each per island.
 */
const NO_SHADOW_CAST: ReadonlySet<MaterialKey> = new Set<MaterialKey>(['window', 'lamp', 'screen', 'indicator', 'beacon', 'curb', 'asphalt', 'cobble', 'dirt', 'gravel', 'safety', 'flower', 'flowerAlt', 'flowerViolet']);

/** Water beds the terrain is carved for: natural ponds/pools and ground-level channels. */
export function waterDepressions(blueprint: IslandBlueprint): Depression[] {
  const out: Depression[] = [];
  const design = blueprint.terrain;
  for (const body of blueprint.water.bodies) {
    if (body.inCliff || body.kind === 'fountain' || body.kind === 'reservoir') continue;
    if (body.level > surfaceHeight(design, body.x, body.z) + 0.03) continue;
    out.push({ kind: 'disc', x: body.x, z: body.z, radius: body.radius, level: body.level });
  }
  for (const course of blueprint.water.courses) {
    const points = course.points.filter((p) => p.y <= surfaceHeight(design, p.x, p.z) + 0.03);
    if (points.length >= 2) out.push({ kind: 'line', points, width: course.width * 0.75 });
  }
  return out;
}

/** Turns logical island state into a fully built IslandView. */
export class IslandFactory {
  private readonly portRenderer: PortRenderer;
  private readonly hitGeometry: THREE.CylinderGeometry;
  private readonly hitMaterial = new THREE.MeshBasicMaterial({ visible: false });
  private readonly bloomGeometry: THREE.RingGeometry;

  constructor(
    private readonly geometries: GeometryPool,
    shared: SharedMaterials,
  ) {
    this.portRenderer = new PortRenderer(geometries, shared);
    // Generous selection volume: from rooftops down through the rocky underside.
    this.hitGeometry = new THREE.CylinderGeometry(ISLAND_RADIUS * 1.12, ISLAND_RADIUS * 0.55, 4.4, 12);
    this.hitGeometry.translate(0, -1.2, 0);
    this.bloomGeometry = new THREE.RingGeometry(0.92, 1, 64);
    this.bloomGeometry.rotateX(-Math.PI / 2);
  }

  create(state: IslandState): IslandView {
    const builder = BUILDERS[state.archetype];
    const blueprint = islandBlueprint(state.archetype);
    const shape = createIslandShape(blueprint.terrain, state.seed);
    const materials = new IslandMaterials();
    const kit = new IslandKit(state.seed, this.geometries, materials, shape, blueprint);
    const disposables: { dispose(): void }[] = [];

    builder.build(kit, { disposables });
    const ports = state.ports.map((port) => this.portRenderer.build(port, kit));

    // Drifting shards beneath the island, merged with the static rock.
    for (const shard of generateShardOffsets(state.seed, 5)) {
      kit.part('rock', 'boulder', shard.x, shard.y, shard.z, shard.s, shard.s * 1.3, shard.s, shard.x * 3);
    }

    const result = kit.finalize();
    // Terrain is generated last so it can bake contact shadows under everything placed.
    const terrain = generateFloatingTerrain({
      design: blueprint.terrain,
      seed: state.seed,
      occluders: result.occluders,
      depressions: waterDepressions(blueprint),
      cutouts: interiorTerrainCutouts(blueprint),
    });
    disposables.push(terrain.top, terrain.body);
    const meshes: THREE.Object3D[] = [];

    const top = new THREE.Mesh(terrain.top, materials.get('grass'));
    top.receiveShadow = true;
    top.name = `${state.id}:ground`;
    const body = new THREE.Mesh(terrain.body, materials.get('terrain'));
    body.receiveShadow = true;
    body.name = `${state.id}:cliffs`;
    meshes.push(top, body);

    for (const [key, geometry] of result.merged) {
      const mesh = new THREE.Mesh(geometry, materials.get(key));
      mesh.castShadow = !NO_SHADOW_CAST.has(key);
      mesh.receiveShadow = true;
      mesh.name = `${state.id}:${key}`;
      meshes.push(mesh);
      disposables.push(geometry);
    }
    meshes.push(...result.objects);
    const interiors = new Map<string, THREE.Group>();
    for (const [id, layer] of result.interiors) {
      const group = new THREE.Group();
      group.name = `${state.id}:interior:${id}`;
      group.visible = false;
      for (const [key, geometry] of layer.merged) {
        const mesh = new THREE.Mesh(geometry, materials.get(key));
        mesh.castShadow = !NO_SHADOW_CAST.has(key);
        mesh.receiveShadow = true;
        group.add(mesh);
        disposables.push(geometry);
      }
      group.add(...layer.objects);
      interiors.set(id, group);
    }

    const hitProxy = new THREE.Mesh(this.hitGeometry, this.hitMaterial);
    hitProxy.name = `${state.id}:hit`;

    return new IslandView({
      state,
      blueprint,
      materials,
      meshes,
      interiors,
      sets: result.sets,
      animators: result.animators,
      ports,
      hitProxy,
      disposables,
      bloomGeometry: this.bloomGeometry,
      trees: result.trees,
      rocks: result.rocks,
      effects: result.effects,
    });
  }

  dispose(): void {
    this.portRenderer.dispose();
    this.hitGeometry.dispose();
    this.hitMaterial.dispose();
    this.bloomGeometry.dispose();
  }
}
