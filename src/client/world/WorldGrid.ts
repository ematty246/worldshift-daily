import * as THREE from 'three';
import type { PortDirection } from '../../shared/resource-types';
import type { EmptyCellState, GridCell } from '../../shared/world-types';
import { ISLAND_RADIUS, cellToWorld } from '../../shared/world-layout';
import type { FrameInfo, Updatable } from '../systems/AnimationSystem';
import { damp } from '../utils/math';

/** Part of the footprint each vertex belongs to (read by the shader). */
const KIND = { fill: 0, edge: 1, bracket: 2, cross: 3, anchor: 4 } as const;

type CellLook = {
  readonly color: number;
  readonly fill: number;
  readonly edge: number;
  readonly bracket: number;
  /** Bracket offset along the corner diagonal: outward > 0, retracted < 0. */
  readonly push: number;
  readonly pulse: number;
  readonly cross: number;
  readonly anchor: number;
};

/**
 * Each state differs in shape as well as colour: brackets expand for valid
 * targets, tighten for a selection and retract with a cross for invalid ones.
 */
export const CELL_LOOKS: Readonly<Record<EmptyCellState, CellLook>> = {
  neutral: { color: 0xdcefea, fill: 0.8, edge: 0.26, bracket: 0.62, push: 0, pulse: 0, cross: 0, anchor: 0.42 },
  hovered: { color: 0xf6efdc, fill: 1.6, edge: 0.6, bracket: 0.95, push: 0.07, pulse: 0, cross: 0, anchor: 0.8 },
  valid: { color: 0x86dcb4, fill: 1.9, edge: 0.75, bracket: 1, push: 0.14, pulse: 0.05, cross: 0, anchor: 0.9 },
  invalid: { color: 0xe38a72, fill: 1.1, edge: 0.5, bracket: 0.5, push: -0.12, pulse: 0, cross: 0.85, anchor: 0 },
  selected: { color: 0xe9bc65, fill: 2.1, edge: 0.95, bracket: 1, push: -0.05, pulse: 0.03, cross: 0, anchor: 1 },
};

const VERTEX = /* glsl */ `
attribute float aAlpha;
attribute float aKind;
attribute vec2 aDir;
uniform float uPush;
uniform float uPulse;
uniform float uTime;
varying float vAlpha;
varying float vKind;
void main() {
  vec3 p = position;
  if (aKind > 1.5 && aKind < 2.5) p.xz += aDir * (uPush + sin(uTime * 2.6) * uPulse);
  vAlpha = aAlpha;
  vKind = aKind;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}
`;

const FRAGMENT = /* glsl */ `
uniform vec3 uColor;
uniform float uFill;
uniform float uEdge;
uniform float uBracket;
uniform float uCross;
uniform float uAnchor;
uniform float uOpacity;
varying float vAlpha;
varying float vKind;
void main() {
  float a;
  if (vKind < 0.5) a = mix(0.015, 0.2, vAlpha * vAlpha) * uFill;   // soft edge illumination
  else if (vKind < 1.5) a = uEdge;
  else if (vKind < 2.5) a = uBracket;
  else if (vKind < 3.5) a = uCross;
  else a = uAnchor;
  a *= uOpacity;
  if (a < 0.003) discard;
  gl_FragColor = vec4(uColor, clamp(a, 0.0, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

class FootprintWriter {
  readonly positions: number[] = [];
  readonly alphas: number[] = [];
  readonly kinds: number[] = [];
  readonly dirs: number[] = [];

  vertex(x: number, z: number, alpha: number, kind: number, dx = 0, dz = 0): void {
    this.positions.push(x, 0, z);
    this.alphas.push(alpha);
    this.kinds.push(kind);
    this.dirs.push(dx, dz);
  }

  /** Flat quad from a centre, a unit direction along its length and a half width. */
  bar(cx: number, cz: number, ux: number, uz: number, halfLength: number, halfWidth: number, kind: number, dx = 0, dz = 0): void {
    const px = -uz * halfWidth;
    const pz = ux * halfWidth;
    const ax = cx - ux * halfLength;
    const az = cz - uz * halfLength;
    const bx = cx + ux * halfLength;
    const bz = cz + uz * halfLength;
    const corners: [number, number][] = [
      [ax + px, az + pz],
      [bx + px, bz + pz],
      [bx - px, bz - pz],
      [ax - px, az - pz],
    ];
    for (const index of [0, 1, 2, 0, 2, 3]) {
      const c = corners[index];
      if (c) this.vertex(c[0], c[1], 1, kind, dx, dz);
    }
  }

  build(): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('aAlpha', new THREE.Float32BufferAttribute(this.alphas, 1));
    geometry.setAttribute('aKind', new THREE.Float32BufferAttribute(this.kinds, 1));
    geometry.setAttribute('aDir', new THREE.Float32BufferAttribute(this.dirs, 2));
    geometry.computeBoundingSphere();
    return geometry;
  }
}

/** Rounded-square footprint matching the shared island silhouette. */
function footprintRadius(theta: number, r: number): number {
  const n = 3;
  const c = Math.abs(Math.cos(theta));
  const s = Math.abs(Math.sin(theta));
  return r / Math.pow(Math.pow(c, n) + Math.pow(s, n), 1 / n);
}

function buildFootprint(): THREE.BufferGeometry {
  const w = new FootprintWriter();
  const r = ISLAND_RADIUS * 0.94;
  const segments = 64;
  const ring = (theta: number, scale: number): [number, number] => {
    const rr = footprintRadius(theta, r) * scale;
    return [Math.cos(theta) * rr, Math.sin(theta) * rr];
  };
  for (let i = 0; i < segments; i += 1) {
    const a0 = (i / segments) * Math.PI * 2;
    const a1 = ((i + 1) / segments) * Math.PI * 2;
    const [x0, z0] = ring(a0, 1);
    const [x1, z1] = ring(a1, 1);
    // Fill: centre is nearly clear, rim carries the soft glow.
    w.vertex(0, 0, 0, KIND.fill);
    w.vertex(x1, z1, 1, KIND.fill);
    w.vertex(x0, z0, 1, KIND.fill);
    // Edge band just inside the rim.
    const [ix0, iz0] = ring(a0, 0.965);
    const [ix1, iz1] = ring(a1, 0.965);
    for (const [x, z] of [
      [x0, z0],
      [x1, z1],
      [ix1, iz1],
      [x0, z0],
      [ix1, iz1],
      [ix0, iz0],
    ] as const) {
      w.vertex(x, z, 1, KIND.edge);
    }
  }
  // Corner brackets on the diagonals, each an L of two short bars.
  const corner = r * 0.86;
  const arm = 0.5;
  const thick = 0.045;
  for (const [sx, sz] of [
    [1, 1],
    [-1, 1],
    [-1, -1],
    [1, -1],
  ] as const) {
    const dx = sx * Math.SQRT1_2;
    const dz = sz * Math.SQRT1_2;
    const cx = sx * corner;
    const cz = sz * corner;
    w.bar(cx - (sx * arm) / 2 + (sx * thick) / 2, cz, 1, 0, arm / 2, thick, KIND.bracket, dx, dz);
    w.bar(cx, cz - (sz * arm) / 2 + (sz * thick) / 2, 0, 1, arm / 2 - thick, thick, KIND.bracket, dx, dz);
  }
  // Spatial anchor: a small ring with four ticks pointing to the port bays.
  const ringSegments = 28;
  for (let i = 0; i < ringSegments; i += 1) {
    const a = ((i + 0.5) / ringSegments) * Math.PI * 2;
    const length = ((Math.PI * 2 * 0.24) / ringSegments) * 0.55;
    w.bar(Math.cos(a) * 0.24, Math.sin(a) * 0.24, -Math.sin(a), Math.cos(a), length, 0.022, KIND.anchor);
  }
  for (const [ux, uz] of [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
  ] as const) {
    w.bar(ux * 0.48, uz * 0.48, ux, uz, 0.12, 0.022, KIND.anchor);
    w.bar(ux * r * 0.9, uz * r * 0.9, ux, uz, 0.1, 0.03, KIND.anchor);
  }
  // Invalid-destination cross (hidden unless that state is shown).
  w.bar(0, 0, Math.SQRT1_2, Math.SQRT1_2, 0.62, 0.05, KIND.cross);
  w.bar(0, 0, Math.SQRT1_2, -Math.SQRT1_2, 0.62, 0.05, KIND.cross);
  return w.build();
}

type Uniforms = {
  uColor: { value: THREE.Color };
  uFill: { value: number };
  uEdge: { value: number };
  uBracket: { value: number };
  uPush: { value: number };
  uPulse: { value: number };
  uCross: { value: number };
  uAnchor: { value: number };
  uOpacity: { value: number };
  uTime: { value: number };
};

type CellView = {
  readonly cell: GridCell;
  readonly key: string;
  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;
  readonly uniforms: Uniforms;
  readonly proxy: THREE.Mesh;
  state: EmptyCellState;
  /** Whether the cell is logically empty. Occupied cells fade their footprint away. */
  empty: boolean;
};

export function cellKey(cell: GridCell): string {
  return `${cell.row},${cell.col}`;
}

export type DestinationArrow = { readonly to: GridCell; readonly direction: PortDirection };

const DIRECTION_VECTORS: Readonly<Record<PortDirection, { x: number; z: number }>> = {
  north: { x: 0, z: -1 },
  east: { x: 1, z: 0 },
  south: { x: 0, z: 1 },
  west: { x: -1, z: 0 },
};
const MAX_ARROWS = 4;

/**
 * Holographic footprints for the grid. Every cell owns one; only logically
 * empty cells are visible, and they fade in and out as islands leave and
 * arrive. State changes are uniform animations, so nothing is rebuilt.
 */
export class WorldGrid implements Updatable {
  readonly group = new THREE.Group();
  private readonly geometry: THREE.BufferGeometry;
  private readonly proxyGeometry: THREE.BoxGeometry;
  private readonly proxyMaterial = new THREE.MeshBasicMaterial({ visible: false });
  private readonly cells = new Map<string, CellView>();
  private readonly byProxy = new Map<THREE.Object3D, CellView>();
  private hovered: string | null = null;
  private readonly targetColor = new THREE.Color();
  private readonly arrowGeometry: THREE.ShapeGeometry;
  private readonly arrowMaterial: THREE.MeshBasicMaterial;
  private readonly arrows: THREE.Mesh[] = [];
  private arrowTargets: { to: GridCell; direction: PortDirection }[] = [];
  private fadeImmediately = true;

  constructor(gridSize: number, emptyCells: readonly GridCell[]) {
    this.geometry = buildFootprint();
    this.proxyGeometry = new THREE.BoxGeometry(ISLAND_RADIUS * 2, 0.8, ISLAND_RADIUS * 2);
    this.proxyGeometry.translate(0, -0.2, 0);

    const shape = new THREE.Shape();
    shape.moveTo(0.36, 0);
    shape.lineTo(-0.02, 0.3);
    shape.lineTo(-0.02, 0.11);
    shape.lineTo(-0.3, 0.11);
    shape.lineTo(-0.3, -0.11);
    shape.lineTo(-0.02, -0.11);
    shape.lineTo(-0.02, -0.3);
    shape.closePath();
    this.arrowGeometry = new THREE.ShapeGeometry(shape);
    this.arrowGeometry.rotateX(-Math.PI / 2);
    this.arrowMaterial = new THREE.MeshBasicMaterial({ color: 0xf1d08a, transparent: true, opacity: 0.92, depthWrite: false, side: THREE.DoubleSide });
    for (let i = 0; i < MAX_ARROWS; i += 1) {
      const arrow = new THREE.Mesh(this.arrowGeometry, this.arrowMaterial);
      arrow.visible = false;
      arrow.renderOrder = 2;
      this.arrows.push(arrow);
      this.group.add(arrow);
    }

    for (let row = 0; row < gridSize; row += 1) {
      for (let col = 0; col < gridSize; col += 1) {
        const cell = { row, col };
        const { x, z } = cellToWorld(cell, gridSize);
        const look = CELL_LOOKS.neutral;
        const uniforms: Uniforms = {
          uColor: { value: new THREE.Color(look.color) },
          uFill: { value: look.fill },
          uEdge: { value: look.edge },
          uBracket: { value: look.bracket },
          uPush: { value: look.push },
          uPulse: { value: look.pulse },
          uCross: { value: look.cross },
          uAnchor: { value: look.anchor },
          uOpacity: { value: 0 },
          uTime: { value: 0 },
        };
        const material = new THREE.ShaderMaterial({
          vertexShader: VERTEX,
          fragmentShader: FRAGMENT,
          uniforms,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
        });
        const mesh = new THREE.Mesh(this.geometry, material);
        mesh.name = `grid-cell-${row}-${col}`;
        mesh.position.set(x, 0.01, z);
        mesh.renderOrder = 1;
        mesh.visible = false;
        const proxy = new THREE.Mesh(this.proxyGeometry, this.proxyMaterial);
        proxy.position.set(x, 0, z);
        const view: CellView = { cell, key: cellKey(cell), mesh, material, uniforms, proxy, state: 'neutral', empty: false };
        this.cells.set(view.key, view);
        this.byProxy.set(proxy, view);
        this.group.add(mesh, proxy);
      }
    }
    this.setEmptyCells(emptyCells, true);
  }

  /** Marks which cells are empty. Footprints fade in or out (instantly when asked). */
  setEmptyCells(emptyCells: readonly GridCell[], immediate = false): void {
    const empty = new Set(emptyCells.map(cellKey));
    for (const view of this.cells.values()) {
      view.empty = empty.has(view.key);
      if (!view.empty) view.state = 'neutral';
    }
    if (immediate) this.fadeImmediately = true;
  }

  /** Pickable volumes for logically empty cells only. */
  emptyProxies(): THREE.Object3D[] {
    const proxies: THREE.Object3D[] = [];
    for (const view of this.cells.values()) if (view.empty) proxies.push(view.proxy);
    return proxies;
  }

  /** Marks one cell as a destination; any other state returns to neutral first via `clearCellStates`. */
  setCellState(cell: GridCell, state: EmptyCellState): void {
    const view = this.cells.get(cellKey(cell));
    if (view && view.empty) view.state = state;
  }

  clearCellStates(): void {
    for (const view of this.cells.values()) view.state = 'neutral';
  }

  /** Shows a direction arrow inside each destination, pointing the way the island will travel. */
  setArrows(arrows: readonly DestinationArrow[]): void {
    this.arrowTargets = arrows.slice(0, MAX_ARROWS).map((arrow) => ({ to: arrow.to, direction: arrow.direction }));
    this.arrows.forEach((mesh, index) => {
      const target = this.arrowTargets[index];
      mesh.visible = target !== undefined;
      if (!target) return;
      const v = DIRECTION_VECTORS[target.direction];
      mesh.rotation.y = Math.atan2(-v.z, v.x);
    });
  }

  cellForProxy(object: THREE.Object3D): GridCell | null {
    return this.byProxy.get(object)?.cell ?? null;
  }

  isCellState(cell: GridCell, state: EmptyCellState): boolean {
    return this.cells.get(cellKey(cell))?.state === state;
  }

  setHovered(cell: GridCell | null): void {
    this.hovered = cell ? cellKey(cell) : null;
  }

  /** Explicit gameplay states win; hover decorates neutral cells and confirms valid destinations. */
  private displayedState(view: CellView): EmptyCellState {
    if (view.state === 'valid') return view.key === this.hovered ? 'selected' : 'valid';
    if (view.state !== 'neutral') return view.state;
    return view.key === this.hovered ? 'hovered' : 'neutral';
  }

  update(frame: FrameInfo): void {
    const t = frame.reducedMotion ? 0 : frame.time;
    const quick = frame.reducedMotion || this.fadeImmediately;
    const dt = quick ? 10 : frame.dt;
    const k = quick ? 1 : 1 - Math.exp(-10 * frame.dt);
    for (const view of this.cells.values()) {
      const look = CELL_LOOKS[this.displayedState(view)];
      const u = view.uniforms;
      u.uTime.value = t;
      u.uColor.value.lerp(this.targetColor.setHex(look.color), k);
      const breathe = view.state === 'neutral' && !frame.reducedMotion ? Math.sin(t * 1.2 + view.mesh.position.x) * 0.05 : 0;
      u.uOpacity.value = damp(u.uOpacity.value, view.empty ? 1 : 0, 6, dt);
      view.mesh.visible = u.uOpacity.value > 0.01;
      u.uFill.value = damp(u.uFill.value, look.fill, 10, dt);
      u.uEdge.value = damp(u.uEdge.value, look.edge + breathe, 10, dt);
      u.uBracket.value = damp(u.uBracket.value, look.bracket, 10, dt);
      u.uPush.value = damp(u.uPush.value, look.push, 10, dt);
      u.uPulse.value = frame.reducedMotion ? 0 : look.pulse;
      u.uCross.value = damp(u.uCross.value, look.cross, 12, dt);
      u.uAnchor.value = damp(u.uAnchor.value, look.anchor, 10, dt);
    }
    this.fadeImmediately = false;
    this.arrowTargets.forEach((target, index) => {
      const mesh = this.arrows[index];
      if (!mesh) return;
      const centre = cellToWorld(target.to);
      const v = DIRECTION_VECTORS[target.direction];
      const nudge = frame.reducedMotion ? 0 : Math.sin(t * 3) * 0.1;
      mesh.position.set(centre.x - v.x * (ISLAND_RADIUS * 0.62 - nudge), 0.07, centre.z - v.z * (ISLAND_RADIUS * 0.62 - nudge));
    });
  }

  dispose(): void {
    this.geometry.dispose();
    this.proxyGeometry.dispose();
    this.proxyMaterial.dispose();
    this.arrowGeometry.dispose();
    this.arrowMaterial.dispose();
    for (const view of this.cells.values()) view.material.dispose();
  }
}
