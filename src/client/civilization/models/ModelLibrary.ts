import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { MODELS, MODEL_IDS, WHEEL_NODE, type ClipName, type ModelId } from '../../../shared/civilization/civil-models';

/**
 * Loads the bundled CC0 GLB models once, normalises them (feet on the ground, centred, scaled to the
 * island's figure size) and hands out skeleton-safe clones. Everything is served from the app bundle
 * (`public/models`): there are no runtime URLs outside the post's own origin.
 */

export type ModelTemplate = {
  readonly id: ModelId;
  readonly scene: THREE.Object3D;
  readonly clips: ReadonlyMap<ClipName, THREE.AnimationClip>;
  /** Width, height and length after normalisation (island units). */
  readonly size: THREE.Vector3;
  readonly hasWheels: boolean;
  readonly triangles: number;
  readonly bytes: number;
};

export type LibraryStatus = { readonly requested: number; readonly loaded: number; readonly failed: readonly ModelId[]; readonly bytes: number };

const CLIP_NAMES: readonly ClipName[] = ['Idle', 'Walk', 'Interact', 'Wave', 'Eating', 'Flying', 'SitIdle'];

function isClip(name: string): name is ClipName {
  return CLIP_NAMES.some((c) => c === name);
}

function countTriangles(root: THREE.Object3D): number {
  let tris = 0;
  root.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      const g = o.geometry;
      tris += (g.index ? g.index.count : (g.attributes.position?.count ?? 0)) / 3;
    }
  });
  return Math.round(tris);
}

/** Measures the object at its bind pose. */
function measure(root: THREE.Object3D): THREE.Box3 {
  root.updateWorldMatrix(true, true);
  return new THREE.Box3().setFromObject(root, true);
}

export class ModelLibrary {
  private readonly templates = new Map<ModelId, ModelTemplate>();
  private readonly failed: ModelId[] = [];
  private readonly loader = new GLTFLoader();
  private readonly listeners = new Set<() => void>();
  private totalBytes = 0;
  private disposed = false;

  constructor(private readonly baseUrl: string = import.meta.env.BASE_URL) {
    this.loader.setMeshoptDecoder(MeshoptDecoder);
  }

  /** Starts every download in parallel. Resolves when all have settled; individual failures never reject. */
  async preload(ids: readonly ModelId[] = MODEL_IDS): Promise<void> {
    await Promise.all(ids.map((id) => this.load(id)));
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  get(id: ModelId): ModelTemplate | undefined {
    return this.templates.get(id);
  }

  status(): LibraryStatus {
    return { requested: MODEL_IDS.length, loaded: this.templates.size, failed: [...this.failed], bytes: this.totalBytes };
  }

  private async load(id: ModelId): Promise<void> {
    if (this.templates.has(id)) return;
    const def = MODELS[id];
    try {
      const url = `${this.baseUrl}models/${def.file}`;
      const gltf = await this.loader.loadAsync(url);
      if (this.disposed) return;
      this.templates.set(id, this.prepare(id, gltf.scene, gltf.animations));
      for (const fn of this.listeners) fn();
    } catch (error) {
      console.warn(`[worldshift] model ${id} failed to load; falling back to the simple silhouette`, error);
      this.failed.push(id);
    }
  }

  private prepare(id: ModelId, scene: THREE.Object3D, animations: readonly THREE.AnimationClip[]): ModelTemplate {
    const def = MODELS[id];
    const box = measure(scene);
    const dim = box.getSize(new THREE.Vector3());
    let reference = dim.y;
    if (def.kind === 'vehicle') reference = dim.z;
    else if (id === 'eagle') reference = Math.max(dim.x, dim.z);
    const scale = reference > 1e-6 ? def.size / reference : 1;
    // Wrap so the normalisation does not touch the glTF root (animation tracks address bones by name, not this wrapper).
    const wrapper = new THREE.Group();
    wrapper.name = id;
    wrapper.add(scene);
    const centre = box.getCenter(new THREE.Vector3());
    scene.position.set(-centre.x, id === 'eagle' ? -centre.y : -box.min.y, -centre.z);
    const outer = new THREE.Group();
    outer.add(wrapper);
    wrapper.scale.setScalar(scale);
    outer.updateMatrixWorld(true);
    let hasWheels = false;
    scene.traverse((o) => {
      if (WHEEL_NODE.test(o.name)) hasWheels = true;
      if (o instanceof THREE.Mesh) {
        o.castShadow = false;
        o.receiveShadow = false;
        o.frustumCulled = false; // skinned bounds are bind-pose; entities are tiny and few
        o.raycast = () => undefined;
      }
    });
    const clips = new Map<ClipName, THREE.AnimationClip>();
    for (const clip of animations) if (isClip(clip.name)) clips.set(clip.name, clip);
    const out = new THREE.Vector3(dim.x * scale, dim.y * scale, dim.z * scale);
    return { id, scene: outer, clips, size: out, hasWheels, triangles: countTriangles(scene), bytes: 0 };
  }

  /** A new independent copy (own skeleton, shared geometry). */
  clone(id: ModelId): THREE.Object3D | undefined {
    const t = this.templates.get(id);
    return t ? SkeletonUtils.clone(t.scene) : undefined;
  }

  recordBytes(bytes: number): void {
    this.totalBytes += bytes;
  }

  dispose(): void {
    this.disposed = true;
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    for (const t of this.templates.values()) {
      t.scene.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          geos.add(o.geometry);
          if (Array.isArray(o.material)) for (const m of o.material) mats.add(m);
          else mats.add(o.material);
        }
      });
    }
    for (const g of geos) g.dispose();
    for (const m of mats) {
      for (const v of Object.values(m)) if (v instanceof THREE.Texture) v.dispose();
      m.dispose();
    }
    this.templates.clear();
    this.listeners.clear();
  }
}
