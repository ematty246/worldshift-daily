import * as THREE from 'three';

/**
 * Normalises any geometry to a non-indexed position + normal layout so pieces
 * from different primitive generators can be merged into one draw call.
 */
export function normalizeGeometry(source: THREE.BufferGeometry, shading: Shading = 'flat'): THREE.BufferGeometry {
  // Smooth normals must be computed while vertices are still shared (indexed).
  if (shading === 'smooth' && source.index) source.computeVertexNormals();
  const flat = source.index ? source.toNonIndexed() : source;
  const result = new THREE.BufferGeometry();
  const position = flat.getAttribute('position');
  result.setAttribute('position', position.clone());
  if (shading === 'radial') {
    // Rounded blobs: normals point away from the centre, so low-poly canopies shade like spheres.
    const normals = new Float32Array(position.count * 3);
    const v = new THREE.Vector3();
    for (let i = 0; i < position.count; i += 1) {
      v.fromBufferAttribute(position, i).normalize();
      normals.set([v.x, v.y, v.z], i * 3);
    }
    result.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  } else if (shading === 'smooth' && source.index) {
    result.setAttribute('normal', flat.getAttribute('normal').clone());
  } else {
    flat.computeVertexNormals();
    result.setAttribute('normal', flat.getAttribute('normal').clone());
  }
  if (flat !== source) flat.dispose();
  return result;
}

export type Shading = 'flat' | 'smooth' | 'radial';

function prismGeometry(): THREE.BufferGeometry {
  // Triangular prism: ridge along Z, base 1×1 at y=0, apex at y=1.
  const shape = new THREE.Shape();
  shape.moveTo(-0.5, 0);
  shape.lineTo(0.5, 0);
  shape.lineTo(0, 1);
  shape.closePath();
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: 1, bevelEnabled: false });
  geometry.translate(0, 0, -0.5);
  return geometry;
}

function chevronGeometry(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-0.5, -0.25);
  shape.lineTo(0, 0.25);
  shape.lineTo(0.5, -0.25);
  shape.lineTo(0.5, 0.05);
  shape.lineTo(0, 0.55);
  shape.lineTo(-0.5, 0.05);
  shape.closePath();
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: 0.2, bevelEnabled: false });
  geometry.rotateX(-Math.PI / 2);
  return geometry;
}

const FACTORIES = {
  /** Unit cube centred on the origin. */
  box: () => new THREE.BoxGeometry(1, 1, 1),
  /** Unit cube resting on y = 0. */
  boxBase: () => new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0),
  cyl6: () => new THREE.CylinderGeometry(0.5, 0.5, 1, 6).translate(0, 0.5, 0),
  cyl8: () => new THREE.CylinderGeometry(0.5, 0.5, 1, 8).translate(0, 0.5, 0),
  cyl12: () => new THREE.CylinderGeometry(0.5, 0.5, 1, 12).translate(0, 0.5, 0),
  cyl16: () => new THREE.CylinderGeometry(0.5, 0.5, 1, 16).translate(0, 0.5, 0),
  taper8: () => new THREE.CylinderGeometry(0.32, 0.5, 1, 8).translate(0, 0.5, 0),
  cone5: () => new THREE.ConeGeometry(0.5, 1, 5).translate(0, 0.5, 0),
  cone6: () => new THREE.ConeGeometry(0.5, 1, 6).translate(0, 0.5, 0),
  cone8: () => new THREE.ConeGeometry(0.5, 1, 8).translate(0, 0.5, 0),
  /** Square pyramid with edges aligned to the axes (hip roof). */
  pyramid: () => new THREE.ConeGeometry(Math.SQRT1_2, 1, 4).rotateY(Math.PI / 4).translate(0, 0.5, 0),
  prism: prismGeometry,
  ico0: () => new THREE.IcosahedronGeometry(0.5, 0),
  ico1: () => new THREE.IcosahedronGeometry(0.5, 1),
  dodeca: () => new THREE.DodecahedronGeometry(0.5, 0),
  dome: () => new THREE.SphereGeometry(0.5, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2),
  /** Half cylinder lying along X, flat side down (quonset / warehouse roof). */
  halfCyl: () =>
    new THREE.CylinderGeometry(0.5, 0.5, 1, 10, 1, false, -Math.PI / 2, Math.PI)
      .rotateZ(Math.PI / 2)
      .rotateX(-Math.PI / 2),
  torus: () => new THREE.TorusGeometry(0.4, 0.08, 6, 14),
  chevron: chevronGeometry,
  disc: () => new THREE.CylinderGeometry(0.5, 0.5, 0.04, 20).translate(0, 0.02, 0),
  // ---- Phase 7A additions ----
  /** Rounded canopy / bush blob (radial normals, 80 triangles). */
  blob: () => new THREE.IcosahedronGeometry(0.5, 1),
  /** Smoother sphere for domes and tank caps. */
  sphere: () => new THREE.SphereGeometry(0.5, 14, 10),
  /** Smooth-sided cylinder for towers, silos and tanks. */
  cyl20: () => new THREE.CylinderGeometry(0.5, 0.5, 1, 20).translate(0, 0.5, 0),
  /** Smooth upper hemisphere (domes). */
  domeSmooth: () => new THREE.SphereGeometry(0.5, 16, 6, 0, Math.PI * 2, 0, Math.PI / 2),
  /** Smooth tapered tower (turbine masts, stacks). */
  taperSmooth: () => new THREE.CylinderGeometry(0.3, 0.5, 1, 14).translate(0, 0.5, 0),
  /** Tall conifer tier. */
  cone7: () => new THREE.ConeGeometry(0.5, 1, 7).translate(0, 0.5, 0),
  /** Blade profile: wide root tapering to a narrow tip, extends along +Y. */
  blade: bladeGeometry,
  /** Quarter-round pipe elbow sweeping from +Y to +X. */
  elbow: () => new THREE.TorusGeometry(0.5, 0.18, 6, 6, Math.PI / 2).rotateZ(-Math.PI / 2).translate(0.5, 0, 0),
  /** Gambrel (barn) roof section: ridge along Z, base 1×1 at y = 0. */
  gambrel: gambrelGeometry,
  /** Irregular boulder. */
  boulder: () => new THREE.DodecahedronGeometry(0.5, 0),
} as const satisfies Record<string, () => THREE.BufferGeometry>;

const SHADING: Partial<Record<keyof typeof FACTORIES, Shading>> = {
  blob: 'radial',
  sphere: 'smooth',
  cyl20: 'smooth',
  domeSmooth: 'smooth',
  taperSmooth: 'smooth',
};

function bladeGeometry(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-0.5, 0);
  shape.lineTo(0.5, 0);
  shape.lineTo(0.22, 0.85);
  shape.lineTo(0.0, 1);
  shape.lineTo(-0.12, 0.6);
  shape.closePath();
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: 1, bevelEnabled: false });
  geometry.translate(0, 0, -0.5);
  return geometry;
}

function gambrelGeometry(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-0.5, 0);
  shape.lineTo(0.5, 0);
  shape.lineTo(0.36, 0.55);
  shape.lineTo(0, 1);
  shape.lineTo(-0.36, 0.55);
  shape.closePath();
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: 1, bevelEnabled: false });
  geometry.translate(0, 0, -0.5);
  return geometry;
}

export type GeometryKey = keyof typeof FACTORIES;

/** Process-wide cache of normalised unit primitives. */
export class GeometryPool {
  private readonly cache = new Map<GeometryKey, THREE.BufferGeometry>();

  get(key: GeometryKey): THREE.BufferGeometry {
    let geometry = this.cache.get(key);
    if (!geometry) {
      const raw = FACTORIES[key]();
      geometry = normalizeGeometry(raw, SHADING[key] ?? 'flat');
      raw.dispose();
      geometry.computeBoundingSphere();
      this.cache.set(key, geometry);
    }
    return geometry;
  }

  /** Number of distinct pooled primitives created so far (performance reporting). */
  get size(): number {
    return this.cache.size;
  }

  dispose(): void {
    for (const geometry of this.cache.values()) geometry.dispose();
    this.cache.clear();
  }
}

type Bucket = { positions: number[]; normals: number[] };

const tmpV = new THREE.Vector3();
const tmpN = new THREE.Vector3();
const tmpNormalMatrix = new THREE.Matrix3();

/**
 * Accumulates transformed primitive copies per bucket key and emits one merged
 * geometry per bucket – the core of keeping island draw calls low.
 */
export class MergeBuffer<K extends string> {
  private readonly buckets = new Map<K, Bucket>();

  add(key: K, geometry: THREE.BufferGeometry, matrix: THREE.Matrix4): void {
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { positions: [], normals: [] };
      this.buckets.set(key, bucket);
    }
    const position = geometry.getAttribute('position');
    const normal = geometry.getAttribute('normal');
    tmpNormalMatrix.getNormalMatrix(matrix);
    for (let i = 0; i < position.count; i += 1) {
      tmpV.fromBufferAttribute(position, i).applyMatrix4(matrix);
      bucket.positions.push(tmpV.x, tmpV.y, tmpV.z);
      tmpN.fromBufferAttribute(normal, i).applyMatrix3(tmpNormalMatrix).normalize();
      bucket.normals.push(tmpN.x, tmpN.y, tmpN.z);
    }
  }

  build(): Map<K, THREE.BufferGeometry> {
    const result = new Map<K, THREE.BufferGeometry>();
    for (const [key, bucket] of this.buckets) {
      if (bucket.positions.length === 0) continue;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(bucket.positions, 3));
      geometry.setAttribute('normal', new THREE.Float32BufferAttribute(bucket.normals, 3));
      geometry.computeBoundingSphere();
      geometry.computeBoundingBox();
      result.set(key, geometry);
    }
    this.buckets.clear();
    return result;
  }
}
