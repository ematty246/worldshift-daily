import { COMMUNITY_MILESTONES, milestoneState, type CommunityResponse } from '../../shared/community/community';
import { difficultyLabel } from '../../shared/daily/daily-challenge';
import { medalLabel } from '../../shared/daily/rating';
import { periodLabel } from '../../shared/leaderboard/leaderboard';
import type { CommunityController, CommunityState } from '../player/CommunityController';
import { h, icon } from './dom';

const SVG_NS = 'http://www.w3.org/2000/svg';

function milestoneLabel(value: number): string {
  return value >= 1000 ? `${value / 1000}K` : String(value);
}

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
}

/** The progress ring: a track and an arc whose length is the restoration percentage (an empty ring when no one has played). */
function ring(percent: number | null): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 120 120');
  svg.setAttribute('class', 'comm-ring-svg');
  svg.setAttribute('aria-hidden', 'true');
  const track = document.createElementNS(SVG_NS, 'circle');
  for (const [name, value] of [['cx', '60'], ['cy', '60'], ['r', '50'], ['class', 'comm-ring-track']] as const) track.setAttribute(name, value);
  const arc = document.createElementNS(SVG_NS, 'circle');
  for (const [name, value] of [['cx', '60'], ['cy', '60'], ['r', '50'], ['class', 'comm-ring-arc'], ['pathLength', '100'], ['transform', 'rotate(-90 60 60)']] as const) arc.setAttribute(name, value);
  arc.setAttribute('stroke-dasharray', `${percent ?? 0} 100`);
  svg.append(track, arc);
  return svg;
}

/**
 * The community dashboard (Phase 6F): today's challenge, a restoration progress ring, unique participants and
 * restorations, the medal distribution, the permanent milestones, and the viewer's own contribution with a way to share
 * a verified result. Everything is what the server counted: nothing is estimated, and an empty day is shown as empty.
 * It loads when opened and after the player's own verified result, and never polls.
 */
export class CommunityPanel {
  readonly button: HTMLButtonElement;
  readonly element: HTMLElement;
  private readonly body: HTMLElement;
  private readonly unsubscribe: () => void;

  constructor(
    private readonly community: CommunityController,
    private readonly onShare: (data: CommunityResponse) => void,
  ) {
    this.button = h('button', { class: 'icon-button community-button', attrs: { type: 'button', 'aria-haspopup': 'true', 'aria-label': 'Community', title: 'Community' } }, [icon('globe')]);
    this.body = h('div', { class: 'comm-body' });
    this.element = h('section', { class: 'popover panel community-popover', attrs: { 'aria-label': 'Community restoration', hidden: '' } }, [
      this.body,
    ]);
    this.unsubscribe = community.subscribe((state) => this.render(state));
    this.render(community.state);
  }

  /** Called whenever the popover opens: fresh numbers every time. */
  open(): void {
    void this.community.load();
  }

  /** The player's own verified result changed the totals. */
  refresh(): void {
    void this.community.load();
  }

  dispose(): void {
    this.unsubscribe();
  }

  private render(state: CommunityState): void {
    const data = state.status === 'ready' ? state.data : state.status === 'loading' || state.status === 'error' ? state.previous : null;
    this.element.dataset['state'] = state.status;
    const parts: HTMLElement[] = [];
    if (data) parts.push(...this.dashboard(data));
    else if (state.status === 'error') parts.push(this.errorState(state.message));
    else parts.push(this.skeleton());
    if (data && state.status === 'error') {
      const retry = h('button', { class: 'outcome-link', text: 'Retry', attrs: { type: 'button' } });
      retry.addEventListener('click', () => void this.community.load());
      parts.push(h('p', { class: 'profile-note is-warn', text: state.message }), retry);
    }
    this.body.replaceChildren(...parts);
    this.body.setAttribute('aria-busy', String(state.status === 'loading' && !data));
  }

  private skeleton(): HTMLElement {
    return h('div', { class: 'comm-skeleton', attrs: { 'aria-label': 'Loading community totals' } }, [h('span', { class: 'comm-skeleton-ring' }), h('span', { class: 'comm-skeleton-bar' }), h('span', { class: 'comm-skeleton-bar short' })]);
  }

  private errorState(message: string): HTMLElement {
    const retry = h('button', { class: 'action lb-retry', text: 'Try again', attrs: { type: 'button' } });
    retry.addEventListener('click', () => void this.community.load());
    return h('div', { class: 'lb-state is-error' }, [h('p', { class: 'lb-state-title', text: 'Community unavailable' }), h('p', { class: 'lb-state-text', text: message }), retry]);
  }

  private dashboard(data: CommunityResponse): HTMLElement[] {
    const empty = data.participants === 0;
    const parts: HTMLElement[] = [];
    parts.push(
      h('div', { class: 'comm-day' }, [
        h('span', { class: 'comm-day-main', text: `Challenge #${data.challengeNumber}` }),
        h('span', { class: 'comm-day-sub', text: `${periodLabel('daily', data.date)} · ${difficultyLabel(data.difficulty)}` }),
        h('span', { class: `lb-status ${data.open ? 'is-live' : 'is-final'}`, text: data.open ? 'Live' : 'Final' }),
      ]),
    );
    const percent = data.restorationPercent;
    parts.push(
      h('div', { class: 'comm-hero' }, [
        h('div', { class: `comm-ring${empty ? ' is-empty' : ''}`, attrs: { role: 'img', 'aria-label': empty ? 'No one has played yet today' : `${percent} percent of players have restored the world` } }, [
          ring(percent),
          h('span', { class: 'comm-ring-center' }, [h('span', { class: 'comm-ring-value', text: percent === null ? '–' : `${percent}%` }), h('span', { class: 'comm-ring-label', text: 'restored' })]),
        ]),
        h('div', { class: 'comm-counts' }, [
          h('div', { class: 'comm-count' }, [h('span', { class: 'comm-count-value', text: data.participants.toLocaleString('en-US') }), h('span', { class: 'comm-count-label', text: data.participants === 1 ? 'Player' : 'Players' })]),
          h('div', { class: 'comm-count' }, [h('span', { class: 'comm-count-value', text: data.restorations.toLocaleString('en-US') }), h('span', { class: 'comm-count-label', text: data.restorations === 1 ? 'Restoration' : 'Restorations' })]),
        ]),
      ]),
    );
    if (empty) parts.push(h('p', { class: 'comm-empty', text: data.open ? 'No one has played yet today. Restore the world to start today’s count.' : 'No one played on this day.' }));
    const maxMedal = Math.max(1, data.medals.gold, data.medals.silver, data.medals.bronze);
    parts.push(
      h('div', { class: 'comm-medals', attrs: { role: 'group', 'aria-label': 'Medal distribution' } }, (['gold', 'silver', 'bronze'] as const).map((medal) =>
        h('div', { class: `comm-medal medal-${medal}` }, [
          h('span', { class: 'comm-medal-icon', attrs: { 'aria-hidden': 'true' } }, [icon('medal')]),
          h('span', { class: 'comm-medal-name', text: medalLabel(medal) }),
          h('span', { class: 'comm-medal-bar', attrs: { 'aria-hidden': 'true' } }, [h('span', { class: 'comm-medal-fill', attrs: { style: `width:${Math.round((data.medals[medal] / maxMedal) * 100)}%` } })]),
          h('span', { class: 'comm-medal-count', text: String(data.medals[medal]) }),
        ]),
      )),
    );
    parts.push(this.milestones(data));
    parts.push(this.contribution(data));
    parts.push(h('p', { class: 'profile-fine', text: 'Only results verified by the server count. Archive, practice, tutorial and late results never do.' }));
    return parts;
  }

  private milestones(data: CommunityResponse): HTMLElement {
    const state = milestoneState(data.restorations);
    const nodes = COMMUNITY_MILESTONES.map((value) => {
      const reached = state.reached.includes(value);
      const next = state.next === value;
      return h('li', { class: `comm-node${reached ? ' is-reached' : ''}${next ? ' is-next' : ''}`, attrs: { 'aria-label': `${plural(value, 'restoration', 'restorations')}: ${reached ? 'reached' : next ? 'next' : 'not reached'}` } }, [
        h('span', { class: 'comm-node-dot' }, [reached ? icon('check') : null]),
        h('span', { class: 'comm-node-label', text: milestoneLabel(value) }),
      ]);
    });
    const caption =
      state.next === null
        ? 'Every daily milestone reached. Thank you, restorers!'
        : state.count === 0
          ? 'First milestone: 1 restoration'
          : `Next milestone: ${plural(state.next, 'restoration', 'restorations')} · ${state.remaining} to go`;
    return h('div', { class: 'comm-milestones' }, [
      h('div', { class: 'comm-milestones-head' }, [h('h3', { class: 'comm-sub', text: 'Milestones' }), h('span', { class: 'ach-total', text: `${state.reached.length}/${COMMUNITY_MILESTONES.length}` })]),
      h('ol', { class: 'comm-track' }, nodes),
      h('div', { class: 'comm-progress', attrs: { role: 'progressbar', 'aria-label': 'Progress to the next milestone', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(state.fraction * 100)) } }, [
        h('span', { class: 'comm-progress-fill', attrs: { style: `width:${Math.round(state.fraction * 100)}%` } }),
      ]),
      h('p', { class: 'comm-caption', text: caption }),
    ]);
  }

  private contribution(data: CommunityResponse): HTMLElement {
    const card = (kind: string, title: string, text: string, extra: HTMLElement | null = null): HTMLElement =>
      h('div', { class: `comm-you is-${kind}` }, [h('p', { class: 'comm-you-title', text: title }), h('p', { class: 'comm-you-text', text }), extra]);
    if (data.viewer === 'guest' || !data.you) return card('guest', 'Playing as a guest', 'You can follow how the community is doing. Log in to Reddit to take part and add your own restoration.');
    const you = data.you;
    if (you.status === 'restored' && you.medal && you.moves !== null) {
      const share = h('button', { class: 'action comm-share', attrs: { type: 'button' } }, [icon('share'), h('span', { text: 'Share result' })]);
      share.addEventListener('click', () => this.onShare(data));
      return card('restored', 'You helped restore the world', `${medalLabel(you.medal)} medal · ${plural(you.moves, 'move', 'moves')}. You count as one of today’s restorers.`, share);
    }
    if (you.status === 'participated') return card('participated', 'You’re taking part', 'Your moves count toward today’s players. Restore the world to add a restoration.');
    return card('none', 'You haven’t played today yet', data.open ? 'Make a move and you join today’s players; restore the world and you add a restoration.' : 'You did not play on this day.');
  }
}
