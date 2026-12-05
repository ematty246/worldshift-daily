import type { ExplorationHudModel } from '../../shared/cinematic/cinematic-hooks';
import { LOOK_SENSITIVITY, joystickVector, moveKeyFor } from '../../shared/exploration/explore-controls';
import type { CameraDirector } from '../world/CameraDirector';
import { h, icon } from './dom';

/**
 * Phase 7E / 7E.1 overlay: the cinematic's Skip button, the guided-tour
 * panel (landmark, progress, Previous / Pause / Next / Replay / Exit) and the
 * free-exploration controls: keyboard (WASD, arrows, Shift, Escape), mouse
 * drag look with optional pointer lock, and on touch screens a left joystick
 * plus right-side drag look. Puzzle shortcuts are blocked by the game HUD
 * while any of these modes is active.
 */

export type ExplorationHudCallbacks = {
  readonly onSkip: () => void;
  /** Leaves the tour or exploration (back to the previous view). */
  readonly onExit: () => void;
  readonly onExploreFromTour: (islandId: string) => void;
  readonly onTourFromExplore: (islandId: string) => void;
};

const JOYSTICK_RADIUS = 52;

/** Pointer capture can fail (the pointer was already released); the gesture still works without it. */
function capture(element: Element, pointerId: number): void {
  try {
    element.setPointerCapture(pointerId);
  } catch {
    // Not capturable any more: nothing to do.
  }
}

export class ExplorationHUD {
  readonly element: HTMLElement;
  private readonly skipButton: HTMLButtonElement;
  private readonly card: HTMLElement;
  private readonly islandEl: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly descriptionEl: HTMLElement;
  private readonly progressEl: HTMLElement;
  private readonly progressFill: HTMLElement;
  private readonly controls: HTMLElement;
  private readonly hintEl: HTMLElement;
  /** Haven's tower: "Go to observation deck" / "Return to ground floor", shown while the explorer stands inside the elevator. */
  private readonly elevatorButton: HTMLButtonElement;
  private readonly elevatorLabel: HTMLElement;
  private readonly joystick: HTMLElement;
  private readonly knob: HTMLElement;
  private readonly lookPad: HTMLElement;
  private readonly cleanups: (() => void)[] = [];
  private model: ExplorationHudModel | null = null;
  private cinematic = false;
  private stickPointer: number | null = null;
  private readonly stickStart = { x: 0, y: 0 };
  private readonly stickOut = { x: 0, y: 0 };
  private readonly lookPointers = new Map<number, { x: number; y: number }>();
  private mouseLook: { id: number; x: number; y: number } | null = null;
  private readonly touchQuery = window.matchMedia('(pointer: coarse)');

  constructor(
    private readonly director: CameraDirector,
    private readonly canvas: HTMLElement,
    private readonly callbacks: ExplorationHudCallbacks,
  ) {
    this.skipButton = h('button', { class: 'action explore-skip', text: 'Skip', attrs: { type: 'button', 'aria-label': 'Skip the restoration cinematic' } });
    this.skipButton.addEventListener('click', () => this.callbacks.onSkip());
    this.islandEl = h('p', { class: 'explore-island' });
    this.titleEl = h('h2', { class: 'explore-title' });
    this.descriptionEl = h('p', { class: 'explore-description' });
    this.progressFill = h('span', { class: 'explore-progress-fill' });
    this.progressEl = h('div', { class: 'explore-progress', attrs: { role: 'progressbar', 'aria-label': 'Tour progress', 'aria-valuemin': '0', 'aria-valuemax': '100' } }, [this.progressFill]);
    this.card = h('section', { class: 'explore-card panel', attrs: { 'aria-live': 'polite' } }, [this.islandEl, this.titleEl, this.descriptionEl, this.progressEl]);
    this.controls = h('div', { class: 'explore-controls', attrs: { role: 'toolbar', 'aria-label': 'Island view controls' } });
    this.hintEl = h('p', { class: 'explore-hint' });
    this.elevatorLabel = h('span', { class: 'explore-elevator-label' });
    this.elevatorButton = h('button', { class: 'action primary explore-elevator', attrs: { type: 'button', hidden: '' } }, [this.elevatorLabel, h('kbd', { text: 'E', attrs: { 'aria-hidden': 'true' } })]);
    // One press starts the ride; the director ignores another until it has finished.
    this.elevatorButton.addEventListener('click', () => {
      this.director.useElevator();
    });
    this.knob = h('span', { class: 'explore-knob' });
    this.joystick = h('div', { class: 'explore-joystick', attrs: { 'aria-hidden': 'true' } }, [this.knob]);
    this.lookPad = h('div', { class: 'explore-lookpad', attrs: { 'aria-hidden': 'true' } });
    this.element = h('div', { class: 'explore-hud', attrs: { hidden: '' } }, [this.lookPad, this.card, this.joystick, this.controls, this.hintEl, this.elevatorButton, this.skipButton]);

    this.cleanups.push(this.director.onHud((model) => this.render(model)));
    this.bindJoystick();
    this.bindLook();
    this.bindKeys();
  }

  /** The restoration cinematic is playing: only Skip is shown. */
  setCinematic(active: boolean): void {
    this.cinematic = active;
    this.render(this.model);
    if (active) this.skipButton.focus({ preventScroll: true });
  }

  private button(label: string, iconName: Parameters<typeof icon>[0] | null, onClick: () => void, primary = false): HTMLButtonElement {
    const b = h('button', { class: `action explore-button${primary ? ' primary' : ''}`, attrs: { type: 'button', 'aria-label': label } }, [iconName ? icon(iconName) : null, h('span', { text: label })]);
    b.addEventListener('click', onClick);
    return b;
  }

  private render(model: ExplorationHudModel | null): void {
    const focusInside = this.element.contains(document.activeElement);
    const previousMode = this.model?.mode ?? null;
    this.model = model;
    const visible = this.cinematic || model !== null;
    this.element.hidden = !visible;
    this.element.classList.toggle('is-cinematic', this.cinematic);
    this.element.classList.toggle('is-tour', model?.mode === 'tour');
    this.element.classList.toggle('is-explore', model?.mode === 'explore');
    this.element.classList.toggle('is-touch', this.touchQuery.matches);
    this.skipButton.hidden = !this.cinematic;
    this.card.hidden = model === null;
    this.controls.hidden = model === null;
    this.hintEl.hidden = model?.mode !== 'explore';
    this.joystick.hidden = model?.mode !== 'explore';
    this.lookPad.hidden = model?.mode !== 'explore';
    const lift = model?.mode === 'explore' ? model.elevator : null;
    this.elevatorButton.hidden = lift === null;
    if (lift) {
      this.elevatorLabel.textContent = lift.label;
      this.elevatorButton.disabled = lift.busy;
      this.elevatorButton.setAttribute('aria-label', lift.busy ? lift.label : `${lift.label} (E)`);
    }
    if (!model) {
      this.releasePointers();
      return;
    }
    this.islandEl.textContent = model.mode === 'tour' ? `Guided tour · ${model.islandName}` : `Exploring · ${model.islandName}`;
    this.titleEl.textContent = model.landmarkTitle ?? model.islandName;
    this.descriptionEl.textContent = model.landmarkDescription ?? '';
    this.descriptionEl.hidden = !model.landmarkDescription;
    this.progressEl.hidden = model.progress === null;
    if (model.progress !== null) {
      const pct = Math.round(model.progress * 100);
      this.progressFill.style.transform = `scaleX(${model.progress.toFixed(3)})`;
      this.progressEl.setAttribute('aria-valuenow', String(pct));
    }
    // Rebuild the buttons only when the set changes (focus is kept on the toolbar).
    const signature = `${model.mode}|${model.paused}|${model.finished}`;
    if (this.controls.dataset['signature'] !== signature) {
      this.controls.dataset['signature'] = signature;
      if (model.mode === 'tour') {
        this.controls.replaceChildren(
          this.button('Previous', 'back', () => this.director.tourPrevious()),
          model.finished
            ? this.button('Replay tour', 'reset', () => this.director.replayTour(), true)
            : this.button(model.paused ? 'Resume' : 'Pause', null, () => this.director.tourPause(), true),
          this.button('Next', 'arrow', () => this.director.tourNext()),
          this.button('Explore freely', 'person', () => this.callbacks.onExploreFromTour(model.islandId)),
          this.button('Exit tour', 'close', () => this.callbacks.onExit()),
        );
      } else {
        this.controls.replaceChildren(
          this.button('Entrance', 'back', () => this.director.returnToEntrance()),
          // The island is read when the button is pressed: the explorer may have crossed a bridge since the buttons were made.
          this.button('Guided tour', 'globe', () => {
            const current = this.model;
            if (current) this.callbacks.onTourFromExplore(current.islandId);
          }),
          this.button('Exit', 'close', () => this.callbacks.onExit(), true),
        );
      }
      if (focusInside || previousMode === null) {
        const first = this.controls.querySelector('button.primary') ?? this.controls.querySelector('button');
        if (first instanceof HTMLButtonElement) first.focus({ preventScroll: true });
      }
    }
    this.hintEl.textContent = this.touchQuery.matches
      ? 'Left stick to walk · drag on the right to look around'
      : 'WASD or arrow keys to walk · drag to look (double-click locks the mouse) · Shift to run · Esc to leave';
  }

  // ---------------------------------------------------------- keyboard
  private bindKeys(): void {
    const down = (event: KeyboardEvent): void => {
      const mode = this.director.mode;
      if (this.cinematic) {
        if (event.key === 'Escape') {
          event.preventDefault();
          this.callbacks.onSkip();
        }
        return;
      }
      if (mode !== 'tour' && mode !== 'explore') return;
      const target = event.target;
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        if (document.pointerLockElement) return;
        this.callbacks.onExit();
        return;
      }
      if (mode === 'tour') {
        if (event.code === 'Space' && !(target instanceof HTMLButtonElement)) {
          event.preventDefault();
          this.director.tourPause();
        } else if (event.key === 'ArrowLeft') {
          event.preventDefault();
          this.director.tourPrevious();
        } else if (event.key === 'ArrowRight') {
          event.preventDefault();
          this.director.tourNext();
        }
        return;
      }
      // The elevator's control, when the explorer is inside the car (the director ignores it anywhere else).
      if (event.code === 'KeyE' && !event.repeat) {
        if (this.director.useElevator()) event.preventDefault();
        return;
      }
      const key = moveKeyFor(event.code);
      if (key) {
        event.preventDefault();
        this.director.input.press(key);
      }
    };
    const up = (event: KeyboardEvent): void => {
      const key = moveKeyFor(event.code);
      if (key) this.director.input.release(key);
    };
    const blur = (): void => this.director.input.clear();
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    this.cleanups.push(() => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    });
  }

  // -------------------------------------------------------- mouse / touch look
  private bindLook(): void {
    const exploring = (): boolean => this.director.mode === 'explore';
    // Mouse: drag on the scene to look; double-click to lock the pointer (optional, falls back to dragging).
    const down = (event: PointerEvent): void => {
      if (!exploring() || event.pointerType !== 'mouse' || document.pointerLockElement) return;
      this.mouseLook = { id: event.pointerId, x: event.clientX, y: event.clientY };
      capture(this.canvas, event.pointerId);
    };
    const move = (event: PointerEvent): void => {
      if (!exploring()) return;
      if (document.pointerLockElement === this.canvas && event.pointerType === 'mouse') {
        this.director.input.look(event.movementX, event.movementY, LOOK_SENSITIVITY.locked);
        return;
      }
      const look = this.mouseLook;
      if (!look || look.id !== event.pointerId) return;
      this.director.input.look(event.clientX - look.x, event.clientY - look.y, LOOK_SENSITIVITY.drag);
      look.x = event.clientX;
      look.y = event.clientY;
    };
    const up = (event: PointerEvent): void => {
      if (this.mouseLook?.id === event.pointerId) this.mouseLook = null;
      if (this.canvas.hasPointerCapture(event.pointerId)) this.canvas.releasePointerCapture(event.pointerId);
    };
    const dbl = (): void => {
      if (!exploring() || this.touchQuery.matches || document.pointerLockElement) return;
      try {
        const result: unknown = this.canvas.requestPointerLock();
        if (result instanceof Promise) result.catch(() => undefined);
      } catch {
        // Pointer lock is unavailable (sandboxed frame): dragging keeps working.
      }
    };
    this.canvas.addEventListener('pointerdown', down);
    this.canvas.addEventListener('pointermove', move);
    this.canvas.addEventListener('pointerup', up);
    this.canvas.addEventListener('pointercancel', up);
    this.canvas.addEventListener('dblclick', dbl);
    this.cleanups.push(() => {
      this.canvas.removeEventListener('pointerdown', down);
      this.canvas.removeEventListener('pointermove', move);
      this.canvas.removeEventListener('pointerup', up);
      this.canvas.removeEventListener('pointercancel', up);
      this.canvas.removeEventListener('dblclick', dbl);
    });

    // Touch: drag anywhere on the right-hand look pad (every finger tracked separately, so the joystick keeps working).
    const padDown = (event: PointerEvent): void => {
      this.lookPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      capture(this.lookPad, event.pointerId);
      event.preventDefault();
    };
    const padMove = (event: PointerEvent): void => {
      const p = this.lookPointers.get(event.pointerId);
      if (!p) return;
      const sensitivity = event.pointerType === 'mouse' ? LOOK_SENSITIVITY.drag : LOOK_SENSITIVITY.touch;
      this.director.input.look(event.clientX - p.x, event.clientY - p.y, sensitivity);
      p.x = event.clientX;
      p.y = event.clientY;
    };
    const padUp = (event: PointerEvent): void => {
      this.lookPointers.delete(event.pointerId);
    };
    this.lookPad.addEventListener('pointerdown', padDown);
    this.lookPad.addEventListener('pointermove', padMove);
    this.lookPad.addEventListener('pointerup', padUp);
    this.lookPad.addEventListener('pointercancel', padUp);
    this.lookPad.addEventListener('lostpointercapture', padUp);
  }

  // ------------------------------------------------------------- joystick
  private bindJoystick(): void {
    const down = (event: PointerEvent): void => {
      if (this.stickPointer !== null) return;
      this.stickPointer = event.pointerId;
      const rect = this.joystick.getBoundingClientRect();
      this.stickStart.x = rect.left + rect.width / 2;
      this.stickStart.y = rect.top + rect.height / 2;
      capture(this.joystick, event.pointerId);
      this.joystick.classList.add('is-active');
      event.preventDefault();
      move(event);
    };
    const move = (event: PointerEvent): void => {
      if (event.pointerId !== this.stickPointer) return;
      joystickVector(this.stickStart.x, this.stickStart.y, event.clientX, event.clientY, JOYSTICK_RADIUS, this.stickOut);
      this.director.input.setJoystick(true, this.stickOut.x, this.stickOut.y);
      const dx = Math.max(-1, Math.min(1, (event.clientX - this.stickStart.x) / JOYSTICK_RADIUS));
      const dy = Math.max(-1, Math.min(1, (event.clientY - this.stickStart.y) / JOYSTICK_RADIUS));
      const len = Math.hypot(dx, dy);
      const k = len > 1 ? 1 / len : 1;
      this.knob.style.transform = `translate(${(dx * k * JOYSTICK_RADIUS * 0.6).toFixed(1)}px, ${(dy * k * JOYSTICK_RADIUS * 0.6).toFixed(1)}px)`;
    };
    const up = (event: PointerEvent): void => {
      if (event.pointerId !== this.stickPointer) return;
      this.stickPointer = null;
      this.director.input.setJoystick(false);
      this.joystick.classList.remove('is-active');
      this.knob.style.transform = '';
    };
    this.joystick.addEventListener('pointerdown', down);
    this.joystick.addEventListener('pointermove', move);
    this.joystick.addEventListener('pointerup', up);
    this.joystick.addEventListener('pointercancel', up);
    this.joystick.addEventListener('lostpointercapture', up);
    // Orientation change mid-gesture: drop every touch so nothing keeps moving.
    const reset = (): void => this.releasePointers();
    const orientation = window.matchMedia('(orientation: portrait)');
    orientation.addEventListener('change', reset);
    this.cleanups.push(() => orientation.removeEventListener('change', reset));
  }

  private releasePointers(): void {
    this.stickPointer = null;
    this.lookPointers.clear();
    this.mouseLook = null;
    this.joystick.classList.remove('is-active');
    this.knob.style.transform = '';
    this.director.input.clear();
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
  }

  dispose(): void {
    this.releasePointers();
    for (const cleanup of this.cleanups) cleanup();
    this.element.remove();
  }
}
