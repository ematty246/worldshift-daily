import { createPanelHeader } from './PanelHeader';
import { h } from './dom';

/**
 * Phase 7G.1.1: the game-mode navigation drawer. It slides in from the left edge of the game viewport when the
 * hamburger is used and slides back out when it is used again.
 *
 * A transparent scrim covers the rest of the game while the drawer is open: a click outside closes it and is
 * swallowed, so it can never also select an island or move the camera. When closed the drawer is `inert` and
 * hidden from layout, so it takes no clicks, focus or screen-reader attention.
 */

export type NavDrawerOptions = {
  readonly id: string;
  readonly title: string;
  readonly content: HTMLElement;
  readonly trigger: HTMLButtonElement;
  readonly reducedMotion: () => boolean;
  readonly onChange: (open: boolean) => void;
};

const SLIDE_MS = 250;
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

export class NavDrawer {
  readonly element: HTMLElement;
  private readonly panel: HTMLElement;
  private readonly scrim: HTMLElement;
  private opened = false;
  private timer = 0;

  constructor(private readonly options: NavDrawerOptions) {
    const header = createPanelHeader(
      options.title,
      () => this.close(),
      `${options.id}-title`
    );
    options.content.hidden = false;
    this.panel = h(
      'nav',
      {
        class: 'nav-drawer-panel panel',
        attrs: { id: options.id, 'aria-labelledby': `${options.id}-title` },
      },
      [
        header.element,
        h('div', { class: 'nav-drawer-body' }, [options.content]),
      ]
    );
    this.panel.inert = true;
    this.scrim = h('div', {
      class: 'nav-drawer-scrim',
      attrs: { 'aria-hidden': 'true' },
    });
    this.element = h('div', { class: 'nav-drawer', attrs: { hidden: '' } }, [
      this.scrim,
      this.panel,
    ]);
    this.scrim.addEventListener('click', () => this.close());
    this.element.addEventListener('keydown', this.onKeyDown);
    options.trigger.setAttribute('aria-controls', options.id);
    options.trigger.setAttribute('aria-expanded', 'false');
  }

  get isOpen(): boolean {
    return this.opened;
  }

  open(): void {
    if (this.opened) return;
    this.opened = true;
    window.clearTimeout(this.timer);
    this.element.classList.toggle('is-static', this.options.reducedMotion());
    this.element.hidden = false;
    this.panel.inert = false;
    // Paint the closed position first so the slide has somewhere to start from.
    void this.panel.offsetWidth;
    this.element.classList.add('is-open');
    this.options.trigger.setAttribute('aria-expanded', 'true');
    this.options.trigger.classList.add('is-active');
    this.options.onChange(true);
    const first = Array.from(
      this.panel.querySelectorAll<HTMLElement>(FOCUSABLE)
    ).find(
      (el) =>
        el.getClientRects().length > 0 && !el.classList.contains('panel-close')
    );
    (first ?? this.panel).focus({ preventScroll: true });
  }

  close(restoreFocus = true): boolean {
    if (!this.opened) return false;
    this.opened = false;
    this.element.classList.remove('is-open');
    this.panel.inert = true;
    this.options.trigger.setAttribute('aria-expanded', 'false');
    this.options.trigger.classList.remove('is-active');
    window.clearTimeout(this.timer);
    const finish = (): void => {
      if (!this.opened) this.element.hidden = true;
    };
    if (this.options.reducedMotion()) finish();
    else this.timer = window.setTimeout(finish, SLIDE_MS);
    if (restoreFocus) this.options.trigger.focus({ preventScroll: true });
    this.options.onChange(false);
    return true;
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
      this.panel.querySelectorAll<HTMLElement>(FOCUSABLE)
    ).filter((el) => el.getClientRects().length > 0);
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  };

  dispose(): void {
    window.clearTimeout(this.timer);
    this.element.remove();
  }
}
