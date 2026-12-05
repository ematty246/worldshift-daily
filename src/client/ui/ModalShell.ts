import { createPanelHeader } from './PanelHeader';
import { h } from './dom';

/**
 * Phase 7G.1.1: the one centred modal every large panel (leaderboard, community, profile, settings) opens in.
 *
 * It owns everything that used to be repeated per panel: the dimmed backdrop, centring in the game viewport (the
 * layer is positioned inside the HUD, which fills the WebView, never the Reddit page), the header with its X,
 * dialog semantics, focus handling, and dismissal by X, backdrop or Escape. Only one modal is open at a time:
 * `open` replaces whatever was shown. Panel content stays in the panel classes; the shell only hosts it.
 */

export type ModalSpec = {
  readonly id: string;
  readonly title: string;
  /** The panel's own element (hidden while closed). It is moved into the card body. */
  readonly content: HTMLElement;
  /** The HUD button that opened it: gets aria state, and focus back on close. */
  readonly trigger: HTMLButtonElement;
  /** The content scrolls on its own and keeps its header: the card body does not scroll. */
  readonly innerScroll?: boolean;
};

export type ModalShellOptions = {
  /** Reduced motion from the player's settings (the media query is handled in CSS as well). */
  readonly reducedMotion: () => boolean;
  /** Called after any open or close (the HUD uses it to pause gameplay input). */
  readonly onChange: (openId: string | null) => void;
};

const CLOSE_MS = 150;
const TITLE_ID = 'modal-title';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

export class ModalShell {
  readonly element: HTMLElement;
  private readonly card: HTMLElement;
  private readonly body: HTMLElement;
  private readonly title: HTMLElement;
  private readonly specs = new Map<string, ModalSpec>();
  private current: ModalSpec | null = null;
  private pressedBackdrop = false;
  private pressX = 0;
  private pressY = 0;
  private closeTimer = 0;

  constructor(private readonly options: ModalShellOptions) {
    const header = createPanelHeader('', () => this.close(), TITLE_ID);
    this.title = header.title;
    this.body = h('div', { class: 'modal-body' });
    this.card = h(
      'div',
      {
        class: 'modal-card panel',
        attrs: {
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': TITLE_ID,
          tabindex: '-1',
        },
      },
      [header.element, this.body]
    );
    this.element = h('div', { class: 'modal-layer', attrs: { hidden: '' } }, [
      this.card,
    ]);
    this.element.addEventListener('pointerdown', (event) => {
      this.pressedBackdrop = event.target === this.element;
      this.pressX = event.clientX;
      this.pressY = event.clientY;
    });
    this.element.addEventListener('click', (event) => {
      // Only a tap that started and ended on the backdrop dismisses: dragging a slider out of the card, or a stray
      // camera-style drag across the dimmed world, does not.
      const moved =
        Math.hypot(event.clientX - this.pressX, event.clientY - this.pressY) >
        6;
      if (event.target === this.element && this.pressedBackdrop && !moved)
        this.close();
      this.pressedBackdrop = false;
    });
    this.element.addEventListener('keydown', this.onKeyDown);
    // Focus can never wander behind the dialog.
    document.addEventListener('focusin', this.onFocusIn);
  }

  register(spec: ModalSpec): void {
    spec.content.hidden = true;
    spec.trigger.setAttribute('aria-haspopup', 'dialog');
    spec.trigger.setAttribute('aria-expanded', 'false');
    this.body.append(spec.content);
    this.specs.set(spec.id, spec);
  }

  get openId(): string | null {
    return this.current?.id ?? null;
  }

  get isOpen(): boolean {
    return this.current !== null;
  }

  /** Opens `id` in the card, replacing any other modal. */
  open(id: string): void {
    const spec = this.specs.get(id);
    if (!spec) return;
    window.clearTimeout(this.closeTimer);
    const previous = this.current;
    if (previous && previous !== spec) {
      this.release(previous);
      previous.content.hidden = true;
    }
    this.current = spec;
    this.title.textContent = spec.title;
    this.card.setAttribute('aria-label', spec.title);
    this.card.classList.toggle('is-inner-scroll', spec.innerScroll === true);
    this.card.dataset['modal'] = spec.id;
    spec.content.hidden = false;
    spec.trigger.setAttribute('aria-expanded', 'true');
    spec.trigger.classList.add('is-active');
    this.body.scrollTop = 0;
    const wasHidden = this.element.hidden;
    this.element.hidden = false;
    this.element.classList.toggle('is-static', this.options.reducedMotion());
    this.element.classList.remove('is-closing');
    if (wasHidden) {
      // Restart the entrance animation.
      this.element.classList.remove('is-open');
      void this.element.offsetWidth;
    }
    this.element.classList.add('is-open');
    this.card.focus({ preventScroll: true });
    this.options.onChange(spec.id);
  }

  /** Closes the open modal and gives focus back to the button that opened it. Returns whether one was open. */
  close(restoreFocus = true): boolean {
    const spec = this.current;
    if (!spec) return false;
    this.current = null;
    this.release(spec);
    const finish = (): void => {
      if (this.current === null) {
        this.element.hidden = true;
        this.element.classList.remove('is-open', 'is-closing');
        spec.content.hidden = true;
      }
    };
    window.clearTimeout(this.closeTimer);
    if (this.options.reducedMotion()) finish();
    else {
      this.element.classList.add('is-closing');
      this.closeTimer = window.setTimeout(finish, CLOSE_MS);
    }
    if (restoreFocus) spec.trigger.focus({ preventScroll: true });
    this.options.onChange(null);
    return true;
  }

  private release(spec: ModalSpec): void {
    spec.trigger.setAttribute('aria-expanded', 'false');
    spec.trigger.classList.remove('is-active');
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.close();
      return;
    }
    if (event.key !== 'Tab') return;
    const items = Array.from(
      this.card.querySelectorAll<HTMLElement>(FOCUSABLE)
    ).filter((el) => el.getClientRects().length > 0);
    if (items.length === 0) {
      event.preventDefault();
      this.card.focus();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === this.card)) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first?.focus();
    }
  };

  private readonly onFocusIn = (event: FocusEvent): void => {
    if (!this.current || !(event.target instanceof Node)) return;
    if (!this.element.contains(event.target))
      this.card.focus({ preventScroll: true });
  };

  dispose(): void {
    window.clearTimeout(this.closeTimer);
    document.removeEventListener('focusin', this.onFocusIn);
    this.element.remove();
  }
}
