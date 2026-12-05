import { LEADERBOARD_PAGE_SIZE, periodLabel, type BoardPeriod, type BoardRow, type LeaderboardKind, type LeaderboardResponse, type YouSummary } from '../../shared/leaderboard/leaderboard';
import { medalLabel } from '../../shared/daily/rating';
import { loadLeaderboard } from '../leaderboard/loadLeaderboard';
import { avatarElement } from './ProfilePanel';
import { h, icon } from './dom';

type Content = {
  period: BoardPeriod;
  total: number;
  rows: BoardRow[];
  page: number;
  viewer: 'signed_in' | 'guest';
  you: YouSummary | null;
};

type View =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready' };

const TAB_LABEL: Readonly<Record<LeaderboardKind, string>> = { daily: 'Daily', weekly: 'Weekly' };

function movesText(moves: number): string {
  return `${moves} ${moves === 1 ? 'move' : 'moves'}`;
}

function displayName(row: BoardRow): string {
  return row.username ? `u/${row.username}` : 'Reddit player';
}

function rowValue(kind: LeaderboardKind, row: BoardRow): { main: string; sub: string | null } {
  if (kind === 'daily') return { main: movesText(row.moves ?? 0), sub: row.medal ? medalLabel(row.medal) : null };
  const days = row.days ?? 0;
  return { main: `${row.points ?? 0} pts`, sub: `${days} ${days === 1 ? 'day' : 'days'} · ${movesText(row.totalMoves ?? 0)}` };
}

/**
 * The ranking popover (Phase 6D): Daily and Weekly tabs, a top-three podium, the ranked list with paging, a summary of
 * the player's own place, and previous/next period selection. It fetches when opened (and after the player's own
 * verified result), never on a timer, and renders only what the server returned: no placeholder players.
 */
export class LeaderboardPanel {
  readonly element: HTMLElement;
  readonly button: HTMLButtonElement;
  private tab: LeaderboardKind = 'daily';
  /** Selected period per tab; null follows the current day or week. */
  private readonly keys: Record<LeaderboardKind, string | null> = { daily: null, weekly: null };
  private content: Content | null = null;
  private view: View = { status: 'idle' };
  private moreState: 'idle' | 'loading' | 'error' = 'idle';
  private token = 0;
  private readonly body: HTMLElement;
  private readonly tabs: Record<LeaderboardKind, HTMLButtonElement>;

  constructor() {
    this.button = h('button', { class: 'icon-button leaderboard-button', attrs: { type: 'button', 'aria-haspopup': 'true', 'aria-label': 'Leaderboard', title: 'Leaderboard' } }, [icon('trophy')]);
    this.tabs = { daily: this.makeTab('daily'), weekly: this.makeTab('weekly') };
    this.body = h('div', { class: 'lb-body' });
    const head = h('div', { class: 'lb-head' }, [h('div', { class: 'lb-tabs', attrs: { role: 'tablist', 'aria-label': 'Leaderboard type' } }, [this.tabs.daily, this.tabs.weekly])]);
    this.element = h('section', { class: 'popover panel leaderboard-popover', attrs: { 'aria-label': 'Leaderboard', hidden: '' } }, [head, this.body]);
    this.render();
  }

  private makeTab(kind: LeaderboardKind): HTMLButtonElement {
    const tab = h('button', { class: 'lb-tab', text: TAB_LABEL[kind], attrs: { type: 'button', role: 'tab' } });
    tab.addEventListener('click', () => this.select(kind));
    return tab;
  }

  /** Opens on today's Daily board (the victory card's shortcut). */
  showToday(): void {
    this.tab = 'daily';
    this.keys.daily = null;
  }

  /** Called whenever the popover opens: always shows fresh rankings. */
  open(): void {
    void this.load(0);
  }

  /** The player's own verified result changed the standings. */
  refresh(): void {
    void this.load(0);
  }

  dispose(): void {
    this.token += 1;
  }

  private select(kind: LeaderboardKind): void {
    if (kind === this.tab && this.view.status !== 'error') return;
    this.tab = kind;
    this.content = null;
    void this.load(0);
  }

  private step(key: string | null): void {
    this.keys[this.tab] = key;
    this.content = null;
    void this.load(0);
  }

  private async load(page: number): Promise<void> {
    const token = (this.token += 1);
    const kind = this.tab;
    if (page === 0) {
      // Keep showing the previous rows while refreshing; only an empty panel shows the loading state.
      if (!this.content) this.view = { status: 'loading' };
      this.moreState = 'idle';
    } else {
      this.moreState = 'loading';
    }
    this.render();
    const result = await loadLeaderboard(kind, this.keys[kind], page);
    if (token !== this.token) return;
    if (!result.ok) {
      if (page === 0) this.view = { status: 'error', message: result.failure.message };
      else this.moreState = 'error';
      this.render();
      return;
    }
    const board = result.value;
    this.view = { status: 'ready' };
    this.moreState = 'idle';
    this.content = this.merge(board, page);
    this.render();
  }

  private merge(board: LeaderboardResponse, page: number): Content {
    const rows = page === 0 || !this.content ? [...board.rows] : [...this.content.rows.slice(0, page * LEADERBOARD_PAGE_SIZE), ...board.rows];
    return { period: board.period, total: board.total, rows, page: board.page, viewer: board.viewer, you: board.you };
  }

  // -------------------------------------------------------------- rendering

  private render(): void {
    for (const kind of ['daily', 'weekly'] as const) {
      const on = kind === this.tab;
      this.tabs[kind].classList.toggle('is-active', on);
      this.tabs[kind].setAttribute('aria-selected', String(on));
    }
    this.element.dataset['state'] = this.view.status;
    const parts: HTMLElement[] = [];
    if (this.content) parts.push(this.periodBar(this.content), this.summary(this.content));
    if (this.view.status === 'loading' && !this.content) parts.push(this.skeleton());
    else if (this.view.status === 'error') parts.push(this.errorState(this.view.message));
    else if (this.content) parts.push(this.board(this.content));
    this.body.replaceChildren(...parts);
    this.body.setAttribute('aria-busy', String(this.view.status === 'loading'));
  }

  private periodBar(content: Content): HTMLElement {
    const { period } = content;
    const nav = (label: string, key: string | null, flip: boolean): HTMLButtonElement => {
      const button = h('button', { class: `lb-nav${flip ? ' is-next' : ''}`, attrs: { type: 'button', 'aria-label': label, title: label } }, [icon('back')]);
      button.disabled = key === null;
      if (key !== null) button.addEventListener('click', () => this.step(key));
      return button;
    };
    const range = periodLabel(this.tab, period.key);
    const lead = period.current ? (this.tab === 'daily' ? 'Today' : 'This week') : null;
    const status = h('span', { class: `lb-status ${period.open ? 'is-live' : 'is-final'}`, text: period.open ? 'Live' : 'Final' });
    const label = h('div', { class: 'lb-period-label' }, [h('span', { class: 'lb-period-main', text: lead ?? range }), lead ? h('span', { class: 'lb-period-sub', text: range }) : null, status]);
    const parts: HTMLElement[] = [nav(this.tab === 'daily' ? 'Previous day' : 'Previous week', period.previous, false), label, nav(this.tab === 'daily' ? 'Next day' : 'Next week', period.next, true)];
    if (!period.current) {
      const now = h('button', { class: 'lb-now', text: this.tab === 'daily' ? 'Today' : 'This week', attrs: { type: 'button' } });
      now.addEventListener('click', () => this.step(null));
      parts.push(now);
    }
    return h('div', { class: 'lb-period' }, parts);
  }

  private summary(content: Content): HTMLElement {
    const { you, viewer, total, period } = content;
    const count = h('span', { class: 'lb-count', text: `${total} ${total === 1 ? 'player' : 'players'}` });
    if (viewer === 'guest') {
      return h('div', { class: 'lb-you is-note' }, [h('span', { class: 'lb-you-text', text: 'Log in to Reddit to appear on the leaderboard.' }), count]);
    }
    if (!you || you.rank === null || !you.row) {
      const text = this.tab === 'weekly' ? (period.open ? 'No verified result from you this week yet.' : 'You had no verified result this week.') : period.open ? 'Complete today’s challenge to place.' : 'You had no verified result this day.';
      return h('div', { class: 'lb-you is-note' }, [h('span', { class: 'lb-you-text', text }), count]);
    }
    const value = rowValue(this.tab, you.row);
    return h('div', { class: 'lb-you' }, [
      h('span', { class: 'lb-you-rank', text: `#${you.rank}` }),
      h('span', { class: 'lb-you-text' }, [h('strong', { text: 'Your rank' }), ` · ${value.main}${value.sub ? ` · ${value.sub}` : ''}`]),
      count,
    ]);
  }

  private skeleton(): HTMLElement {
    const bars = Array.from({ length: 4 }, () => h('div', { class: 'lb-skeleton-row' }, [h('span', { class: 'lb-skeleton-dot' }), h('span', { class: 'lb-skeleton-bar' })]));
    return h('div', { class: 'lb-state is-loading', attrs: { 'aria-label': 'Loading rankings' } }, bars);
  }

  private errorState(message: string): HTMLElement {
    const retry = h('button', { class: 'action lb-retry', text: 'Try again', attrs: { type: 'button' } });
    retry.addEventListener('click', () => void this.load(0));
    return h('div', { class: 'lb-state is-error' }, [h('p', { class: 'lb-state-title', text: 'Rankings unavailable' }), h('p', { class: 'lb-state-text', text: message }), retry]);
  }

  private board(content: Content): HTMLElement {
    if (content.total === 0) {
      const text = this.tab === 'weekly' ? 'No one has a verified result this week yet.' : content.period.open ? 'No verified results yet today.' : 'No one had a verified result this day.';
      return h('div', { class: 'lb-state is-empty' }, [h('span', { class: 'lb-empty-icon', attrs: { 'aria-hidden': 'true' } }, [icon('trophy')]), h('p', { class: 'lb-state-title', text }), h('p', { class: 'lb-state-text', text: 'Only results verified by the server are ranked.' })]);
    }
    const scroll = h('div', { class: 'lb-scroll' });
    const showPodium = content.rows.length > 0;
    if (showPodium) scroll.append(this.podium(content));
    const list = h('ol', { class: `lb-list${showPodium ? ' has-podium' : ''}` }, content.rows.map((row) => this.rowItem(row)));
    scroll.append(list);
    if (content.rows.length < content.total) scroll.append(this.moreButton());
    return scroll;
  }

  private podium(content: Content): HTMLElement {
    const first = content.rows.slice(0, 3);
    const slot = (rank: number): HTMLElement => {
      const row = first.find((entry) => entry.rank === rank);
      if (!row) return h('div', { class: 'lb-pod is-empty', attrs: { 'aria-hidden': 'true' } });
      const value = rowValue(this.tab, row);
      return h('div', { class: `lb-pod lb-pod-${rank}${row.you ? ' is-you' : ''}`, attrs: row.you ? { 'aria-current': 'true' } : {} }, [
        h('span', { class: 'lb-pod-rank', text: String(rank) }),
        avatarElement({ username: row.username, avatarUrl: row.avatarUrl }, 'lg'),
        h('span', { class: 'lb-pod-name', text: displayName(row) }),
        h('span', { class: 'lb-pod-value', text: value.main }),
        row.medal ? h('span', { class: `lb-medal medal-${row.medal}`, attrs: { 'aria-label': `${medalLabel(row.medal)} medal` } }, [icon('medal')]) : value.sub ? h('span', { class: 'lb-pod-sub', text: value.sub }) : null,
      ]);
    };
    return h('div', { class: 'lb-podium' }, [slot(2), slot(1), slot(3)]);
  }

  private rowItem(row: BoardRow): HTMLElement {
    const value = rowValue(this.tab, row);
    const top = row.rank <= 3;
    return h('li', { class: `lb-row${row.you ? ' is-you' : ''}${top ? ` lb-top3 lb-rank-${row.rank}` : ''}`, attrs: row.you ? { 'aria-current': 'true' } : {} }, [
      h('span', { class: 'lb-rank', text: String(row.rank) }),
      avatarElement({ username: row.username, avatarUrl: row.avatarUrl }, 'sm'),
      h('span', { class: 'lb-name' }, [h('span', { class: 'lb-name-main', text: displayName(row) }), row.you ? h('span', { class: 'lb-you-tag', text: 'You' }) : null]),
      row.medal ? h('span', { class: `lb-medal medal-${row.medal}`, attrs: { 'aria-label': `${medalLabel(row.medal)} medal` } }, [icon('medal')]) : null,
      h('span', { class: 'lb-value' }, [h('span', { class: 'lb-value-main', text: value.main }), row.medal ? null : value.sub ? h('span', { class: 'lb-value-sub', text: value.sub }) : null]),
    ]);
  }

  private moreButton(): HTMLElement {
    const button = h('button', { class: 'action lb-more', attrs: { type: 'button' } });
    button.textContent = this.moreState === 'loading' ? 'Loading…' : this.moreState === 'error' ? 'Couldn’t load more · Retry' : 'Show more';
    button.disabled = this.moreState === 'loading';
    button.addEventListener('click', () => void this.load((this.content?.page ?? 0) + 1));
    return button;
  }
}
