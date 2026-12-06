import type { TutorialArrow } from '../../shared/tutorial-script';
import type { TutorialSnapshot } from '../game/TutorialController';
import { h } from './dom';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Straight arrows point along their direction; circular arrows spin the way the island should turn. */
const ARROW_PATHS: Readonly<Record<TutorialArrow, string>> = {
  left: 'M20 12H5M11 6l-6 6 6 6',
  right: 'M4 12h15M13 6l6 6-6 6',
  up: 'M12 20V5M6 11l6-6 6 6',
  down: 'M12 4v15M6 13l6 6 6-6',
  clockwise: 'M19.5 12a7.5 7.5 0 1 1-2.2-5.3M20 3.8v4.6h-4.6',
  anticlockwise: 'M4.5 12a7.5 7.5 0 1 0 2.2-5.3M4 3.8v4.6h4.6',
};

const ARROW_LABELS: Readonly<Record<TutorialArrow, string>> = {
  left: 'Left',
  right: 'Right',
  up: 'Up',
  down: 'Down',
  clockwise: 'Clockwise',
  anticlockwise: 'Anticlockwise',
};

function arrowChip(arrow: TutorialArrow): HTMLElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'tutorial-arrow-icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', ARROW_PATHS[arrow]);
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '2.4');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return h('span', { class: `tutorial-arrow arrow-${arrow}`, attrs: { 'aria-label': ARROW_LABELS[arrow] } }, [
    svg,
    h('span', { class: 'tutorial-arrow-label', text: ARROW_LABELS[arrow] }),
  ]);
}

export type TutorialCardCallbacks = {
  readonly onNext: () => void;
  readonly onSkip: () => void;
  readonly onExploreFull: () => void;
};

/**
 * Compact, non-modal coaching card. It sits at the bottom of the screen, never
 * blocks the board, and can be skipped at any step.
 */
export class TutorialCard {
  readonly element: HTMLElement;
  private readonly progress: HTMLElement;
  private readonly title: HTMLElement;
  private readonly body: HTMLElement;
  private readonly arrows: HTMLElement;
  private readonly next: HTMLButtonElement;
  private readonly skip: HTMLButtonElement;
  private readonly dots: HTMLElement;
  private readonly exploreFull: HTMLButtonElement;

  constructor(callbacks: TutorialCardCallbacks) {
    this.progress = h('span', { class: 'tutorial-progress' });
    this.title = h('h2', { class: 'tutorial-title' });
    this.body = h('p', { class: 'tutorial-body' });
    this.arrows = h('div', { class: 'tutorial-arrows', attrs: { hidden: '' } });
    this.dots = h('span', { class: 'tutorial-dots', attrs: { 'aria-hidden': 'true' } });
    this.next = h('button', { class: 'action primary tutorial-next', attrs: { type: 'button' } });
    this.exploreFull = h('button', { class: 'action tutorial-explore-full', text: 'Explore Full Tutorial', attrs: { type: 'button', hidden: '' } });
    this.skip = h('button', { class: 'tutorial-skip', text: 'Skip tutorial', attrs: { type: 'button', 'aria-label': 'Skip tutorial', title: 'Skip tutorial' } });
    this.next.addEventListener('click', () => callbacks.onNext());
    this.skip.addEventListener('click', () => callbacks.onSkip());
    this.exploreFull.addEventListener('click', () => callbacks.onExploreFull());
    this.element = h(
      'section',
      { class: 'tutorial-card panel', attrs: { 'aria-label': 'Tutorial', 'aria-live': 'polite', hidden: '' } },
      [
        h('div', { class: 'tutorial-head' }, [this.progress, this.dots, this.skip]),
        this.title,
        this.body,
        this.arrows,
        h('div', { class: 'tutorial-actions' }, [this.exploreFull, this.next]),
      ],
    );
  }

  update(snapshot: TutorialSnapshot): void {
    if (!snapshot) {
      this.element.hidden = true;
      return;
    }
    const { step, index, total } = snapshot;
    this.element.hidden = false;
    this.progress.textContent = `Tutorial ${index + 1}/${total}`;
    this.dots.replaceChildren(
      ...Array.from({ length: total }, (_, i) => h('span', { class: `tutorial-dot${i < index ? ' is-done' : i === index ? ' is-current' : ''}` })),
    );
    this.title.textContent = snapshot.complete ? "You're ready to restore your world!" : step.title;
    // Mouse-and-keyboard screens read "Click"; touch screens read "Tap".
    const desktop = step.desktopBody !== undefined && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    this.body.textContent = snapshot.complete ? 'Match resources to bring islands to life.' : desktop && step.desktopBody ? step.desktopBody : step.body;
    this.arrows.replaceChildren(...(step.arrows ?? []).map(arrowChip));
    this.arrows.hidden = !step.arrows?.length;
    this.next.hidden = step.advance !== 'next' || (total === 8 && index === total - 1 && snapshot.complete !== true);
    this.next.textContent = snapshot.complete ? "Start Today's Puzzle" : step.nextLabel ?? 'Next';
    this.exploreFull.hidden = total !== 8 || index !== total - 1 || snapshot.complete !== true;
    // Both tutorial modes show the same skip control at every step, including action steps.
    this.skip.hidden = total !== 8 && total !== 20;
  }
}
