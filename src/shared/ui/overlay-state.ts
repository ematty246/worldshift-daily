/**
 * Phase 7G.1.1: which interface surface is open. There is exactly one primary surface at a time:
 * a centred modal, the navigation drawer, or one of the small popovers (Help, Resource legend).
 * Opening one closes whatever was open, so panels can never stack or overlap.
 */

export type OverlayKind = 'modal' | 'drawer' | 'popover';

export type OverlayId =
  | 'leaderboard'
  | 'community'
  | 'profile'
  | 'settings'
  | 'welcome'
  | 'modes'
  | 'help'
  | 'legend';

export const OVERLAY_KINDS: Readonly<Record<OverlayId, OverlayKind>> = {
  leaderboard: 'modal',
  community: 'modal',
  profile: 'modal',
  settings: 'modal',
  welcome: 'modal',
  modes: 'drawer',
  help: 'popover',
  legend: 'popover',
};

export type OverlayChange = {
  readonly closed: OverlayId | null;
  readonly opened: OverlayId | null;
};

export class OverlayState {
  private current: OverlayId | null = null;

  get open(): OverlayId | null {
    return this.current;
  }

  get kind(): OverlayKind | null {
    return this.current === null ? null : OVERLAY_KINDS[this.current];
  }

  /** Opens `id` (closing anything else). Opening the open one is a no-op. */
  show(id: OverlayId): OverlayChange {
    if (this.current === id) return { closed: null, opened: null };
    const closed = this.current;
    this.current = id;
    return { closed, opened: id };
  }

  /** Closes whatever is open. */
  hide(): OverlayChange {
    const closed = this.current;
    this.current = null;
    return { closed, opened: null };
  }

  /** A trigger was used: opens `id`, or closes it when it was already the open one. */
  toggle(id: OverlayId): OverlayChange {
    return this.current === id ? this.hide() : this.show(id);
  }

  /** Gameplay shortcuts, the camera and island selection pause while a modal or the drawer is open. */
  get blocksGameplay(): boolean {
    return this.kind === 'modal' || this.kind === 'drawer';
  }
}
