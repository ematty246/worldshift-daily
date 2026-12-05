import * as THREE from 'three';
import { bridgeModel, PLANK_LENGTH, PLANK_THICKNESS, PLANK_WIDTH, type BridgePost, type PlankPiece, type RopePiece } from '../../shared/bridges/bridge-model';
import { planBridges, type BridgePlan } from '../../shared/bridges/bridge-plan';
import type { PuzzleState } from '../../shared/puzzle-engine';
import type { GraphicsQuality } from '../../shared/island-design/detail-levels';
import type { FrameInfo, Updatable } from '../systems/AnimationSystem';
import type { GeometryPool } from '../utils/GeometryPool';
import { applySnowCover, type SharedMaterials } from '../utils/MaterialPool';
import type { IslandView } from '../islands/IslandView';
import type { WorldStore } from './WorldStore';

/**
 * Phase 7G.1.3: the walkable rope bridges between restored islands.
 *
 * Purely derived from the puzzle: the bridges are `planBridges(state, restored)`, nothing is stored, nothing here can
 * change a move, a score or a verification. They appear when the world is fully restored (after the restoration
 * cascade has finished and every island has come to rest, because the bridges are fixed in board space) and vanish
 * the moment it is not (Undo, Reset, a move, a new puzzle). The islands hold still while they stand.
 *
 * Rendering is four instanced meshes in total, however many bridges there are: planks, ropes, posts. Collision is the
 * ramp surfaces the director adds to each island's walk world; they go live when the reveal has finished and are
 * removed (after moving anyone who is on a bridge to solid ground) the instant the bridges are.
 */

export type BridgeHost = {
  /** Gives the walkers the bridges' ramps (or none). */
  setBridges(plans: readonly BridgePlan[]): void;
};

const REVEAL_SECONDS = 2.2;
const RETRACT_SECONDS = 0.45;
/** Seconds after the restoration cascade before the bridges begin to appear (a restrained reveal). */
const REVEAL_DELAY = 0.9;

type Pieces = { readonly planks: readonly PlankPiece[]; readonly ropes: readonly RopePiece[]; readonly posts: readonly BridgePost[] };

function planSignature(plans: readonly BridgePlan[]): string {
  return plans.map((p) => `${p.id}:${p.a.placement.cell.row}${p.a.placement.cell.col}${p.a.placement.rotation}${p.a.gate.side}${p.a.gate.lateral}:${p.b.placement.cell.row}${p.b.placement.cell.col}${p.b.placement.rotation}${p.b.gate.side}${p.b.gate.lateral}`).join('|');
}

export class BridgeSystem implements Updatable {
  readonly group = new THREE.Group();
  private readonly unsubscribe: () => void;
  private plans: readonly BridgePlan[] = [];
  private signature = '';
  /** Plans waiting for the world to come to rest before they are shown. */
  private waiting: { plans: readonly BridgePlan[]; delay: number } | null = null;
  private reveal = 0;
  private target = 0;
  private live = false;
  private host: BridgeHost | null = null;
  private quality: GraphicsQuality = 'high';
  private reducedMotion = false;
  private meshes: THREE.InstancedMesh[] = [];
  private pieces: Pieces = { planks: [], ropes: [], posts: [] };
  private readonly matrix = new THREE.Matrix4();
  private readonly quaternion = new THREE.Quaternion();
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly scale = new THREE.Vector3();
  private readonly position = new THREE.Vector3();
  private readonly from = new THREE.Vector3();
  private readonly to = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);

  constructor(
    store: WorldStore,
    private readonly views: ReadonlyMap<string, IslandView>,
    private readonly shared: SharedMaterials,
    private readonly geometries: GeometryPool,
  ) {
    this.group.name = 'rope-bridges';
    this.unsubscribe = store.subscribe((event) => {
      if (event.type !== 'puzzle') return;
      // A swap (load, restore, mode change) shows the bridges at once; a player's move waits for the cascade.
      const delay = (event.source === 'action' ? event.cascadeSeconds : 0) + REVEAL_DELAY;
      this.sync(event.state, event.evaluation.simulation.fullyRestored, delay);
    });
    // A restored world that is already on the board (saved game, restored session) has its bridges once it has settled.
    this.sync(store.puzzle, store.evaluation.simulation.fullyRestored, REVEAL_DELAY);
  }

  /** The director that owns the walkers (set once; the bridges' collision follows `live`). */
  attach(host: BridgeHost): void {
    this.host = host;
    if (this.live) host.setBridges(this.plans);
  }

  /** The bridges that exist now (shown or about to be). */
  get active(): readonly BridgePlan[] {
    return this.plans;
  }

  setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
  }

  setQuality(quality: GraphicsQuality): void {
    if (quality === this.quality) return;
    this.quality = quality;
    if (this.plans.length > 0) this.build();
  }

  private sync(state: PuzzleState, restored: boolean, delay: number): void {
    const plans = planBridges(state, restored);
    const signature = planSignature(plans);
    if (signature === this.signature) return;
    // Whatever stood before goes first: walkers are moved to solid ground, then the planks retract.
    if (this.signature !== '') this.retire();
    this.signature = signature;
    if (plans.length === 0) return;
    this.plans = plans;
    this.waiting = { plans, delay };
    // The islands hold still from now on; the bridges show once they have.
    for (const view of this.views.values()) view.setAnchored(true);
  }

  private retire(): void {
    this.waiting = null;
    this.live = false;
    this.host?.setBridges([]);
    this.plans = [];
    this.target = 0;
    for (const view of this.views.values()) view.setAnchored(false);
    if (this.reducedMotion) this.clear();
  }

  private clear(): void {
    this.reveal = 0;
    this.target = 0;
    for (const mesh of this.meshes) {
      this.group.remove(mesh);
      mesh.dispose();
    }
    this.meshes = [];
    this.pieces = { planks: [], ropes: [], posts: [] };
  }

  private build(): void {
    this.clear();
    const planks: PlankPiece[] = [];
    const ropes: RopePiece[] = [];
    const posts: BridgePost[] = [];
    for (const plan of this.plans) {
      const model = bridgeModel(plan);
      planks.push(...model.planks);
      // The low tier keeps the cables and rails but drops the vertical rope supports (the bulk of the instances).
      ropes.push(...model.ropes.filter((r) => this.quality !== 'low' || r.kind !== 'hanger'));
      posts.push(...model.posts);
    }
    // Sorted by `u`, so showing the first N instances grows every bridge from both ends towards the middle.
    planks.sort((a, b) => a.u - b.u);
    ropes.sort((a, b) => a.u - b.u);
    posts.sort((a, b) => a.u - b.u);
    this.pieces = { planks, ropes, posts };

    const wood = this.shared.standard('bridge-plank', { color: 0xa9774a, roughness: 0.85 });
    const rope = this.shared.standard('bridge-rope', { color: 0xc9b58a, roughness: 0.95 });
    const timber = this.shared.standard('bridge-post', { color: 0x5b3e2c, roughness: 0.9 });

    // Snow settles lightly on the planks and posts (the same shared cover as the islands); the ropes stay clear.
    applySnowCover(wood, 0.7);
    applySnowCover(timber, 0.5);

    const plankMesh = new THREE.InstancedMesh(this.geometries.get('box'), wood, Math.max(1, planks.length));
    planks.forEach((p, i) => {
      this.euler.set(-p.pitch, p.yaw, 0);
      this.quaternion.setFromEuler(this.euler);
      this.position.set(p.x, p.y, p.z);
      this.scale.set(PLANK_WIDTH, PLANK_THICKNESS, PLANK_LENGTH);
      this.matrix.compose(this.position, this.quaternion, this.scale);
      plankMesh.setMatrixAt(i, this.matrix);
    });
    plankMesh.castShadow = true;
    plankMesh.receiveShadow = true;

    const ropeMesh = new THREE.InstancedMesh(this.geometries.get('cyl6'), rope, Math.max(1, ropes.length));
    ropes.forEach((r, i) => {
      this.from.set(r.from.x, r.from.y, r.from.z);
      this.to.set(r.to.x, r.to.y, r.to.z);
      this.placeBeam(ropeMesh, i, r.radius * 2);
    });

    const postMesh = new THREE.InstancedMesh(this.geometries.get('cyl6'), timber, Math.max(1, posts.length));
    posts.forEach((p, i) => {
      this.position.set(p.x, p.bottom, p.z);
      this.quaternion.identity();
      this.scale.set(p.radius * 2, p.top - p.bottom, p.radius * 2);
      this.matrix.compose(this.position, this.quaternion, this.scale);
      postMesh.setMatrixAt(i, this.matrix);
    });
    postMesh.castShadow = true;

    this.meshes = [plankMesh, ropeMesh, postMesh];
    for (const mesh of this.meshes) {
      // Instances sit all over the board; the bounding sphere of one unit primitive would cull them.
      mesh.frustumCulled = false;
      mesh.count = 0;
      mesh.instanceMatrix.needsUpdate = true;
      this.group.add(mesh);
    }
  }

  /** Orients a unit cylinder (base at the origin, along +y) from `from` to `to`. */
  private placeBeam(mesh: THREE.InstancedMesh, index: number, thickness: number): void {
    this.position.copy(this.from);
    const length = this.from.distanceTo(this.to);
    this.scale.set(thickness, Math.max(1e-4, length), thickness);
    this.to.sub(this.from).divideScalar(Math.max(1e-6, length));
    this.quaternion.setFromUnitVectors(this.up, this.to);
    this.matrix.compose(this.position, this.quaternion, this.scale);
    mesh.setMatrixAt(index, this.matrix);
  }

  /** Number of leading instances (sorted by `u`) whose `u` is within the reveal. */
  private visibleCount(sorted: readonly { readonly u: number }[], reveal: number): number {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((sorted[mid]?.u ?? 1) <= reveal + 1e-9) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  update(frame: FrameInfo): void {
    const dt = Math.min(0.1, frame.dt);
    this.reducedMotion = frame.reducedMotion;
    if (this.waiting) {
      // Wait for the cascade, and for every island to have arrived and come to rest.
      this.waiting.delay -= dt;
      let still = true;
      for (const view of this.views.values()) still = still && view.atRest;
      if (this.waiting.delay <= 0 && still) {
        this.waiting = null;
        this.build();
        this.target = 1;
        if (this.reducedMotion) this.reveal = 1;
      }
    }
    if (this.meshes.length === 0) return;
    const rate = this.target > this.reveal ? 1 / REVEAL_SECONDS : 1 / RETRACT_SECONDS;
    const next = this.reveal < this.target ? Math.min(this.target, this.reveal + dt * rate) : Math.max(this.target, this.reveal - dt * rate);
    if (next !== this.reveal || this.meshes[0]?.count === 0) {
      this.reveal = this.reducedMotion ? this.target : next;
      const lists = [this.pieces.planks, this.pieces.ropes, this.pieces.posts];
      this.meshes.forEach((mesh, i) => {
        mesh.count = this.visibleCount(lists[i] ?? [], this.reveal);
      });
    }
    // The ramps go live when the last plank is down.
    if (this.reveal >= 1 && this.target === 1 && !this.live && this.plans.length > 0) {
      this.live = true;
      this.host?.setBridges(this.plans);
    }
    if (this.reveal <= 0 && this.target === 0) this.clear();
  }

  dispose(): void {
    this.unsubscribe();
    for (const view of this.views.values()) view.setAnchored(false);
    this.host?.setBridges([]);
    this.clear();
    this.group.removeFromParent();
  }
}
