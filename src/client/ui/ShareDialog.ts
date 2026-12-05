import type { ShareMessage } from '../../shared/community/share';
import { copyText, openShareSheet } from '../share/shareResult';
import { h, icon } from './dom';

export type ShareContent = {
  /** The text to copy: includes the post link when one is known. */
  readonly copy: ShareMessage;
  /** The text for the share sheet, which attaches the post link itself. */
  readonly sheet: ShareMessage;
};

/**
 * "Share your result": a modal that shows the exact message, so the player sees what leaves the game, with a Copy button
 * and the official Devvit Share sheet. Nothing is sent until the player presses one of them, and the app never posts
 * anything itself. The message holds only the challenge, difficulty, verified moves, medal and restoration, and a move
 * counter made of squares: no island positions, rotations, moves or solutions.
 * Escape, Close or a tap outside closes it. Focus returns to whatever opened it.
 */
export class ShareDialog {
  readonly element: HTMLElement;
  private readonly field: HTMLTextAreaElement;
  private readonly status: HTMLElement;
  private readonly copyButton: HTMLButtonElement;
  private readonly shareButton: HTMLButtonElement;
  private readonly closeButton: HTMLButtonElement;
  private content: ShareContent | null = null;
  private opener: Element | null = null;
  private statusTimer = 0;

  constructor() {
    this.field = h('textarea', { class: 'share-text', attrs: { readonly: '', rows: '5', 'aria-label': 'Your result, ready to copy', spellcheck: 'false' } });
    this.status = h('p', { class: 'share-status', attrs: { role: 'status', 'aria-live': 'polite' } });
    this.copyButton = h('button', { class: 'action primary share-copy', attrs: { type: 'button' } }, [icon('copy'), h('span', { text: 'Copy result' })]);
    this.shareButton = h('button', { class: 'action share-sheet', attrs: { type: 'button' } }, [icon('share'), h('span', { text: 'Share…' })]);
    this.closeButton = h('button', { class: 'action share-close', text: 'Close', attrs: { type: 'button' } });
    this.copyButton.addEventListener('click', () => void this.copy());
    this.shareButton.addEventListener('click', () => void this.share());
    this.closeButton.addEventListener('click', () => this.close());
    const card = h('div', { class: 'confirm-card share-card panel', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'share-title' } }, [
      h('h3', { class: 'confirm-title', text: 'Share your result', attrs: { id: 'share-title' } }),
      h('p', { class: 'confirm-text', text: 'This is everything that will be shared: your result, with no island positions, moves or solution. Nothing is posted until you choose.' }),
      this.field,
      this.status,
      h('div', { class: 'confirm-actions share-actions' }, [this.copyButton, this.shareButton]),
      this.closeButton,
    ]);
    this.element = h('div', { class: 'confirm-backdrop share-backdrop', attrs: { hidden: '' } }, [card]);
    this.element.addEventListener('click', (event) => {
      if (event.target === this.element) this.close();
    });
  }

  /** Escape closes the dialog wherever focus is (the Share button disables itself while the sheet opens). */
  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      event.preventDefault();
      this.close();
    } else if (event.key === 'Tab') {
      // Keep keyboard focus inside the dialog while it is open.
      const controls = [this.copyButton, this.shareButton, this.closeButton].filter((button) => !button.disabled);
      const first = controls[0];
      const last = controls[controls.length - 1];
      const active = document.activeElement;
      if (!first || !last) return;
      if (event.shiftKey && (active === first || !this.element.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !this.element.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    }
  };

  get isOpen(): boolean {
    return !this.element.hidden;
  }

  open(content: ShareContent): void {
    this.content = content;
    this.opener = document.activeElement;
    this.field.value = content.copy.text;
    this.field.setAttribute('aria-label', `Your result, ready to copy. ${content.copy.plain.replace(/\n/g, '. ')}`);
    this.setStatus('');
    this.element.hidden = false;
    document.addEventListener('keydown', this.onKeyDown, true);
    this.copyButton.focus();
  }

  close(): void {
    if (this.element.hidden) return;
    window.clearTimeout(this.statusTimer);
    document.removeEventListener('keydown', this.onKeyDown, true);
    this.element.hidden = true;
    this.content = null;
    if (this.opener instanceof HTMLElement) this.opener.focus();
    this.opener = null;
  }

  dispose(): void {
    window.clearTimeout(this.statusTimer);
    document.removeEventListener('keydown', this.onKeyDown, true);
  }

  private setStatus(text: string, tone: 'good' | 'warn' | '' = ''): void {
    window.clearTimeout(this.statusTimer);
    this.status.textContent = text;
    this.status.className = `share-status${tone ? ` is-${tone}` : ''}`;
    if (text && tone === 'good') this.statusTimer = window.setTimeout(() => this.setStatus(''), 4000);
  }

  private async copy(): Promise<void> {
    if (!this.content) return;
    const result = await copyText(this.content.copy.text, this.field);
    if (result === 'copied') this.setStatus('Copied. Paste it wherever you like.', 'good');
    else this.setStatus('Your browser blocked copying. The text is selected: press Ctrl+C (or ⌘C), or use the long-press menu.', 'warn');
  }

  private async share(): Promise<void> {
    if (!this.content) return;
    this.shareButton.disabled = true;
    const result = await openShareSheet(`WorldShift Daily result`, this.content.sheet.text);
    // The sheet is the platform's: whatever the player does there is theirs. Re-enable the button either way.
    this.copyButton.focus();
    window.setTimeout(() => {
      this.shareButton.disabled = false;
    }, 600);
    if (result === 'unavailable') this.setStatus('Sharing is not available here. Use Copy result instead.', 'warn');
  }
}
