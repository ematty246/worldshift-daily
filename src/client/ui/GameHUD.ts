import type { ScreenRect } from '../../shared/camera-framing';
import {
  getRemainingMoves,
  type TurnDirection,
} from '../../shared/puzzle-engine';
import {
  DIRECTION_OFFSETS,
  RESOURCE_INFO,
  RESOURCE_TYPES,
  type PortDirection,
} from '../../shared/resource-types';
import { canShowPuzzleClue, clueSnapshotMatches, contextualGameplayHint, shouldShowGameplayGuidance } from '../../shared/gameplay-hints';
import { historyToActions } from '../../shared/progress/progress';
import { ARCHETYPE_DEFINITIONS, GRID_SIZE } from '../../shared/world-layout';
import type { QualityPreference } from '../systems/PerformanceSystem';
import {
  PERIOD_LABELS,
  formatClock,
  parseEnvironmentTimeMode,
} from '../../shared/environment/time-of-day';
import type { EnvironmentState } from '../../shared/environment/environment-state';
import { parseWeatherMode } from '../../shared/weather/weather-types';
import { describeWeather } from '../../shared/weather/weather-hooks';
import type { WeatherState } from '../../shared/weather/weather-controller';
import type { SelectionSnapshot } from '../systems/SelectionSystem';
import type { MotionPreference, Preferences } from '../utils/preferences';
import type { WorldScene } from '../world/WorldScene';
import { archetypeIcon, h, icon, type IconName } from './dom';
import type { Feedback, GameController } from '../game/GameController';
import type {
  TutorialController,
  TutorialSnapshot,
} from '../game/TutorialController';
import { IslandInspector } from './IslandInspector';
import { FocusMode } from '../../shared/focus-mode';
import type { CameraRestore } from '../world/WorldCamera';
import { RadialControls, type ProjectedDisc, type RadialFit } from './RadialControls';
import { currentRadialMode, watchRadialMode } from './radial-mode';
import { TutorialCard } from './TutorialCard';
import { actionableMoves } from '../../shared/restoration-presentation';
import { OutcomeCard, type OutcomeNav } from './OutcomeCard';
import { ConfirmDialog } from './ConfirmDialog';
import { ModePanel } from './ModePanel';
import { ModalShell } from './ModalShell';
import { NavDrawer } from './NavDrawer';
import { createPanelHeader } from './PanelHeader';
import {
  OVERLAY_KINDS,
  OverlayState,
  type OverlayChange,
  type OverlayId,
} from '../../shared/ui/overlay-state';
import {
  classifyInput,
  helpSections,
  isSeparator,
  type HelpSection,
  type InputModality,
} from '../../shared/ui/input-mode';
import type { ModeController } from '../modes/ModeController';
import {
  TUTORIAL_LEAVE_COPY,
  type SwitchTarget,
} from '../../shared/modes/modes';
import { DailyHeader } from './DailyHeader';
import { DailyNotice } from './DailyNotice';
import type { DailyController } from '../daily/DailyController';
import { createResourceLegend } from './ResourceLegend';
import { ProfilePanel } from './ProfilePanel';
import type { PlayerController } from '../player/PlayerController';
import type { ProgressSync } from '../progress/ProgressSync';
import { SaveIndicator } from './SaveIndicator';
import { LeaderboardPanel } from './LeaderboardPanel';
import { AchievementToast } from './AchievementToast';
import type { AudioDirector } from '../audio/AudioDirector';
import {
  AUDIO_CHANNELS,
  AUDIO_CHANNEL_LABELS,
} from '../../shared/audio/audio-settings';
import type {
  AudioHudModel,
  AudioRuntimeReport,
} from '../../shared/audio/audio-hooks';
import { describeAudioState } from '../../shared/audio/audio-status';
import { CommunityPanel } from './CommunityPanel';
import { ShareDialog } from './ShareDialog';
import type { CommunityController } from '../player/CommunityController';
import type { CommunityResponse } from '../../shared/community/community';
import {
  buildShareMessage,
  safePostLink,
  type ShareInput,
} from '../../shared/community/share';
import { MOVE_BUDGET } from '../../shared/world-layout';
import { context } from '@devvit/web/client';
import type { StatsController } from '../player/StatsController';
import type { AchievementId } from '../../shared/stats/achievement-ids';
import {
  verificationView,
  type ResumeTarget,
} from '../../shared/progress/progress';
import { VictoryGate } from '../../shared/cinematic/victory';
import type { WorldEvent } from '../world/WorldStore';
import { ExplorationHUD } from './ExplorationHUD';
import type { OutcomeDetails } from './OutcomeCard';
import { InactivityClueTimer } from '../../shared/gameplay-timer';
import { accountFetch } from '../player/account-fetch';

type PopoverName = OverlayId;

/** Help and the resource legend: small panels that dock above the bottom toolbar. */
type DockedName = 'help' | 'legend';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export type HUDCallbacks = {
  readonly onReplayIntro: () => void;
  readonly onReplayQuickStart: () => void;
  readonly onReplayFullTutorial: () => void;
  readonly onWelcomeChoice: (choice: 'quick' | 'full' | 'skip') => void;
  /** Present only in developer-preview builds; production builds pass null. */
  readonly onToggleDev: (() => void) | null;
};

const MOBILE_QUERY = '(max-width: 720px)';

function iconButton(
  name: IconName,
  label: string,
  extraClass = ''
): HTMLButtonElement {
  return h(
    'button',
    {
      class: `icon-button ${extraClass}`.trim(),
      attrs: { type: 'button', 'aria-label': label, title: label },
    },
    [icon(name)]
  );
}

/**
 * Game-first heads-up display: wordmark, move budget, restoration preview,
 * inspector, legend, help, settings, a 3×3 island compass and the floating
 * island name tag.
 */
export class GameHUD {
  readonly element: HTMLElement;
  private readonly inspector: IslandInspector;
  /** Which surface is open: a centred modal, the navigation drawer or one docked panel. Only one at a time. */
  private readonly overlay = new OverlayState();
  private readonly modal: ModalShell;
  private readonly drawer: NavDrawer;
  private readonly docked = new Map<
    DockedName,
    { panel: HTMLElement; trigger: HTMLButtonElement }
  >();
  private helpBody: HTMLElement | null = null;
  /** What the player used last (hybrid devices order the Help controls by it). */
  private lastModality: InputModality = null;
  private readonly compassButtons = new Map<string, HTMLButtonElement>();
  private readonly tag: HTMLElement;
  private readonly tagName: HTMLElement;
  private readonly tagKind: HTMLElement;
  /** Round information button beside the floating island name (selected island only). */
  private readonly tagInfo: HTMLButtonElement;
  private readonly meterFill: SVGCircleElement;
  private readonly meterValue: HTMLElement;
  private readonly toastEl: HTMLElement;
  private readonly cleanups: (() => void)[] = [];
  private toastTimer = 0;
  private readonly contextualHint: HTMLElement;
  private readonly contextualHintText: HTMLElement;
  private readonly contextualHintLabel: HTMLElement;
  private contextualHintDismissed = false;
  private contextualHintOverride: string | null = null;
  private contextualHintTimer = 0;
  private flowHintShown = false;
  private readonly clueButton: HTMLButtonElement;
  private readonly clueTimer = new InactivityClueTimer(
    (callback, delay) => window.setTimeout(callback, delay),
    (handle) => window.clearTimeout(handle),
  );
  private clueRequestId = 0;
  private clueActive = false;
  private readonly clueUnavailableText = 'Puzzle clues are temporarily unavailable. Keep playing.';
  private meterTimer = 0;
  /** Percentage on the meter; follows the simulation once the cascade wave has played. */
  private shownPercent = 0;
  private readonly outcomeCard: OutcomeCard;
  private readonly dailyHeader: DailyHeader;
  private readonly dailyNotice: DailyNotice;
  private readonly modePanel: ModePanel;
  private readonly confirmDialog: ConfirmDialog;
  private readonly profilePanel: ProfilePanel;
  private readonly saveIndicator: SaveIndicator;
  private readonly leaderboardPanel: LeaderboardPanel;
  private readonly achievementToast: AchievementToast;
  private readonly communityPanel: CommunityPanel;
  private readonly shareDialog: ShareDialog;
  /** The score of the player's verified entry last seen: a change means the standings moved. */
  private lastEntryScore: number | null = null;
  private conflictOpen = false;
  private outcomeTimer = 0;
  private percentTimer = 0;
  private snapshot: SelectionSnapshot = {
    hovered: null,
    selected: null,
    focused: null,
  };
  private readonly projected = { x: 0, y: 0, visible: false };
  private readonly layoutParts: {
    brand: HTMLElement;
    stats: HTMLElement;
    cluster: HTMLElement;
    compass: HTMLElement;
  };
  private readonly layoutObserver: ResizeObserver;
  private readonly mobile = window.matchMedia(MOBILE_QUERY);
  private layoutFrame = 0;
  private readonly movesEl: HTMLElement;
  private readonly movesValue: HTMLElement;
  private readonly movesLabel: HTMLElement;
  private readonly pipEls: HTMLElement[];
  private readonly undoButton: HTMLButtonElement;
  private readonly restartButton: HTMLButtonElement;
  private readonly tutorialCard: TutorialCard;
  private readonly radial: RadialControls;
  /** Phones: Focus Camera mode (ring hidden, island framed, exit button shown). */
  private readonly focusMode = new FocusMode<CameraRestore>();
  private readonly focusExit: HTMLButtonElement;
  /** Phones: floating controls around the selected island replace the automatic bottom sheet. */
  private radialMode = currentRadialMode();
  private readonly disc: ProjectedDisc = { x: 0, y: 0, radius: 0, visible: false, width: 0, height: 0 };
  /** Page position of the HUD: the origin of the menu's coordinates (set whenever the layout is measured). */
  private readonly overlayOrigin = { left: 0, top: 0 };
  private resetArmed = false;
  private resetTimer = 0;
  /** Phase 7E: plays the restoration cinematic once per legitimate completion. */
  private readonly victoryGate: VictoryGate;
  private readonly explorationHud: ExplorationHUD;
  /** Result card waiting for the cinematic (shown when it ends or is skipped). */
  private pendingCard: OutcomeDetails | null = null;
  private lastCard: OutcomeDetails | null = null;

  constructor(
    root: HTMLElement,
    private readonly world: WorldScene,
    private readonly prefs: Preferences,
    private readonly callbacks: HUDCallbacks,
    private readonly game: GameController,
    private readonly tutorial: TutorialController,
    private readonly daily: DailyController,
    private readonly modes: ModeController,
    private readonly player: PlayerController,
    private readonly progress: ProgressSync,
    private readonly playerStats: StatsController,
    communityData: CommunityController,
    private readonly audio: AudioDirector
  ) {
    // ---- Top bar ----
    const wordmark = h(
      'div',
      { class: 'wordmark', attrs: { 'aria-label': 'WorldShift Daily' } },
      [
        h('span', { class: 'wm-world', text: 'World' }),
        h('span', { class: 'wm-shift', text: 'Shift' }),
        h('span', { class: 'wm-daily', text: 'Daily' }),
      ]
    );

    const budget = world.store.puzzle.moveBudget;
    this.pipEls = Array.from({ length: budget }, () =>
      h('span', { class: 'pip' })
    );
    const pips = h(
      'div',
      { class: 'move-pips', attrs: { 'aria-hidden': 'true' } },
      this.pipEls
    );
    this.movesValue = h('span', { class: 'stat-value', text: String(budget) });
    this.movesLabel = h('span', { class: 'stat-label', text: 'Moves' });
    this.clueButton = h('button', {
      class: 'clue-button',
      text: 'Clue',
      attrs: { type: 'button', hidden: '', 'aria-label': 'Show a puzzle clue' },
    }, [icon('lightbulb')]);
    this.clueButton.addEventListener('click', () => void this.requestPuzzleClue());
    this.movesEl = h(
      'div',
      {
        class: 'stat moves',
        attrs: { role: 'group', 'aria-label': `${budget} moves left` },
      },
      [
        this.movesValue,
        h('div', { class: 'stat-text' }, [this.movesLabel, pips]),
      ]
    );
    const moves = this.movesEl;

    const svgNs = 'http://www.w3.org/2000/svg';
    const meterSvg = document.createElementNS(svgNs, 'svg');
    meterSvg.setAttribute('viewBox', '0 0 36 36');
    meterSvg.setAttribute('class', 'meter-ring');
    meterSvg.setAttribute('aria-hidden', 'true');
    const track = document.createElementNS(svgNs, 'circle');
    track.setAttribute('cx', '18');
    track.setAttribute('cy', '18');
    track.setAttribute('r', '15');
    track.setAttribute('class', 'meter-track');
    this.meterFill = document.createElementNS(svgNs, 'circle');
    this.meterFill.setAttribute('cx', '18');
    this.meterFill.setAttribute('cy', '18');
    this.meterFill.setAttribute('r', '15');
    this.meterFill.setAttribute('class', 'meter-fill');
    this.meterFill.setAttribute('pathLength', '100');
    meterSvg.append(track, this.meterFill);
    this.meterValue = h('span', { class: 'meter-value', text: '0%' });
    meterSvg.setAttribute('role', 'presentation');
    const restoration = h(
      'div',
      {
        class: 'stat restoration',
        attrs: { role: 'group', 'aria-label': 'World restoration (preview)' },
      },
      [
        h('div', { class: 'meter' }, [meterSvg, this.meterValue]),
        h('div', { class: 'stat-text' }, [
          h('span', { class: 'stat-label', text: 'Restored' }),
        ]),
      ]
    );

    const settingsButton = iconButton(
      'settings',
      'Settings',
      'settings-button'
    );
    this.profilePanel = new ProfilePanel(player, playerStats);
    this.achievementToast = new AchievementToast(() => this.openProfile());
    this.communityPanel = new CommunityPanel(communityData, (data) =>
      this.shareFromCommunity(data)
    );
    this.shareDialog = new ShareDialog();
    this.leaderboardPanel = new LeaderboardPanel();
    this.confirmDialog = new ConfirmDialog();
    this.dailyHeader = new DailyHeader(
      this.daily,
      this.modes,
      () => void this.enterMode({ mode: 'daily' })
    );
    this.modePanel = new ModePanel({
      modes: this.modes,
      daily: this.daily,
      confirm: (message) => this.confirmDialog.ask(message),
      tutorialActive: () => this.tutorial.active,
      confirmLeaveTutorial: () => this.confirmLeaveTutorial(),
      endTutorial: () => this.tutorial.stop(),
      close: () => this.closePopovers(),
      toast: (message, tone) => this.toast(message, tone),
      savingEnabled: () => this.progress.isEnabled,
    });
    this.saveIndicator = new SaveIndicator(
      this.progress,
      () => void this.resolveConflict()
    );
    this.dailyHeader.appendMeta(this.saveIndicator.element);
    const brand = h('div', { class: 'brand' }, [
      this.dailyHeader.trigger,
      h('div', { class: 'brand-text' }, [wordmark, this.dailyHeader.element]),
    ]);
    const stats = h('div', { class: 'hud-stats panel' }, [
      moves,
      h('span', { class: 'divider', attrs: { 'aria-hidden': 'true' } }),
      restoration,
      this.leaderboardPanel.button,
      this.communityPanel.button,
      this.profilePanel.button,
      settingsButton,
    ]);
    const top = h('header', { class: 'hud-top' }, [brand, stats]);

    // ---- Bottom controls ----
    const resetButton = iconButton('reset', 'Reset camera (R)');
    const legendButton = iconButton('legend', 'Resource legend (L)');
    const helpButton = iconButton('help', 'How to play (H)');
    const hint = h('p', { class: 'hint', attrs: { id: 'controls-hint' } }, [
      h('span', {
        class: 'hint-mouse',
        text: 'Drag to orbit · Click an island',
      }),
      h('span', { class: 'hint-touch', text: 'Drag to orbit · Tap an island' }),
    ]);
    const compass = this.buildCompass();
    this.undoButton = iconButton('undo', 'Undo last action (U)');
    this.restartButton = iconButton('puzzle', 'Reset puzzle', 'restart-button');
    const clusterButtons: HTMLElement[] = [
      this.undoButton,
      this.restartButton,
      h('span', { class: 'cluster-divider', attrs: { 'aria-hidden': 'true' } }),
      resetButton,
      legendButton,
      helpButton,
    ];
    const onToggleDev = this.callbacks.onToggleDev;
    if (onToggleDev) {
      // Developer-preview builds only: an explicit, visible control (no hidden gestures).
      const devButton = h('button', {
        class: 'icon-button dev-toggle',
        text: 'DEV',
        attrs: {
          type: 'button',
          'aria-label': 'Developer preview',
          title: 'Developer preview (dev builds only)',
        },
      });
      devButton.addEventListener('click', () => onToggleDev());
      clusterButtons.push(devButton);
    }
    const cluster = h(
      'div',
      { class: 'control-cluster panel' },
      clusterButtons
    );
    const bottom = h('footer', { class: 'hud-bottom' }, [
      cluster,
      hint,
      compass,
    ]);

    // ---- Panels: centred modals, the navigation drawer, and the small docked Help / Legend ----
    const reducedMotion = (): boolean => this.prefs.reducedMotion;
    const settingsPanel = this.buildSettings();
    const legendPanel = h(
      'section',
      {
        class: 'popover panel legend-popover',
        attrs: { 'aria-label': 'Resource legend', hidden: '', tabindex: '-1' },
      },
      [
        createPanelHeader('Resource legend', () => this.closePopovers())
          .element,
        h('div', { class: 'popover-body' }, [createResourceLegend()]),
      ]
    );
    const helpPanel = this.buildHelp();
    this.registerDocked('legend', legendPanel, legendButton);
    this.registerDocked('help', helpPanel, helpButton);

    this.modal = new ModalShell({
      reducedMotion,
      onChange: (openId) => {
        // Closed from inside the shell (X, backdrop or Escape): bring the overlay state and the layout back in step.
        if (openId === null && this.overlay.kind === 'modal')
          this.overlay.hide();
        this.element.classList.toggle('has-modal', openId !== null);
        this.refreshContextualHint();
      },
    });
    const welcomeTrigger = h('button', { class: 'welcome-modal-trigger', text: 'Welcome options', attrs: { type: 'button' } });
    const modals: readonly {
      id: OverlayId;
      title: string;
      content: HTMLElement;
      trigger: HTMLButtonElement;
      innerScroll?: boolean;
    }[] = [
      {
        id: 'leaderboard',
        title: 'Leaderboard',
        content: this.leaderboardPanel.element,
        trigger: this.leaderboardPanel.button,
        innerScroll: true,
      },
      {
        id: 'community',
        title: 'Community restoration',
        content: this.communityPanel.element,
        trigger: this.communityPanel.button,
      },
      {
        id: 'profile',
        title: 'Your profile',
        content: this.profilePanel.element,
        trigger: this.profilePanel.button,
      },
      {
        id: 'settings',
        title: 'Settings',
        content: settingsPanel,
        trigger: settingsButton,
      },
      {
        id: 'welcome',
        title: 'Welcome to WorldShift Daily',
        content: this.buildWelcome(),
        trigger: welcomeTrigger,
      },
    ];
    for (const spec of modals) {
      this.modal.register(spec);
      spec.trigger.addEventListener('click', () => this.togglePopover(spec.id));
    }
    this.drawer = new NavDrawer({
      id: 'game-menu',
      title: 'Game modes',
      content: this.modePanel.element,
      trigger: this.dailyHeader.trigger,
      reducedMotion,
      onChange: (open) => {
        if (!open && this.overlay.open === 'modes') this.overlay.hide();
        this.element.classList.toggle('has-drawer', open);
      },
    });
    this.dailyHeader.trigger.addEventListener('click', () =>
      this.togglePopover('modes')
    );

    resetButton.addEventListener('click', () => {
      // Reset Camera ends Focus Camera mode (the ring returns) and shows the whole board.
      this.leaveFocus(false);
      this.world.selection.releaseFocus();
      // On a phone the island sheet covers a good part of the board: Reset Camera shows the whole civilization.
      if (!this.radialMode && (this.mobile.matches || window.matchMedia('(pointer: coarse)').matches) && this.world.selection.getSelected()) this.world.selection.clear();
      this.world.camera.reset(this.prefs.reducedMotion);
    });

    // ---- Inspector, name tag, toast ----
    this.inspector = new IslandInspector({
      onClose: () => this.world.selection.clear(),
      onFocus: (id) => this.world.selection.focus(id),
      onLayoutChange: () => this.requestLayout(),
      onPageChange: (page) => (page === 'info' ? this.tutorial.onInfoOpened() : this.tutorial.onInfoClosed()),
      onMove: (id, direction) => this.moveIsland(id, direction),
      onRotate: (id, turn) => this.game.rotate(id, turn),
      getMoves: (id) =>
        actionableMoves(
          this.game.state,
          this.world.store.evaluation.outcome,
          id
        ),
      canAct: () => this.game.canAct(),
      isRestored: () => this.game.isRestored(),
      onUndo: () => this.game.undo(),
      canUndo: () => this.game.state.history.length > 0,
      onRestart: () => this.onRestartClick(),
      isRestartArmed: () => this.resetArmed,
      onTour: (id) => this.startTour(id),
      onExplore: (id) => this.startExplore(id),
      getResourceStatus: (id) => {
        const report = this.world.store.evaluation.simulation.islands.find(
          (r) => r.islandId === id
        );
        const island = this.world.store.getIsland(id);
        return report && island
          ? {
              report,
              profile: this.world.store.resources.islands[island.archetype],
            }
          : null;
      },
    });
    this.tutorialCard = new TutorialCard({
      onNext: () => this.tutorial.next(),
      onSkip: () => this.tutorial.stop('skipped'),
      onExploreFull: () => {
        this.tutorial.stop('completed');
        this.callbacks.onReplayFullTutorial();
      },
    });
    this.radial = new RadialControls({
      onMove: (id, direction) => this.moveIsland(id, direction),
      onRotate: (id, turn) => this.game.rotate(id, turn),
      onInfo: (id) => this.openRadialInfo(id),
      onFocus: (id) => this.enterFocus(id),
      onExplore: (id) => this.startExplore(id),
      onTour: (id) => this.startTour(id),
      getMoves: (id) => actionableMoves(this.game.state, this.world.store.evaluation.outcome, id),
      canAct: () => this.game.canAct(),
      isRestored: () => this.game.isRestored(),
      describe: (id) => {
        const island = this.world.store.getIsland(id);
        return island ? { name: island.name, kind: ARCHETYPE_DEFINITIONS[island.archetype].title, archetype: island.archetype } : null;
      },
    });
    this.focusExit = h('button', { class: 'focus-exit', attrs: { type: 'button', 'aria-label': 'Exit focus', title: 'Exit focus', hidden: '' } }, [icon('close')]);
    this.focusExit.addEventListener('click', (event) => {
      event.stopPropagation();
      this.leaveFocus(true);
    });
    this.inspector.setInfoOnly(this.radialMode);
    this.outcomeCard = new OutcomeCard({
      onPlayAgain: () => {
        this.outcomeCard.hide();
        this.game.reset();
      },
      onUndo: () => this.game.undo(),
      onReset: () => {
        this.outcomeCard.hide();
        this.game.reset();
      },
      onNavigate: (target) => this.navigateFromOutcome(target),
      onRetryVerification: () => this.progress.retry(),
      onReplayCelebration: () => this.replayCelebration(),
      onExploreIsland: (id) => this.startExplore(id),
    });
    this.victoryGate = new VictoryGate(
      this.world.store.evaluation.outcome === 'restored'
    );
    this.explorationHud = new ExplorationHUD(
      this.world.director,
      this.world.canvas,
      {
        onSkip: () => this.world.director.skipCinematic(),
        onExit: () =>
          this.world.director.exitIslandMode(
            this.world.selection.getSelected()?.id ?? null
          ),
        onExploreFromTour: (id) => this.startExplore(id),
        onTourFromExplore: (id) => this.startTour(id),
      }
    );
    this.shownPercent =
      this.world.store.evaluation.simulation.restorationPercent;
    this.dailyNotice = new DailyNotice({
      onLoad: () => void this.daily.loadNext(),
      onLater: () => this.daily.dismissNotice(),
    });
    this.tagName = h('span', { class: 'tag-name' });
    this.tagKind = h('span', { class: 'tag-kind' });
    this.tagInfo = h('button', { class: 'tag-info', text: 'i', attrs: { type: 'button', 'aria-label': 'More information about this island', title: 'More information' } });
    // Opens the detailed page inside the inspector; never reaches the camera or the puzzle.
    this.tagInfo.addEventListener('pointerdown', (event) => event.stopPropagation());
    this.tagInfo.addEventListener('click', (event) => {
      event.stopPropagation();
      this.inspector.openInfo();
    });
    this.tag = h('div', { class: 'island-tag' }, [h('div', { class: 'tag-text', attrs: { 'aria-hidden': 'true' } }, [this.tagName, this.tagKind]), this.tagInfo]);
    this.toastEl = h('div', {
      class: 'toast',
      attrs: { role: 'status', 'aria-live': 'polite' },
    });
    this.contextualHintText = h('span', { class: 'contextual-hint-text', attrs: { 'aria-live': 'polite' } });
    const dismissHint = h('button', {
      class: 'contextual-hint-dismiss',
      text: '×',
      attrs: { type: 'button', 'aria-label': 'Dismiss helpful hint', title: 'Dismiss hint' },
    });
    dismissHint.addEventListener('click', () => {
      this.contextualHintDismissed = true;
      if (this.clueActive) {
        this.clueRequestId += 1;
        this.clueActive = false;
        this.clueButton.disabled = false;
        this.world.setClueHighlights([]);
        this.world.setTutorialHighlight(null, null);
        this.contextualHintOverride = null;
        this.contextualHintLabel.textContent = 'Helpful Hint';
      }
      this.contextualHint.hidden = true;
      this.requestLayout();
    });
    this.contextualHintLabel = h('strong', { class: 'contextual-hint-label', text: 'Helpful Hint' });
    this.contextualHint = h('aside', {
      class: 'contextual-hint panel',
      attrs: { 'aria-label': 'Helpful Hint', role: 'group', hidden: '' },
    }, [
      icon('lightbulb'),
      this.contextualHintLabel,
      this.contextualHintText,
      dismissHint,
    ]);

    this.pointerLabel = h('span', { class: 'tp-label' });
    this.pointer = h('div', { class: 'tutorial-pointer', attrs: { hidden: '', 'aria-hidden': 'true' } }, [this.pointerLabel, icon('arrow')]);
    this.element = h('div', { class: `hud${this.radialMode ? ' has-radial' : ''}` }, [
      this.tag,
      this.radial.element,
      this.focusExit,
      this.pointer,
      top,
      bottom,
      this.inspector.element,
      legendPanel,
      helpPanel,
      this.tutorialCard.element,
      this.outcomeCard.element,
      this.dailyNotice.element,
      this.drawer.element,
      this.modal.element,
      this.achievementToast.element,
      this.confirmDialog.element,
      this.shareDialog.element,
      this.explorationHud.element,
      this.buildAudioChip(),
      this.contextualHint,
      welcomeTrigger,
      this.toastEl,
    ]);
    root.append(this.element, this.clueButton);
    this.layoutParts = { brand, stats, cluster, compass };
    this.positionClueButton();
    this.refreshCompass();

    // Any change in HUD footprint reframes the board (debounced to one measurement per frame).
    this.layoutObserver = new ResizeObserver(() => {
      this.refreshContextualHint();
      this.requestLayout();
    });
    for (const part of [
      brand,
      stats,
      cluster,
      compass,
      this.element,
      this.tutorialCard.element,
      this.outcomeCard.element,
      this.dailyNotice.element,
      this.contextualHint,
      this.confirmDialog.element,
      this.shareDialog.element,
      // The phone sheet opens, grows and shrinks (pages, ports): the tutorial card sits just above it, so follow it.
      this.inspector.element,
    ])
      this.layoutObserver.observe(part);
    this.mobile.addEventListener('change', this.requestLayout);
    this.cleanups.push(() =>
      this.mobile.removeEventListener('change', this.requestLayout)
    );
    this.measureLayout();

    // ---- Wiring ----
    this.cleanups.push(
      this.world.selection.subscribe((snapshot) => this.onSelection(snapshot))
    );
    this.cleanups.push(
      this.world.selection.subscribe((snapshot) =>
        this.world.director.syncOrbitMode(snapshot.selected)
      )
    );
    this.cleanups.push(
      this.world.director.onModeChange((change) => {
        const directed =
          change.to === 'cinematic' ||
          change.to === 'tour' ||
          change.to === 'explore';
        this.element.classList.toggle('is-directed', directed);
        if (directed) this.closePopovers();
        this.refreshContextualHint();
        this.requestLayout();
      })
    );
    this.cleanups.push(() => this.explorationHud.dispose());
    this.cleanups.push(
      this.world.store.subscribe((event) => {
        if (event.type === 'puzzle') {
          this.onPuzzleEvaluated(event);
          this.disarmReset();
          this.updateMoves();
          this.refreshCompass();
          this.inspector.refresh();
          this.radial.refresh();
        } else if (event.type === 'layout') {
          return;
        } else if (event.islandId === this.inspector.currentIslandId) {
          this.inspector.refresh();
        }
      })
    );
    this.cleanups.push(
      this.game.onFeedback((feedback) => this.showFeedback(feedback))
    );
    this.cleanups.push(
      this.game.onAccepted(() => this.resetClueAfterAction())
    );
    this.cleanups.push(this.confirmDialog.onVisibilityChange(() => {
      this.refreshContextualHint();
      this.requestLayout();
    }));
    this.cleanups.push(
      this.daily.subscribe((event) => {
        if (event.type === 'tick') this.dailyHeader.update();
        else if (event.type === 'notice') {
          this.dailyNotice.render(event.state, event.message);
          this.dailyHeader.update();
          this.requestLayout();
        } else {
          this.dailyHeader.update();
          this.setContextualHintOverride(null);
          const number = event.challenge.challengeNumber;
          this.toast(
            number > 0 ? `Daily #${number} loaded` : 'New challenge loaded',
            'good'
          );
        }
      })
    );
    this.cleanups.push(
      this.modes.subscribe((event) => {
        if (event.type !== 'mode') return;
        // A new puzzle: any earlier result card belongs to the old one.
        this.outcomeCard.hide();
        this.outcomeCard.clearDismissal();
        this.dailyHeader.update();
        this.setContextualHintOverride(null);
        this.refreshContextualHint();
        this.requestLayout();
      })
    );
    this.cleanups.push(() => this.modePanel.dispose());
    this.cleanups.push(() => this.profilePanel.dispose());
    this.cleanups.push(() => this.saveIndicator.dispose());
    this.cleanups.push(() => this.leaderboardPanel.dispose());
    this.cleanups.push(() => this.achievementToast.dispose());
    this.cleanups.push(() => this.communityPanel.dispose());
    this.cleanups.push(() => this.shareDialog.dispose());
    this.cleanups.push(
      this.progress.subscribe((status) => {
        if (status.kind === 'conflict')
          this.toast(
            'This puzzle was saved elsewhere. Choose which board to keep.',
            'warn'
          );
        this.refreshVerification();
        this.refreshLeaderboardAfterResult(status.kind);
      })
    );
    this.cleanups.push(this.player.subscribe(() => this.refreshVerification()));
    this.cleanups.push(
      this.tutorial.subscribe((snapshot) => this.onTutorial(snapshot))
    );
    this.world.selection.onCellTap = (cell, islandId) => {
      this.game.move(islandId, cell);
    };
    this.undoButton.addEventListener('click', () => this.game.undo());
    this.restartButton.addEventListener('click', () => this.onRestartClick());
    this.updateMoves();
    this.refreshClueTimer();
    this.cleanups.push(this.world.onFrame(() => { this.positionTag(); this.positionPointer(); this.positionRadial(); this.positionClueButton(); }));
    this.cleanups.push(watchRadialMode((radial) => this.onRadialModeChange(radial)));
    this.world.camera.onUserInteract = () => {
      this.world.selection.releaseFocus();
      // The controls hint has done its job once the player has moved the camera.
      hint.classList.add('is-dismissed');
    };
    window.addEventListener('keydown', this.onKeyDown);
    this.cleanups.push(() =>
      window.removeEventListener('keydown', this.onKeyDown)
    );
    // Hybrid devices: remember whether the last input was a finger or a mouse, so Help leads with that one.
    const onPointer = (event: PointerEvent): void => {
      this.lastModality =
        event.pointerType === 'touch'
          ? 'touch'
          : event.pointerType === 'pen'
            ? 'pen'
            : 'mouse';
    };
    document.addEventListener('pointerdown', onPointer, {
      capture: true,
      passive: true,
    });
    this.cleanups.push(() =>
      document.removeEventListener('pointerdown', onPointer, { capture: true })
    );
    this.updateMeter();
    this.refreshContextualHint();
  }

  private compassGrid: HTMLElement | null = null;

  private buildCompass(): HTMLElement {
    this.compassGrid = h('div', { class: 'compass-grid' });
    return h(
      'nav',
      { class: 'compass panel', attrs: { 'aria-label': 'Islands' } },
      [this.compassGrid]
    );
  }

  /** The minimap mirrors the live board, so it is rebuilt whenever islands move. */
  private refreshCompass(): void {
    const grid = this.compassGrid;
    if (!grid) return;
    this.compassButtons.clear();
    const cells: HTMLElement[] = [];
    for (let row = 0; row < GRID_SIZE; row += 1) {
      for (let col = 0; col < GRID_SIZE; col += 1) {
        const island = this.world.store.islands.find(
          (i) => i.cell.row === row && i.cell.col === col
        );
        if (!island) {
          cells.push(
            h('span', {
              class: 'compass-cell is-empty',
              attrs: { 'aria-hidden': 'true' },
            })
          );
          continue;
        }
        const def = ARCHETYPE_DEFINITIONS[island.archetype];
        const button = h(
          'button',
          {
            class: `compass-cell emblem-${island.archetype} state-${island.restoration}`,
            attrs: {
              type: 'button',
              'aria-label': `${island.name}, ${def.title}`,
              'aria-pressed': 'false',
              title: island.name,
            },
          },
          [archetypeIcon(island.archetype)]
        );
        button.addEventListener('click', () =>
          this.world.selection.select(island.id)
        );
        this.compassButtons.set(island.id, button);
        cells.push(button);
      }
    }
    grid.replaceChildren(...cells);
    this.applyCompassSelection();
    this.applyTutorialCompass();
  }

  showWelcome(): void {
    this.showOverlay('welcome');
  }

  private buildWelcome(): HTMLElement {
    const choice = (mode: 'quick' | 'full' | 'skip', title: string, detail: string, glyph: IconName, primary = false): HTMLButtonElement => {
      const button = h('button', { class: `welcome-choice${primary ? ' is-primary' : ''}`, attrs: { type: 'button' } }, [
        h('span', { class: 'welcome-choice-icon' }, [icon(glyph)]),
        h('span', { class: 'welcome-choice-copy' }, [h('strong', { text: title }), h('small', { text: detail })]),
        primary ? h('span', { class: 'welcome-recommended', text: 'RECOMMENDED' }) : h('span', { class: 'welcome-choice-arrow', attrs: { 'aria-hidden': 'true' } }, [icon('arrow')]),
      ]);
      button.addEventListener('click', () => {
        this.closePopovers();
        this.callbacks.onWelcomeChoice(mode);
      });
      return button;
    };
    return h('div', { class: 'welcome-panel' }, [
      h('p', { class: 'welcome-description', text: 'Move and rotate six floating islands. Connect their resources and restore civilization in 10 moves.' }),
      h('div', { class: 'welcome-choices' }, [
        choice('quick', 'Quick Start', 'Learn the 8 essentials quickly.', 'move', true),
        choice('full', 'Full Tutorial', 'Explore all features in 20 interactive steps.', 'puzzle'),
        choice('skip', 'Skip & Play', 'Jump directly into today’s puzzle.', 'arrow'),
      ]),
      h('p', { class: 'welcome-footer', text: 'You can replay tutorials anytime from Help.' }),
    ]);
  }

  private buildSettings(): HTMLElement {
    const quality = h('select', { attrs: { id: 'setting-quality' } }, [
      h('option', { text: 'Auto (adaptive)', attrs: { value: 'auto' } }),
      h('option', { text: 'High', attrs: { value: 'high' } }),
      h('option', { text: 'Balanced', attrs: { value: 'medium' } }),
      h('option', { text: 'Battery saver', attrs: { value: 'low' } }),
    ]);
    quality.value = this.prefs.quality;
    quality.addEventListener('change', () => {
      const value = quality.value;
      const next: QualityPreference =
        value === 'high' || value === 'medium' || value === 'low'
          ? value
          : 'auto';
      this.prefs.setQuality(next);
      this.world.setQuality(next);
    });
    const motion = h('select', { attrs: { id: 'setting-motion' } }, [
      h('option', { text: 'Follow system', attrs: { value: 'system' } }),
      h('option', { text: 'Reduced', attrs: { value: 'reduced' } }),
      h('option', { text: 'Full', attrs: { value: 'full' } }),
    ]);
    motion.value = this.prefs.motion;
    motion.addEventListener('change', () => {
      const value = motion.value;
      const next: MotionPreference =
        value === 'reduced' || value === 'full' ? value : 'system';
      this.prefs.setMotion(next);
    });
    const environment = h(
      'select',
      { attrs: { id: 'setting-environment-time' } },
      [
        h('option', {
          text: 'Automatic (local time)',
          attrs: { value: 'auto' },
        }),
        h('option', { text: 'Morning', attrs: { value: 'morning' } }),
        h('option', { text: 'Afternoon', attrs: { value: 'afternoon' } }),
        h('option', { text: 'Evening', attrs: { value: 'evening' } }),
        h('option', { text: 'Night', attrs: { value: 'night' } }),
      ]
    );
    environment.value = this.prefs.environmentTime;
    const environmentStatus = h('p', {
      class: 'field-note',
      attrs: {
        id: 'setting-environment-status',
        role: 'status',
        'aria-live': 'polite',
      },
    });
    const refreshEnvironmentStatus = (state: EnvironmentState): void => {
      const label = PERIOD_LABELS[state.period];
      environmentStatus.textContent =
        state.mode === 'auto'
          ? `${label} · local time ${formatClock(state.transition.targetMinutes)}`
          : `${label} preset · ${formatClock(state.minutesOfDay)}`;
    };
    refreshEnvironmentStatus(this.world.environment.state);
    this.cleanups.push(
      this.world.onEnvironmentChange(refreshEnvironmentStatus)
    );
    environment.addEventListener('change', () => {
      const next = parseEnvironmentTimeMode(environment.value);
      this.prefs.setEnvironmentTime(next);
      this.world.setEnvironmentTime(next);
      refreshEnvironmentStatus(this.world.environment.state);
    });
    // ---- Weather (Phase 7D): cosmetic only; independent of the Environment time setting.
    const weather = h('select', { attrs: { id: 'setting-weather' } }, [
      h('option', { text: 'Clear', attrs: { value: 'clear' } }),
      h('option', { text: 'Cloudy', attrs: { value: 'cloudy' } }),
      h('option', { text: 'Rainy', attrs: { value: 'rain' } }),
      h('option', { text: 'Foggy', attrs: { value: 'fog' } }),
      h('option', { text: 'Thunderstorm', attrs: { value: 'storm' } }),
      h('option', { text: 'Post-rain', attrs: { value: 'postrain' } }),
      h('option', { text: 'Snowfall', attrs: { value: 'snow' } }),
    ]);
    weather.value = this.prefs.weather;
    const weatherStatus = h('p', {
      class: 'field-note',
      attrs: {
        id: 'setting-weather-status',
        role: 'status',
        'aria-live': 'polite',
      },
    });
    const refreshWeatherStatus = (state: WeatherState): void => {
      const indicator = describeWeather(state);
      const heading =
        state.transition.active && state.target !== state.condition
          ? ` → ${describeWeather({ ...state, condition: state.target }).label}`
          : '';
      weatherStatus.textContent = `${indicator.label}${heading} · fixed`;
      weatherStatus.setAttribute('aria-label', indicator.description);
    };
    refreshWeatherStatus(this.world.weather.state);
    this.cleanups.push(this.world.onWeatherChange(refreshWeatherStatus));
    weather.addEventListener('change', () => {
      const next = parseWeatherMode(weather.value);
      this.prefs.setWeather(next);
      this.world.setWeatherMode(next);
      refreshWeatherStatus(this.world.weather.state);
    });
    const intensityValue = h('output', {
      class: 'range-value',
      attrs: {
        for: 'setting-weather-intensity',
        id: 'setting-weather-intensity-value',
      },
    });
    const intensity = h('input', {
      attrs: {
        id: 'setting-weather-intensity',
        type: 'range',
        min: '0',
        max: '100',
        step: '5',
        'aria-describedby': 'setting-weather-intensity-value',
      },
    });
    intensity.value = String(
      Math.round(this.prefs.weatherOptions.intensity * 100)
    );
    intensityValue.textContent = `${intensity.value}%`;
    intensity.addEventListener('input', () => {
      const pct = Math.min(100, Math.max(0, Number(intensity.value) || 0));
      intensityValue.textContent = `${pct}%`;
      this.world.setWeatherOptions({ intensity: pct / 100 });
    });
    intensity.addEventListener('change', () => {
      const pct = Math.min(100, Math.max(0, Number(intensity.value) || 0));
      this.prefs.setWeatherOptions({ intensity: pct / 100 });
    });
    const particles = h('input', {
      attrs: { id: 'setting-weather-particles', type: 'checkbox' },
    });
    particles.checked = this.prefs.weatherOptions.particles;
    particles.addEventListener('change', () => {
      this.prefs.setWeatherOptions({ particles: particles.checked });
      this.world.setWeatherOptions({ particles: particles.checked });
    });
    const lightning = h('input', {
      attrs: {
        id: 'setting-weather-lightning',
        type: 'checkbox',
        'aria-describedby': 'setting-weather-lightning-note',
      },
    });
    lightning.checked = this.prefs.weatherOptions.lightning;
    lightning.addEventListener('change', () => {
      this.prefs.setWeatherOptions({ lightning: lightning.checked });
      this.world.setWeatherOptions({ lightning: lightning.checked });
    });
    const lightningNote = h('p', {
      class: 'field-note',
      text: 'Soft, distant glows only. Always off with reduced motion.',
      attrs: { id: 'setting-weather-lightning-note' },
    });
    // Restore defaults: graphics, motion, environment time and weather (back to Clear) here, audio through its director.
    const restoreDefaults = h('button', {
      class: 'action',
      text: 'Restore defaults',
      attrs: { type: 'button' },
    });
    restoreDefaults.addEventListener('click', () => {
      this.prefs.restoreDefaults();
      this.audio.restoreDefaults();
      quality.value = this.prefs.quality;
      motion.value = this.prefs.motion;
      environment.value = this.prefs.environmentTime;
      weather.value = this.prefs.weather;
      intensity.value = String(Math.round(this.prefs.weatherOptions.intensity * 100));
      intensityValue.textContent = `${intensity.value}%`;
      particles.checked = this.prefs.weatherOptions.particles;
      lightning.checked = this.prefs.weatherOptions.lightning;
      this.world.setQuality(this.prefs.quality);
      this.world.setEnvironmentTime(this.prefs.environmentTime);
      this.world.setWeatherMode(this.prefs.weather);
      this.world.setWeatherOptions(this.prefs.weatherOptions);
      refreshEnvironmentStatus(this.world.environment.state);
      refreshWeatherStatus(this.world.weather.state);
    });
    const replay = h('button', {
      class: 'action',
      text: 'Replay intro',
      attrs: { type: 'button' },
    });
    replay.addEventListener('click', () => {
      this.closePopovers();
      this.callbacks.onReplayIntro();
    });
    return h(
      'section',
      {
        class: 'popover panel settings-popover',
        attrs: { 'aria-label': 'Settings', hidden: '' },
      },
      [
        h('label', { class: 'field', attrs: { for: 'setting-quality' } }, [
          h('span', { text: 'Graphics' }),
          quality,
        ]),
        h('label', { class: 'field', attrs: { for: 'setting-motion' } }, [
          h('span', { text: 'Motion' }),
          motion,
        ]),
        h(
          'label',
          { class: 'field', attrs: { for: 'setting-environment-time' } },
          [h('span', { text: 'Environment time' }), environment]
        ),
        environmentStatus,
        h('label', { class: 'field', attrs: { for: 'setting-weather' } }, [
          h('span', { text: 'Weather' }),
          weather,
        ]),
        weatherStatus,
        h(
          'label',
          {
            class: 'field field-range',
            attrs: { for: 'setting-weather-intensity' },
          },
          [h('span', { text: 'Effect intensity' }), intensity, intensityValue]
        ),
        h(
          'label',
          {
            class: 'field field-toggle',
            attrs: { for: 'setting-weather-particles' },
          },
          [h('span', { text: 'Environmental particles' }), particles]
        ),
        h(
          'label',
          {
            class: 'field field-toggle',
            attrs: { for: 'setting-weather-lightning' },
          },
          [h('span', { text: 'Lightning effects' }), lightning]
        ),
        lightningNote,
        ...this.buildAudioSettings(),
        restoreDefaults,
        replay,
      ]
    );
  }

  /** Phase 7F: the Audio section (master, five channels, mute all, restore defaults). Applies immediately. */
  private buildAudioSettings(): HTMLElement[] {
    const status = h('p', {
      class: 'field-note audio-status',
      attrs: {
        id: 'setting-audio-status',
        role: 'status',
        'aria-live': 'polite',
      },
    });
    const mute = h('input', {
      attrs: { id: 'setting-audio-mute', type: 'checkbox' },
    });
    mute.addEventListener('change', () => this.audio.setMuted(mute.checked));
    const enable = h('button', {
      class: 'action audio-enable-inline',
      text: 'Enable sound',
      attrs: { type: 'button', hidden: '' },
    });
    enable.addEventListener('click', () => this.audio.enable());
    // Phase 7F.1: a short chime straight from this click (also unlocks audio inside the same gesture).
    const testResult = h('p', {
      class: 'field-note audio-test-result',
      attrs: { role: 'status', 'aria-live': 'polite' },
    });
    const test = h('button', {
      class: 'action audio-test',
      text: 'Test sound',
      attrs: { type: 'button' },
    });
    test.addEventListener('click', () => {
      testResult.textContent = 'Playing a test chime…';
      void this.audio.testSound().then((r) => {
        testResult.textContent = r.signal
          ? `${r.detail} If you heard nothing, check the device volume${this.isAppleTouch() ? ' and the silent switch' : ''}.`
          : r.detail;
      });
    });
    const rows: HTMLElement[] = [];
    const sliders = AUDIO_CHANNELS.map((channel) => {
      const id = `setting-audio-${channel}`;
      const value = h('output', {
        class: 'range-value',
        attrs: { for: id, id: `${id}-value` },
      });
      const input = h('input', {
        attrs: {
          id,
          type: 'range',
          min: '0',
          max: '100',
          step: '5',
          'aria-describedby': `${id}-value`,
        },
      });
      input.addEventListener('input', () => {
        const pct = Math.min(100, Math.max(0, Number(input.value) || 0));
        value.textContent = `${pct}%`;
        this.audio.setVolume(channel, pct / 100);
      });
      rows.push(
        h(
          'label',
          {
            class: `field field-range audio-row${channel === 'master' ? '' : ' audio-channel'}`,
            attrs: { for: id },
          },
          [h('span', { text: AUDIO_CHANNEL_LABELS[channel] }), input, value]
        )
      );
      return { channel, input, value };
    });
    const defaults = h('button', {
      class: 'action',
      text: 'Restore audio defaults',
      attrs: { type: 'button' },
    });
    defaults.addEventListener('click', () => this.audio.restoreDefaults());
    const render = (model: AudioHudModel): void => {
      mute.checked = model.muted;
      for (const s of sliders) {
        const pct = Math.round(model.settings.volumes[s.channel] * 100);
        if (document.activeElement !== s.input) s.input.value = String(pct);
        s.value.textContent = `${pct}%`;
        s.input.disabled = model.muted;
      }
      enable.hidden = !model.needsGesture;
      const line = describeAudioState(model);
      status.textContent = line.text;
      status.dataset.tone = line.tone;
    };
    render(this.audio.model());
    this.cleanups.push(this.audio.onChange(render));
    return [
      h('h4', { class: 'settings-subhead', text: 'Audio' }),
      h(
        'label',
        { class: 'field field-toggle', attrs: { for: 'setting-audio-mute' } },
        [h('span', { text: 'Mute all' }), mute]
      ),
      status,
      enable,
      test,
      testResult,
      ...rows,
      defaults,
      this.buildAudioDiagnostics(),
    ];
  }

  private isAppleTouch(): boolean {
    return (
      /iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
    );
  }

  /** Phase 7F.1: expandable, read-only audio diagnostics (refreshed only while open). */
  private buildAudioDiagnostics(): HTMLElement {
    const list = h('dl', { class: 'audio-diag-list' });
    const copy = h('button', {
      class: 'action',
      text: 'Copy diagnostics',
      attrs: { type: 'button' },
    });
    const details = h('details', { class: 'audio-diag' }, [
      h('summary', { text: 'Audio diagnostics' }),
      list,
      copy,
    ]);
    let timer = 0;
    const rows = (r: AudioRuntimeReport): [string, string][] => [
      [
        'Platform',
        `${r.platform.os} · ${r.platform.browser}${r.platform.webview ? ' (in-app WebView)' : ''}${r.platform.redditApp ? ' · Reddit app' : ''}`,
      ],
      ['Embedded frame', r.embedded ? 'yes' : 'no'],
      [
        'AudioContext',
        `${r.contextState}${r.sampleRate ? ` · ${r.sampleRate} Hz` : ''}${r.baseLatency !== null ? ` · latency ${r.baseLatency}s` : ''}`,
      ],
      [
        'Clock',
        `${r.clock}${r.currentTime !== null ? ` · t=${r.currentTime}s` : ''}`,
      ],
      [
        'User activation',
        r.activation.supported
          ? `active ${r.activation.isActive ? 'yes' : 'no'} · ever ${r.activation.hasBeenActive ? 'yes' : 'no'}`
          : 'API not supported',
      ],
      ['Last gesture', r.lastGesture ?? 'none yet'],
      ['Start attempts', `${r.attempts} (${r.failedAttempts} failed)`],
      [
        'Buffers',
        `${r.buffers.loaded} loaded · ${r.buffers.loading} loading · ${r.buffers.failed} failed`,
      ],
      ['Active sources', String(r.activeSources)],
      [
        'Gains',
        `master ${r.gains.master} · music ${r.gains.music} · sfx ${r.gains.sfx} · amb ${r.gains.ambience} · expl ${r.gains.exploration} · cine ${r.gains.cinematic}`,
      ],
      ['Output level', r.outputDb === null ? '–' : `${r.outputDb} dB`],
      ['Fallback', r.fallback],
      ['Audio session', r.audioSession ?? 'n/a'],
      ['Page', `${r.visibility}${r.focused ? '' : ' · unfocused'}`],
      [
        'Asset errors',
        r.assetErrors.length ? r.assetErrors.join(' | ') : 'none',
      ],
      [
        'Start errors',
        r.resumeErrors.length ? r.resumeErrors.join(' | ') : 'none',
      ],
    ];
    const render = (): void => {
      list.replaceChildren(
        ...rows(this.audio.report()).flatMap(([k, v]) => [
          h('dt', { text: k }),
          h('dd', { text: v }),
        ])
      );
    };
    details.addEventListener('toggle', () => {
      window.clearInterval(timer);
      if (!details.open) return;
      render();
      timer = window.setInterval(render, 500);
    });
    copy.addEventListener('click', () => {
      const r = this.audio.report();
      const text = [
        ...rows(r).map(([k, v]) => `${k}: ${v}`),
        `User agent: ${r.userAgent}`,
      ].join('\n');
      void navigator.clipboard.writeText(text).then(
        () => this.toast('Audio diagnostics copied'),
        () => this.toast('Could not copy (clipboard blocked here)', 'warn')
      );
    });
    this.cleanups.push(() => window.clearInterval(timer));
    return details;
  }

  /** Phase 7F: a small, non-intrusive chip while the browser keeps sound locked (never shown when muted). */
  private buildAudioChip(): HTMLElement {
    const label = h('span', { text: 'Enable sound' });
    const chip = h(
      'button',
      {
        class: 'audio-chip',
        attrs: { type: 'button', hidden: '', 'aria-label': 'Enable sound' },
      },
      [
        h('span', {
          class: 'audio-chip-dot',
          attrs: { 'aria-hidden': 'true' },
        }),
        label,
      ]
    );
    chip.addEventListener('click', () => this.audio.enable());
    const render = (model: AudioHudModel): void => {
      chip.hidden = !model.needsGesture;
      // Blocked after an attempt: make the action prominent (a first visit stays a gentle chip).
      const blocked = model.status === 'blocked';
      chip.classList.toggle('blocked', blocked);
      label.textContent = blocked
        ? 'Sound blocked — tap to enable'
        : 'Enable sound';
    };
    render(this.audio.model());
    this.cleanups.push(this.audio.onChange(render));
    return chip;
  }

  /**
   * The Help panel: what to do (always), then only the controls this device can use. A desktop sees the keyboard and
   * mouse, a phone only touch gestures, and a hybrid both (the one used last first). The content is rebuilt each time
   * the panel opens, so it follows the input the player is using now.
   */
  private buildHelp(): HTMLElement {
    const body = h('div', { class: 'popover-body help-body' });
    this.helpBody = body;
    this.renderHelp();
    const panel = h(
      'section',
      {
        class: 'popover panel help-popover',
        attrs: { 'aria-label': 'How to play', hidden: '', tabindex: '-1' },
      },
      [
        createPanelHeader('How to play', () => this.closePopovers()).element,
        body,
      ]
    );
    return panel;
  }

  private inputProfile(): ReturnType<typeof classifyInput> {
    const query = (text: string): boolean => window.matchMedia(text).matches;
    return classifyInput({
      anyFinePointer: query('(any-pointer: fine)'),
      anyCoarsePointer: query('(any-pointer: coarse)'),
      primaryCoarse: query('(pointer: coarse)'),
      primaryHover: query('(hover: hover)'),
      maxTouchPoints: navigator.maxTouchPoints,
    });
  }

  private renderHelp(): void {
    const body = this.helpBody;
    if (!body) return;
    const replayQuick = h('button', {
      class: 'action',
      text: 'Replay Quick Start',
      attrs: { type: 'button' },
    });
    replayQuick.addEventListener('click', () => {
      this.closePopovers();
      this.callbacks.onReplayQuickStart();
    });
    const replayFull = h('button', { class: 'action', text: 'Replay Full Tutorial', attrs: { type: 'button' } });
    replayFull.addEventListener('click', () => {
      this.closePopovers();
      this.callbacks.onReplayFullTutorial();
    });
    const profile = this.inputProfile();
    const sections = helpSections(profile, this.lastModality);
    const section = (def: HelpSection): HTMLElement => {
      // Only the keyboard section draws key caps; mouse and touch gestures are plain words.
      const keyCap = (token: string): Node =>
        isSeparator(token)
          ? h('span', { class: 'key-sep', text: token })
          : def.id === 'keyboard'
            ? h('kbd', { class: 'key', text: token })
            : h('strong', { class: 'gesture', text: token });
      return h(
        'section',
        {
          class: `help-section help-${def.id}`,
          attrs: { 'aria-label': `${def.title} controls` },
        },
        [
          // One input kind on the device: its heading is the panel's own "Controls". Several: each is named.
          h('h3', {
            text: sections.length > 1 ? `${def.title} controls` : 'Controls',
          }),
          h(
            'dl',
            { class: 'help-keys' },
            def.rows.flatMap((row) => [
              h(
                'dt',
                { attrs: { 'aria-label': row.keys.join(' ') } },
                row.keys.map(keyCap)
              ),
              h('dd', { text: row.action }),
            ])
          ),
        ]
      );
    };
    body.dataset['input'] = profile;
    body.replaceChildren(
      h('h3', { text: 'Restore the world' }),
      h('ul', { class: 'help-goals' }, [
        h('li', { text: 'Restore all six islands by matching their facing resource ports.' }),
        h('li', {
          text: 'Restore them all within ten moves. Undo refunds your last move.',
        }),
      ]),
      h('div', { class: 'help-tutorial-actions' }, [replayQuick, replayFull]),
      ...sections.map(section)
    );
  }

  private registerDocked(
    name: DockedName,
    panel: HTMLElement,
    trigger: HTMLButtonElement
  ): void {
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute(
      'aria-controls',
      name === 'help' ? 'help-panel' : 'legend-panel'
    );
    panel.id = name === 'help' ? 'help-panel' : 'legend-panel';
    trigger.addEventListener('click', () => this.togglePopover(name));
    this.docked.set(name, { panel, trigger });
  }

  /** A trigger (toolbar icon, hamburger, shortcut) was used: opens that surface, or closes it when it was already open. */
  private togglePopover(name: PopoverName): void {
    this.applyOverlay(this.overlay.toggle(name));
  }

  /** Opens `name` (replacing whatever was open). `view` selects the first page of the game-mode drawer. */
  private showOverlay(
    name: PopoverName,
    view: 'menu' | 'archive' | 'practice' = 'menu'
  ): void {
    this.modesView = view;
    this.applyOverlay(this.overlay.show(name));
  }

  private modesView: 'menu' | 'archive' | 'practice' = 'menu';

  /** Closes whatever is open (a modal, the drawer or a docked panel). Returns whether anything was. */
  closePopovers(): boolean {
    const change = this.overlay.hide();
    this.applyOverlay(change);
    return change.closed !== null;
  }

  private applyOverlay(change: OverlayChange): void {
    const { closed, opened } = change;
    // Modal to modal: the shell swaps the content itself, so nothing flickers closed in between.
    const swap =
      closed !== null &&
      opened !== null &&
      OVERLAY_KINDS[closed] === 'modal' &&
      OVERLAY_KINDS[opened] === 'modal';
    if (closed !== null && !swap) this.closeSurface(closed, opened === null);
    if (opened !== null) this.openSurface(opened);
    this.refreshContextualHint();
  }

  private closeSurface(name: PopoverName, restoreFocus: boolean): void {
    const kind = OVERLAY_KINDS[name];
    if (kind === 'modal') this.modal.close(restoreFocus);
    else if (kind === 'drawer') this.drawer.close(restoreFocus);
    else {
      const entry = this.docked.get(name === 'help' ? 'help' : 'legend');
      if (!entry) return;
      const hadFocus = entry.panel.contains(document.activeElement);
      entry.panel.hidden = true;
      entry.trigger.setAttribute('aria-expanded', 'false');
      entry.trigger.classList.remove('is-active');
      if (
        restoreFocus &&
        (hadFocus || document.activeElement === document.body)
      )
        entry.trigger.focus({ preventScroll: true });
    }
  }

  private openSurface(name: PopoverName): void {
    const kind = OVERLAY_KINDS[name];
    if (kind === 'modal') {
      if (name === 'profile') this.profilePanel.open();
      else if (name === 'community') this.communityPanel.open();
      else if (name === 'leaderboard') this.leaderboardPanel.open();
      this.modal.open(name);
    } else if (kind === 'drawer') {
      this.modePanel.open(this.modesView);
      this.modesView = 'menu';
      this.drawer.open();
    } else {
      const entry = this.docked.get(name === 'help' ? 'help' : 'legend');
      if (!entry) return;
      if (name === 'help') this.renderHelp();
      entry.panel.hidden = false;
      entry.trigger.setAttribute('aria-expanded', 'true');
      entry.trigger.classList.add('is-active');
      entry.panel.focus({ preventScroll: true });
    }
  }

  private showFeedback(feedback: Feedback): void {
    this.toast(feedback.message, feedback.tone);
  }

  toast(message: string, tone: Feedback['tone'] = 'info'): void {
    this.toastEl.className = `toast is-${tone}`;
    this.toastEl.textContent = message;
    this.toastEl.classList.add('is-visible');
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(
      () => this.toastEl.classList.remove('is-visible'),
      2400
    );
  }

  setIntroActive(active: boolean): void {
    this.audio.setIntroActive(active);
    this.element.classList.toggle('is-intro', active);
    this.refreshContextualHint();
  }

  private refreshContextualHint(): void {
    this.refreshClueTimer();
    const visible = shouldShowGameplayGuidance(this.world.store.evaluation.outcome === 'restored') &&
      (!this.contextualHintDismissed || this.clueActive) && !this.tutorial.active && !this.element.classList.contains('is-intro') &&
      !this.world.director.active && !this.world.director.playingCinematic && this.overlay.open === null &&
      this.confirmDialog.element.hidden && this.shareDialog.element.hidden &&
      !(this.mobile.matches && this.inspector.isOpen);
    const changedVisibility = this.contextualHint.hidden === visible;
    this.contextualHint.hidden = !visible;
    this.contextualHintLabel.textContent = this.clueActive ? 'Puzzle Clue' : 'Helpful Hint';
    this.contextualHint.setAttribute('aria-label', this.clueActive ? 'Puzzle Clue' : 'Helpful Hint');
    let changedText = false;
    if (visible) {
      const text = this.contextualHintOverride ?? this.currentContextualHint();
      if (this.contextualHintText.textContent !== text) {
        this.contextualHintText.textContent = text;
        changedText = true;
      }
    }
    if (changedVisibility || changedText) this.requestLayout();
  }

  private clueGameplayAllowed(): boolean {
    return canShowPuzzleClue({
      tutorial: this.tutorial.active,
      intro: this.element.classList.contains('is-intro'),
      cinematic: this.world.director.playingCinematic,
      exploration: this.world.director.active,
      modal: this.modes.isBusy || this.overlay.open !== null || !this.confirmDialog.element.hidden || !this.shareDialog.element.hidden || (this.mobile.matches && this.inspector.isOpen),
      restored: this.world.store.evaluation.outcome === 'restored',
      exhausted: this.world.store.evaluation.outcome !== 'playing',
      movesRemaining: getRemainingMoves(this.game.state),
    });
  }

  private refreshClueTimer(): void {
    if (!this.clueGameplayAllowed()) {
      this.clueTimer.stop();
      this.clueButton.hidden = true;
      this.clueButton.disabled = false;
      if (this.clueActive) {
        this.clueRequestId += 1;
        this.clueActive = false;
        this.world.setClueHighlights([]);
        this.world.setTutorialHighlight(null, null);
        this.contextualHintOverride = null;
        this.contextualHintLabel.textContent = 'Helpful Hint';
      }
      return;
    }
    if (!this.clueButton.hidden || this.clueTimer.pending) return;
    this.clueTimer.reset(() => {
      if (this.clueGameplayAllowed()) this.clueButton.hidden = false;
    });
  }

  private resetClueAfterAction(): void {
    this.clueRequestId += 1;
    this.clueTimer.stop();
    this.clueButton.hidden = true;
    this.clueButton.disabled = false;
    this.clueActive = false;
    this.world.setClueHighlights([]);
    this.world.setTutorialHighlight(null, null);
    this.contextualHintLabel.textContent = 'Helpful Hint';
    this.refreshContextualHint();
  }

  private async requestPuzzleClue(): Promise<void> {
    if (this.clueButton.hidden || !this.clueGameplayAllowed()) return;
    const identity = this.modes.identity;
    const actions = historyToActions(this.game.state.history);
    const snapshot = JSON.stringify([identity.mode, identity.puzzleId, actions]);
    const requestId = ++this.clueRequestId;
    const isCurrent = (): boolean => requestId === this.clueRequestId && clueSnapshotMatches(snapshot, JSON.stringify([
      this.modes.identity.mode,
      this.modes.identity.puzzleId,
      historyToActions(this.game.state.history),
    ])) && this.clueGameplayAllowed();
    this.clueActive = true;
    this.clueButton.disabled = true;
    this.contextualHintOverride = 'Checking this puzzle…';
    this.refreshContextualHint();
    try {
      const response = await accountFetch('/api/clue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: identity.mode, puzzleId: identity.puzzleId, actions }),
      });
      const data: unknown = await response.json();
      if (!isCurrent()) return;
      if (!isRecord(data)) {
        this.contextualHintOverride = this.clueUnavailableText;
      } else {
      const result = data;
      const islandIds = Array.isArray(result['islandIds']) ? result['islandIds'].filter((id): id is string => typeof id === 'string') : [];
      if (result['status'] === 'clue' && typeof result['text'] === 'string' && islandIds.length === (Array.isArray(result['islandIds']) ? result['islandIds'].length : -1)) {
        this.contextualHintOverride = result['text'];
        const resource = RESOURCE_TYPES.find((type) => type === result['resource']) ?? null;
        this.world.setClueHighlights(islandIds, resource);
      } else if (result['status'] === 'unsolvable') {
        this.contextualHintOverride = 'Try Undo to recover moves and explore another approach.';
        this.world.setClueHighlights([]);
      } else {
        this.contextualHintOverride = typeof result['message'] === 'string' ? result['message'] : this.clueUnavailableText;
        this.world.setClueHighlights([]);
      }
      }
    } catch {
      if (isCurrent()) {
        this.contextualHintOverride = this.clueUnavailableText;
        this.world.setClueHighlights([]);
      }
    }
    if (isCurrent()) {
      this.clueButton.disabled = false;
      this.refreshContextualHint();
    }
  }

  private currentContextualHint(): string {
    const simulation = this.world.store.evaluation.simulation;
    const selectedId = this.snapshot.selected;
    const island = selectedId ? this.world.store.getIsland(selectedId) : undefined;
    const report = island ? simulation.islands.find((entry) => entry.islandId === island.id) : undefined;
    return contextualGameplayHint({
      restored: this.world.store.evaluation.outcome === 'restored',
      movesRemaining: getRemainingMoves(this.game.state),
      selected: island && report
        ? { name: island.name, report, profile: this.world.store.resources.islands[island.archetype] }
        : null,
      simulation,
    }) ?? '';
  }

  private setContextualHintOverride(text: string | null): void {
    if (this.contextualHintOverride === text) return;
    window.clearTimeout(this.contextualHintTimer);
    this.contextualHintOverride = text;
    if (text !== null) {
      this.contextualHintTimer = window.setTimeout(() => {
        this.contextualHintOverride = null;
        this.refreshContextualHint();
      }, 4200);
    }
    this.refreshContextualHint();
  }

  private onSelection(snapshot: SelectionSnapshot): void {
    const previous = this.snapshot.selected;
    this.snapshot = snapshot;
    if (snapshot.selected !== previous) {
      // Phones: selecting shows the radial controls, never the sheet. The information panel opens on demand.
      this.inspector.show(
        snapshot.selected && !this.radialMode
          ? (this.world.store.getIsland(snapshot.selected) ?? null)
          : null
      );
      this.radial.setTarget(this.radialMode ? snapshot.selected : null);
    }
    // Focus Camera mode belongs to one island: selecting another (or none) ends it, and the camera stays where it is.
    if (this.focusMode.selectionChanged(snapshot.selected)) this.leaveFocus(false);
    this.applyCompassSelection();
    this.tutorial.onSelection(snapshot.selected);
    if (snapshot.selected !== previous) this.setContextualHintOverride(null);
    this.refreshContextualHint();
  }

  private applyCompassSelection(): void {
    for (const [id, button] of this.compassButtons) {
      button.setAttribute(
        'aria-pressed',
        String(id === this.snapshot.selected)
      );
      button.classList.toggle('is-selected', id === this.snapshot.selected);
    }
  }

  /** Moves the island one step. The engine explains refusals (edge of board, occupied cell). */
  private moveIsland(islandId: string, direction: PortDirection): void {
    const island = this.game.state.islands.find(
      (candidate) => candidate.id === islandId
    );
    if (!island) return;
    const offset = DIRECTION_OFFSETS[direction];
    this.game.move(islandId, {
      row: island.cell.row + offset.dRow,
      col: island.cell.col + offset.dCol,
    });
  }

  private turnSelected(turn: TurnDirection): void {
    const selected = this.world.selection.getSelected();
    if (selected) this.game.rotate(selected.id, turn);
    else this.toast('Select an island first', 'warn');
  }

  private moveSelected(direction: PortDirection): void {
    const selected = this.world.selection.getSelected();
    if (selected) this.moveIsland(selected.id, direction);
    else this.toast('Select an island first', 'warn');
  }

  /** Live move budget: value, spent pips, urgency at three or fewer, and button availability. */
  private updateMoves(): void {
    const state = this.game.state;
    const remaining = getRemainingMoves(state);
    this.movesValue.textContent = String(remaining);
    this.pipEls.forEach((pip, index) =>
      pip.classList.toggle('is-spent', index >= remaining)
    );
    // No urgency once the world is restored: spare moves are a good thing.
    const restored = this.world.store.evaluation.outcome === 'restored';
    this.movesEl.classList.toggle(
      'is-low',
      !restored && remaining > 0 && remaining <= 3
    );
    this.movesEl.classList.toggle('is-empty', remaining === 0);
    this.movesEl.classList.toggle('is-practice', this.tutorial.active);
    this.movesLabel.textContent = this.tutorial.active
      ? 'Practice'
      : remaining === 0
        ? 'No moves'
        : 'Moves';
    this.movesEl.setAttribute(
      'aria-label',
      `${remaining} of ${state.moveBudget} moves left${this.tutorial.active ? ' (practice)' : ''}`
    );
    const untouched = state.history.length === 0;
    this.undoButton.disabled = untouched;
    this.restartButton.disabled = untouched;
  }

  private onRestartClick(): void {
    if (!this.game.needsResetConfirmation()) {
      this.game.reset();
      return;
    }
    if (this.resetArmed) {
      this.disarmReset();
      this.game.reset();
      return;
    }
    this.resetArmed = true;
    this.restartButton.classList.add('is-armed');
    this.restartButton.setAttribute('aria-label', 'Confirm reset puzzle');
    this.toast('Press again to reset the puzzle', 'warn');
    this.inspector.refresh();
    this.resetTimer = window.setTimeout(() => this.disarmReset(), 3200);
  }

  private disarmReset(): void {
    window.clearTimeout(this.resetTimer);
    this.resetArmed = false;
    this.restartButton.classList.remove('is-armed');
    this.restartButton.setAttribute('aria-label', 'Reset puzzle');
    this.inspector.refresh();
  }

  private onTutorial(snapshot: TutorialSnapshot): void {
    this.tutorialCard.update(snapshot);
    this.world.setTutorialHighlight(
      snapshot?.step.island ?? null,
      snapshot?.step.cell ?? null
    );
    this.element.classList.toggle('is-tutorial', snapshot !== null);
    // Pulse the information icon, then the back arrow, while those steps wait for the player.
    this.element.classList.toggle('tutorial-focus-info', snapshot?.step.advance === 'info');
    this.element.classList.toggle('tutorial-focus-back', snapshot?.step.advance === 'back');
    // CSS spotlights the real control named by the step (see "Tutorial spotlight" in game.css).
    if (snapshot?.step.focus) this.element.dataset.tutorialFocus = snapshot.step.focus;
    else delete this.element.dataset.tutorialFocus;
    this.tutorialIsland = snapshot?.step.island ?? null;
    this.pointerIsland = snapshot?.step.advance === 'select' ? (snapshot.step.island ?? null) : null;
    this.applyTutorialCompass();
    if (snapshot?.step.id === 'select') this.world.selection.clear();
    // The practice board is gone: nothing from it stays selected on the real puzzle.
    if (snapshot === null && this.tutorialShown) this.world.selection.clear();
    this.tutorialShown = snapshot !== null;
    this.updateMoves();
    this.refreshContextualHint();
    this.requestLayout();
  }

  private tutorialIsland: string | null = null;
  private tutorialShown = false;
  private readonly pointer: HTMLElement;
  private readonly pointerLabel: HTMLElement;
  /** Island the tutorial wants selected right now (a bouncing arrow floats over it). */
  private pointerIsland: string | null = null;

  private positionPointer(): void {
    const id = this.pointerIsland;
    const island = id ? this.world.store.getIsland(id) : undefined;
    if (!id || !island || this.snapshot.selected === id) {
      this.pointer.hidden = true;
      return;
    }
    this.world.projectIsland(id, this.projected);
    if (!this.projected.visible) {
      this.pointer.hidden = true;
      return;
    }
    this.pointer.hidden = false;
    const word = window.matchMedia('(hover: hover) and (pointer: fine)').matches ? 'Click' : 'Tap';
    const label = `${word} ${island.name}`;
    if (this.pointerLabel.textContent !== label) this.pointerLabel.textContent = label;
    const half = this.pointer.offsetWidth / 2 + 6;
    const x = Math.min(Math.max(this.projected.x, half), Math.max(half, this.element.clientWidth - half));
    // Float above the island (and above its name label when that is showing).
    const lift = this.tag.classList.contains('is-visible') ? 44 : 8;
    this.pointer.style.transform = `translate3d(${x.toFixed(1)}px, ${(this.projected.y - lift).toFixed(1)}px, 0) translate(-50%, -100%)`;
  }

  private applyTutorialCompass(): void {
    for (const [id, button] of this.compassButtons)
      button.classList.toggle('is-hint', id === this.tutorialIsland);
  }

  /** Measures the HUD footprint in container pixels and hands it to the camera framing. */
  private readonly requestLayout = (): void => {
    if (this.layoutFrame) return;
    this.layoutFrame = requestAnimationFrame(() => {
      this.layoutFrame = 0;
      this.measureLayout();
    });
  };

  private measureLayout(): void {
    const host = this.element.getBoundingClientRect();
    if (host.width < 2 || host.height < 2) return;
    this.overlayOrigin.left = host.left;
    this.overlayOrigin.top = host.top;
    const rel = (el: Element): ScreenRect => {
      const r = el.getBoundingClientRect();
      return {
        left: r.left - host.left,
        top: r.top - host.top,
        right: r.right - host.left,
        bottom: r.bottom - host.top,
      };
    };
    const shown = (el: HTMLElement): boolean =>
      !el.hidden && el.getClientRects().length > 0;
    const { brand, stats, cluster, compass } = this.layoutParts;
    const inspector = this.inspector.element;
    const inspectorOpen = shown(inspector);
    const sheetOpen = this.mobile.matches && inspectorOpen;
    this.element.classList.toggle('has-sheet', sheetOpen);
    this.element.classList.toggle('has-side-inspector', inspectorOpen && !sheetOpen);

    const cards = [this.tutorialCard.element, this.outcomeCard.element].filter(
      shown
    );
    this.element.style.setProperty(
      '--sheet-h',
      sheetOpen ? `${Math.round(host.height - rel(inspector).top)}px` : '0px'
    );
    // `--hud-top` (where panels and the notice are placed) comes from the bars alone. The notice is
    // positioned relative to it, so counting the notice here would push it down on every pass.
    const barRects = [brand, stats].filter(shown).map(rel);
    const barBottom = Math.max(0, ...barRects.map((r) => r.bottom));
    const topRects = [
      ...barRects,
      ...[this.dailyNotice.element].filter(shown).map(rel),
    ];
    // While the phone sheet is open the bottom controls are hidden (see CSS).
    const bottomRects = sheetOpen
      ? []
      : [cluster, compass].filter(shown).map(rel);
    const obstacles: ScreenRect[] = [...topRects, ...bottomRects];
    const hintRect = shown(this.contextualHint) ? rel(this.contextualHint) : null;
    if (hintRect) obstacles.push(hintRect);
    const topInset = Math.max(0, ...topRects.map((r) => r.bottom));
    // Centre between the bars using the shorter bottom element; the corners are covered by obstacles.
    let bottomInset =
      bottomRects.length > 0
        ? host.height - Math.max(...bottomRects.map((r) => r.top))
        : 0;
    if (hintRect) bottomInset = Math.max(bottomInset, host.height - hintRect.top);
    let rightInset = 0;
    let leftInset = 0;
    const compassTop = shown(compass) ? rel(compass).top : host.height;
    this.element.style.setProperty('--hud-top', `${Math.round(barBottom)}px`);
    this.element.style.setProperty(
      '--hud-bottom',
      `${Math.round(host.height - compassTop)}px`
    );

    if (inspectorOpen) {
      const rect = rel(inspector);
      if (sheetOpen) {
        // A sheet dragged up to read it covers the board on purpose: the camera frames for the open height at most.
        const top = Math.max(rect.top, host.height * 0.5);
        bottomInset = host.height - top;
        obstacles.push({ ...rect, top });
      } else {
        // Reserve the whole inspector column so islands with different port counts never nudge the camera.
        rightInset = host.width - rect.left;
        obstacles.push({
          left: rect.left,
          top: topInset,
          right: host.width,
          bottom: compassTop,
        });
      }
    }
    for (const card of cards) {
      const rect = rel(card);
      obstacles.push(rect);
      // A card docked to the left (short landscape phones) reserves a column; otherwise it reserves the bottom.
      if (rect.right < host.width * 0.5)
        leftInset = Math.max(leftInset, rect.right);
      else bottomInset = Math.max(bottomInset, host.height - rect.top);
    }
    // Free area for the phone's radial controls: clear of the bars, the bottom controls, the minimap and any card.
    const freeBottoms = [host.height, ...bottomRects.map((r) => r.top), ...(hintRect ? [hintRect.top] : [])];
    const free = {
      left: 8,
      top: topInset + 6,
      right: host.width - 8,
      bottom: Math.min(...freeBottoms) - 6,
    };
    for (const card of cards) {
      const rect = rel(card);
      if (rect.right < host.width * 0.5) free.left = Math.max(free.left, rect.right + 6);
      else free.bottom = Math.min(free.bottom, rect.top - 6);
    }
    this.radial.setSafeRect(free);
    // The exit button sits in the free area's top-right corner: clear of the bars, the bottom controls and the minimap.
    this.focusExit.style.left = `${Math.max(8, free.right - 44 - 4)}px`;
    this.focusExit.style.top = `${free.top + 4}px`;
    this.world.setHudLayout({
      obstacles,
      insets: {
        top: topInset,
        right: rightInset,
        bottom: bottomInset,
        left: leftInset,
      },
    });
  }

  /** Phone radial controls: opens the existing detailed information panel for the island (only when asked). */
  private openRadialInfo(islandId: string): void {
    const island = this.world.store.getIsland(islandId);
    if (island) this.inspector.showInfo(island);
    this.refreshContextualHint();
  }

  private onRadialModeChange(radial: boolean): void {
    if (radial === this.radialMode) return;
    if (!radial) this.leaveFocus(false);
    this.radialMode = radial;
    this.element.classList.toggle('has-radial', radial);
    this.inspector.setInfoOnly(radial);
    const selected = this.snapshot.selected;
    const island = selected ? (this.world.store.getIsland(selected) ?? null) : null;
    // Switching input (or rotating a hybrid device) re-seats the selected island in the right interface.
    this.inspector.show(radial ? null : island);
    this.radial.setTarget(radial ? selected : null);
    this.requestLayout();
  }

  /** Every frame while an island is selected: follow it on screen, and step aside whenever something else owns the screen. */
  private positionClueButton(): void {
    const moves = this.movesEl.getBoundingClientRect();
    const stats = this.layoutParts.stats.getBoundingClientRect();
    const button = this.clueButton.getBoundingClientRect();
    this.clueButton.style.left = `${moves.left + moves.width / 2 - button.width / 2}px`;
    this.clueButton.style.top = `${stats.bottom + 8}px`;
  }

  private positionRadial(): void {
    const id = this.snapshot.selected;
    if (!this.radialMode || !id) {
      this.radial.setSuppressed(true);
      this.radial.update(this.disc);
      return;
    }
    const classes = this.element.classList;
    const busy =
      !this.focusMode.ringAllowed ||
      this.inspector.isOpen ||
      classes.contains('is-directed') ||
      classes.contains('is-intro') ||
      classes.contains('has-modal') ||
      classes.contains('has-drawer') ||
      this.world.director.playingCinematic;
    this.radial.setSuppressed(busy);
    if (busy) {
      this.radial.update(this.disc);
      return;
    }
    this.world.projectIslandDisc(id, this.disc, this.overlayOrigin);
    const fit = this.radial.update(this.disc);
    if (fit) this.easeCameraForRadial(fit);
  }

  private radialEaseAt = 0;

  /** Focus Camera: hides the ring at once, frames the island from its own geometry and shows the exit button. */
  private enterFocus(id: string): void {
    if (this.focusMode.active || this.snapshot.selected !== id) return;
    const restore = this.world.focusIsland(id, this.prefs.reducedMotion);
    if (!restore || !this.focusMode.enter(id, restore)) return;
    this.world.selection.setLocked(true);
    this.element.classList.add('is-focus-mode');
    this.focusExit.hidden = false;
    this.radial.setSuppressed(true);
    this.radial.update(this.disc);
  }

  /**
   * Ends Focus Camera mode. `restoreCamera` eases back to the view from before it began (the Exit button); otherwise the
   * camera is left for whoever ended it (Reset Camera, a changed selection). The ring comes back around the selected island
   * with every control in the state the puzzle gives it; nothing here touches the puzzle.
   */
  private leaveFocus(restoreCamera: boolean): void {
    const restore = this.focusMode.exit();
    if (!restore) return;
    this.world.selection.setLocked(false);
    this.element.classList.remove('is-focus-mode');
    this.focusExit.hidden = true;
    if (restoreCamera) this.world.camera.restoreView(restore, this.prefs.reducedMotion);
    else this.world.camera.endFocus();
    this.radial.refresh();
    this.positionRadial();
  }

  /**
   * Keeps the whole circle on screen without covering the island: when the island is too big for the room there is, or the
   * circle would stick out past the edge it may slide to, the camera eases back and over a little. Rate limited, and it
   * leaves transitions, tours and the player's own camera moves alone.
   */
  private easeCameraForRadial(fit: RadialFit): void {
    const now = performance.now();
    if (now - this.radialEaseAt < 280) return;
    const tooBig = this.disc.radius > fit.maxIslandRadius * 1.1 && fit.maxIslandRadius > 0;
    const stuck = Math.abs(fit.overflow.x) > 6 || Math.abs(fit.overflow.y) > 6;
    if (!tooBig && !stuck) return;
    this.radialEaseAt = now;
    const zoom = tooBig ? Math.min(1.2, this.disc.radius / (fit.maxIslandRadius * 1.04)) : 1;
    // A drag pixel moves the picture about 1.5 px; ask for a little under the whole distance so it settles without overshoot.
    const pan = 0.45;
    this.world.camera.ease(zoom, fit.overflow.x * pan, fit.overflow.y * pan);
  }

  private positionTag(): void {
    const id = this.snapshot.hovered ?? this.snapshot.selected;
    const island = id ? this.world.store.getIsland(id) : undefined;
    if (!island) {
      this.tag.classList.remove('is-visible');
      return;
    }
    this.world.projectIsland(island.id, this.projected);
    if (!this.projected.visible) {
      this.tag.classList.remove('is-visible');
      return;
    }
    if (this.tagName.textContent !== island.name) {
      this.tagName.textContent = island.name;
      this.tagKind.textContent = ARCHETYPE_DEFINITIONS[island.archetype].title;
    }
    this.tag.classList.add('is-visible');
    this.tag.classList.toggle('has-info', id === this.snapshot.selected);
    // Keep the label fully on screen even for islands near the edge of a narrow viewport.
    const half = this.tag.offsetWidth / 2 + 6;
    const x = Math.min(
      Math.max(this.projected.x, half),
      Math.max(half, this.element.clientWidth - half)
    );
    this.tag.style.transform = `translate3d(${x.toFixed(1)}px, ${this.projected.y.toFixed(1)}px, 0) translate(-50%, -100%)`;
  }

  /**
   * Called once per committed puzzle change. The simulation is already final;
   * the meter and result card wait for the cascade wave so they land together
   * with the visuals.
   */
  private onPuzzleEvaluated(
    event: Extract<WorldEvent, { type: 'puzzle' }>
  ): void {
    const { simulation, outcome } = this.world.store.evaluation;
    const director = this.world.director;
    if (outcome === 'restored') {
      this.setContextualHintOverride(null);
    } else if (!this.tutorial.active && event.source === 'action') {
      const flow = event.transition.flowsStarted[0];
      if (flow && !this.flowHintShown) {
        this.flowHintShown = true;
        const destination = this.world.store.getIsland(flow.toIsland)?.name;
        const resource = RESOURCE_INFO[flow.resource].label;
        this.setContextualHintOverride(`${resource} is now being delivered${destination ? ` to ${destination}` : ''}.`);
      } else if (!flow && event.newlyMatched.length === 0 && event.evaluation.simulation.connections.some((connection) => connection.state === 'resource_mismatch')) {
        this.setContextualHintOverride('Rotate islands so matching resource ports face each other.');
      } else {
        this.setContextualHintOverride(null);
      }
    } else if (event.source === 'replace') {
      this.setContextualHintOverride(null);
    }
    this.refreshContextualHint();
    // A whole-state swap (new puzzle, resumed save, tutorial board, daily rollover) ends any tour,
    // exploration or cinematic at once; the camera returns to the orbit view.
    if (
      event.source === 'replace' &&
      (director.active || director.playingCinematic)
    ) {
      this.pendingCard = null;
      director.interrupt('puzzle replaced');
    }
    const wait = this.prefs.reducedMotion ? 0 : event.cascadeSeconds * 1000;
    window.clearTimeout(this.percentTimer);
    window.clearTimeout(this.outcomeTimer);
    this.percentTimer = window.setTimeout(() => {
      this.shownPercent = simulation.restorationPercent;
      this.updateMeter();
    }, wait);
    this.movesEl.parentElement?.classList.toggle(
      'is-restored',
      outcome === 'restored'
    );
    const cinematic = this.victoryGate.observe({
      source: event.source,
      action: event.action,
      victoryAchieved: event.transition.victoryAchieved,
      tutorialActive: this.tutorial.active,
      cameraMode: director.mode,
      restored: outcome === 'restored',
    });
    if (outcome === 'playing' || this.tutorial.active) {
      if (outcome === 'playing') this.outcomeCard.clearDismissal();
      this.pendingCard = null;
      this.outcomeCard.hide();
      this.requestLayout();
      return;
    }
    // The local result is recorded at once: saving, verification, achievements and the leaderboard never wait for the cinematic.
    const state = this.world.store.puzzle;
    const result = this.modes.recordOutcome(
      outcome,
      state.history.length,
      state.moveBudget,
      simulation.restorationPercent
    );
    const details: OutcomeDetails = {
      outcome,
      movesUsed: state.history.length,
      moveBudget: state.moveBudget,
      percent: simulation.restorationPercent,
      waves: simulation.stages.length,
      identity: this.modes.identity,
      medal: result?.medal ?? null,
      islands: this.outcomeIslands(),
    };
    if (cinematic) {
      // Phase 7E: the restoration cinematic starts once the final island has settled; the card follows it.
      this.pendingCard = details;
      const newlyMatched = event.newlyMatched;
      this.outcomeTimer = window.setTimeout(
        () => this.playVictory(false, newlyMatched),
        this.prefs.reducedMotion ? 0 : event.baseDelay * 1000
      );
      return;
    }
    const live = event.source === 'action';
    this.outcomeTimer = window.setTimeout(
      () => {
        const current = this.world.store.evaluation;
        if (current.outcome === 'playing' || this.tutorial.active) return;
        if (current.outcome === 'restored') {
          this.world.celebrate();
          // A victory without the cinematic still gets its short fanfare (only when earned just now).
          if (live) this.audio.play('victory');
        }
        this.showCard(details, live);
      },
      wait + (outcome === 'restored' ? 900 : 300)
    );
  }

  private outcomeIslands(): { id: string; name: string; working: boolean }[] {
    const reports = new Map(
      this.world.store.evaluation.simulation.islands.map((r) => [r.islandId, r])
    );
    return this.world.store.islands.map((island) => {
      const state = reports.get(island.id)?.state;
      return {
        id: island.id,
        name: island.name,
        working: state === 'operational' || state === 'flourishing',
      };
    });
  }

  private showCard(details: OutcomeDetails, chime = false): void {
    this.lastCard = details;
    // The medal chime belongs to a result earned just now (or its replay), never to a card restored from a save.
    if (chime && details.outcome === 'restored' && details.medal)
      this.audio.play('medal', 0.15);
    this.outcomeCard.show(details);
    this.refreshVerification();
    this.requestLayout();
  }

  /** Runs the restoration cinematic (or its replay). Cosmetic only: never records, saves or submits anything. */
  private playVictory(
    replay: boolean,
    newlyMatched: readonly string[] = []
  ): void {
    if (this.world.store.evaluation.outcome !== 'restored') return;
    const plan = this.world.victoryPlan(replay, newlyMatched);
    this.world.selection.releaseFocus();
    this.explorationHud.setCinematic(true);
    this.world.director.playVictory(plan, () => {
      this.explorationHud.setCinematic(false);
      const card = replay ? this.lastCard : this.pendingCard;
      this.pendingCard = null;
      if (
        card &&
        this.world.store.evaluation.outcome === 'restored' &&
        !this.tutorial.active
      )
        this.showCard(card, true);
    });
  }

  private replayCelebration(): void {
    if (this.world.director.active) return;
    this.outcomeCard.hide();
    this.playVictory(true);
  }

  /** Phase 7E.1: guided tour of one island. Costs no moves; the puzzle is untouched. */
  private startTour(islandId: string): void {
    if (this.world.director.playingCinematic) return;
    this.closePopovers();
    if (!this.world.director.startTour(islandId))
      this.toast('The tour is not available right now.', 'warn');
  }

  /** Phase 7E.1: free exploration of one island. Costs no moves; the puzzle is untouched. */
  private startExplore(islandId: string): void {
    if (this.world.director.playingCinematic) return;
    this.closePopovers();
    if (!this.world.director.startExplore(islandId))
      this.toast('Exploration is not available right now.', 'warn');
  }

  /** Switches mode or puzzle through the mode controller (which confirms before discarding moves). */
  private confirmLeaveTutorial(): Promise<boolean> {
    return this.confirmDialog.ask(TUTORIAL_LEAVE_COPY.message, {
      title: TUTORIAL_LEAVE_COPY.title,
      confirm: TUTORIAL_LEAVE_COPY.leave,
      cancel: TUTORIAL_LEAVE_COPY.stay,
    });
  }

  /** Phase 6D: rankings refresh when the player's own verified result changed them (no polling). */
  private refreshLeaderboardAfterResult(status: string): void {
    if (status !== 'saved') return;
    const view = this.progress.competitiveFor(this.modes.identity.puzzleId);
    const score = view?.entry?.score ?? null;
    if (score === this.lastEntryScore) return;
    this.lastEntryScore = score;
    if (score !== null && this.overlay.open === 'leaderboard')
      this.leaderboardPanel.refresh();
    if (this.overlay.open === 'community') this.communityPanel.refresh();
    // The player's own numbers moved too (days, medals, streak): fetch them so the profile is current when opened.
    if (score !== null) void this.playerStats.load();
  }

  /** Phase 6E: the unlock notification (live unlocks and any found while catching up older results). */
  showAchievements(ids: readonly AchievementId[]): void {
    this.achievementToast.show(ids);
    if (ids.length > 0) this.audio.play('achievement');
  }

  /** Phase 6F: the victory card's Share result, from the server-verified entry only. */
  private shareFromOutcome(): void {
    const identity = this.modes.identity;
    const entry =
      this.progress.competitiveFor(identity.puzzleId)?.entry ?? null;
    if (
      identity.mode !== 'daily' ||
      !identity.date ||
      identity.challengeNumber === null ||
      !entry
    ) {
      this.toast(
        'Your result is still being verified. Try again in a moment.',
        'info'
      );
      return;
    }
    this.openShare({
      challengeNumber: identity.challengeNumber,
      date: identity.date,
      difficulty: identity.difficulty,
      moves: entry.bestMovesUsed,
      moveBudget: this.world.store.puzzle.moveBudget,
      medal: entry.bestMedal,
      restoredPercent: 100,
      link: null,
    });
  }

  /** The community panel's Share result, for a verified result from earlier today. */
  private shareFromCommunity(data: CommunityResponse): void {
    const you = data.you;
    if (!you || you.status !== 'restored' || !you.medal || you.moves === null)
      return;
    this.openShare({
      challengeNumber: data.challengeNumber,
      date: data.date,
      difficulty: data.difficulty,
      moves: you.moves,
      moveBudget: MOVE_BUDGET,
      medal: you.medal,
      restoredPercent: 100,
      link: null,
    });
  }

  /** The post link from the official client context, or null outside Reddit or when the id is not well formed. */
  private postLink(): string | null {
    try {
      return safePostLink(context.postId, context.subredditName);
    } catch {
      return null;
    }
  }

  /** Opens the share dialog with a spoiler-free message. The post link comes only from the official Devvit client context. */
  private openShare(input: ShareInput): void {
    const link = this.postLink();
    const copy = buildShareMessage({ ...input, link });
    const sheet = buildShareMessage({ ...input, link: null });
    if (!copy || !sheet) {
      this.toast('That result can’t be shared right now.', 'warn');
      return;
    }
    this.closePopovers();
    this.shareDialog.open({ copy, sheet });
    this.refreshContextualHint();
  }

  private openProfile(): void {
    this.showOverlay('profile');
  }

  /** Opens today's Daily board (the victory card's shortcut). */
  private openLeaderboard(): void {
    this.leaderboardPanel.showToday();
    this.showOverlay('leaderboard');
  }

  /** Phase 6C: the victory card's verification line, from the save state and the server's competitive view. */
  private refreshVerification(): void {
    if (!this.outcomeCard.visible) return;
    const identity = this.modes.identity;
    const state = this.player.state;
    const account =
      state.status === 'ready'
        ? state.current.canCompete
          ? 'signed_in'
          : 'guest'
        : state.status === 'error'
          ? 'guest'
          : 'unknown';
    const status = this.progress.status;
    this.outcomeCard.setVerification(
      verificationView({
        mode: identity.mode,
        account,
        save: status.kind,
        saveMessage: this.progress.failureMessage,
        competitive: this.progress.competitiveFor(identity.puzzleId),
      })
    );
    this.requestLayout();
  }

  /** Saved elsewhere: the player picks the saved version or this board. */
  private async resolveConflict(): Promise<void> {
    const status = this.progress.status;
    if (status.kind !== 'conflict' || this.conflictOpen) return;
    this.conflictOpen = true;
    const server = status.server;
    const detail = server
      ? ` There it has ${server.movesUsed} ${server.movesUsed === 1 ? 'move' : 'moves'} played and is ${server.restorationPercent}% restored.`
      : '';
    const keep = await this.confirmDialog.ask(
      `This puzzle was saved from another tab or device.${detail} Load that version, or keep the board you have here and save it instead?`,
      {
        title: 'Saved elsewhere',
        cancel: 'Load saved',
        confirm: 'Keep this board',
      }
    );
    this.conflictOpen = false;
    if (keep) this.progress.keepMine();
    else this.progress.useSaved();
  }

  /** Reopens the puzzle the player was in before a refresh (Phase 6B). */
  resume(target: ResumeTarget): void {
    if (
      this.tutorial.active ||
      this.modes.identity.mode !== 'daily' ||
      this.modes.isBusy
    )
      return;
    const switchTo: SwitchTarget =
      target.mode === 'archive'
        ? { mode: 'archive', date: target.date }
        : {
            mode: 'practice',
            difficulty: target.difficulty,
            code: target.code,
          };
    void this.modes
      .enter(switchTo, (message) => this.confirmDialog.ask(message))
      .then((result) => {
        if (result.ok)
          this.toast(
            `Resumed ${this.modes.describe(this.modes.identity)}`,
            'good'
          );
      });
  }

  private async enterMode(target: SwitchTarget): Promise<void> {
    if (this.tutorial.active) {
      if (!(await this.confirmLeaveTutorial())) return;
      this.tutorial.stop();
    }
    const result = await this.modes.enter(target, (message) =>
      this.confirmDialog.ask(message)
    );
    if (result.ok) {
      this.closePopovers();
      this.toast(`${this.modes.describe(this.modes.identity)} loaded`, 'good');
    } else if (!result.cancelled) {
      this.toast(result.message, 'warn');
    }
  }

  private navigateFromOutcome(target: OutcomeNav): void {
    if (target === 'share') this.shareFromOutcome();
    else if (target === 'leaderboard') this.openLeaderboard();
    else if (target === 'new-practice')
      void this.enterMode({
        mode: 'practice',
        difficulty: this.modes.identity.difficulty,
      });
    else if (target === 'daily') void this.enterMode({ mode: 'daily' });
    else this.openModes(target);
  }

  /** Opens the game-mode drawer straight on a view (used by the result card's shortcuts). */
  private openModes(view: 'archive' | 'practice'): void {
    this.showOverlay('modes', view);
  }

  private updateMeter(): void {
    const percent = this.shownPercent;
    this.meterFill.style.strokeDasharray = `${percent} 100`;
    const text = `${percent}%`;
    if (this.meterValue.textContent !== text)
      this.meterValue.textContent = text;
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    this.lastModality = 'keyboard';
    // A modal or the drawer owns the keyboard: Escape closes it (and focus goes back to its button); no puzzle,
    // camera or selection shortcut runs behind it.
    if (this.overlay.blocksGameplay) {
      if (event.key === 'Escape') {
        this.closePopovers();
        event.preventDefault();
      }
      return;
    }
    const target = event.target;
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLSelectElement ||
      target instanceof HTMLTextAreaElement
    )
      return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (this.element.classList.contains('is-intro')) return;
    // Phase 7E: the cinematic, tours and exploration have their own keys; puzzle shortcuts are blocked.
    if (this.world.director.active || this.world.director.playingCinematic)
      return;
    const camera = this.world.camera;
    const selection = this.world.selection;
    switch (event.key) {
      case 'Escape':
        if (this.focusMode.active) this.leaveFocus(true);
        else if (this.radialMode && this.inspector.isOpen) this.inspector.dismissInfo();
        else if (!this.closePopovers()) selection.clear();
        break;
      case ']':
        selection.cycle(1);
        break;
      case '[':
        selection.cycle(-1);
        break;
      case 'Enter':
      case 'f':
      case 'F': {
        if (target instanceof HTMLButtonElement && event.key === 'Enter')
          return;
        const selected = selection.getSelected();
        if (selected) selection.focus(selected.id);
        else selection.cycle(1);
        break;
      }
      case 'r':
      case 'R':
        this.leaveFocus(false);
        selection.releaseFocus();
        camera.reset(this.prefs.reducedMotion);
        break;
      case 'l':
      case 'L':
        this.togglePopover('legend');
        break;
      case 'h':
      case 'H':
      case '?':
        this.togglePopover('help');
        break;
      case 'ArrowLeft':
        if (event.shiftKey) this.moveSelected('west');
        else camera.orbit(0.12, 0);
        break;
      case 'ArrowRight':
        if (event.shiftKey) this.moveSelected('east');
        else camera.orbit(-0.12, 0);
        break;
      case 'ArrowUp':
        if (event.shiftKey) this.moveSelected('north');
        else camera.orbit(0, 0.06);
        break;
      case 'ArrowDown':
        if (event.shiftKey) this.moveSelected('south');
        else camera.orbit(0, -0.06);
        break;
      case 'q':
      case 'Q':
        this.turnSelected('anticlockwise');
        break;
      case 'e':
      case 'E':
        this.turnSelected('clockwise');
        break;
      case 'u':
      case 'U':
        this.game.undo();
        break;
      case '+':
      case '=':
        camera.zoom(0.88);
        break;
      case '-':
      case '_':
        camera.zoom(1.12);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  dispose(): void {
    window.clearTimeout(this.toastTimer);
    window.clearTimeout(this.contextualHintTimer);
    this.clueTimer.stop();
    window.clearInterval(this.meterTimer);
    window.clearTimeout(this.percentTimer);
    window.clearTimeout(this.outcomeTimer);
    cancelAnimationFrame(this.layoutFrame);
    window.clearTimeout(this.resetTimer);
    this.layoutObserver.disconnect();
    for (const cleanup of this.cleanups) cleanup();
    this.inspector.dispose();
    this.element.remove();
    this.clueButton.remove();
  }
}
