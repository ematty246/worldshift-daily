import * as THREE from 'three';
import { celebrationClipTargets, celebrationHeading, celebrationParticipation } from '../../../shared/civilization/civil-celebration';
import {
  LOD_ANIM_STEP, MODELS, SKINNED_BUDGET, VEHICLE_BUDGET, WHEEL_NODE,
  blendWeights, chooseLod, clipTargets, hasModel, modelFor, walkTimeScale,
  type ClipName, type Lod, type ModelChoice, type ModelId,
} from '../../../shared/civilization/civil-models';
import { QUALITY_ORDER, type CivilEntity, type QualityTier } from '../../../shared/civilization/civil-types';
import type { IslandView } from '../../islands/IslandView';
import type { ModelLibrary } from './ModelLibrary';

/**
 * Draws simulated entities with the downloaded GLB models: pooled clones, one AnimationMixer per skinned
 * actor, camera-distance LOD and a per-frame budget of animated actors. Entities that are far away,
 * over budget or whose model failed to load return `false` from `isModelled` and are drawn by the
 * instanced silhouette batches instead.
 */

type Actor = {
  readonly id: ModelId;
  readonly root: THREE.Group;
  readonly model: THREE.Object3D;
  readonly mixer: THREE.AnimationMixer | null;
  readonly actions: Map<ClipName, THREE.AnimationAction>;
  readonly weights: Record<string, number>;
  readonly wheels: THREE.Object3D[];
  readonly lamps: THREE.Mesh[];
  variant: number;
  clock: number;
};

type Candidate = { entity: CivilEntity; view: IslandView; choice: ModelChoice; distance: number; lod: Lod };

const tint = new THREE.Color();
const tmpVec = new THREE.Vector3();
const BODY_TINTS = [0xffffff, 0xcfe0ff, 0xffe0c0, 0xd6f0d0] as const;
const LAMP_GEO = new THREE.SphereGeometry(0.5, 6, 4);
const HEAD_MAT = new THREE.MeshBasicMaterial({ color: 0x555555, toneMapped: false });
const TAIL_MAT = new THREE.MeshBasicMaterial({ color: 0x3a1210, toneMapped: false });
const HEAD_ON = new THREE.Color(0xfff0c0);
const HEAD_OFF = new THREE.Color(0x555555);
const TAIL_ON = new THREE.Color(0xff2c24);
const TAIL_OFF = new THREE.Color(0x3a1210);

export type RendererStats = { readonly actors: number; readonly skinned: number; readonly vehicles: number; readonly lod: readonly [number, number, number]; readonly triangles: number; readonly mixerMs: number };

export class ModelRenderer {
  private readonly active = new Map<CivilEntity, Actor>();
  private readonly pool = new Map<string, Actor[]>();
  private readonly materials = new Map<string, THREE.Material[]>();
  private readonly lods = new Map<CivilEntity, Lod>();
  private readonly candidates: Candidate[] = [];
  private readonly modelled = new Set<CivilEntity>();
  private readonly choices = new Map<CivilEntity, ModelChoice | null>();
  private lastNight = -1;
  private mixerMs = 0;
  private lodCounts: [number, number, number] = [0, 0, 0];
  private triangles = 0;

  constructor(private readonly library: ModelLibrary, private tier: QualityTier) {}

  setTier(tier: QualityTier): void {
    this.tier = tier;
  }

  isModelled(entity: CivilEntity): boolean {
    return this.modelled.has(entity);
  }

  /** Drops every actor (e.g. when the system is disabled). */
  releaseAll(): void {
    for (const e of [...this.active.keys()]) this.release(e);
    this.modelled.clear();
  }

  update(dt: number, entities: readonly CivilEntity[], views: ReadonlyMap<string, IslandView>, camera: THREE.Camera, night: number, reducedMotion: boolean): void {
    const t0 = performance.now();
    this.collect(entities, views, camera);
    this.assign(night);
    this.animate(dt, reducedMotion);
    this.mixerMs = performance.now() - t0;
    if (Math.abs(night - this.lastNight) > 0.01) {
      this.lastNight = night;
      this.applyNight(night);
    }
  }

  private choiceOf(e: CivilEntity): ModelChoice | null {
    let c = this.choices.get(e);
    if (c === undefined) {
      c = hasModel(e.spec.kind) ? modelFor(e.spec) : null;
      this.choices.set(e, c);
    }
    return c;
  }

  private collect(entities: readonly CivilEntity[], views: ReadonlyMap<string, IslandView>, camera: THREE.Camera): void {
    this.candidates.length = 0;
    camera.updateWorldMatrix(true, false);
    const cam = camera.getWorldPosition(new THREE.Vector3());
    for (const e of entities) {
      if (e.presence <= 0.05 || QUALITY_ORDER.indexOf(e.spec.tier) > QUALITY_ORDER.indexOf(this.tier)) continue;
      const choice = this.choiceOf(e);
      const view = views.get(e.spec.islandId);
      if (!choice || !view || !this.library.get(choice.model)) continue;
      view.float.updateWorldMatrix(true, false);
      tmpVec.set(e.x, e.y, e.z).applyMatrix4(view.float.matrixWorld);
      const distance = tmpVec.distanceTo(cam);
      const current = this.lods.get(e) ?? 2;
      const lod = chooseLod(current, distance);
      this.lods.set(e, lod);
      this.candidates.push({ entity: e, view, choice, distance, lod });
    }
    this.candidates.sort((a, b) => a.distance - b.distance);
  }

  private assign(night: number): void {
    void night;
    const keep = new Set<CivilEntity>();
    let skinned = 0;
    let vehicles = 0;
    const counts: [number, number, number] = [0, 0, 0];
    for (const c of this.candidates) {
      const isVehicle = MODELS[c.choice.model].kind === 'vehicle';
      let lod = c.lod;
      if (lod < 2) {
        if (isVehicle ? vehicles >= VEHICLE_BUDGET[this.tier] : skinned >= SKINNED_BUDGET[this.tier]) lod = 2;
        else if (isVehicle) vehicles += 1;
        else skinned += 1;
      }
      counts[lod] += 1;
      if (lod === 2) continue;
      keep.add(c.entity);
      let actor = this.active.get(c.entity);
      if (!actor || actor.id !== c.choice.model) {
        if (actor) this.release(c.entity);
        actor = this.acquire(c.choice, c.view);
        if (!actor) continue;
        this.active.set(c.entity, actor);
        c.view.float.add(actor.root);
      } else if (actor.root.parent !== c.view.float) {
        c.view.float.add(actor.root);
      }
      this.modelled.add(c.entity);
      actor.root.userData.lod = lod;
    }
    for (const e of [...this.active.keys()]) {
      if (!keep.has(e)) {
        this.release(e);
        this.modelled.delete(e);
      }
    }
    this.lodCounts = counts;
  }

  /** Phase 7E: celebration strength (0‒1) and gathering point per island (island-local). Cosmetic only. */
  private readonly celebrations = new Map<string, { strength: number; x: number; z: number }>();

  setCelebration(islandId: string, strength: number, x: number, z: number): void {
    if (strength <= 0) this.celebrations.delete(islandId);
    else this.celebrations.set(islandId, { strength: Math.min(1, strength), x, z });
  }

  private animate(dt: number, reducedMotion: boolean): void {
    let tris = 0;
    for (const [e, actor] of this.active) {
      const lod = actor.root.userData.lod === 1 ? 1 : 0;
      const def = MODELS[actor.id];
      const scale = e.presence * e.spec.look.size;
      const party = this.celebrations.get(e.spec.islandId);
      const joining = party ? celebrationParticipation(e, party.strength) : 0;
      actor.root.position.set(e.x, e.y, e.z);
      actor.root.rotation.y = party ? celebrationHeading(e.heading, e.x, e.z, party.x, party.z, joining) : e.heading;
      actor.root.scale.setScalar(scale);
      actor.root.visible = true;
      tris += this.library.get(actor.id)?.triangles ?? 0;
      if (def.kind === 'vehicle') {
        for (const w of actor.wheels) w.rotation.x = e.phase;
        continue;
      }
      if (!actor.mixer) continue;
      actor.clock += dt;
      const step = LOD_ANIM_STEP[lod];
      if (step > 0 && actor.clock < step) continue;
      const elapsed = actor.clock;
      actor.clock = 0;
      blendWeights(actor.weights, celebrationClipTargets(clipTargets(e, def.clips), def.clips, joining, e.spec.id), reducedMotion ? 1 : elapsed);
      for (const [name, action] of actor.actions) {
        const w = actor.weights[name] ?? 0;
        action.setEffectiveWeight(w);
        action.enabled = w > 0.001;
      }
      const walk = actor.actions.get('Walk');
      if (walk) walk.setEffectiveTimeScale(walkTimeScale(e.speedNow, def.size * 1.15));
      actor.mixer.update(reducedMotion ? 0 : elapsed);
    }
    this.triangles = tris;
  }

  private acquire(choice: ModelChoice, view: IslandView): Actor | undefined {
    void view;
    const key = `${choice.model}:${choice.variant}`;
    const pooled = this.pool.get(key)?.pop();
    if (pooled) return pooled;
    const model = this.library.clone(choice.model);
    const template = this.library.get(choice.model);
    if (!model || !template) return undefined;
    this.applyMaterials(model, choice);
    const root = new THREE.Group();
    root.name = `civ-${choice.model}`;
    root.add(model);
    const def = MODELS[choice.model];
    const wheels: THREE.Object3D[] = [];
    const lamps: THREE.Mesh[] = [];
    model.traverse((o) => {
      if (WHEEL_NODE.test(o.name)) wheels.push(o);
    });
    if (def.kind === 'vehicle') {
      const s = template.size;
      for (const side of [-1, 1]) {
        const head = new THREE.Mesh(LAMP_GEO, HEAD_MAT);
        head.scale.setScalar(s.x * 0.12);
        head.position.set(side * s.x * 0.3, s.y * 0.32, s.z * 0.5);
        const tail = new THREE.Mesh(LAMP_GEO, TAIL_MAT);
        tail.scale.setScalar(s.x * 0.1);
        tail.position.set(side * s.x * 0.3, s.y * 0.36, -s.z * 0.5);
        for (const lamp of [head, tail]) {
          lamp.raycast = () => undefined;
          lamp.frustumCulled = false;
          root.add(lamp);
          lamps.push(lamp);
        }
      }
    }
    const mixer = def.clips.length > 0 ? new THREE.AnimationMixer(model) : null;
    const actions = new Map<ClipName, THREE.AnimationAction>();
    if (mixer) {
      for (const name of def.clips) {
        const clip = template.clips.get(name);
        if (!clip) continue;
        const action = mixer.clipAction(clip);
        action.play();
        action.setEffectiveWeight(0);
        action.time = ((choice.variant * 0.37 + actions.size * 0.11) % 1) * clip.duration;
        actions.set(name, action);
      }
    }
    root.raycast = () => undefined;
    return { id: choice.model, root, model, mixer, actions, weights: {}, wheels, lamps, variant: choice.variant, clock: 0 };
  }

  private release(e: CivilEntity): void {
    const actor = this.active.get(e);
    if (!actor) return;
    this.active.delete(e);
    actor.root.removeFromParent();
    const key = `${actor.id}:${actor.variant}`;
    const list = this.pool.get(key);
    if (list) list.push(actor);
    else this.pool.set(key, [actor]);
  }

  /** Clothing/paint variants: the first call per model+variant clones and tints the materials; later clones share them. */
  private applyMaterials(model: THREE.Object3D, choice: ModelChoice): void {
    const def = MODELS[choice.model];
    const key = `${choice.model}:${choice.variant}`;
    let cache = this.materials.get(key);
    const built: THREE.Material[] = [];
    model.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const swap = (m: THREE.Material): THREE.Material => {
        const have = cache?.find((c) => c.name === m.name);
        if (have) return have;
        const c = m.clone();
        c.name = m.name;
        if (c instanceof THREE.MeshStandardMaterial) {
          c.roughness = Math.max(c.roughness, 0.85);
          c.metalness = 0;
          for (const t of def.tints) {
            if (c.name === t.match) c.color.setHex(t.palette[choice.variant % t.palette.length] ?? 0xffffff);
          }
          if (def.kind === 'vehicle' && o.name === 'body') c.color.set(tint.setHex(BODY_TINTS[choice.variant % BODY_TINTS.length] ?? 0xffffff));
        }
        built.push(c);
        return c;
      };
      o.material = Array.isArray(o.material) ? o.material.map(swap) : swap(o.material);
    });
    if (!cache) {
      cache = built;
      this.materials.set(key, cache);
    } else for (const b of built) if (!cache.includes(b)) cache.push(b);
  }

  private applyNight(night: number): void {
    for (const list of this.materials.values()) {
      for (const m of list) {
        if (m instanceof THREE.MeshStandardMaterial) m.emissive.setRGB(0.06 * night, 0.07 * night, 0.1 * night);
      }
    }
    const on = Math.min(1, Math.max(0, (night - 0.25) / 0.45));
    HEAD_MAT.color.copy(HEAD_OFF).lerp(HEAD_ON, on);
    TAIL_MAT.color.copy(TAIL_OFF).lerp(TAIL_ON, on);
  }

  stats(): RendererStats {
    let skinned = 0;
    let vehicles = 0;
    for (const a of this.active.values()) {
      if (MODELS[a.id].kind === 'vehicle') vehicles += 1;
      else skinned += 1;
    }
    return { actors: this.active.size, skinned, vehicles, lod: this.lodCounts, triangles: this.triangles, mixerMs: this.mixerMs };
  }

  dispose(): void {
    this.releaseAll();
    for (const list of this.pool.values()) for (const a of list) a.mixer?.stopAllAction();
    this.pool.clear();
    for (const list of this.materials.values()) for (const m of list) m.dispose();
    this.materials.clear();
    this.lods.clear();
    this.choices.clear();
  }
}
