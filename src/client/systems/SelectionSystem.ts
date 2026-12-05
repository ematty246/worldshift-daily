import * as THREE from 'three';
import { ISLAND_RADIUS } from '../../shared/world-layout';
import type { GridCell } from '../../shared/world-types';
import type { IslandView } from '../islands/IslandView';
import { MergeBuffer, type GeometryPool } from '../utils/GeometryPool';
import type { WorldCamera } from '../world/WorldCamera';
import type { WorldGrid } from '../world/WorldGrid';
import type { FrameInfo, Updatable } from './AnimationSystem';

export type SelectionSnapshot = {
  readonly hovered: string | null;
  readonly selected: string | null;
  readonly focused: string | null;
};

/**
 * Raycast-based hover / select / focus handling. The camera rig classifies
 * gestures, so only genuine taps reach `pickAt`.
 */
export class SelectionSystem implements Updatable {
  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private readonly proxies: THREE.Object3D[];
  private readonly byProxy = new Map<THREE.Object3D, IslandView>();
  private readonly listeners = new Set<(snapshot: SelectionSnapshot) => void>();
  private hovered: IslandView | null = null;
  private selected: IslandView | null = null;
  private focused: IslandView | null = null;
  private pendingHover: { x: number; y: number } | null = null;
  private readonly selectRing: THREE.Mesh;
  private readonly hoverRing: THREE.Mesh;
  private readonly ringGeometry: THREE.BufferGeometry;
  private readonly selectMaterial: THREE.MeshBasicMaterial;
  private readonly hoverMaterial: THREE.MeshBasicMaterial;
  private reducedMotion = false;

  constructor(
    private readonly camera: WorldCamera,
    private readonly element: HTMLElement,
    private readonly views: readonly IslandView[],
    geometries: GeometryPool,
    private readonly grid: WorldGrid,
  ) {
    this.proxies = views.map((view) => view.hitProxy);
    for (const view of views) this.byProxy.set(view.hitProxy, view);

    // Ring with cardinal ticks pointing at the port bays.
    const ring = new THREE.RingGeometry(ISLAND_RADIUS * 1.24, ISLAND_RADIUS * 1.27, 96).rotateX(-Math.PI / 2);
    const buffer = new MergeBuffer<'r'>();
    const flat = ring.toNonIndexed();
    flat.deleteAttribute('uv');
    flat.computeVertexNormals();
    buffer.add('r', flat, new THREE.Matrix4());
    const box = geometries.get('box');
    for (let k = 0; k < 8; k += 1) {
      const a = (k / 8) * Math.PI * 2;
      const length = k % 2 === 0 ? 0.36 : 0.16;
      const r = ISLAND_RADIUS * 1.255 + length / 2 + 0.05;
      buffer.add(
        'r',
        box,
        new THREE.Matrix4().compose(
          new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r),
          new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -a, 0)),
          new THREE.Vector3(length, 0.01, 0.05),
        ),
      );
    }
    ring.dispose();
    flat.dispose();
    this.ringGeometry = buffer.build().get('r') ?? new THREE.BufferGeometry();
    this.selectMaterial = new THREE.MeshBasicMaterial({ color: 0xe9bc65, transparent: true, opacity: 0.9, depthWrite: false });
    this.hoverMaterial = new THREE.MeshBasicMaterial({ color: 0xf6efdc, transparent: true, opacity: 0.45, depthWrite: false });
    this.selectRing = new THREE.Mesh(this.ringGeometry, this.selectMaterial);
    this.hoverRing = new THREE.Mesh(this.ringGeometry, this.hoverMaterial);
    for (const ring of [this.selectRing, this.hoverRing]) {
      ring.position.y = -0.04;
      ring.visible = false;
      ring.renderOrder = 3;
      ring.userData['noFraming'] = true;
    }

    camera.onHover = (x, y) => {
      this.pendingHover = { x, y };
    };
    camera.onHoverEnd = () => {
      this.pendingHover = null;
      this.setHovered(null);
      this.grid.setHovered(null);
    };
    camera.onTap = (x, y) => {
      // Focus Camera mode: taps on the island must not select (and so could not reopen the radial ring).
      if (this.locked) return;
      const view = this.pickAt(x, y);
      if (view) {
        // Tapping the selected island again keeps it selected so its destinations stay in view;
        // focusing is an explicit action (Focus button, F or Enter).
        if (view !== this.selected) this.select(view.id);
        return;
      }
      const cell = this.pickCell(x, y);
      if (cell && this.selected) {
        this.onCellTap(cell, this.selected.id);
        return;
      }
      this.select(null);
    };
  }

  private locked = false;

  /** While locked, taps do not change the selection (Focus Camera mode). Keyboard and code paths are not affected. */
  setLocked(locked: boolean): void {
    this.locked = locked;
  }

  /** A tap landed on an empty cell while an island was selected. Gameplay decides what it means. */
  onCellTap: (cell: GridCell, selectedIslandId: string) => void = () => {};

  subscribe(listener: (snapshot: SelectionSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  snapshot(): SelectionSnapshot {
    return {
      hovered: this.hovered?.id ?? null,
      selected: this.selected?.id ?? null,
      focused: this.focused?.id ?? null,
    };
  }

  getSelected(): IslandView | null {
    return this.selected;
  }

  getHovered(): IslandView | null {
    return this.hovered;
  }

  private aim(clientX: number, clientY: number): boolean {
    const rect = this.element.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    this.ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.camera.camera);
    return true;
  }

  pickAt(clientX: number, clientY: number): IslandView | null {
    if (!this.aim(clientX, clientY)) return null;
    const hit = this.raycaster.intersectObjects(this.proxies, false)[0];
    return hit ? (this.byProxy.get(hit.object) ?? null) : null;
  }

  /** Empty grid cell under the pointer (hover feedback only in Phase 2.1). */
  pickCell(clientX: number, clientY: number): GridCell | null {
    if (!this.aim(clientX, clientY)) return null;
    const hit = this.raycaster.intersectObjects(this.grid.emptyProxies(), false)[0];
    return hit ? this.grid.cellForProxy(hit.object) : null;
  }

  select(id: string | null): void {
    const view = id ? (this.views.find((candidate) => candidate.id === id) ?? null) : null;
    if (view === this.selected) return;
    if (this.focused && this.focused !== view) this.focused = null;
    this.selected = view;
    if (view) view.float.add(this.selectRing);
    else this.selectRing.removeFromParent();
    this.selectRing.visible = view !== null;
    this.refresh();
  }

  focus(id: string): void {
    const view = this.views.find((candidate) => candidate.id === id);
    if (!view) return;
    if (this.selected !== view) this.select(id);
    this.focused = view;
    this.camera.focusOn(view.root.position, this.reducedMotion);
    this.refresh();
  }

  clear(): void {
    this.focused = null;
    this.select(null);
  }

  /** Keyboard navigation: step through islands in reading order. */
  cycle(step: number): void {
    if (this.views.length === 0) return;
    const ordered = [...this.views].sort(
      (a, b) => a.state.cell.row - b.state.cell.row || a.state.cell.col - b.state.cell.col,
    );
    const index = this.selected ? ordered.indexOf(this.selected) : -1;
    const next = ordered[(index + step + ordered.length) % ordered.length];
    if (next) this.select(next.id);
  }

  /** Called when the user takes manual control of the camera. */
  releaseFocus(): void {
    if (!this.focused) return;
    this.focused = null;
    this.refresh();
  }

  private setHovered(view: IslandView | null): void {
    if (view === this.hovered) return;
    this.hovered = view;
    if (view && view !== this.selected) {
      view.float.add(this.hoverRing);
      this.hoverRing.visible = true;
    } else {
      this.hoverRing.removeFromParent();
      this.hoverRing.visible = false;
    }
    this.element.style.cursor = view ? 'pointer' : '';
    this.refresh();
  }

  private refresh(): void {
    for (const view of this.views) {
      view.setInteraction({
        hovered: view === this.hovered,
        selected: view === this.selected,
        focused: view === this.focused,
      });
    }
    if (this.hovered === this.selected) {
      this.hoverRing.removeFromParent();
      this.hoverRing.visible = false;
    }
    const snapshot = this.snapshot();
    for (const listener of this.listeners) listener(snapshot);
  }

  update(frame: FrameInfo): void {
    this.reducedMotion = frame.reducedMotion;
    if (this.pendingHover) {
      const { x, y } = this.pendingHover;
      const island = this.pickAt(x, y);
      this.setHovered(island);
      this.grid.setHovered(island ? null : this.pickCell(x, y));
      this.pendingHover = null;
    }
    if (!frame.reducedMotion) {
      this.selectRing.rotation.y += frame.dt * 0.18;
      this.selectMaterial.opacity = 0.82 + Math.sin(frame.time * 2.2) * 0.12;
    }
  }

  dispose(): void {
    this.selectRing.removeFromParent();
    this.hoverRing.removeFromParent();
    this.ringGeometry.dispose();
    this.selectMaterial.dispose();
    this.hoverMaterial.dispose();
    this.listeners.clear();
  }
}
