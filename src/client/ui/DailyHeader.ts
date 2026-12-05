import {
  difficultyLabel,
  formatCountdown,
} from '../../shared/daily/daily-challenge';
import { identityTitle } from '../../shared/modes/modes';
import type { DailyController } from '../daily/DailyController';
import type { ModeController } from '../modes/ModeController';
import { h } from './dom';

/**
 * Compact header under the wordmark, mode aware:
 *   Daily #1 · Dec 2  v          Archive #3 · Dec 4  v        Practice · K7M2QX  v
 *   [Medium] Next 05:12:33       [Easy] Daily in 05:12:33     [Hard] Daily in 05:12:33
 * The hamburger button beside the wordmark opens the game-mode drawer (the title line itself is plain text, so the
 * way to the menu is one obvious control rather than a small caret). The countdown always
 * counts down to the next daily challenge (server clock). After UTC midnight
 * it becomes a "New challenge" button: in Today's Challenge it reopens the
 * notice, elsewhere it asks to move to the new daily (the mode controller
 * confirms first when moves would be lost).
 */
export class DailyHeader {
  readonly element: HTMLElement;
  /** The hamburger button that opens the mode drawer. */
  readonly trigger: HTMLButtonElement;
  private readonly title: HTMLElement;
  private readonly date: HTMLElement;
  private readonly chip: HTMLElement;
  private readonly word: HTMLElement;
  private readonly countdown: HTMLElement;
  private readonly time: HTMLElement;
  private readonly fresh: HTMLButtonElement;
  private readonly meta: HTMLElement;

  constructor(
    private readonly daily: DailyController,
    private readonly modes: ModeController,
    onNewDaily: () => void
  ) {
    this.title = h('span', { class: 'daily-title' });
    this.date = h('span', { class: 'daily-date' });
    this.chip = h('span', { class: 'diff-chip' });
    this.time = h('span', { class: 'daily-time' });
    this.word = h('span', { class: 'daily-next-word', text: 'Next ' });
    this.countdown = h(
      'span',
      {
        class: 'daily-countdown',
        attrs: { role: 'timer', 'aria-label': 'Time until the next challenge' },
      },
      [this.word, this.time]
    );
    this.fresh = h('button', {
      class: 'daily-new',
      text: 'New challenge',
      attrs: { type: 'button', hidden: '' },
    });
    this.fresh.addEventListener('click', () => {
      if (this.modes.identity.mode === 'daily') this.daily.reopenNotice();
      else onNewDaily();
    });
    this.trigger = h(
      'button',
      {
        class: 'menu-button',
        attrs: {
          type: 'button',
          'aria-label': 'Game menu',
          title: 'Game modes: Today, Archive, Practice',
        },
      },
      [
        h('span', { class: 'menu-bars', attrs: { 'aria-hidden': 'true' } }, [
          h('span', { class: 'menu-bar' }),
          h('span', { class: 'menu-bar' }),
          h('span', { class: 'menu-bar' }),
        ]),
      ]
    );
    const line = h('div', { class: 'daily-line' }, [
      h('span', { class: 'challenge-dot', attrs: { 'aria-hidden': 'true' } }),
      this.title,
      this.date,
    ]);
    this.meta = h('p', { class: 'daily-meta' }, [
      this.chip,
      this.countdown,
      this.fresh,
    ]);
    this.element = h('div', { class: 'daily-header' }, [line, this.meta]);
    this.update();
  }

  /** Adds a compact element to the end of the meta line (the save indicator). */
  appendMeta(node: HTMLElement): void {
    this.meta.append(node);
  }

  update(): void {
    const identity = this.modes.identity;
    const named = identityTitle(identity);
    this.title.textContent = named.title;
    this.date.textContent = named.detail;
    this.trigger.setAttribute(
      'aria-label',
      `Game menu. Playing ${named.title} ${named.detail}`
        .replace(/\s+/g, ' ')
        .trim()
    );
    this.element.dataset['mode'] = identity.mode;
    this.chip.textContent = difficultyLabel(identity.difficulty);
    this.chip.className = `diff-chip diff-${identity.difficulty}`;
    this.word.textContent = identity.mode === 'daily' ? 'Next ' : 'Daily in ';
    const over = this.daily.rolloverDue;
    this.countdown.hidden = over;
    this.fresh.hidden = !over;
    if (!over)
      this.time.textContent = formatCountdown(this.daily.session.msRemaining());
  }
}
