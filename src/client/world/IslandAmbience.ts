import * as THREE from 'three';
import { SeededRandom } from '../../shared/seeded-random';
import type { IslandArchetype } from '../../shared/world-types';
import type { IslandView } from '../islands/IslandView';
import type { FrameInfo, Updatable } from '../systems/AnimationSystem';
import type { GeometryPool } from '../utils/GeometryPool';
import { smoothstep } from '../utils/math';

type MoteLook = {
  readonly color: number;
  /** Rise speed in cycles per second. */
  readonly speed: number;
  readonly height: number;
  readonly spread: number;
  readonly size: number;
  /** Sideways wander amplitude. */
  readonly wander: number;
  readonly baseY: number;
};

/** Each island's life signature: what floats above it once it works. */
const LOOKS: Readonly<Record<IslandArchetype, MoteLook>> = {
  power: { color: 0xffe08a, speed: 0.55, height: 2.6, spread: 1.6, size: 0.06, wander: 0.05, baseY: 0.5 }, // electric sparks
  water: { color: 0x9ae9f0, speed: 0.18, height: 1.4, spread: 1.7, size: 0.07, wander: 0.12, baseY: 0.2 }, // cool mist
  farm: { color: 0xf3d27a, speed: 0.12, height: 1.2, spread: 1.9, size: 0.05, wander: 0.25, baseY: 0.3 }, // drifting pollen
  factory: { color: 0xffa860, speed: 0.4, height: 2.2, spread: 1.0, size: 0.05, wander: 0.08, baseY: 0.8 }, // embers from stacks
  forest: { color: 0xc4f59a, speed: 0.09, height: 1.6, spread: 1.9, size: 0.06, wander: 0.35, baseY: 0.4 }, // fireflies
  residential: { color: 0xffd59a, speed: 0.07, height: 0.9, spread: 1.6, size: 0.07, wander: 0.15, baseY: 0.6 }, // warm lanterns
};

const PER_ISLAND = 14;
/** Motes shown while operational; the rest appear only when flourishing. */
const OPERATIONAL_SHARE = 9;

type Mote = { readonly x: number; readonly z: number; readonly phase: number; readonly drift: number };

/**
 * Lightweight "this island is alive" effect: a few glowing motes per island,
 * all in one instanced draw call. Driven only by each island's visual
 * restoration level, which itself comes from the resource simulation.
 */
export class IslandAmbience implements Updatable {
  readonly mesh: THREE.InstancedMesh;
  private readonly material: THREE.MeshBasicMaterial;
  private readonly entries: { view: IslandView; look: MoteLook; motes: Mote[] }[];
  private readonly matrix = new THREE.Matrix4();
  private readonly pos = new THREE.Vector3();
  private readonly origin = new THREE.Vector3();
  private readonly quat = new THREE.Quaternion();
  private readonly scale = new THREE.Vector3();

  constructor(views: readonly IslandView[], geometries: GeometryPool) {
    this.entries = views.map((view) => {
      const rng = new SeededRandom(`ambience:${view.id}`);
      const look = LOOKS[view.state.archetype];
      const motes = Array.from({ length: PER_ISLAND }, () => {
        const a = rng.range(0, Math.PI * 2);
        const r = Math.sqrt(rng.next()) * look.spread;
        return { x: Math.cos(a) * r, z: Math.sin(a) * r, phase: rng.next(), drift: rng.range(0, Math.PI * 2) };
      });
      return { view, look, motes };
    });
    this.material = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending });
    this.mesh = new THREE.InstancedMesh(geometries.get('ico0'), this.material, Math.max(1, this.entries.length * PER_ISLAND));
    this.mesh.frustumCulled = false;
    this.mesh.name = 'island-ambience';
    const color = new THREE.Color();
    this.entries.forEach((entry, e) => {
      for (let i = 0; i < PER_ISLAND; i += 1) this.mesh.setColorAt(e * PER_ISLAND + i, color.setHex(entry.look.color));
    });
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  update(frame: FrameInfo): void {
    let anyVisible = false;
    this.entries.forEach((entry, e) => {
      const level = entry.view.getLevel();
      const alive = smoothstep(1.55, 2.1, level);
      const lush = smoothstep(2.4, 3, level);
      entry.view.float.getWorldPosition(this.origin);
      const { look } = entry;
      entry.motes.forEach((mote, i) => {
        const share = i < OPERATIONAL_SHARE ? alive : lush;
        // Reduced motion: motes hold still at mid-height.
        const u = frame.reducedMotion ? 0.5 : (frame.time * look.speed + mote.phase) % 1;
        const fade = Math.sin(Math.PI * u);
        const size = look.size * share * fade;
        const sway = frame.reducedMotion ? 0 : Math.sin(frame.time * 0.9 + mote.drift) * look.wander;
        this.pos.set(this.origin.x + mote.x + sway, this.origin.y + look.baseY + u * look.height, this.origin.z + mote.z + Math.cos(frame.time * 0.7 + mote.drift) * look.wander);
        this.scale.setScalar(Math.max(size, 1e-4));
        this.mesh.setMatrixAt(e * PER_ISLAND + i, this.matrix.compose(this.pos, this.quat, this.scale));
        if (size > 1e-3) anyVisible = true;
      });
    });
    this.mesh.visible = anyVisible;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.dispose();
    this.material.dispose();
  }
}
