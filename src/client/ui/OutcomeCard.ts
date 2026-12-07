import type { VerificationView } from '../../shared/progress/progress';
import { difficultyLabel } from '../../shared/daily/daily-challenge';
import {
  goldDescription,
  medalLabel,
  nextMedalTarget,
  type Medal,
} from '../../shared/daily/rating';
import { identityTitle, type PlayIdentity } from '../../shared/modes/modes';
import type { PuzzleOutcome } from '../../shared/resource-engine';
import { h, icon, type IconName } from './dom';

/** Where the result card can send the player next. */
export type OutcomeNav =
  'new-practice' | 'daily' | 'archive' | 'practice' | 'leaderboard' | 'share';

export type OutcomeCardCallbacks = {
  /** Phase 6C: retry a verification that failed temporarily. */
  readonly onRetryVerification: () => void;
  readonly onPlayAgain: () => void;
  readonly onUndo: () => void;
  readonly onReset: () => void;
  readonly onNavigate: (target: OutcomeNav) => void;
  /** Phase 7E: plays the restoration cinematic again. Purely cosmetic: no save, score or achievement. */
  readonly onReplayCelebration: () => void;
  /** Phase 7E.1: walks one island (the card hides; the result stays recorded). */
  readonly onExploreIsland: (islandId: string) => void;
};

export type OutcomeIsland = {
  readonly id: string;
  readonly name: string;
  readonly working: boolean;
};

export type OutcomeDetails = {
  readonly outcome: PuzzleOutcome;
  readonly movesUsed: number;
  readonly moveBudget: number;
  readonly percent: number;
  readonly waves: number;
  readonly identity: PlayIdentity;
  /** Earned on a restoration when the puzzle has a rating; null otherwise. */
  readonly medal: Medal | null;
  /** Phase 7E: every island on the board and whether it is working. */
  readonly islands?: readonly OutcomeIsland[];
};

/**
 * Non-modal result card. Victory celebrates and shows which puzzle was
 * restored, the medal earned and the replay actions that fit the mode; running
 * out of moves offers Undo and Reset. The board stays visible and explorable.
 */
export class OutcomeCard {
  readonly element: HTMLElement;
  private readonly eyebrow: HTMLElement;
  private readonly title: HTMLElement;
  private readonly medalRow: HTMLElement;
  private readonly verifyRow: HTMLElement;
  private readonly body: HTMLElement;
  private readonly stats: HTMLElement;
  private readonly actions: HTMLElement;
  private readonly more: HTMLElement;
  private readonly explore: HTMLElement;
  private dismissedFor: string | null = null;
  /** Phase 6F: "Share result" is offered only once the server has verified the result. */
  private shareLink: HTMLButtonElement | null = null;
  private shareVisible = false;
  /** The secondary actions that do not depend on verification (in display order, after Share). */
  private toolItems: readonly HTMLButtonElement[] = [];

  constructor(private readonly callbacks: OutcomeCardCallbacks) {
    this.eyebrow = h('p', { class: 'outcome-eyebrow' });
    this.title = h('h2', { class: 'outcome-title' });
    this.medalRow = h('div', { class: 'outcome-medal', attrs: { hidden: '' } });
    this.verifyRow = h('div', {
      class: 'outcome-verify',
      attrs: { hidden: '', role: 'status', 'aria-live': 'polite' },
    });
    this.body = h('p', { class: 'outcome-body' });
    this.stats = h('div', { class: 'outcome-stats' });
    this.actions = h('div', { class: 'tutorial-actions outcome-actions' });
    this.more = h('div', {
      class: 'outcome-more',
      attrs: { role: 'group', 'aria-label': 'More actions' },
    });
    this.explore = h('div', {
      class: 'outcome-explore',
      attrs: {
        hidden: '',
        role: 'group',
        'aria-label': 'Choose an island to explore',
      },
    });
    this.element = h(
      'section',
      {
        class: 'tutorial-card outcome-card panel',
        attrs: { 'aria-live': 'assertive', hidden: '' },
      },
      [
        this.eyebrow,
        this.title,
        this.medalRow,
        this.verifyRow,
        this.body,
        this.stats,
        this.actions,
        this.explore,
        this.more,
      ]
    );
  }

  get visible(): boolean {
    return !this.element.hidden;
  }

  hide(): void {
    this.element.hidden = true;
  }

  /** Play resumed (undo, reset): a later result should show again even if an earlier one was dismissed. */
  clearDismissal(): void {
    this.dismissedFor = null;
  }

  show(details: OutcomeDetails): void {
    const key = `${details.identity.puzzleId}:${details.outcome}:${details.movesUsed}`;
    if (details.outcome === 'playing' || this.dismissedFor === key) {
      this.element.hidden = true;
      return;
    }
    const { identity } = details;
    this.element.dataset['mode'] = identity.mode;
    const restored = details.outcome === 'restored';
    this.element.classList.toggle('is-victory', restored);
    this.element.classList.toggle(
      'is-exhausted',
      details.outcome === 'moves_exhausted'
    );
    this.element.setAttribute(
      'aria-label',
      restored ? 'Civilisation restored' : 'Out of moves'
    );
    const named = identityTitle(identity);
    this.eyebrow.textContent =
      `${named.title} ${named.detail} · ${difficultyLabel(identity.difficulty)}`
        .replace(/\s+/g, ' ')
        .trim();

    const button = (
      label: string,
      primary: boolean,
      onClick: () => void
    ): HTMLButtonElement => {
      const b = h('button', {
        class: `action${primary ? ' primary' : ''}`,
        text: label,
        attrs: { type: 'button' },
      });
      b.addEventListener('click', onClick);
      return b;
    };
    // Secondary actions are compact game buttons (icon + label), never hyperlinks.
    const tool = (
      label: string,
      glyph: IconName,
      onClick: () => void
    ): HTMLButtonElement => {
      const b = h(
        'button',
        { class: 'outcome-tool', attrs: { type: 'button' } },
        [
          h('span', { class: 'tool-icon', attrs: { 'aria-hidden': 'true' } }, [
            icon(glyph),
          ]),
          h('span', { class: 'tool-label', text: label }),
        ]
      );
      b.addEventListener('click', onClick);
      return b;
    };
    const link = (
      label: string,
      glyph: IconName,
      target: OutcomeNav
    ): HTMLButtonElement =>
      tool(label, glyph, () => this.callbacks.onNavigate(target));
    const stat = (value: string, label: string): HTMLElement =>
      h('div', { class: 'outcome-stat' }, [
        h('span', { class: 'outcome-value', text: value }),
        h('span', { class: 'outcome-label', text: label }),
      ]);
    const remaining = Math.max(0, details.moveBudget - details.movesUsed);

    if (restored) {
      this.title.textContent = 'Civilisation restored';
      this.body.textContent =
        'Power, water, food, materials and the living forest flow again. Every island is working.';
      this.renderMedal(details);
      const islands = details.islands ?? [];
      const working = islands.filter((island) => island.working).length;
      this.stats.replaceChildren(
        stat(`${details.movesUsed}/${details.moveBudget}`, 'Moves used'),
        stat(String(remaining), 'Moves left'),
        stat('100%', 'Restored'),
        ...(islands.length > 0
          ? [stat(`${working}/${islands.length}`, 'Islands restored')]
          : [])
      );
      this.explore.hidden = true;
      this.explore.replaceChildren(
        ...islands.map((island) => {
          const chip = h('button', {
            class: 'outcome-island',
            text: island.name,
            attrs: { type: 'button' },
          });
          chip.addEventListener('click', () => {
            this.dismissedFor = key;
            this.hide();
            this.callbacks.onExploreIsland(island.id);
          });
          return chip;
        })
      );
      const exploreToggle = button('Explore an island', false, () => {
        this.explore.hidden = !this.explore.hidden;
        exploreToggle.setAttribute(
          'aria-expanded',
          String(!this.explore.hidden)
        );
        if (!this.explore.hidden)
          this.explore.querySelector('button')?.focus({ preventScroll: true });
      });
      exploreToggle.setAttribute('aria-expanded', 'false');
      const replayButton = tool('Replay celebration', 'replay', () => {
        this.hide();
        this.callbacks.onReplayCelebration();
      });
      const keep = button('Keep exploring', false, () => {
        this.dismissedFor = key;
        this.hide();
      });
      const again = button('Play again', identity.mode !== 'practice', () =>
        this.callbacks.onPlayAgain()
      );
      if (identity.mode === 'practice') {
        this.actions.replaceChildren(
          button('New puzzle', true, () =>
            this.callbacks.onNavigate('new-practice')
          ),
          again,
          keep
        );
        this.shareLink = null;
        this.toolItems = [
          replayButton,
          link('Today’s challenge', 'today', 'daily'),
          link('Archive', 'archive', 'archive'),
        ];
      } else if (identity.mode === 'archive') {
        this.actions.replaceChildren(keep, again);
        this.shareLink = null;
        this.toolItems = [
          replayButton,
          link('Back to archive', 'archive', 'archive'),
          link('Today’s challenge', 'today', 'daily'),
          link('Practice', 'gamepad', 'practice'),
        ];
      } else {
        this.actions.replaceChildren(keep, again);
        this.shareLink = link('Share result', 'share', 'share');
        this.shareVisible = false;
        this.toolItems = [
          replayButton,
          link('Leaderboard', 'trophy', 'leaderboard'),
          link('Archive', 'archive', 'archive'),
          link('Practice', 'gamepad', 'practice'),
        ];
      }
      this.renderTools();
      if (islands.length > 0) this.actions.append(exploreToggle);
    } else {
      this.title.textContent = 'Out of moves';
      this.body.textContent =
        'The network is not complete yet. Undo a move or start over.';
      this.medalRow.hidden = true;
      this.verifyRow.hidden = true;
      this.stats.replaceChildren(
        stat(`${details.percent}%`, 'Restored'),
        stat(`${details.movesUsed}/${details.moveBudget}`, 'Moves used'),
        stat(String(remaining), 'Moves left')
      );
      this.explore.hidden = true;
      this.explore.replaceChildren();
      this.actions.replaceChildren(
        button('Undo', false, () => this.callbacks.onUndo()),
        button('Reset puzzle', true, () => this.callbacks.onReset())
      );
      this.shareLink = null;
      this.toolItems = [];
      this.renderTools();
    }
    this.element.hidden = false;
  }


  /**
   * Lays the secondary actions out in a two-column grid. Share only exists in the grid once the server has verified
   * the result, so an odd count (5) leaves Practice spanning the last row and an even count (4) a clean 2×2.
   */
  private renderTools(): void {
    const items = [
      ...(this.shareLink && this.shareVisible ? [this.shareLink] : []),
      ...this.toolItems,
    ];
    this.more.replaceChildren(...items);
    this.more.hidden = items.length === 0;
    this.more.dataset['count'] = String(items.length);
  }

  /**
   * Phase 6C: whether this result is a verified competitive daily result, still verifying, failed to verify,
   * late, a guest result or a personal (archive/practice) medal. Only shown on a restored world.
   */
  setVerification(view: VerificationView | null): void {
    if (this.shareLink) {
      const show = view?.kind === 'verified';
      if (show !== this.shareVisible) {
        this.shareVisible = show;
        this.renderTools();
      }
    }
    if (
      !view ||
      this.element.hidden ||
      !this.element.classList.contains('is-victory')
    ) {
      this.verifyRow.hidden = true;
      return;
    }
    const line = (
      glyph: IconName,
      title: string,
      note: string | null,
      action: HTMLButtonElement | null = null
    ): void => {
      this.verifyRow.hidden = false;
      this.verifyRow.dataset['state'] = view.kind;
      const parts: HTMLElement[] = [
        h('span', { class: 'verify-glyph', attrs: { 'aria-hidden': 'true' } }, [
          icon(glyph),
        ]),
        h('div', { class: 'verify-text' }, [
          h('p', { class: 'verify-title', text: title }),
          note ? h('p', { class: 'verify-note', text: note }) : null,
        ]),
      ];
      if (action) parts.push(action);
      this.verifyRow.replaceChildren(...parts);
    };
    switch (view.kind) {
      case 'personal':
        line(
          'medal',
          'Personal medal',
          'Archive and practice results are never part of the daily competition.'
        );
        return;
      case 'guest':
        line(
          'person',
          'Guest result',
          'Log in to Reddit to have daily results verified.'
        );
        return;
      case 'verifying':
        line(
          'cloudSync',
          'Verifying result…',
          'The server is replaying your moves.'
        );
        return;
      case 'late':
        line(
          'history',
          'Completed after the deadline',
          'Personal result only: the daily competition closed at 00:00 UTC.'
        );
        return;
      case 'failed': {
        const retry = h('button', {
          class: 'outcome-link verify-retry',
          text: 'Retry',
          attrs: { type: 'button' },
        });
        retry.addEventListener('click', () =>
          this.callbacks.onRetryVerification()
        );
        line('cloudAlert', 'Verification failed', view.message, retry);
        return;
      }
      case 'verified': {
        const { entry } = view;
        const best = `${medalLabel(entry.bestMedal)} · ${entry.bestMovesUsed} ${entry.bestMovesUsed === 1 ? 'move' : 'moves'}`;
        const note = view.late
          ? `Late replay: your verified result stays ${best}.`
          : view.improved
            ? `Improved from ${entry.firstMovesUsed} moves. One entry per day; your best counts.`
            : entry.improvements > 0 ||
                entry.bestMovesUsed < entry.firstMovesUsed
              ? `Best verified result today (first: ${entry.firstMovesUsed} moves).`
              : 'Your daily result is verified on the server.';
        line('shield', `Verified result · ${best}`, note);
        return;
      }
    }
  }

  private renderMedal(details: OutcomeDetails): void {
    const { medal, identity } = details;
    if (!medal || !identity.rating) {
      this.medalRow.hidden = true;
      return;
    }
    const rating = identity.rating;
    const next = nextMedalTarget(rating, medal);
    const lines = [goldDescription(rating)];
    if (next)
      lines.push(
        `Next: ${medalLabel(next.medal)} in ${next.maxMoves} move${next.maxMoves === 1 ? '' : 's'} or fewer`
      );
    else
      lines.push(
        rating.provenOptimal
          ? 'You matched the proven minimum.'
          : 'You matched our best known solution.'
      );
    this.medalRow.hidden = false;
    this.medalRow.className = `outcome-medal medal-${medal}`;
    this.medalRow.replaceChildren(
      h('span', { class: 'medal-badge', attrs: { 'aria-hidden': 'true' } }, [
        icon('medal'),
      ]),
      h('div', { class: 'medal-text' }, [
        h('p', { class: 'medal-name', text: `${medalLabel(medal)} medal` }),
        ...lines.map((line) => h('p', { class: 'medal-note', text: line })),
      ])
    );
  }
}
