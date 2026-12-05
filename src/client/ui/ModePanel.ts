import {
  difficultyLabel,
  formatChallengeDate,
} from '../../shared/daily/daily-challenge';
import {
  DAILY_DIFFICULTIES,
  type DailyDifficulty,
} from '../../shared/daily/daily-format';
import { MEDALS, medalLabel, type Medal } from '../../shared/daily/rating';
import {
  identityTitle,
  tutorialExit,
  type ArchiveEntry,
  type SwitchTarget,
} from '../../shared/modes/modes';
import type { DailyController } from '../daily/DailyController';
import type { ConfirmDiscard, ModeController } from '../modes/ModeController';
import { h, icon, type IconName } from './dom';

type View = 'menu' | 'archive' | 'practice';

type ArchiveState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | {
      readonly status: 'ready';
      readonly entries: readonly ArchiveEntry[];
      readonly total: number;
      readonly page: number;
      readonly more: boolean;
      readonly loadingMore: boolean;
    };

const PRACTICE_BLURBS: Readonly<Record<DailyDifficulty, string>> = {
  easy: 'A short repair. Three or four well-chosen moves.',
  medium: 'A longer chain. Five or six moves, some detours.',
  hard: 'A real puzzle. Seven or more, and every move counts.',
};

export type ModePanelDeps = {
  readonly modes: ModeController;
  readonly daily: DailyController;
  readonly confirm: ConfirmDiscard;
  /** The tutorial runs on its own board; the menu may be opened during it, and leaving it is confirmed. */
  readonly tutorialActive: () => boolean;
  readonly confirmLeaveTutorial: () => Promise<boolean>;
  readonly endTutorial: () => void;
  /** Closes the drawer. */
  readonly close: () => void;
  readonly toast: (message: string, tone: 'info' | 'good' | 'warn') => void;
  /** Phase 6B: whether this player's progress is saved (signed in) or not (guest). */
  readonly savingEnabled: () => boolean;
};

/**
 * Game-mode selector shown inside the navigation drawer (opened by the hamburger beside the wordmark):
 *   menu     Today's Challenge | Puzzle Archive | Practice Mode
 *   archive  past challenges (number, date, difficulty), newest first
 *   practice difficulty choice and a New puzzle button
 * Nothing changes on the board until a puzzle has loaded successfully.
 */
export class ModePanel {
  readonly element: HTMLElement;
  private readonly body: HTMLElement;
  private view: View = 'menu';
  private archive: ArchiveState = { status: 'idle' };
  /** Medals already earned (saved completion records), by archive date; loaded together with the list. */
  private readonly earned = new Map<string, Medal>();
  private practiceDifficulty: DailyDifficulty = 'easy';
  private busyLabel: string | null = null;
  private notice: string | null = null;
  private readonly deps: ModePanelDeps;
  private readonly unsubscribe: () => void;

  constructor(deps: ModePanelDeps) {
    this.deps = deps;
    this.body = h('div', { class: 'modes-body' });
    this.element = h(
      'section',
      { class: 'modes-panel', attrs: { 'aria-label': 'Game modes' } },
      [this.body]
    );
    this.unsubscribe = deps.modes.subscribe(() => {
      this.render();
    });
    this.render();
  }

  dispose(): void {
    this.unsubscribe();
  }

  /** Called whenever the drawer opens: always starts from the menu. */
  open(view: View = 'menu'): void {
    this.view = 'menu';
    this.notice = null;
    if (view === 'menu') this.render();
    else void this.go(view);
  }

  /** True when the player may proceed: no tutorial, or they chose to leave it (which ends it here). */
  private async leaveTutorialFirst(): Promise<boolean> {
    if (!this.deps.tutorialActive()) return true;
    if (!(await this.deps.confirmLeaveTutorial())) {
      // Continue tutorial: nothing changes, and no other panel opens beside it.
      this.deps.close();
      return false;
    }
    this.deps.endTutorial();
    return true;
  }

  private async go(view: View): Promise<void> {
    if (view !== 'menu' && !(await this.leaveTutorialFirst())) return;
    this.view = view;
    this.notice = null;
    if (
      view === 'archive' &&
      (this.archive.status === 'idle' || this.archive.status === 'error')
    )
      void this.loadArchive(0);
    else if (view === 'archive') void this.loadMedals();
    this.render();
    this.element.parentElement?.scrollTo({ top: 0 });
  }

  // ---------------------------------------------------------------- loading

  private async loadArchive(page: number): Promise<void> {
    const previous = this.archive;
    this.archive =
      page === 0 || previous.status !== 'ready'
        ? { status: 'loading' }
        : { ...previous, loadingMore: true };
    this.render();
    const result = await this.deps.modes.listArchive(page);
    if (!result.ok) {
      this.archive =
        previous.status === 'ready' && page > 0
          ? { ...previous, loadingMore: false }
          : { status: 'error', message: result.failure.message };
      if (previous.status === 'ready' && page > 0)
        this.notice = result.failure.message;
      this.render();
      return;
    }
    const data = result.value;
    const existing =
      page > 0 && previous.status === 'ready' ? previous.entries : [];
    const entries = [...existing, ...data.entries];
    this.archive = {
      status: 'ready',
      entries,
      total: data.total,
      page: data.page,
      more: entries.length < data.total,
      loadingMore: false,
    };
    this.render();
    void this.loadMedals();
  }

  /** One request for every listed day, so medals show as soon as the archive opens (no need to open each puzzle). */
  private async loadMedals(): Promise<void> {
    if (this.archive.status !== 'ready') return;
    const dates = this.archive.entries.map((entry) => entry.date).slice(0, 100);
    const medals = await this.deps.modes.listMedals(dates);
    if (medals.length === 0) return;
    for (const { date, medal } of medals) this.earned.set(date, medal);
    this.render();
  }

  /** The best of this session's result and the saved record. */
  private medalFor(date: string): Medal | null {
    const session = this.deps.modes.ledger.best('archive', `daily-${date}`)?.medal ?? null;
    const saved = this.earned.get(date) ?? null;
    if (!session || !saved) return session ?? saved;
    return MEDALS.indexOf(session) <= MEDALS.indexOf(saved) ? session : saved;
  }

  private async choose(target: SwitchTarget, label: string): Promise<void> {
    if (this.busyLabel) return;
    if (this.deps.tutorialActive()) {
      const exit = tutorialExit(
        true,
        this.deps.modes.identity.mode,
        target.mode,
        this.deps.daily.rolloverDue
      );
      if (!(await this.leaveTutorialFirst())) return;
      if (exit === 'leave-only') {
        this.deps.close();
        this.deps.toast('Tutorial ended', 'info');
        return;
      }
    }
    this.busyLabel = label;
    this.notice = null;
    this.render();
    const result = await this.deps.modes.enter(target, this.deps.confirm);
    this.busyLabel = null;
    if (result.ok) {
      this.deps.close();
      this.deps.toast(
        `${this.deps.modes.describe(this.deps.modes.identity)} loaded`,
        'good'
      );
    } else {
      // A cancelled switch just returns to the panel; a failure explains itself and keeps the current game.
      this.notice = result.cancelled ? null : result.message;
      this.render();
    }
  }

  // --------------------------------------------------------------- rendering

  private render(): void {
    const children: (HTMLElement | null)[] = [];
    if (this.view === 'menu') children.push(...this.renderMenu());
    else {
      children.push(
        this.renderHeader(
          this.view === 'archive' ? 'Puzzle Archive' : 'Practice Mode'
        )
      );
      children.push(
        this.view === 'archive' ? this.renderArchive() : this.renderPractice()
      );
    }
    if (this.notice)
      children.splice(
        1,
        0,
        h('p', {
          class: 'modes-notice',
          text: this.notice,
          attrs: { role: 'alert' },
        })
      );
    if (this.busyLabel)
      children.push(
        h('p', {
          class: 'modes-busy',
          text: this.busyLabel,
          attrs: { role: 'status' },
        })
      );
    this.body.replaceChildren(
      ...children.filter((child): child is HTMLElement => child !== null)
    );
    this.body.classList.toggle('is-busy', this.busyLabel !== null);
  }

  private renderHeader(title: string): HTMLElement {
    const back = h(
      'button',
      {
        class: 'modes-back',
        attrs: { type: 'button', 'aria-label': 'Back to game modes' },
      },
      [icon('back')]
    );
    back.addEventListener('click', () => void this.go('menu'));
    return h('div', { class: 'modes-head' }, [
      back,
      h('h3', { class: 'modes-title', text: title }),
    ]);
  }

  private option(
    name: IconName,
    title: string,
    subtitle: string,
    current: boolean,
    onClick: () => void
  ): HTMLButtonElement {
    const button = h(
      'button',
      {
        class: `mode-option${current ? ' is-current' : ''}`,
        attrs: {
          type: 'button',
          ...(current ? { 'aria-current': 'true' } : {}),
        },
      },
      [
        h('span', { class: 'mode-icon', attrs: { 'aria-hidden': 'true' } }, [
          icon(name),
        ]),
        h('span', { class: 'mode-copy' }, [
          h('span', { class: 'mode-name', text: title }),
          h('span', { class: 'mode-sub', text: subtitle }),
        ]),
        current
          ? h('span', { class: 'mode-now', text: 'Playing' })
          : h(
              'span',
              { class: 'mode-chevron', attrs: { 'aria-hidden': 'true' } },
              [icon('chevron')]
            ),
      ]
    );
    button.addEventListener('click', onClick);
    return button;
  }

  private renderMenu(): HTMLElement[] {
    const { modes, daily } = this.deps;
    const today = daily.session.challenge;
    const identity = modes.identity;
    const dailyNumber =
      today.challengeNumber > 0
        ? `Daily #${today.challengeNumber}`
        : 'Daily preview';
    const dailySub = `${dailyNumber} · ${formatChallengeDate(today.date)} · ${difficultyLabel(today.puzzle.difficulty)}`;
    const archiveSub =
      this.archive.status === 'ready'
        ? this.archive.total === 0
          ? 'No past challenges yet'
          : `${this.archive.total} past challenge${this.archive.total === 1 ? '' : 's'} to replay`
        : 'Replay past daily challenges';
    const practiceSub =
      identity.mode === 'practice'
        ? `Playing ${difficultyLabel(identity.difficulty)} · new puzzles any time`
        : 'Unlimited puzzles at your own pace';
    return [
      this.option(
        'today',
        'Today’s Challenge',
        dailySub,
        identity.mode === 'daily',
        () => void this.choose({ mode: 'daily' }, 'Loading today’s challenge…')
      ),
      this.option(
        'archive',
        'Puzzle Archive',
        archiveSub,
        identity.mode === 'archive',
        () => void this.go('archive')
      ),
      this.option(
        'practice',
        'Practice Mode',
        practiceSub,
        identity.mode === 'practice',
        () => void this.go('practice')
      ),
      h('p', {
        class: 'modes-foot',
        text: this.deps.savingEnabled()
          ? 'Progress saves automatically, so you can leave and resume any puzzle. Archive and practice never count toward the daily challenge.'
          : 'Guest progress isn’t saved. Log in to Reddit to resume puzzles later. Archive and practice never count toward the daily challenge.',
      }),
    ];
  }

  private renderArchive(): HTMLElement {
    const state = this.archive;
    if (state.status === 'idle' || state.status === 'loading') {
      return h('div', { class: 'modes-state', attrs: { role: 'status' } }, [
        h('span', { class: 'gate-spinner', attrs: { 'aria-hidden': 'true' } }),
        h('p', { text: 'Loading the archive…' }),
      ]);
    }
    if (state.status === 'error') {
      const retry = h('button', {
        class: 'action primary',
        text: 'Try again',
        attrs: { type: 'button' },
      });
      retry.addEventListener('click', () => void this.loadArchive(0));
      return h(
        'div',
        { class: 'modes-state is-error', attrs: { role: 'alert' } },
        [h('p', { text: state.message }), retry]
      );
    }
    if (state.total === 0) {
      const today = h('button', {
        class: 'action primary',
        text: 'Play today’s challenge',
        attrs: { type: 'button' },
      });
      today.addEventListener(
        'click',
        () => void this.choose({ mode: 'daily' }, 'Loading today’s challenge…')
      );
      return h('div', { class: 'modes-state is-empty' }, [
        h('div', { class: 'empty-icon', attrs: { 'aria-hidden': 'true' } }, [
          icon('history'),
        ]),
        h('p', { class: 'empty-title', text: 'Your journey begins today' }),
        h('p', {
          class: 'empty-text',
          text: 'Previous daily challenges will appear here. Come back tomorrow to revisit your first challenge.',
        }),
        today,
      ]);
    }
    const current = this.deps.modes.identity;
    const rows = state.entries.map((entry) => {
      const medal = this.medalFor(entry.date);
      const isCurrent =
        current.mode === 'archive' && current.date === entry.date;
      const label = `Challenge ${entry.challengeNumber}, ${formatChallengeDate(entry.date)}, ${difficultyLabel(entry.difficulty)}${medal ? `, ${medalLabel(medal)} medal` : ''}`;
      const row = h(
        'button',
        {
          class: `archive-row${isCurrent ? ' is-current' : ''}`,
          attrs: {
            type: 'button',
            'aria-label': label,
            ...(isCurrent ? { 'aria-current': 'true' } : {}),
          },
        },
        [
          h('span', {
            class: 'archive-number',
            text: `#${entry.challengeNumber}`,
          }),
          h('span', {
            class: 'archive-date',
            text: formatChallengeDate(entry.date),
          }),
          h('span', {
            class: `diff-chip diff-${entry.difficulty}`,
            text: medal ? `${difficultyLabel(entry.difficulty)} \u00b7 ${medalLabel(medal)}` : difficultyLabel(entry.difficulty),
          }),
          medal
            ? h(
                'span',
                {
                  class: `archive-medal medal-${medal}`,
                  attrs: { title: `${medalLabel(medal)} medal` },
                },
                [icon('medal')]
              )
            : h('span', { class: 'archive-medal is-none' }),
        ]
      );
      row.addEventListener(
        'click',
        () =>
          void this.choose(
            { mode: 'archive', date: entry.date },
            `Loading challenge #${entry.challengeNumber}…`
          )
      );
      return row;
    });
    const list = h(
      'div',
      { class: 'archive-list', attrs: { role: 'list' } },
      rows
    );
    for (const row of rows) row.setAttribute('role', 'listitem');
    const parts: HTMLElement[] = [
      h('p', {
        class: 'modes-sub',
        text: 'Replay any finished challenge. Results here are kept separate from today’s.',
      }),
      list,
    ];
    if (state.more) {
      const more = h('button', {
        class: 'action modes-more',
        text: state.loadingMore ? 'Loading…' : 'Show older',
        attrs: { type: 'button' },
      });
      more.disabled = state.loadingMore;
      more.addEventListener(
        'click',
        () => void this.loadArchive(state.page + 1)
      );
      parts.push(more);
    }
    return h('div', { class: 'modes-archive' }, parts);
  }

  private renderPractice(): HTMLElement {
    const playing = this.deps.modes.identity.mode === 'practice';
    const segments = DAILY_DIFFICULTIES.map((difficulty) => {
      const on = difficulty === this.practiceDifficulty;
      const b = h('button', {
        class: `segment diff-${difficulty}${on ? ' is-on' : ''}`,
        text: difficultyLabel(difficulty),
        attrs: { type: 'button', role: 'radio', 'aria-checked': String(on) },
      });
      b.addEventListener('click', () => {
        this.practiceDifficulty = difficulty;
        this.render();
      });
      return b;
    });
    const start = h('button', {
      class: 'action primary modes-start',
      text: playing ? 'New puzzle' : 'Start practice',
      attrs: { type: 'button' },
    });
    // Starting practice reopens this difficulty's unfinished saved puzzle if there is one; New puzzle always starts fresh.
    start.addEventListener(
      'click',
      () =>
        void this.choose(
          playing
            ? { mode: 'practice', difficulty: this.practiceDifficulty }
            : {
                mode: 'practice',
                difficulty: this.practiceDifficulty,
                resume: true,
              },
          'Preparing a puzzle…'
        )
    );
    const current = this.deps.modes.identity;
    const here =
      current.mode === 'practice'
        ? `Now playing ${identityTitle(current).title} ${identityTitle(current).detail}`.trim()
        : null;
    return h('div', { class: 'modes-practice' }, [
      h('p', {
        class: 'modes-sub',
        text: 'Unlimited puzzles, always solvable within ten moves. Practice never touches your daily results.',
      }),
      h(
        'div',
        {
          class: 'segmented',
          attrs: { role: 'radiogroup', 'aria-label': 'Practice difficulty' },
        },
        segments
      ),
      h('p', {
        class: 'segment-blurb',
        text: PRACTICE_BLURBS[this.practiceDifficulty],
      }),
      start,
      here ? h('p', { class: 'muted small', text: here }) : null,
    ]);
  }
}
