import type { MoveOption, TurnDirection } from '../../shared/puzzle-engine';
import type { IslandReport } from '../../shared/resource-engine';
import type {
  IslandResourceProfile,
  ResourceAmounts,
} from '../../shared/resource-model';
import {
  RESOURCE_INFO,
  RESOURCE_TYPES,
  type PortDirection,
  type PortStatus,
  type ResourceType,
} from '../../shared/resource-types';
import {
  RESTORATION_STATES,
  type IslandState,
  type PortSpec,
} from '../../shared/world-types';
import {
  ARCHETYPE_DEFINITIONS,
  worldDirectionOf,
} from '../../shared/world-layout';
import {
  inspectorControls,
  inspectorPages,
  inspectorResources,
  inspectorSections,
  type InspectorSectionId,
  type ResourceLine,
} from '../../shared/ui/inspector-layout';
import { archetypeIcon, h, icon, resourceIcon } from './dom';

const STATE_LABELS = {
  dormant: 'Dormant',
  recovering: 'Recovering',
  operational: 'Operational',
  flourishing: 'Flourishing',
} as const;

const STATUS_LABELS: Readonly<Record<PortStatus, string>> = {
  inactive: 'Open',
  available: 'Linked',
  connected: 'Flowing',
  incompatible: 'Mismatch',
};

const DIRECTION_SHORT = {
  north: 'N',
  east: 'E',
  south: 'S',
  west: 'W',
} as const;

export type InspectorCallbacks = {
  readonly onClose: () => void;
  readonly onFocus: (islandId: string) => void;
  /** Fired whenever the panel's size or visibility changes (camera reframing). */
  readonly onLayoutChange: () => void;
  /** The inspector slid to the information page or back (the tutorial listens). */
  readonly onPageChange: (page: 'actions' | 'info') => void;
  readonly onMove: (islandId: string, direction: PortDirection) => void;
  readonly onRotate: (islandId: string, turn: TurnDirection) => void;
  /** Legal destinations for the island right now. */
  readonly getMoves: (islandId: string) => readonly MoveOption[];
  /** False once the move budget is spent. */
  readonly canAct: () => boolean;
  /** The world is restored: controls stay disabled until undo or reset. */
  readonly isRestored: () => boolean;
  /** Undo from inside the phone sheet, where the bottom bar is hidden. */
  readonly onUndo: () => void;
  readonly canUndo: () => boolean;
  /** Reset puzzle from the sheet; the HUD owns the confirm-on-second-press behaviour. */
  readonly onRestart: () => void;
  readonly isRestartArmed: () => boolean;
  /** Cached simulation report and resource rules for an island (never recomputed here). */
  readonly getResourceStatus: (
    islandId: string
  ) => {
    readonly report: IslandReport;
    readonly profile: IslandResourceProfile;
  } | null;
  /** Phase 7E.1: guided tour of the island (never started by selection alone; costs no moves). */
  readonly onTour: (islandId: string) => void;
  /** Phase 7E.1: free first-person exploration of the island. */
  readonly onExplore: (islandId: string) => void;
};

function resourceList(amounts: ResourceAmounts): string {
  return RESOURCE_TYPES.filter((resource) => (amounts[resource] ?? 0) > 0)
    .map((resource) => RESOURCE_INFO[resource].label)
    .join(', ');
}

/** One line describing what the island needs, from the cached simulation. */
function statusLine(
  report: IslandReport,
  profile: IslandResourceProfile
): { text: string; tone: string } {
  if (report.state === 'flourishing')
    return { text: 'Flourishing: every bonus input is met.', tone: 'good' };
  const missingBonus: Partial<Record<ResourceType, number>> = {};
  for (const resource of RESOURCE_TYPES) {
    const want = profile.bonus[resource] ?? 0;
    if ((report.receivedBonus[resource] ?? 0) < want)
      missingBonus[resource] = want;
  }
  const bonusText = resourceList(missingBonus);
  if (report.operational) {
    const base = report.bootstrap
      ? 'Operational without inputs.'
      : 'Operational.';
    return {
      text: bonusText ? `${base} Bonus: ${bonusText}.` : base,
      tone: 'good',
    };
  }
  return {
    text: `Needs ${resourceList(report.unmet)} to work.`,
    tone: report.state === 'recovering' ? 'partial' : 'idle',
  };
}

const PAD_ORDER: readonly PortDirection[] = ['west', 'north', 'south', 'east'];
const PAD_ANGLE: Readonly<Record<PortDirection, number>> = {
  north: 0,
  east: 90,
  south: 180,
  west: 270,
};
const PAD_WORD: Readonly<Record<PortDirection, string>> = {
  north: 'up',
  east: 'right',
  south: 'down',
  west: 'left',
};

const MOBILE_QUERY = '(max-width: 720px)';

/**
 * Compact contextual island panel: a slim side card on wide screens and a
 * collapsible bottom sheet on phones (opens as a short peek).
 */
export class IslandInspector {
  readonly element: HTMLElement;
  private readonly body: HTMLElement;
  private island: IslandState | null = null;
  private expanded = true;
  /** Phone sheet dragged up to most of the screen. */
  private full = false;
  /** Which of the two pages is showing. Every new selection and every reopening starts on the actions page. */
  private page: 'actions' | 'info' = 'actions';
  private track: HTMLElement | null = null;
  private fitTimer: number | undefined;
  /** Height of the collapsed sheet (measured when it is shown that way). */
  private peekHeight = 110;
  private readonly resizeObserver: ResizeObserver;
  private readonly media = window.matchMedia(MOBILE_QUERY);
  /**
   * Phones with radial controls: the inspector is only the on-demand information panel. It opens on the information
   * page, and Back or Close dismiss it (the selection and the radial controls stay).
   */
  private infoOnly = false;

  constructor(private readonly callbacks: InspectorCallbacks) {
    this.body = h('div', { class: 'inspector-body' });
    this.element = h(
      'aside',
      {
        class: 'inspector panel',
        attrs: {
          'aria-live': 'polite',
          'aria-label': 'Island inspector',
          hidden: '',
        },
      },
      [this.body]
    );
    this.resizeObserver = new ResizeObserver(() =>
      this.callbacks.onLayoutChange()
    );
    this.resizeObserver.observe(this.element);
    this.media.addEventListener('change', this.onMedia);
  }

  private readonly onMedia = (): void => {
    if (this.island) this.render();
  };

  setInfoOnly(infoOnly: boolean): void {
    this.infoOnly = infoOnly;
  }

  /** Radial mode: opens straight on the information page (no slide through the actions page). */
  showInfo(island: IslandState): void {
    this.infoOnly = true;
    this.page = 'info';
    this.setSheet(true, false);
    this.island = island;
    this.element.hidden = false;
    this.render();
    this.callbacks.onPageChange('info');
    const back = this.body.querySelector('.inspector-back');
    if (back instanceof HTMLElement) back.focus({ preventScroll: true });
  }

  /** Closes the information panel of the radial mode, leaving the island selected. */
  dismissInfo(): void {
    if (!this.island) return;
    const wasInfo = this.page === 'info';
    this.page = 'actions';
    this.island = null;
    this.element.hidden = true;
    this.callbacks.onLayoutChange();
    if (wasInfo) this.callbacks.onPageChange('actions');
  }

  get isOpen(): boolean {
    return this.island !== null && !this.element.hidden;
  }

  get currentIslandId(): string | null {
    return this.island?.id ?? null;
  }

  show(island: IslandState | null): void {
    const opening = island !== null && this.island === null;
    if (!island || this.island?.id !== island.id) {
      // A new selection (or a reopened inspector) starts on the actions page at the compact default height.
      this.page = 'actions';
      if (island) this.setSheet(true, false);
    }
    this.island = island;
    if (!island) {
      this.element.hidden = true;
      this.callbacks.onLayoutChange();
      return;
    }
    // On phones the sheet opens as a peek so the board stays visible.
    if (opening) this.setSheet(true, false);
    this.element.hidden = false;
    this.render();
  }

  /** Re-renders live values (restoration / port status) for the shown island. */
  refresh(): void {
    if (this.island) this.render();
  }

  private setExpanded(expanded: boolean): void {
    this.expanded = expanded;
    this.element.classList.toggle('is-collapsed', !expanded);
  }

  private portRow(island: IslandState, port: PortSpec): HTMLElement {
    const info = RESOURCE_INFO[port.resource];
    const facing = worldDirectionOf(port, island.rotation);
    const profile = this.callbacks.getResourceStatus(island.id)?.profile;
    const optional =
      port.flow !== 'output' &&
      profile !== undefined &&
      (profile.requires[port.resource] ?? 0) === 0 &&
      (profile.bonus[port.resource] ?? 0) > 0;
    return h(
      'li',
      {
        class: `port-row status-${port.status}`,
        attrs: {
          title: `${info.label} · faces ${facing} · ${STATUS_LABELS[port.status]}${optional ? ' · bonus' : ''}`,
        },
      },
      [
        resourceIcon(port.resource),
        h('span', { class: 'port-name' }, [
          info.label,
          optional ? h('span', { class: 'bonus-tag', text: 'bonus' }) : null,
        ]),
        h('span', {
          class: 'port-dir',
          text: DIRECTION_SHORT[facing],
          attrs: { 'aria-label': `faces ${facing}` },
        }),
        h(
          'span',
          {
            class: 'port-status',
            attrs: { 'aria-label': STATUS_LABELS[port.status] },
          },
          [
            h('span', {
              class: 'status-dot',
              attrs: { 'aria-hidden': 'true' },
            }),
            h('span', {
              class: 'status-text',
              text: STATUS_LABELS[port.status],
            }),
          ]
        ),
      ]
    );
  }

  private portGroup(
    island: IslandState,
    label: string,
    glyph: string,
    ports: PortSpec[]
  ): HTMLElement | null {
    if (ports.length === 0) return null;
    return h('section', { class: 'port-group' }, [
      h('h3', {}, [
        h('span', {
          class: 'flow-glyph',
          text: glyph,
          attrs: { 'aria-hidden': 'true' },
        }),
        h('span', { text: label }),
      ]),
      h(
        'ul',
        { class: 'port-list' },
        ports.map((port) => this.portRow(island, port))
      ),
    ]);
  }

  // ------------------------------------------------------------ shared controls
  private closeButton(): HTMLButtonElement {
    const close = h(
      'button',
      {
        class: 'icon-button ghost inspector-close',
        attrs: {
          type: 'button',
          'aria-label': 'Close inspector',
          title: 'Close (Esc)',
        },
      },
      [icon('close')]
    );
    close.addEventListener('click', () => (this.infoOnly ? this.dismissInfo() : this.callbacks.onClose()));
    return close;
  }

  private movePad(
    island: IslandState,
    moves: readonly MoveOption[],
    canAct: boolean
  ): HTMLElement {
    return h(
      'div',
      {
        class: 'pad',
        attrs: { role: 'group', 'aria-label': `Move ${island.name}` },
      },
      PAD_ORDER.map((direction) => {
        const legal =
          canAct && moves.some((move) => move.direction === direction);
        const arrow = icon('arrow');
        arrow.style.transform = `rotate(${PAD_ANGLE[direction]}deg)`;
        const button = h(
          'button',
          {
            class: `pad-btn pad-${direction}`,
            attrs: {
              type: 'button',
              'aria-label': `Move ${PAD_WORD[direction]}`,
              title: legal
                ? `Move ${PAD_WORD[direction]}`
                : `Cannot move ${PAD_WORD[direction]}`,
              ...(legal ? {} : { 'aria-disabled': 'true', disabled: '' }),
            },
          },
          [arrow]
        );
        button.addEventListener('click', () =>
          this.callbacks.onMove(island.id, direction)
        );
        return button;
      })
    );
  }

  private turnButton(
    island: IslandState,
    direction: TurnDirection,
    canAct: boolean
  ): HTMLButtonElement {
    const ccw = direction === 'anticlockwise';
    const label = ccw ? 'Turn anticlockwise' : 'Turn clockwise';
    const button = h(
      'button',
      {
        class: `action turn-btn ${ccw ? 'turn-ccw' : 'turn-cw'}`,
        attrs: {
          type: 'button',
          'aria-label': label,
          title: `${label} (${ccw ? 'Q' : 'E'})`,
          ...(canAct ? {} : { disabled: '' }),
        },
      },
      [
        icon(ccw ? 'rotateCcw' : 'rotate'),
        h('span', { text: ccw ? 'Left' : 'Right' }),
      ]
    );
    button.addEventListener('click', () =>
      this.callbacks.onRotate(island.id, direction)
    );
    return button;
  }

  private focusButton(island: IslandState, label?: string): HTMLButtonElement {
    const focus = h(
      'button',
      {
        class: 'action focus-btn',
        attrs: {
          type: 'button',
          'aria-label': 'Focus camera on island',
          title: 'Focus camera (F)',
        },
      },
      [icon('focus'), ...(label ? [h('span', { text: label })] : [])]
    );
    focus.addEventListener('click', () => this.callbacks.onFocus(island.id));
    return focus;
  }

  private visitButtons(island: IslandState): {
    tour: HTMLButtonElement;
    walk: HTMLButtonElement;
  } {
    const tour = h(
      'button',
      {
        class: 'action primary explore-entry',
        attrs: {
          type: 'button',
          'aria-label': `Guided tour of ${island.name}`,
        },
      },
      [icon('globe'), h('span', { text: 'Guided tour' })]
    );
    tour.addEventListener('click', () => this.callbacks.onTour(island.id));
    const walk = h(
      'button',
      {
        class: 'action explore-entry',
        attrs: {
          type: 'button',
          'aria-label': `Explore ${island.name} on foot`,
        },
      },
      [icon('person'), h('span', { text: 'Explore island' })]
    );
    walk.addEventListener('click', () => this.callbacks.onExplore(island.id));
    return { tour, walk };
  }

  private hintFor(
    island: IslandState,
    moves: readonly MoveOption[],
    canAct: boolean,
    restored: boolean
  ): string {
    return restored
      ? 'Civilization restored. Explore your world.'
      : !canAct
        ? 'No moves left. Undo or reset to keep playing.'
        : moves.length > 0
          ? `Tap a glowing cell to move ${island.name}, or turn it.`
          : `${island.name} is boxed in. Turn it, or move a neighbour first.`;
  }

  private render(): void {
    const island = this.island;
    if (!island) return;
    const sheet = this.media.matches;
    // Phones get the same content as the desktop panel, in a bottom sheet with a draggable handle.
    this.element.classList.add('is-desktop');
    this.element.classList.toggle('is-sheet', sheet);
    if (sheet) {
      const fractions = this.sheetFractions();
      this.element.style.setProperty('--sheet-half', `${fractions.half * 100}%`);
      this.element.style.setProperty('--sheet-full', `${fractions.full * 100}%`);
    }
    this.renderDesktop(island, sheet);
    requestAnimationFrame(() => this.callbacks.onLayoutChange());
  }

  // ------------------------------------------------------------ desktop
  private resourceRows(
    lines: readonly ResourceLine[],
    kind: 'required' | 'bonus' | 'production'
  ): HTMLElement {
    return h(
      'ul',
      { class: 'res-list' },
      lines.map((line) => {
        const info = RESOURCE_INFO[line.resource];
        const word =
          kind === 'production'
            ? line.met
              ? line.current > 0
                ? `Producing · ${line.current} supplied`
                : 'Producing'
              : 'Offline'
            : line.met
              ? 'Received'
              : kind === 'bonus'
                ? 'Not yet'
                : 'Missing';
        const tone =
          kind === 'production'
            ? line.met
              ? 'met'
              : 'idle'
            : line.met
              ? 'met'
              : kind === 'bonus'
                ? 'idle'
                : 'unmet';
        return h(
          'li',
          {
            class: `res-row tone-${tone}`,
            attrs: { title: `${info.label}: ${word}` },
          },
          [
            resourceIcon(line.resource),
            h('span', { class: 'res-name', text: info.label }),
            h('span', {
              class: 'res-qty',
              text:
                kind === 'production'
                  ? `${line.amount} per turn`
                  : kind === 'required'
                    ? `${line.current}/${line.amount}`
                    : `${line.current}/${line.amount}`,
            }),
            h('span', { class: 'res-state' }, [
              h('span', {
                class: 'status-dot',
                attrs: { 'aria-hidden': 'true' },
              }),
              h('span', { text: word }),
            ]),
          ]
        );
      })
    );
  }

  private deskSection(
    id: string,
    title: string,
    children: readonly (Node | null)[],
    note?: string
  ): HTMLElement {
    return h('section', { class: `insp-sec insp-${id}` }, [
      h('h3', { class: 'insp-title', text: title }),
      ...(note ? [h('p', { class: 'insp-note', text: note })] : []),
      ...children,
    ]);
  }

  private renderDesktop(island: IslandState, sheet = false): void {
    const def = ARCHETYPE_DEFINITIONS[island.archetype];
    const stateIndex = RESTORATION_STATES.indexOf(island.restoration);
    const moves = this.callbacks.getMoves(island.id);
    const canAct = this.callbacks.canAct();
    const restored = this.callbacks.isRestored();
    const resource = this.callbacks.getResourceStatus(island.id);
    const status = resource
      ? statusLine(resource.report, resource.profile)
      : null;
    const resources = resource
      ? inspectorResources(resource.profile, resource.report)
      : null;
    const sections = inspectorSections(resources, { restored, canAct });
    const controls = inspectorControls({ restored, canAct });

    // Sticky header: emblem, district, name and the close button always stay in view.
    const back = h('button', { class: 'icon-button ghost inspector-back', attrs: { type: 'button', 'aria-label': `Back to ${island.name} actions`, title: 'Back' } }, [icon('back')]);
    back.addEventListener('click', () => (this.infoOnly ? this.dismissInfo() : this.setPage('actions')));
    const header = h('header', { class: 'inspector-header desk-head' }, [
      back,
      h('div', { class: `inspector-emblem emblem-${island.archetype}` }, [
        archetypeIcon(island.archetype),
      ]),
      h('div', { class: 'inspector-titles' }, [
        h('p', { class: 'eyebrow', text: def.title }),
        h('h2', { class: 'inspector-name', text: island.name }),
      ]),
      ...(sheet ? this.sheetButtons() : []),
      this.closeButton(),
    ]);

    const track = h(
      'ol',
      {
        class: 'state-track desk-track',
        attrs: {
          'aria-label': `Restoration: ${STATE_LABELS[island.restoration]}`,
        },
      },
      RESTORATION_STATES.map((state, index) =>
        h(
          'li',
          {
            class: `state-step${index < stateIndex ? ' is-past' : ''}${index === stateIndex ? ' is-current' : ''}`,
            attrs: index === stateIndex ? { 'aria-current': 'step' } : {},
          },
          [
            h('span', { class: 'step-bar', attrs: { 'aria-hidden': 'true' } }),
            h('span', { class: 'step-name', text: STATE_LABELS[state] }),
          ]
        )
      )
    );
    const hint = this.hintFor(island, moves, canAct, restored);
    const statusBlock = h('section', { class: 'insp-sec insp-status-block' }, [
      h('div', { class: 'section-head' }, [
        h('h3', { class: 'insp-title', text: 'Restoration' }),
        h('span', {
          class: `state-chip state-${island.restoration}`,
          text: STATE_LABELS[island.restoration],
        }),
      ]),
      track,
      status
        ? h('p', {
            class: `inspector-status tone-${status.tone}`,
            text: status.text,
          })
        : null,
      h('p', { class: 'inspector-purpose', text: def.purpose }),
    ]);

    const required =
      resources && resources.required.length > 0
        ? this.deskSection(
            'required',
            'Required resources',
            [this.resourceRows(resources.required, 'required')],
            'All of these must arrive for the island to work.'
          )
        : null;
    const bonus =
      resources && resources.bonus.length > 0
        ? this.deskSection(
            'bonus',
            'Bonus resources',
            [this.resourceRows(resources.bonus, 'bonus')],
            'Optional. Meeting every bonus makes a working island flourish.'
          )
        : null;
    const production =
      resources && resources.production.length > 0
        ? this.deskSection(
            'production',
            'Resource production',
            [this.resourceRows(resources.production, 'production')],
            resources.bootstrap
              ? 'Produces without any inputs.'
              : 'Produced while the island is operational.'
          )
        : null;

    const inputs = island.ports.filter((port) => port.flow === 'input');
    const outputs = island.ports.filter((port) => port.flow === 'output');
    const shared = island.ports.filter((port) => port.flow === 'bidirectional');
    const connections = this.deskSection(
      'connections',
      'Connections',
      [
        this.portGroup(island, 'Needs', '\u2198', inputs),
        this.portGroup(island, 'Supplies', '\u2197', outputs),
        this.portGroup(island, 'Exchanges', '\u21c4', shared),
      ],
      'Each port faces the direction shown after the island is turned.'
    );

    const puzzleControls = controls.showPuzzleControls
      ? this.deskSection('controls', 'Move and turn', [
          h('p', {
            class: `inspector-hint${canAct ? '' : ' is-warn'}`,
            text: hint,
          }),
          h('div', { class: 'control-row' }, [
            h('span', { class: 'control-label', text: 'Move' }),
            this.movePad(island, moves, canAct),
          ]),
          h('div', { class: 'control-row' }, [
            h('span', { class: 'control-label', text: 'Turn' }),
            h('div', { class: 'turn-pair' }, [
              this.turnButton(island, 'anticlockwise', canAct),
              this.turnButton(island, 'clockwise', canAct),
            ]),
          ]),
        ])
      : null;

    const { tour, walk } = this.visitButtons(island);
    const visit = this.deskSection('visit', 'Visit', [
      restored
        ? h('p', { class: 'inspector-hint is-restored', text: hint })
        : null,
      h('div', { class: 'visit-grid' }, [
        tour,
        walk,
        this.focusButton(island, 'Focus camera'),
      ]),
    ]);
    const about = this.deskSection('about', 'About this island', [
      h('p', { class: 'insp-about', text: def.description }),
    ]);

    // `inspectorSections` is the single source of truth for what exists, in order.
    const parts: Readonly<Record<InspectorSectionId, HTMLElement | null>> = {
      status: statusBlock,
      required,
      bonus,
      production,
      connections,
      controls: puzzleControls,
      visit,
      about,
    };
    // Two pages in one card: actions first, information one slide to the right. Both live in the same viewport.
    const layout = inspectorPages(sections);
    // Essential requirements first (live simulation data); a compact operational line once they are all met.
    const essential = this.essentialBlock(resources, status);
    const actionsPage = h('div', { class: 'inspector-scroll desk-scroll insp-page insp-page-actions' }, [essential, ...layout.actions.map((id) => parts[id])]);
    const infoPage = h('div', { class: 'inspector-scroll desk-scroll insp-page insp-page-info' }, layout.info.map((id) => parts[id]));
    const scroll = h('div', { class: 'insp-pages' }, [actionsPage, infoPage]);
    this.track = scroll;
    this.applyPage(false);
    if (!sheet) {
      this.body.replaceChildren(header, scroll);
      return;
    }
    // Compact strip shown while the sheet is collapsed: state and port glyphs.
    const peek = h('div', { class: 'inspector-peek', attrs: { 'aria-hidden': 'true' } }, [
      h('span', { class: `state-chip state-${island.restoration}`, text: STATE_LABELS[island.restoration] }),
      h('span', { class: 'peek-ports' }, island.ports.map((port) => resourceIcon(port.resource))),
    ]);
    this.body.replaceChildren(this.sheetHandle(), header, peek, scroll);
    if (!this.expanded) requestAnimationFrame(() => (this.peekHeight = this.element.getBoundingClientRect().height || this.peekHeight));
  }

  /** Slides between the pages inside the same card (the CSS transition does the 220 ms slide; reduced motion makes it instant). */
  private setPage(page: 'actions' | 'info'): void {
    if (this.page === page) return;
    this.page = page;
    this.applyPage(true);
    this.callbacks.onPageChange(page);
  }

  /** Opens the detailed page (the floating information button beside the island name). Never changes the sheet height. */
  openInfo(): void {
    if (this.island) this.setPage('info');
  }

  private essentialBlock(resources: ReturnType<typeof inspectorResources> | null, status: { text: string; tone: string } | null): HTMLElement | null {
    if (!resources) return null;
    const met = resources.required.every((line) => line.met);
    if (met) {
      return h('section', { class: 'insp-essential' }, [h('p', { class: 'insp-ready' }, [h('span', { class: 'status-dot', attrs: { 'aria-hidden': 'true' } }), h('span', { text: status?.tone === 'good' ? 'Operational · essentials supplied' : 'Essentials supplied' })])]);
    }
    return h('section', { class: 'insp-essential' }, [h('h3', { class: 'insp-title', text: 'Essential requirements' }), this.resourceRows(resources.required, 'required')]);
  }

  private applyPage(focus: boolean): void {
    const info = this.page === 'info';
    this.element.classList.toggle('is-info', info);
    const viewport = this.track;
    if (!viewport) return;
    viewport.classList.toggle('is-info', info);
    // Page 1 sizes the card on its own (compact); the information page counts again as soon as it slides in.
    if (this.fitTimer !== undefined) window.clearTimeout(this.fitTimer);
    if (info) viewport.classList.remove('fit-actions');
    else if (focus) this.fitTimer = window.setTimeout(() => viewport.classList.add('fit-actions'), 240);
    else viewport.classList.add('fit-actions');
    const pages: readonly [string, boolean][] = [['.insp-page-actions', !info], ['.insp-page-info', info]];
    for (const [selector, active] of pages) {
      const element = viewport.querySelector(selector);
      if (!(element instanceof HTMLElement)) continue;
      element.toggleAttribute('inert', !active);
      element.setAttribute('aria-hidden', String(!active));
      if (active && focus) element.scrollTop = 0;
    }
    if (!focus) return;
    // Keep keyboard users oriented: focus lands on Back, or on Close once the actions page returns.
    const target = info ? this.body.querySelector('.inspector-back') : this.body.querySelector('.inspector-close');
    if (target instanceof HTMLElement) target.focus({ preventScroll: true });
  }

  // ------------------------------------------------------------ phone bottom sheet
  /** Undo and reset sit in the sheet's header: the bottom controls are hidden while it is open. */
  private sheetButtons(): HTMLElement[] {
    const undo = h(
      'button',
      {
        class: 'icon-button ghost sheet-undo',
        attrs: {
          type: 'button',
          'aria-label': 'Undo last action',
          title: 'Undo last action',
          ...(this.callbacks.canUndo() ? {} : { disabled: '' }),
        },
      },
      [icon('undo')]
    );
    undo.addEventListener('click', () => this.callbacks.onUndo());
    const armed = this.callbacks.isRestartArmed();
    const restart = h(
      'button',
      {
        class: `icon-button ghost sheet-undo restart-button${armed ? ' is-armed' : ''}`,
        attrs: {
          type: 'button',
          'aria-label': armed ? 'Confirm reset puzzle' : 'Reset puzzle',
          title: armed ? 'Press again to reset' : 'Reset puzzle',
          ...(this.callbacks.canUndo() ? {} : { disabled: '' }),
        },
      },
      [icon('puzzle')]
    );
    restart.addEventListener('click', () => this.callbacks.onRestart());
    return [undo, restart];
  }

  /** The drag handle: drag up to open the sheet to most of the screen, down to close it; a tap toggles. */
  private sheetHandle(): HTMLElement {
    const handle = h('button', {
      class: 'sheet-handle',
      attrs: {
        type: 'button',
        'aria-expanded': String(this.expanded),
        'aria-label': this.expanded ? 'Collapse details' : 'Expand details',
      },
    });
    let pointer = -1;
    let startY = 0;
    let startHeight = 0;
    let moved = false;
    const hostHeight = (): number => {
      const parent = this.element.offsetParent;
      return parent instanceof HTMLElement ? parent.clientHeight : window.innerHeight;
    };
    handle.addEventListener('pointerdown', (event) => {
      pointer = event.pointerId;
      startY = event.clientY;
      startHeight = this.element.getBoundingClientRect().height;
      moved = false;
      handle.setPointerCapture(pointer);
    });
    handle.addEventListener('pointermove', (event) => {
      if (event.pointerId !== pointer) return;
      const dy = startY - event.clientY;
      if (!moved && Math.abs(dy) < 6) return;
      moved = true;
      this.element.classList.add('is-dragging');
      const height = Math.min(hostHeight() * this.sheetFractions().full, Math.max(64, startHeight + dy));
      this.element.style.height = `${height}px`;
      this.element.style.maxHeight = `${height}px`;
    });
    const finish = (event: PointerEvent): void => {
      if (event.pointerId !== pointer) return;
      pointer = -1;
      if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
      const current = this.element.getBoundingClientRect().height;
      this.element.classList.remove('is-dragging');
      this.element.style.height = '';
      this.element.style.maxHeight = '';
      if (!moved) {
        // A tap: peek <-> open; from the full height back to open.
        if (this.full) this.setSheet(true, false);
        else this.setSheet(!this.expanded, false);
      } else {
        // Snap to the nearest of peek, open and full.
        const host = hostHeight();
        const fractions = this.sheetFractions();
        const stops: readonly { expanded: boolean; full: boolean; height: number }[] = [
          { expanded: false, full: false, height: this.peekHeight },
          { expanded: true, full: false, height: host * fractions.half },
          { expanded: true, full: true, height: host * fractions.full },
        ];
        let best = stops[1];
        for (const stop of stops) if (best && Math.abs(stop.height - current) < Math.abs(best.height - current)) best = stop;
        if (best) this.setSheet(best.expanded, best.full);
      }
      this.render();
    };
    // Keyboard (Enter / Space) arrives as a click with no pointer: toggle the same way.
    handle.addEventListener('click', (event) => {
      if (event.detail !== 0) return;
      this.setSheet(this.full ? true : !this.expanded, false);
      this.render();
    });
    handle.addEventListener('pointerup', finish);
    handle.addEventListener('pointercancel', finish);
    return handle;
  }

  private setSheet(expanded: boolean, full: boolean): void {
    this.setExpanded(expanded);
    this.full = expanded && full;
    this.element.classList.toggle('is-full', this.full);
  }

  /** Open and full heights of the phone sheet as a share of the screen (short landscape screens get more). */
  private sheetFractions(): { half: number; full: number } {
    return window.matchMedia('(max-height: 460px)').matches ? { half: 0.7, full: 0.92 } : { half: 0.46, full: 0.85 };
  }

  dispose(): void {
    this.resizeObserver.disconnect();
    this.media.removeEventListener('change', this.onMedia);
  }
}
