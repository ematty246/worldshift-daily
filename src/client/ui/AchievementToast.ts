import { achievementDef } from '../../shared/stats/stats';
import type { AchievementId } from '../../shared/stats/achievement-ids';
import { ACHIEVEMENT_ICONS } from './achievements';
import { h, icon } from './dom';

const SHOW_MS = 5200;
const GAP_MS = 350;

/**
 * "Achievement unlocked": a small card that slides in under the top bar, names the achievement, and leaves by itself.
 * Several unlocks (for example after catching up older results) play one after another. Tapping it opens the profile
 * where the achievement lives. It never blocks the board: it is small, brief, and only the card itself takes taps.
 */
export class AchievementToast {
  readonly element: HTMLElement;
  private readonly glyph: HTMLElement;
  private readonly title: HTMLElement;
  private readonly detail: HTMLElement;
  private readonly more: HTMLElement;
  private queue: AchievementId[] = [];
  private timer = 0;
  private showing = false;

  constructor(private readonly onOpen: () => void) {
    this.glyph = h('span', { class: 'ach-toast-icon', attrs: { 'aria-hidden': 'true' } });
    this.title = h('p', { class: 'ach-toast-title' });
    this.detail = h('p', { class: 'ach-toast-detail' });
    this.more = h('p', { class: 'ach-toast-more' });
    const card = h('button', { class: 'ach-toast-card', attrs: { type: 'button', 'aria-label': 'Achievement unlocked. Open your profile.' } }, [
      this.glyph,
      h('span', { class: 'ach-toast-text' }, [h('p', { class: 'ach-toast-eyebrow', text: 'Achievement unlocked' }), this.title, this.detail, this.more]),
    ]);
    card.addEventListener('click', () => {
      this.dismiss();
      this.onOpen();
    });
    this.element = h('div', { class: 'ach-toast', attrs: { role: 'status', 'aria-live': 'polite', hidden: '' } }, [card]);
  }

  /** Queues unlock notices. Ids already queued or showing are not repeated. */
  show(ids: readonly AchievementId[]): void {
    for (const id of ids) if (!this.queue.includes(id)) this.queue.push(id);
    if (!this.showing) this.next();
  }

  dispose(): void {
    window.clearTimeout(this.timer);
    this.queue = [];
  }

  private next(): void {
    const id = this.queue.shift();
    const def = id ? achievementDef(id) : null;
    if (!id || !def) {
      this.showing = false;
      this.element.classList.remove('is-visible');
      this.element.hidden = true;
      return;
    }
    this.showing = true;
    this.glyph.replaceChildren(icon(ACHIEVEMENT_ICONS[id]));
    this.title.textContent = def.name;
    this.detail.textContent = def.description;
    this.more.textContent = this.queue.length > 0 ? `+${this.queue.length} more` : '';
    this.more.hidden = this.queue.length === 0;
    this.element.hidden = false;
    // Restart the entrance animation for each notice.
    this.element.classList.remove('is-visible');
    void this.element.offsetWidth;
    this.element.classList.add('is-visible');
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.leave(), SHOW_MS);
  }

  private leave(): void {
    this.element.classList.remove('is-visible');
    this.timer = window.setTimeout(() => this.next(), GAP_MS);
  }

  private dismiss(): void {
    window.clearTimeout(this.timer);
    this.queue = [];
    this.showing = false;
    this.element.classList.remove('is-visible');
    this.element.hidden = true;
  }
}
