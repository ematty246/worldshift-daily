import type { MoveOption, TurnDirection } from '../../shared/puzzle-engine';
import type { PortDirection } from '../../shared/resource-types';
import {
  RADIAL_RING_ORDER,
  buildRadialGeometry,
  isUsableProjection,
  placeRadial,
  positionChanged,
  type Point,
  type RadialControlId,
  type RadialGeometry,
  type Rect,
} from '../../shared/ui/radial-layout';
import type { IslandArchetype } from '../../shared/world-types';
import { archetypeIcon, h, icon, type IconName } from './dom';

/** What the controls need from the game; everything else (rules, costs, animation locks) stays where it was. */
export type RadialCallbacks = {
  readonly onMove: (islandId: string, direction: PortDirection) => void;
  readonly onRotate: (islandId: string, turn: TurnDirection) => void;
  readonly onInfo: (islandId: string) => void;
  readonly onFocus: (islandId: string) => void;
  readonly onExplore: (islandId: string) => void;
  readonly onTour: (islandId: string) => void;
  /** Legal destinations right now (empty once the world is restored or the moves are spent). */
  readonly getMoves: (islandId: string) => readonly MoveOption[];
  readonly canAct: () => boolean;
  readonly isRestored: () => boolean;
  /** The island's name and what it is (e.g. "Renewable Power Station") for the label above the circle. */
  readonly describe: (islandId: string) => { readonly name: string; readonly kind: string; readonly archetype: IslandArchetype } | null;
};

/** The island's centre and radius in container pixels, from `WorldScene.projectIslandDisc`. */
export type ProjectedDisc = { x: number; y: number; radius: number; visible: boolean; width: number; height: number };

/** What the HUD needs to keep the whole menu on screen by easing the camera: how far it sticks out, and how big the island may be. */
export type RadialFit = {
  readonly overflow: Point;
  readonly maxIslandRadius: number;
};

type ButtonSpec = { readonly label: string; readonly icon: IconName; readonly rotate?: number };

const DIRECTION_OF: Readonly<Record<'up' | 'right' | 'down' | 'left', PortDirection>> = { up: 'north', right: 'east', down: 'south', left: 'west' };

const SPECS: Readonly<Record<RadialControlId, ButtonSpec>> = {
  up: { label: 'Move up', icon: 'arrow', rotate: 0 },
  right: { label: 'Move right', icon: 'arrow', rotate: 90 },
  down: { label: 'Move down', icon: 'arrow', rotate: 180 },
  left: { label: 'Move left', icon: 'arrow', rotate: 270 },
  ccw: { label: 'Turn anticlockwise', icon: 'rotateCcw' },
  cw: { label: 'Turn clockwise', icon: 'rotate' },
  info: { label: 'Island information', icon: 'info' },
  focus: { label: 'Focus camera on island', icon: 'focus' },
  explore: { label: 'Explore island on foot', icon: 'mountain' },
  tour: { label: 'Guided tour', icon: 'route' },
};

const MOVE_EPSILON = 0.25;
/** Island sizes are bucketed so the circle is rebuilt only when the zoom changes noticeably. */
const SIZE_BUCKET = 4;

/**
 * One compact circle of ten buttons around the selected island (phones only). Everything per frame is arithmetic plus
 * one `transform` write on the container, and only when the island moved on screen; the buttons are re-laid-out only
 * when the circle's size, the label or the free area changes.
 */
export class RadialControls {
  readonly element: HTMLElement;
  private readonly guide: HTMLElement;
  private readonly label: HTMLElement;
  private readonly labelName: HTMLElement;
  private readonly labelKind: HTMLElement;
  private readonly labelKindText: HTMLElement;
  private kindArchetype: IslandArchetype | null = null;
  private readonly buttons = new Map<RadialControlId, HTMLButtonElement>();
  private target: string | null = null;
  private suppressed = false;
  private shown = false;
  private safe: Rect = { left: 0, top: 0, right: 0, bottom: 0 };
  private labelSize = { width: 120, height: 40 };
  private measureLabel = false;
  private geometry: RadialGeometry | null = null;
  private geometryKey = '';
  private lastX = Number.NaN;
  private lastY = Number.NaN;

  constructor(private readonly callbacks: RadialCallbacks) {
    this.guide = h('div', { class: 'radial-guide', attrs: { 'aria-hidden': 'true' } });
    this.labelName = h('span', { class: 'radial-name' });
    this.labelKindText = h('span', { text: '' });
    this.labelKind = h('span', { class: 'radial-kind' }, [this.labelKindText]);
    this.label = h('div', { class: 'radial-label', attrs: { 'aria-hidden': 'true' } }, [this.labelName, this.labelKind]);
    const buttons = RADIAL_RING_ORDER.map((id) => this.buildButton(id));
    this.element = h('div', { class: 'radial is-hidden', attrs: { role: 'group', 'aria-label': 'Island controls', 'data-radial': '' } }, [this.guide, this.label, ...buttons]);
    // Taps on the controls belong to the controls: never the camera, the island underneath or a popover's outside-click.
    for (const type of ['pointerdown', 'pointerup', 'click'] as const) this.element.addEventListener(type, (event) => event.stopPropagation());
  }

  private buildButton(id: RadialControlId): HTMLButtonElement {
    const spec = SPECS[id];
    const glyph = icon(spec.icon);
    if (spec.rotate !== undefined) glyph.style.transform = `rotate(${spec.rotate}deg)`;
    const button = h('button', { class: 'radial-btn', attrs: { type: 'button', 'data-id': id, 'aria-label': spec.label, title: spec.label } }, [glyph]);
    button.addEventListener('click', () => this.activate(id));
    this.buttons.set(id, button);
    return button;
  }

  private activate(id: RadialControlId): void {
    const island = this.target;
    // A disabled operation never runs, whatever delivered the tap.
    if (!island || this.suppressed || this.buttons.get(id)?.disabled !== false) return;
    const callbacks = this.callbacks;
    if (id === 'up' || id === 'right' || id === 'down' || id === 'left') callbacks.onMove(island, DIRECTION_OF[id]);
    else if (id === 'ccw') callbacks.onRotate(island, 'anticlockwise');
    else if (id === 'cw') callbacks.onRotate(island, 'clockwise');
    else if (id === 'info') callbacks.onInfo(island);
    else if (id === 'focus') callbacks.onFocus(island);
    else if (id === 'explore') callbacks.onExplore(island);
    else callbacks.onTour(island);
  }

  /** Free screen area for the whole menu: below the top bar, above the bottom controls and the tutorial card. */
  setSafeRect(rect: Rect): void {
    this.safe = rect;
    this.geometryKey = '';
  }

  /** The selected island (null hides the controls). */
  setTarget(islandId: string | null): void {
    if (this.target === islandId) return;
    this.target = islandId;
    this.lastX = Number.NaN;
    this.geometryKey = '';
    this.refresh();
  }

  /** Hides the controls without forgetting the island (information open, tours, dialogs, intro). */
  setSuppressed(suppressed: boolean): void {
    this.suppressed = suppressed;
  }

  get isShown(): boolean {
    return this.shown;
  }

  /** Re-reads what each control may do. Cheap; called after every puzzle change and selection change. */
  refresh(): void {
    const id = this.target;
    if (!id) return;
    const details = this.callbacks.describe(id);
    if (details && (this.labelName.textContent !== details.name || this.labelKindText.textContent !== details.kind)) {
      this.labelName.textContent = details.name;
      this.labelKindText.textContent = details.kind;
      if (this.kindArchetype !== details.archetype) {
        this.kindArchetype = details.archetype;
        this.labelKind.replaceChildren(archetypeIcon(details.archetype), this.labelKindText);
      }
      // The label's size feeds the geometry; it is measured on the next frame, once the text is laid out.
      this.measureLabel = true;
    }
    // All ten stay on the circle at all times. Movement and rotation follow the puzzle rules and are disabled (and muted)
    // once the world is restored or no moves remain; information, focus, explore and tour never depend on them.
    const canAct = !this.callbacks.isRestored() && this.callbacks.canAct();
    const moves = canAct ? this.callbacks.getMoves(id) : [];
    for (const action of ['up', 'right', 'down', 'left', 'ccw', 'cw'] as const) {
      const direction = action === 'up' || action === 'right' || action === 'down' || action === 'left' ? DIRECTION_OF[action] : null;
      this.setEnabled(action, canAct && (direction === null || moves.some((move) => move.direction === direction)));
    }
  }

  private setEnabled(id: RadialControlId, enabled: boolean): void {
    const button = this.buttons.get(id);
    if (!button) return;
    button.disabled = !enabled;
    button.classList.toggle('is-disabled', !enabled);
    const spec = SPECS[id];
    button.title = enabled ? spec.label : `${spec.label} (not available)`;
  }

  /** Per frame: place the circle around the projected island. Returns what the camera easing needs, or null when hidden. */
  update(disc: ProjectedDisc): RadialFit | null {
    // A projection that is not a usable point on screen hides the menu; it is never drawn at the page origin.
    const visible = this.target !== null && !this.suppressed && this.safe.right > this.safe.left && isUsableProjection(disc, disc);
    if (visible !== this.shown) {
      this.shown = visible;
      this.element.classList.toggle('is-hidden', !visible);
      if (visible) this.lastX = Number.NaN;
    }
    if (!visible) return null;
    if (this.measureLabel) {
      this.measureLabel = false;
      const width = this.label.offsetWidth;
      const height = this.label.offsetHeight;
      if (width > 0 && height > 0) {
        this.labelSize = { width, height };
        this.geometryKey = '';
      }
    }
    const bucket = Math.round(disc.radius / SIZE_BUCKET);
    const key = `${bucket}|${this.labelSize.width}|${this.labelSize.height}|${this.safe.left}|${this.safe.top}|${this.safe.right}|${this.safe.bottom}`;
    if (key !== this.geometryKey || !this.geometry) {
      this.geometryKey = key;
      this.geometry = buildRadialGeometry({ islandRadius: bucket * SIZE_BUCKET, labelWidth: this.labelSize.width, labelHeight: this.labelSize.height, free: this.safe });
      this.applyGeometry(this.geometry);
    }
    const placement = placeRadial(this.geometry, disc, this.safe);
    const x = disc.x + placement.offset.x;
    const y = disc.y + placement.offset.y;
    if (positionChanged(this.lastX, this.lastY, x, y, MOVE_EPSILON)) {
      this.lastX = x;
      this.lastY = y;
      // The container sits at the (possibly slid) centre of the circle; the guide ring stays centred on the island.
      this.element.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
    }
    return { overflow: placement.overflow, maxIslandRadius: this.geometry.maxIslandRadius };
  }

  private applyGeometry(geometry: RadialGeometry): void {
    const style = this.element.style;
    style.setProperty('--hit', `${geometry.hit}px`);
    style.setProperty('--visible', `${geometry.visible}px`);
    style.setProperty('--guide', `${(geometry.radius * 2).toFixed(0)}px`);
    for (const slot of geometry.slots) {
      const button = this.buttons.get(slot.id);
      if (button) button.style.transform = `translate(${slot.x.toFixed(1)}px, ${slot.y.toFixed(1)}px)`;
    }
    this.label.style.transform = `translate(${geometry.label.x.toFixed(1)}px, ${geometry.label.y.toFixed(1)}px) translate(-50%, -50%)`;
    this.element.dataset.fits = String(geometry.fits);
  }
}
