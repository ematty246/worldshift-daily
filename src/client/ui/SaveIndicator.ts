import type { ProgressSync, SaveStatus } from '../progress/ProgressSync';
import { h, icon, type IconName } from './dom';

/**
 * A quiet save status on the header's meta line (Phase 6B):
 *   Saving…  ·  Saved  ·  Save failed (Retry)  ·  Saved elsewhere (Resolve)
 * Hidden for guests and before anything has been saved. "Saved" fades to a
 * dim icon after a moment so it never competes with the game.
 */
export class SaveIndicator {
  readonly element: HTMLElement;
  private readonly glyph: HTMLElement;
  private readonly label: HTMLElement;
  private readonly action: HTMLButtonElement;
  private fadeTimer = 0;
  private readonly unsubscribe: () => void;

  constructor(
    private readonly sync: ProgressSync,
    private readonly onResolve: () => void,
  ) {
    this.glyph = h('span', { class: 'save-glyph', attrs: { 'aria-hidden': 'true' } });
    this.label = h('span', { class: 'save-label' });
    this.action = h('button', { class: 'save-action', attrs: { type: 'button' } });
    this.action.addEventListener('click', () => {
      if (this.sync.status.kind === 'conflict') this.onResolve();
      else this.sync.retry();
    });
    this.element = h('span', { class: 'save-status', attrs: { role: 'status', 'aria-live': 'polite', hidden: '' } }, [this.glyph, this.label, this.action]);
    this.unsubscribe = sync.subscribe((status) => this.render(status));
    this.render(sync.status);
  }

  dispose(): void {
    window.clearTimeout(this.fadeTimer);
    this.unsubscribe();
  }

  private show(kind: string, glyph: IconName, text: string, action: string | null, title: string): void {
    this.element.hidden = false;
    this.element.dataset['state'] = kind;
    this.element.classList.remove('is-quiet');
    this.element.title = title;
    this.glyph.replaceChildren(icon(glyph));
    this.label.textContent = text;
    this.action.hidden = action === null;
    this.action.textContent = action ?? '';
  }

  private render(status: SaveStatus): void {
    window.clearTimeout(this.fadeTimer);
    switch (status.kind) {
      case 'off':
      case 'idle':
        this.element.hidden = true;
        this.element.dataset['state'] = status.kind;
        return;
      case 'saving':
        this.show('saving', 'cloudSync', 'Saving…', null, 'Saving your progress');
        return;
      case 'saved':
        this.show('saved', 'cloudCheck', 'Saved', null, 'Progress saved to your Reddit account in this community');
        this.fadeTimer = window.setTimeout(() => this.element.classList.add('is-quiet'), 2200);
        return;
      case 'load-failed':
        this.show('failed', 'cloudAlert', 'Load failed', 'Retry', status.message);
        return;
      case 'failed':
        this.show('failed', 'cloudAlert', status.retrying ? 'Retrying…' : 'Save failed', status.retrying ? null : 'Retry', status.message);
        return;
      case 'conflict':
        this.show('conflict', 'cloudAlert', 'Saved elsewhere', 'Resolve', 'This puzzle was saved from another tab or device');
        return;
    }
  }
}
