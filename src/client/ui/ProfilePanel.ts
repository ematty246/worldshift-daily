import {
  avatarMonogram,
  avatarTone,
  formatMemberSince,
  PLAYER_NOTICE_COPY,
  playerDisplayName,
  type CurrentPlayer,
  type PublicPlayer,
} from '../../shared/player/player';
import { ACHIEVEMENTS, achievementDef, type AchievementStatus, type StatsResponse } from '../../shared/stats/stats';
import { medalLabel } from '../../shared/daily/rating';
import type { PlayerController, PlayerState } from '../player/PlayerController';
import type { StatsController } from '../player/StatsController';
import { ACHIEVEMENT_ICONS } from './achievements';
import { reportAvatar } from '../player/avatar-diagnostics';
import { h, icon } from './dom';

type AvatarSize = 'sm' | 'lg';

/**
 * A round avatar: the Reddit snoovatar when Reddit provides one and the image
 * loads, otherwise an on-theme monogram (or a person glyph for guests).
 * Images are only ever Reddit-hosted https URLs (validated by the parser).
 */
export function avatarElement(player: PublicPlayer | null, size: AvatarSize, state: 'ready' | 'loading' | 'error' = 'ready'): HTMLElement {
  const username = player?.username ?? null;
  const letter = avatarMonogram(username);
  const avatar = h('span', { class: `avatar avatar-${size} tone-${avatarTone(username)}`, attrs: { 'aria-hidden': 'true' } });
  const showFallback = (): void => {
    avatar.classList.add('is-fallback');
    avatar.replaceChildren(letter ? h('span', { class: 'avatar-letter', text: letter }) : icon('person'));
  };
  if (state === 'loading') {
    avatar.classList.add('is-loading');
    return avatar;
  }
  if (!player || state === 'error') {
    avatar.classList.add('is-guest');
    avatar.append(icon('person'));
    return avatar;
  }
  const url = player.avatarUrl;
  if (url) {
    const image = h('img', { attrs: { alt: '', decoding: 'async', referrerpolicy: 'no-referrer', draggable: 'false' } });
    image.addEventListener('load', () => void reportAvatar(avatar, url, 'loaded'), { once: true });
    image.addEventListener(
      'error',
      () => {
        showFallback();
        void reportAvatar(avatar, url, 'error');
      },
      { once: true },
    );
    image.src = url;
    avatar.classList.add('has-image');
    avatar.append(image);
  } else {
    showFallback();
    void reportAvatar(avatar, null, 'none');
  }
  return avatar;
}

function row(label: string, value: string, tone: 'good' | 'dim' | 'plain' = 'plain'): HTMLElement {
  return h('div', { class: 'profile-row' }, [h('span', { class: 'profile-row-label', text: label }), h('span', { class: `profile-row-value is-${tone}`, text: value })]);
}

function statTile(value: string, label: string, glyph: 'flame' | null = null): HTMLElement {
  return h('div', { class: 'stat-tile' }, [h('span', { class: 'stat-tile-value' }, [glyph ? icon(glyph) : null, h('span', { text: value })]), h('span', { class: 'stat-tile-label', text: label })]);
}

const PROGRESS_UNIT = { days: 'days won', gold: 'Gold days', streak: 'best streak', perfect: 'proven minimum' } as const;

function achievementCard(status: AchievementStatus | null, id: AchievementStatus['id']): HTMLElement {
  const def = achievementDef(id);
  const unlocked = status !== null && status.unlockedAt !== null;
  const footer: HTMLElement = unlocked && status?.unlockedAt
    ? h('span', { class: 'ach-when', text: `Unlocked ${formatMemberSince(status.unlockedAt.slice(0, 10))}` })
    : status && def
      ? h('span', { class: 'ach-progress' }, [
          h('span', { class: 'ach-bar', attrs: { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(status.target), 'aria-valuenow': String(Math.min(status.value, status.target)) } }, [
            h('span', { class: 'ach-bar-fill', attrs: { style: `width:${Math.round((Math.min(status.value, status.target) / status.target) * 100)}%` } }),
          ]),
          h('span', { class: 'ach-count', text: `${Math.min(status.value, status.target)}/${status.target} ${PROGRESS_UNIT[def.metric]}` }),
        ])
      : h('span', { class: 'ach-when is-locked', text: 'Locked' });
  return h('li', { class: `ach-card ${unlocked ? 'is-unlocked' : 'is-locked'}`, attrs: { 'data-id': id, 'aria-label': `${def?.name ?? id}: ${unlocked ? 'unlocked' : 'locked'}` } }, [
    h('span', { class: 'ach-icon', attrs: { 'aria-hidden': 'true' } }, [icon(unlocked ? ACHIEVEMENT_ICONS[id] : 'lock')]),
    h('span', { class: 'ach-body' }, [h('span', { class: 'ach-name', text: def?.name ?? id }), h('span', { class: 'ach-desc', text: def?.description ?? '' }), footer]),
  ]);
}

/**
 * Compact profile button (in the top stats bar) and its popover. States: loading, authenticated, anonymous and error.
 * Signed-in players also see their statistics, medal collection and the eight achievements (Phase 6E), exactly as the
 * server derived them from verified results. Guests see the achievements as locked and no numbers: nothing is invented.
 */
export class ProfilePanel {
  readonly button: HTMLButtonElement;
  readonly element: HTMLElement;
  private readonly body: HTMLElement;
  private readonly unsubscribe: () => void;
  private readonly unsubscribeStats: () => void;

  constructor(
    private readonly player: PlayerController,
    private readonly stats: StatsController,
  ) {
    this.button = h('button', { class: 'icon-button profile-button', attrs: { type: 'button', 'aria-haspopup': 'true' } });
    this.body = h('div', { class: 'profile-body', attrs: { 'aria-live': 'polite' } });
    this.element = h('section', { class: 'popover panel profile-popover', attrs: { 'aria-label': 'Your profile', hidden: '' } }, [this.body]);
    this.unsubscribe = player.subscribe((state) => this.render(state));
    this.unsubscribeStats = stats.subscribe(() => this.render(this.player.state));
    this.render(player.state);
  }

  /** Called when the popover opens: a failed load is retried automatically. */
  open(): void {
    if (this.player.state.status === 'error') void this.player.load();
    // Fresh numbers every time the panel opens (the previous ones stay visible meanwhile).
    const state = this.player.state;
    if (state.status === 'ready' && state.current.canCompete) void this.stats.load();
  }

  dispose(): void {
    this.unsubscribe();
    this.unsubscribeStats();
  }

  private render(state: PlayerState): void {
    this.renderButton(state);
    this.body.replaceChildren(...this.content(state));
    this.element.dataset['state'] = state.status === 'ready' ? state.current.status : state.status;
    this.body.setAttribute('aria-busy', String(state.status === 'loading'));
  }

  private renderButton(state: PlayerState): void {
    let label: string;
    let avatar: HTMLElement;
    if (state.status === 'loading') {
      label = 'Profile (loading)';
      avatar = avatarElement(null, 'sm', 'loading');
    } else if (state.status === 'error') {
      label = 'Profile (unavailable)';
      avatar = avatarElement(null, 'sm', 'error');
    } else {
      label = state.current.status === 'authenticated' ? `Profile: ${playerDisplayName(state.current.player)}` : 'Profile: playing as a guest';
      avatar = avatarElement(state.current.player, 'sm');
    }
    this.button.setAttribute('aria-label', label);
    this.button.title = label;
    this.button.replaceChildren(avatar);
  }

  private content(state: PlayerState): HTMLElement[] {
    if (state.status === 'loading') {
      return [
        h('div', { class: 'profile-head' }, [
          avatarElement(null, 'lg', 'loading'),
          h('div', { class: 'profile-id' }, [h('span', { class: 'profile-skeleton wide' }), h('span', { class: 'profile-skeleton' })]),
        ]),
        h('p', { class: 'profile-note', text: 'Connecting to Reddit…' }),
      ];
    }
    if (state.status === 'error') {
      const retry = h('button', { class: 'action profile-retry', text: 'Try again', attrs: { type: 'button' } });
      retry.addEventListener('click', () => void this.player.load());
      return [
        h('div', { class: 'profile-head' }, [
          avatarElement(null, 'lg', 'error'),
          h('div', { class: 'profile-id' }, [h('h3', { class: 'profile-name', text: 'Profile unavailable' }), h('span', { class: 'profile-status is-warn', text: 'Reddit didn’t answer' })]),
        ]),
        h('p', { class: 'profile-note', text: state.message }),
        retry,
      ];
    }
    return state.current.status === 'authenticated' ? this.authenticated(state.current) : this.anonymous();
  }

  private statsParts(): HTMLElement[] {
    const state = this.stats.state;
    const data: StatsResponse | null = state.status === 'ready' ? state.data : state.status === 'loading' || state.status === 'error' ? state.previous : null;
    const parts: HTMLElement[] = [];
    if (!data) {
      if (state.status === 'error') {
        const retry = h('button', { class: 'action profile-retry', text: 'Try again', attrs: { type: 'button' } });
        retry.addEventListener('click', () => void this.stats.load());
        return [h('p', { class: 'profile-note is-warn', text: state.message }), retry];
      }
      return [h('div', { class: 'stat-grid is-loading', attrs: { 'aria-label': 'Loading statistics' } }, Array.from({ length: 6 }, () => h('span', { class: 'stat-tile is-skeleton' })))];
    }
    const { stats } = data;
    parts.push(
      h('div', { class: 'stat-grid' }, [
        statTile(String(stats.completedDays), 'Days won'),
        statTile(String(stats.currentStreak), 'Current streak', stats.currentStreak > 0 ? 'flame' : null),
        statTile(String(stats.longestStreak), 'Best streak'),
        statTile(stats.averageBestMoves === null ? '–' : String(stats.averageBestMoves), 'Avg best moves'),
        statTile(stats.completionRate === null ? '–' : `${stats.completionRate}%`, 'Completion'),
        statTile(String(stats.totalPoints), 'Points'),
      ]),
      h('div', { class: 'medal-shelf', attrs: { role: 'group', 'aria-label': 'Medal collection' } }, (['gold', 'silver', 'bronze'] as const).map((medal) =>
        h('div', { class: `medal-slot medal-${medal}${stats[medal] === 0 ? ' is-empty' : ''}` }, [h('span', { class: 'medal-slot-icon', attrs: { 'aria-hidden': 'true' } }, [icon('medal')]), h('span', { class: 'medal-slot-count', text: String(stats[medal]) }), h('span', { class: 'medal-slot-label', text: medalLabel(medal) })]),
      )),
    );
    if (stats.completedDays === 0) parts.push(h('p', { class: 'profile-note', text: 'Win today’s challenge to start your record. Only results verified by the server count.' }));
    const unlockedCount = data.achievements.filter((a) => a.unlockedAt !== null).length;
    parts.push(
      h('div', { class: 'ach-head' }, [h('h3', { class: 'ach-title', text: 'Achievements' }), h('span', { class: 'ach-total', text: `${unlockedCount}/${ACHIEVEMENTS.length}` })]),
      h('ul', { class: 'ach-grid' }, data.achievements.map((status) => achievementCard(status, status.id))),
    );
    if (state.status === 'error') {
      const retry = h('button', { class: 'outcome-link', text: 'Retry', attrs: { type: 'button' } });
      retry.addEventListener('click', () => void this.stats.load());
      parts.push(h('p', { class: 'profile-note is-warn', text: state.message }), retry);
    }
    return parts;
  }

  private authenticated(current: CurrentPlayer): HTMLElement[] {
    const parts: HTMLElement[] = [
      h('div', { class: 'profile-head' }, [
        avatarElement(current.player, 'lg'),
        h('div', { class: 'profile-id' }, [
          h('h3', { class: 'profile-name', text: playerDisplayName(current.player) }),
          h('span', { class: 'profile-status is-good' }, [icon('shield'), h('span', { text: 'Signed in with Reddit' })]),
        ]),
      ]),
      h('div', { class: 'profile-rows' }, [
        row('Competitive results', 'Eligible', 'good'),
        row('Progress saving', 'On', 'good'),
        current.profile ? row('Playing since', formatMemberSince(current.profile.memberSince)) : null,
      ].filter((part): part is HTMLElement => part !== null)),
    ];
    // Statistics sit directly under the name; the account rows follow them.
    parts.splice(1, 0, ...this.statsParts());
    for (const notice of current.notices) parts.push(h('p', { class: 'profile-note is-warn', text: PLAYER_NOTICE_COPY[notice] }));
    parts.push(h('p', { class: 'profile-note', text: 'Your puzzles save automatically after every move and resume on any device in this community.' }));
    parts.push(h('p', { class: 'profile-fine', text: 'WorldShift only sees your Reddit username and avatar. It never asks for a password.' }));
    return parts;
  }

  private anonymous(): HTMLElement[] {
    return [
      h('div', { class: 'profile-head' }, [
        avatarElement(null, 'lg'),
        h('div', { class: 'profile-id' }, [h('h3', { class: 'profile-name', text: 'Playing as a guest' }), h('span', { class: 'profile-status', text: 'Not logged in to Reddit' })]),
      ]),
      h('div', { class: 'profile-rows' }, [row('Competitive results', 'Log in required', 'dim'), row('Progress saving', 'Off for guests', 'dim')]),
      h('p', { class: 'profile-note', text: 'Every mode is open to you, but guest progress isn’t saved. Log in to Reddit to save and resume puzzles, appear on leaderboards, track statistics and earn achievements.' }),
      h('div', { class: 'ach-head' }, [h('h3', { class: 'ach-title', text: 'Achievements' }), h('span', { class: 'ach-total is-note', text: 'Log in to earn' })]),
      h('ul', { class: 'ach-grid' }, ACHIEVEMENTS.map((def) => achievementCard(null, def.id))),
    ];
  }
}
