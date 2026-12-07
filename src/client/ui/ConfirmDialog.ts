import { h } from './dom';

export type ConfirmLabels = {
  readonly title: string;
  /** The destructive choice (secondary button). */
  readonly confirm: string;
  /** The safe choice (primary button, focused first). */
  readonly cancel: string;
};

const DEFAULT_LABELS: ConfirmLabels = { title: 'Leave this puzzle?', confirm: 'Switch and discard', cancel: 'Keep playing' };

/**
 * Small confirmation card for the one destructive step in the game: leaving a
 * puzzle with moves in progress. Returns a promise so callers simply await
 * the answer. Escape or "Keep playing" cancels; the safe choice is focused first.
 */
export class ConfirmDialog {
  readonly element: HTMLElement;
  private readonly text: HTMLElement;
  private readonly heading: HTMLElement;
  private readonly confirmButton: HTMLButtonElement;
  private readonly cancelButton: HTMLButtonElement;
  private resolver: ((answer: boolean) => void) | null = null;
  private opener: Element | null = null;
  private readonly visibilityListeners = new Set<(open: boolean) => void>();

  constructor() {
    this.text = h('p', { class: 'confirm-text' });
    this.heading = h('h3', { class: 'confirm-title', text: DEFAULT_LABELS.title, attrs: { id: 'confirm-title' } });
    this.confirmButton = h('button', { class: 'action', text: 'Switch and discard', attrs: { type: 'button' } });
    this.cancelButton = h('button', { class: 'action primary', text: 'Keep playing', attrs: { type: 'button' } });
    this.confirmButton.addEventListener('click', () => this.settle(true));
    this.cancelButton.addEventListener('click', () => this.settle(false));
    const card = h('div', { class: 'confirm-card panel', attrs: { role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'confirm-title', 'aria-describedby': 'confirm-text' } }, [
      this.heading,
      this.text,
      h('div', { class: 'confirm-actions' }, [this.cancelButton, this.confirmButton]),
    ]);
    this.text.id = 'confirm-text';
    this.element = h('div', { class: 'confirm-backdrop', attrs: { hidden: '' } }, [card]);
    this.element.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        this.settle(false);
      } else if (event.key === 'Tab') {
        // Keep focus inside the card.
        const order = [this.cancelButton, this.confirmButton];
        const index = order.findIndex((button) => button === document.activeElement);
        const next = order[(index + (event.shiftKey ? order.length - 1 : 1)) % order.length];
        event.preventDefault();
        next?.focus();
      }
    });
  }

  get isOpen(): boolean {
    return !this.element.hidden;
  }

  onVisibilityChange(listener: (open: boolean) => void): () => void {
    this.visibilityListeners.add(listener);
    return () => this.visibilityListeners.delete(listener);
  }

  /** Optional labels let the same card serve other confirmations (e.g. leaving the tutorial). */
  ask(message: string, labels: ConfirmLabels = DEFAULT_LABELS): Promise<boolean> {
    // A second request while one is open cancels the first.
    this.settle(false);
    this.opener = document.activeElement;
    this.text.textContent = message;
    this.heading.textContent = labels.title;
    this.confirmButton.textContent = labels.confirm;
    this.cancelButton.textContent = labels.cancel;
    this.element.hidden = false;
    for (const listener of this.visibilityListeners) listener(true);
    this.cancelButton.focus();
    return new Promise<boolean>((resolve) => {
      this.resolver = resolve;
    });
  }

  private settle(answer: boolean): void {
    const resolve = this.resolver;
    this.resolver = null;
    this.element.hidden = true;
    for (const listener of this.visibilityListeners) listener(false);
    if (this.opener instanceof HTMLElement) this.opener.focus();
    this.opener = null;
    resolve?.(answer);
  }
}
