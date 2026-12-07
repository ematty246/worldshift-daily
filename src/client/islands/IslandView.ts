import * as THREE from 'three';
import type { IslandState, RestorationState } from '../../shared/world-types';
import { RESTORATION_STATES } from '../../shared/world-types';
import { ISLAND_RADIUS, cellToWorld } from '../../shared/world-layout';
import type { PortView } from '../resources/PortRenderer';
import type { ResourceType } from '../../shared/resource-types';
import type { FrameInfo } from '../systems/AnimationSystem';
import { IslandMaterials } from '../utils/MaterialPool';
import { damp, easeInOutCubic } from '../utils/math';
import type { EmissiveGroup, IslandBlueprint, Vec3 } from '../../shared/island-design/blueprint-types';
import { isDetailVisible, type GraphicsQuality } from '../../shared/island-design/detail-levels';
import type { GeneratedRock, GeneratedTree, InstanceSet, IslandAnimator, IslandEffectRefs } from './IslandKit';
import { GroundGlow } from './GroundGlow';
import { interiorsOf } from '../../shared/exploration/interiors';
import { updateVisibleInteriors } from '../../shared/exploration/interior-visibility';

export type InteractionState = {
  readonly hovered: boolean;
  readonly selected: boolean;
  readonly focused: boolean;
};

export function restorationLevel(state: RestorationState): number {
  return RESTORATION_STATES.indexOf(state);
}

type IslandViewParts = {
  readonly state: IslandState;
  readonly materials: IslandMaterials;
  readonly meshes: THREE.Object3D[];
  readonly interiors: ReadonlyMap<string, THREE.Group>;
  readonly sets: InstanceSet[];
  readonly animators: IslandAnimator[];
  readonly ports: PortView[];
  readonly hitProxy: THREE.Mesh;
  readonly disposables: { dispose(): void }[];
  readonly bloomGeometry: THREE.BufferGeometry;
  readonly blueprint: IslandBlueprint;
  readonly trees: readonly GeneratedTree[];
  readonly rocks: readonly GeneratedRock[];
  readonly effects: IslandEffectRefs;
};

/**
 * Rendering counterpart of a logical island. The `root` follows the logical
 * grid cell and rotation; `float` carries purely visual motion (bobbing, hover
 * lift, intro drift) so gameplay transforms never fight with animation.
 */
export class IslandView {
  readonly state: IslandState;
  readonly root = new THREE.Group();
  readonly float = new THREE.Group();
  readonly hitProxy: THREE.Mesh;
  readonly ports: PortView[];
  readonly materials: IslandMaterials;
  /**
   * Phase 7A metadata in island-local space (x east, z south, y up from the
   * island's base). Use `toWorld` to place things relative to the live island:
   * it follows the grid cell, rotation, bobbing and hover lift.
   */
  readonly blueprint: IslandBlueprint;
  /** Every generated tree (for wind groups, birds, falling leaves). */
  /** Boulder clusters on the island top (Phase 7E.1 exploration collision). */
  readonly rocks: readonly GeneratedRock[];
  readonly trees: readonly GeneratedTree[];
  /** Live handles for water, waterfalls and moving machinery (Phase 7D hooks). */
  readonly effects: IslandEffectRefs;
  private quality: GraphicsQuality = 'high';
  private readonly groundGlow: GroundGlow;
  private readonly sets: InstanceSet[];
  private readonly interiorGroups: ReadonlyMap<string, THREE.Group>;
  private readonly visibleInteriors = new Set<string>();
  private readonly animators: IslandAnimator[];
  private readonly disposables: { dispose(): void }[];
  private readonly bloom: THREE.Mesh;
  private readonly bloomMaterial: THREE.MeshBasicMaterial;
  private readonly clueRing: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>;
  private bloomT = -1;
  private level = 0;
  private appliedLevel = Number.NaN;
  private lift = 0;
  private interaction: InteractionState = { hovered: false, selected: false, focused: false };
  private readonly bobPhase: number;
  private hinted = false;
  /** Timed glide between logical cells and orientations. Purely visual; logic is already final. */
  private readonly motion = {
    active: false,
    moved: false,
    rotated: false,
    t: 0,
    duration: 0.7,
    fromX: 0,
    fromZ: 0,
    toX: 0,
    toZ: 0,
    fromRot: 0,
    toRot: 0,
    settle: 1,
  };
  private readonly intro = { offset: new THREE.Vector3(), t: 1, duration: 1 };

  constructor(parts: IslandViewParts) {
    this.state = parts.state;
    this.materials = parts.materials;
    this.sets = parts.sets;
    this.interiorGroups = parts.interiors;
    this.blueprint = parts.blueprint;
    this.trees = parts.trees;
    this.rocks = parts.rocks;
    this.effects = parts.effects;
    this.animators = parts.animators;
    this.ports = parts.ports;
    this.disposables = parts.disposables;
    this.hitProxy = parts.hitProxy;
    this.bobPhase = (parts.state.seed % 1000) / 159;

    this.root.name = parts.state.id;
    this.root.add(this.float, this.hitProxy);
    for (const mesh of parts.meshes) this.float.add(mesh);
    for (const group of parts.interiors.values()) this.float.add(group);
    for (const set of parts.sets) this.float.add(set.mesh);
    this.groundGlow = new GroundGlow(parts.blueprint);
    this.float.add(this.groundGlow.mesh);

    this.bloomMaterial = new THREE.MeshBasicMaterial({
      color: 0xf0d590,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.bloom = new THREE.Mesh(parts.bloomGeometry, this.bloomMaterial);
    this.bloom.visible = false;
    this.bloom.position.y = 0.05;
    this.float.add(this.bloom);
    this.clueRing = new THREE.Mesh(
      new THREE.TorusGeometry(3.25, 0.055, 6, 48),
      new THREE.MeshBasicMaterial({ color: 0xe9bc65, transparent: true, opacity: 0.62, depthWrite: false }),
    );
    this.clueRing.rotation.x = Math.PI / 2;
    this.clueRing.position.y = 0.07;
    this.clueRing.visible = false;
    this.float.add(this.clueRing);

    this.syncTransform();
    this.applyLevel(restorationLevel(parts.state.restoration));
  }

  get id(): string {
    return this.state.id;
  }

  getLevel(): number {
    return this.level;
  }

  /** Updates cached interior groups for free exploration; all other camera modes pass enabled=false. */
  updateInteriorVisibility(x: number, z: number, enabled: boolean): void {
    const visible = updateVisibleInteriors(interiorsOf(this.blueprint), this.visibleInteriors, x, z, enabled);
    for (const [id, group] of this.interiorGroups) group.visible = visible.has(id);
  }

  /** Snaps the root to the logical cell/rotation. `update` eases toward later logical changes. */
  syncTransform(): void {
    const target = cellToWorld(this.state.cell);
    this.root.position.set(target.x, 0, target.z);
    this.root.rotation.y = -this.state.rotation * (Math.PI / 2);
  }

  /** Continuous restoration level: 0 dormant, 1 recovering, 2 operational, 3 flourishing. */
  applyLevel(level: number): void {
    this.level = level;
    if (Math.abs(level - this.appliedLevel) < 1e-4) return;
    this.appliedLevel = level;
    this.materials.applyLevel(level);
    this.groundGlow.setLevel(level);
    for (const set of this.sets) set.apply(level);
    for (const water of this.effects.water) water.apply(level);
  }

  /** Shows only the decoration tiers the graphics quality allows (core always stays). */
  setQuality(quality: GraphicsQuality): void {
    this.quality = quality;
    for (const set of this.sets) set.setQualityVisible(isDetailVisible(set.detail, quality));
  }

  getQuality(): GraphicsQuality {
    return this.quality;
  }

  /**
   * The corners of this island's own geometry bounds, in world space: terrain, buildings, towers, waterfalls, machinery
   * and characters. Rings, glows, particles and anything flagged `noFraming` are left out, and so is anything HTML.
   * Each piece is limited to a sane envelope around the island so one stray instance cannot make the bounds enormous.
   */
  framingPoints(): Vec3[] {
    this.root.updateWorldMatrix(true, true);
    const centre = new THREE.Vector3();
    this.root.getWorldPosition(centre);
    const reach = ISLAND_RADIUS * 1.5;
    const envelope = new THREE.Box3(new THREE.Vector3(centre.x - reach, centre.y - 5, centre.z - reach), new THREE.Vector3(centre.x + reach, centre.y + 9, centre.z + reach));
    const box = new THREE.Box3();
    const part = new THREE.Box3();
    this.float.traverseVisible((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      if (object === this.groundGlow.mesh || object === this.bloom || object.userData['noFraming'] === true) return;
      if (object instanceof THREE.InstancedMesh) {
        if (object.boundingBox === null) object.computeBoundingBox();
        if (object.boundingBox === null) return;
        part.copy(object.boundingBox);
      } else {
        if (object.geometry.boundingBox === null) object.geometry.computeBoundingBox();
        if (object.geometry.boundingBox === null) return;
        part.copy(object.geometry.boundingBox);
      }
      if (part.isEmpty()) return;
      part.applyMatrix4(object.matrixWorld);
      part.intersect(envelope);
      if (!part.isEmpty()) box.union(part);
    });
    if (box.isEmpty()) box.copy(envelope).intersect(new THREE.Box3(new THREE.Vector3(centre.x - ISLAND_RADIUS, centre.y - 2, centre.z - ISLAND_RADIUS), new THREE.Vector3(centre.x + ISLAND_RADIUS, centre.y + 4, centre.z + ISLAND_RADIUS)));
    const { min, max } = box;
    const points: Vec3[] = [];
    for (const x of [min.x, max.x]) for (const y of [min.y, max.y]) for (const z of [min.z, max.z]) points.push({ x, y, z });
    return points;
  }

  /**
   * The points a Focus Camera close-up is framed on, from this island's own geometry: a ring on its footprint (so its
   * terrain, not a bridge or a hanging rock, decides the width) and a few points at the top of its tallest structure (so a
   * tower is not cut off). Its underside and surroundings are left out and may be clipped.
   */
  focusPoints(): Vec3[] {
    const bounds = this.framingPoints();
    const centre = new THREE.Vector3();
    this.root.getWorldPosition(centre);
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let topY = -Infinity;
    for (const p of bounds) {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minZ = Math.min(minZ, p.z);
      maxZ = Math.max(maxZ, p.z);
      topY = Math.max(topY, p.y);
    }
    const ground = centre.y + 0.3;
    // Each island has its own footprint: the mean half-extent of its geometry, never wider than the standard island disc.
    const radius = Math.min(ISLAND_RADIUS * 1.08, Math.max(ISLAND_RADIUS * 0.6, (maxX - minX + (maxZ - minZ)) / 4));
    const points: Vec3[] = [];
    for (let i = 0; i < 24; i += 1) {
      const angle = (i / 24) * Math.PI * 2;
      points.push({ x: centre.x + Math.cos(angle) * radius, y: ground, z: centre.z + Math.sin(angle) * radius });
    }
    const top = Math.max(ground, Math.min(topY, ground + 7));
    for (let i = 0; i < 4; i += 1) {
      const angle = (i / 4) * Math.PI * 2 + Math.PI / 4;
      points.push({ x: centre.x + Math.cos(angle) * radius * 0.6, y: top, z: centre.z + Math.sin(angle) * radius * 0.6 });
    }
    return points;
  }

  /** Converts an island-local anchor into a world position (follows motion and bobbing). */
  toWorld(point: Vec3, target = new THREE.Vector3()): THREE.Vector3 {
    target.set(point.x, point.y, point.z);
    this.float.updateWorldMatrix(true, false);
    return target.applyMatrix4(this.float.matrixWorld);
  }

  /** Phase 7B hook: scale the glow of one emissive group (windows, streetlights…). */
  setEmissiveBoost(group: EmissiveGroup, boost: number): void {
    this.materials.setEmissiveBoost(group, boost);
    this.groundGlow.setBoost(group, boost);
  }

  /** Phase 7D: wind sway multiplier and surface wetness (0‒1) for every material, plus wet lamplight reflections. */
  setWeather(wind: number, wetness: number): void {
    this.materials.setWeather(wind, wetness);
    this.groundGlow.setWetness(wetness);
  }

  /** Rough count of instanced decoration visible at the current quality. */
  visibleDecorationCount(): number {
    return this.sets.reduce((sum, set) => sum + (isDetailVisible(set.detail, this.quality) ? set.count : 0), 0);
  }

  /** True once the island has finished gliding to (and turning into) its logical placement. */
  isSettled(): boolean {
    return !this.motion.active;
  }

  /** Pulses the island gently to draw the eye (tutorial). */
  setHint(on: boolean): void {
    this.hinted = on;
  }

  setClueResource(resource: ResourceType | null): void {
    for (const port of this.ports) port.setClueHighlighted(resource !== null && port.spec.resource === resource);
  }

  setClueHighlight(on: boolean): void {
    this.clueRing.visible = on;
  }

  /**
   * Starts animating from where the island currently is to its logical cell and
   * orientation, taking the short way round. With reduced motion it jumps.
   */
  retarget(reducedMotion: boolean): void {
    const m = this.motion;
    const target = cellToWorld(this.state.cell);
    const wanted = -this.state.rotation * (Math.PI / 2);
    let delta = (wanted - this.root.rotation.y) % (Math.PI * 2);
    if (delta > Math.PI) delta -= Math.PI * 2;
    if (delta < -Math.PI) delta += Math.PI * 2;
    m.fromX = this.root.position.x;
    m.fromZ = this.root.position.z;
    m.toX = target.x;
    m.toZ = target.z;
    m.fromRot = this.root.rotation.y;
    m.toRot = this.root.rotation.y + delta;
    m.moved = Math.hypot(m.toX - m.fromX, m.toZ - m.fromZ) > 0.01;
    m.rotated = Math.abs(delta) > 1e-3;
    if (!m.moved && !m.rotated) {
      m.active = false;
      return;
    }
    if (reducedMotion) {
      this.root.position.set(m.toX, 0, m.toZ);
      this.root.rotation.y = m.toRot;
      m.active = false;
      return;
    }
    m.duration = m.moved ? 0.7 : 0.45;
    m.t = 0;
    m.settle = 1;
    m.active = true;
  }

  private stepMotion(dt: number): { lift: number; dip: number } {
    const m = this.motion;
    let lift = 0;
    let dip = 0;
    if (m.active) {
      m.t = Math.min(1, m.t + dt / m.duration);
      const k = easeInOutCubic(m.t);
      this.root.position.set(m.fromX + (m.toX - m.fromX) * k, 0, m.fromZ + (m.toZ - m.fromZ) * k);
      this.root.rotation.y = m.fromRot + (m.toRot - m.fromRot) * k;
      // Rise, glide, then come to rest.
      lift = (m.moved ? 0.55 : 0.2) * Math.pow(Math.sin(Math.PI * m.t), 1.4);
      if (m.t >= 1) {
        m.active = false;
        m.settle = 0;
        this.root.position.set(m.toX, 0, m.toZ);
        this.root.rotation.y = m.toRot;
      }
    } else if (m.settle < 1) {
      m.settle = Math.min(1, m.settle + dt / 0.28);
      dip = -0.07 * Math.sin(Math.PI * m.settle);
    }
    return { lift, dip };
  }

  setInteraction(interaction: InteractionState): void {
    this.interaction = interaction;
    for (const port of this.ports) port.setHighlighted(interaction.selected || interaction.focused);
  }

  /** Starts the island displaced (used by the opening reveal) and eases it home. */
  startIntro(offset: THREE.Vector3, duration: number): void {
    this.intro.offset.copy(offset);
    this.intro.duration = duration;
    this.intro.t = 0;
  }

  /** Phase 7E.1: a camera is on this island (tour or exploration); bobbing, roll and hover lift ease to rest. */
  private calm = false;
  private calmK = 0;

  setCalm(calm: boolean): void {
    this.calm = calm;
  }

  /**
   * Phase 7G.1.3: rope bridges are anchored in board space, so while they stand the island holds still: no bobbing,
   * roll or hover lift (it eases to rest like a calm island). Independent of `setCalm`.
   */
  private anchored = false;

  setAnchored(anchored: boolean): void {
    this.anchored = anchored;
  }

  /** True once the island has arrived (no glide, settle or intro running) and, if anchored, has eased to rest. */
  get atRest(): boolean {
    return !this.motion.active && this.motion.settle >= 1 && this.intro.t >= 1 && (!this.anchored || this.calmK > 0.98) && Math.abs(this.lift) < 0.004;
  }

  /** One-shot radiant ring when an island reaches flourishing. */
  playBloom(): void {
    this.bloomT = 0;
    this.bloom.visible = true;
  }

  update(frame: FrameInfo): void {
    const { dt, time, reducedMotion } = frame;
    const motion = this.stepMotion(dt);

    const hint = this.hinted ? (reducedMotion ? 0.3 : 0.26 + 0.14 * Math.sin(time * 3.2)) : 0;
    const still = this.calm || this.anchored;
    this.calmK = damp(this.calmK, still ? 1 : 0, 3, dt);
    const settled = 1 - this.calmK;
    const targetLift = still ? 0 : this.interaction.selected || this.interaction.focused ? 0.32 : Math.max(hint, this.interaction.hovered ? 0.14 : 0);
    this.lift = damp(this.lift, targetLift, 8, dt);
    const bob = reducedMotion ? 0 : Math.sin(time * 0.55 + this.bobPhase) * 0.07 * settled;

    let introY = 0;
    let introX = 0;
    let introZ = 0;
    if (this.intro.t < 1) {
      this.intro.t = Math.min(1, this.intro.t + dt / this.intro.duration);
      const k = 1 - easeInOutCubic(this.intro.t);
      introX = this.intro.offset.x * k;
      introY = this.intro.offset.y * k;
      introZ = this.intro.offset.z * k;
    }
    this.float.position.set(introX, bob + this.lift + motion.lift + motion.dip + introY, introZ);
    this.float.rotation.z = reducedMotion ? 0 : Math.sin(time * 0.4 + this.bobPhase) * 0.008 * settled;

    this.materials.tick(time);
    for (const animator of this.animators) animator.update(dt, time, this.level);
    for (const port of this.ports) port.update(dt);

    if (this.bloomT >= 0) {
      this.bloomT += dt / 1.8;
      const t = this.bloomT;
      const s = ISLAND_RADIUS * (0.9 + t * 1.6);
      this.bloom.scale.set(s, 1, s);
      this.bloomMaterial.opacity = Math.max(0, 0.6 * (1 - t) * (1 - t));
      if (t >= 1) {
        this.bloomT = -1;
        this.bloom.visible = false;
      }
    }
  }

  dispose(): void {
    this.materials.dispose();
    this.groundGlow.dispose();
    this.bloomMaterial.dispose();
    this.clueRing.geometry.dispose();
    this.clueRing.material.dispose();
    for (const set of this.sets) set.mesh.dispose();
    for (const item of this.disposables) item.dispose();
    this.root.removeFromParent();
  }
}
