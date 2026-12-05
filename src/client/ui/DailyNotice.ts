import type { NoticeState } from '../daily/DailyController';
import { h } from './dom';

export type DailyNoticeCallbacks = {
  readonly onLoad: () => void;
  readonly onLater: () => void;
};

/**
 * Non-modal banner announcing a new daily challenge after UTC midnight. The
 * active puzzle is never replaced until the player presses the button.
 */
export class DailyNotice {
  readonly element: HTMLElement;
  private readonly text: HTMLElement;
  private readonly actions: HTMLElement;
  private readonly callbacks: DailyNoticeCallbacks;

  constructor(callbacks: DailyNoticeCallbacks) {
    this.callbacks = callbacks;
    this.text = h('p', { class: 'daily-notice-text' });
    this.actions = h('div', { class: 'daily-notice-actions' });
    this.element = h('section', { class: 'daily-notice panel', attrs: { role: 'status', 'aria-live': 'polite', 'aria-label': 'New daily challenge', hidden: '' } }, [
      h('p', { class: 'daily-notice-title', text: 'A new challenge is available' }),
      this.text,
      this.actions,
    ]);
  }

  render(state: NoticeState, message: string): void {
    if (state === 'hidden') {
      this.element.hidden = true;
      return;
    }
    this.element.hidden = false;
    this.element.classList.toggle('is-error', state === 'error');
    this.element.classList.toggle('is-loading', state === 'loading');
    this.text.textContent = message;
    const button = (label: string, primary: boolean, onClick: () => void): HTMLButtonElement => {
      const b = h('button', { class: `action${primary ? ' primary' : ''}`, text: label, attrs: { type: 'button' } });
      b.addEventListener('click', onClick);
      return b;
    };
    if (state === 'loading') {
      this.actions.replaceChildren();
      return;
    }
    this.actions.replaceChildren(
      button(state === 'error' ? 'Try again' : 'Load new challenge', true, () => this.callbacks.onLoad()),
      button('Not yet', false, () => this.callbacks.onLater()),
    );
  }
}
