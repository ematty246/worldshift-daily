import { h } from './dom';

const LINES = ['The world was once connected.', 'Then everything fractured.', 'Restore what remains.'] as const;

/**
 * Brief skippable narrative overlay. The camera reveal runs in parallel in the
 * world scene; this only handles text, timing and skipping.
 */
export class IntroSequence {
  readonly element: HTMLElement;
  private readonly timers: number[] = [];
  private finished = false;
  private readonly onKey = (event: KeyboardEvent): void => {
    if (['Escape', 'Enter', ' ', 'Spacebar'].includes(event.key)) {
      event.preventDefault();
      this.finish(true);
    }
  };

  constructor(
    duration: number,
    private readonly onDone: (skipped: boolean) => void,
  ) {
    const lines = LINES.map((text, index) => h('p', { class: `intro-line line-${index}`, text }));
    const skip = h('button', { class: 'intro-skip', text: 'Skip', attrs: { type: 'button' } });
    skip.addEventListener('click', (event) => {
      event.stopPropagation();
      this.finish(true);
    });
    this.element = h('div', { class: 'intro', attrs: { role: 'presentation' } }, [
      h('div', { class: 'intro-lines', attrs: { 'aria-live': 'polite' } }, lines),
      skip,
    ]);
    this.element.addEventListener('pointerdown', () => this.finish(true));
    window.addEventListener('keydown', this.onKey);
    const step = duration / LINES.length;
    lines.forEach((line, index) => {
      this.timers.push(window.setTimeout(() => line.classList.add('is-visible'), index * step * 1000 + 80));
    });
    this.timers.push(window.setTimeout(() => this.finish(false), duration * 1000 + 250));
    requestAnimationFrame(() => skip.focus({ preventScroll: true }));
  }

  finish(skipped: boolean): void {
    if (this.finished) return;
    this.finished = true;
    for (const timer of this.timers) window.clearTimeout(timer);
    window.removeEventListener('keydown', this.onKey);
    this.element.classList.add('is-leaving');
    window.setTimeout(() => this.element.remove(), 450);
    this.onDone(skipped);
  }
}
