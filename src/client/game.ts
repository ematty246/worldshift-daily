import type { DailyChallenge } from '../shared/daily/daily-challenge';
import { createDailyPuzzleState } from '../shared/daily/daily-format';
import { createFoundationWorld } from '../shared/world-layout';
import { DailyController } from './daily/DailyController';
import { loadChallengeWithGate } from './daily/DailyGate';
import { GameController } from './game/GameController';
import { ModeController } from './modes/ModeController';
import { PlayerController } from './player/PlayerController';
import { ProgressSync } from './progress/ProgressSync';
import { StatsController } from './player/StatsController';
import { CommunityController } from './player/CommunityController';
import type { AchievementId } from '../shared/stats/achievement-ids';
import { TutorialController } from './game/TutorialController';
import { OnboardingController } from './onboarding/OnboardingController';
import { tutorialStepsFor } from '../shared/tutorial-script';
import { currentRadialMode } from './ui/radial-mode';
import { h } from './ui/dom';
import { AudioDirector } from './audio/AudioDirector';
import { GameHUD } from './ui/GameHUD';
import { IntroSequence } from './ui/IntroSequence';
import { SettingsSync } from './settings/SettingsSync';
import { Preferences } from './utils/preferences';
import { isWebGLAvailable } from './utils/webgl';
import { WorldScene } from './world/WorldScene';
import { WorldStore } from './world/WorldStore';

const INTRO_SECONDS = 2.8;

/**
 * Compile-time flag (see vite.config.ts). In production builds it is the literal
 * `false`, so every developer-preview branch below - including the dynamic import
 * of the panel - is removed from the bundle. There is no runtime way to enable it.
 */
const DEV_PREVIEW = __WORLDSHIFT_DEV_PREVIEW__;

function showFallback(app: HTMLElement, reason: string): void {
  app.replaceChildren(
    h('div', { class: 'fallback' }, [
      h('div', { class: 'fallback-art', attrs: { 'aria-hidden': 'true' } }, [
        h('span', { class: 'fallback-isle a' }),
        h('span', { class: 'fallback-isle b' }),
        h('span', { class: 'fallback-isle c' }),
      ]),
      h('h1', { class: 'fallback-title', text: 'WorldShift Daily' }),
      h('p', { text: reason }),
      h('p', { class: 'muted small', text: 'Try enabling hardware acceleration or opening the post in another browser.' }),
    ]),
  );
}

function boot(): void {
  const app = document.getElementById('app');
  if (!app) return;
  if (!isWebGLAvailable()) {
    showFallback(app, 'This device could not start 3D graphics (WebGL is unavailable).');
    return;
  }
  // The world starts only once today's challenge has loaded and validated; the gate handles waiting and failure.
  // The saved settings load alongside the challenge and are in place before the world, weather and audio start.
  const settings = new SettingsSync();
  void Promise.all([loadChallengeWithGate(app), settings.hydrate()]).then(([challenge]) => startGame(app, challenge, settings));
}

function startGame(app: HTMLElement, challenge: DailyChallenge, settings: SettingsSync): void {
  const prefs = new Preferences(settings);
  // The real game is today's server-provided daily puzzle; the tutorial keeps its own Phase 3 practice board.
  const store = new WorldStore(createFoundationWorld(), createDailyPuzzleState(challenge.puzzle));
  const stage = h('div', { class: 'stage' });
  const lostOverlay = h('div', { class: 'context-lost', text: 'Restoring graphics…', attrs: { role: 'status', hidden: '' } });
  app.append(stage, lostOverlay);

  let world: WorldScene;
  try {
    world = new WorldScene(stage, store, {
      quality: prefs.quality,
      reducedMotion: prefs.reducedMotion,
      environmentTime: prefs.environmentTime,
      weather: prefs.weather,
      weatherOptions: prefs.weatherOptions,
      onContextLost: () => {
        lostOverlay.hidden = false;
      },
      onContextRestored: () => {
        lostOverlay.hidden = true;
      },
    });
  } catch (error) {
    console.error('WorldShift: renderer failed to start', error);
    showFallback(app, 'The 3D renderer could not start on this device.');
    return;
  }

  // ---- Development-only state preview (developer-preview builds only) ----
  let devPanel: { readonly element: HTMLElement; dispose(): void } | null = null;
  let toggleDev: (() => void) | null = null;
  if (DEV_PREVIEW) {
    let loading = false;
    toggleDev = () => {
      if (devPanel) {
        devPanel.dispose();
        devPanel = null;
        prefs.setDevPreview(false);
        hud.toast('Developer preview hidden');
        return;
      }
      if (loading) return;
      loading = true;
      void import('./ui/DevPanel').then(({ DevPanel }) => {
        loading = false;
        devPanel = new DevPanel(world);
        hud.element.append(devPanel.element);
        prefs.setDevPreview(true);
        hud.toast('Developer preview enabled \u2014 not gameplay');
      });
    };
    // Verification hook for automated layout checks in preview builds.
    Object.defineProperty(window, '__worldshiftDebug', {
      value: { framing: () => world.framingReport(), stats: () => world.stats(), world, audio: () => audio, game: () => game, tutorial: () => tutorial, daily: () => daily, modes: () => modes, player: () => player, progress: () => progress, playerStats: () => stats, community: () => community },
      configurable: true,
    });
  }

  // ---- Gameplay: one gateway for every action, plus the practice-board tutorial ----
  const game = new GameController(store, () => world.isAnimating());
  // Phones get the radial-controls script; desktop keeps the inspector script. Chosen when a run starts.
  const tutorial = new TutorialController(store, game, () => tutorialStepsFor(currentRadialMode()), (islandId) => world.selection.select(islandId));
  const daily = new DailyController(challenge, { store, tutorial, clearSelection: () => world.selection.clear() });
  const modes = new ModeController(challenge, { store, tutorial, daily, clearSelection: () => world.selection.clear() });
  // Who is playing comes from the server (Reddit identity); the game never waits for it.
  const player = new PlayerController();
  // Signed-in players' progress saves automatically and resumes anywhere (Phase 6B); guests play unsaved.
  let hudToast: (message: string, tone: 'info' | 'good' | 'warn') => void = () => undefined;
  let hudAchievements: (ids: readonly AchievementId[]) => void = () => undefined;
  // Statistics and achievements of the signed-in player (Phase 6E); guests never load them.
  const stats = new StatsController((ids) => hudAchievements(ids));
  // Today's community totals (Phase 6F): public numbers, loaded when the panel opens and after the player's own result.
  const community = new CommunityController();
  const progress = new ProgressSync({ store, game, tutorial, modes, toast: (message, tone) => hudToast(message, tone), achievements: (ids) => hudAchievements(ids) });
  modes.attachProgress({
    isSafe: () => progress.isSafe(),
    resumeCode: async (difficulty) => {
      const target = await progress.findResume(difficulty);
      return target && target.mode === 'practice' ? target.code : null;
    },
  });
  const onboarding = new OnboardingController(prefs, player);
  // However a run ends (finished, Skip, or left for another mode) the player has seen it: never start it by itself again.
  let onboardingRun = false;
  tutorial.onEnd((end, variant) => {
    onboarding.recordEnd(end, variant, onboardingRun);
    onboardingRun = false;
  });
  const startTutorial = (variant: 'quick' | 'full' = 'full', firstRun = false): void => {
    onboardingRun = firstRun;
    world.selection.clear();
    tutorial.start(variant);
  };
  // First-time players only: this device's record, plus the player's account when signed in. The board must still be the
  // untouched opening puzzle when the answer arrives, so a player who already started playing is never interrupted.
  const openingPuzzleId = store.puzzle.puzzleId;
  const maybeStartTutorial = (): void => {
    void onboarding.launchState().then((launch) => {
      if (tutorial.active) return;
      if (store.puzzle.puzzleId !== openingPuzzleId || store.puzzle.history.length > 0) return;
      if (launch.resume) startTutorial(launch.resume, true);
      else if (launch.welcome) hud.showWelcome();
    });
  };

  // ---- Intro ----
  let intro: IntroSequence | null = null;
  const playIntro = (): void => {
    intro?.finish(true);
    hud.closePopovers();
    world.selection.clear();
    hud.setIntroActive(true);
    const duration = prefs.reducedMotion ? 1.6 : INTRO_SECONDS;
    if (!prefs.reducedMotion) world.playIntro(INTRO_SECONDS);
    intro = new IntroSequence(duration, () => {
      world.finishIntro(prefs.reducedMotion);
      hud.setIntroActive(false);
      prefs.markIntroSeen();
      intro = null;
      maybeStartTutorial();
    });
    app.append(intro.element);
  };

  // Phase 7F: presentation audio. Starts silent; the first tap or key press unlocks it (never autoplay).
  const audio = new AudioDirector({ world, game, community, save: (patch) => settings.save(patch) });
  const hud = new GameHUD(app, world, prefs, {
    onReplayIntro: playIntro,
    onReplayQuickStart: () => startTutorial('quick'),
    onReplayFullTutorial: () => startTutorial('full'),
    onWelcomeChoice: async (choice) => {
      if (choice === 'skip') {
        await onboarding.skipFromWelcome();
        return;
      }
      await onboarding.selectMode(choice);
      startTutorial(choice, true);
    },
    onToggleDev: toggleDev,
  }, game, tutorial, daily, modes, player, progress, stats, community, audio);
  hudToast = (message, tone) => hud.toast(message, tone);
  hudAchievements = (ids) => hud.showAchievements(ids);
  player.subscribe((state) => {
    const signedIn = state.status === 'ready' && state.current.canCompete;
    const wasEnabled = progress.isEnabled;
    progress.setEnabled(signedIn);
    // Signed in: fetch the player's statistics once in the background (it also catches up results from before Phase 6E
    // and surfaces any achievements they earn). A guest has none, and nothing from a previous account may linger.
    if (signedIn && !wasEnabled) void stats.load();
    if (!signedIn) stats.clear();
    // First sign-in of this visit: a refresh reopens the archive or practice puzzle the player was just in.
    if (signedIn && !wasEnabled) {
      void progress.findResume(null).then((target) => {
        if (target && target.recent) hud.resume(target);
      });
    }
  });
  prefs.subscribe(() => world.setReducedMotion(prefs.reducedMotion));

  if (DEV_PREVIEW && prefs.devPreview) toggleDev?.();

  world.start();
  daily.start();
  void player.load();
  if (!prefs.introSeen) playIntro();
  else maybeStartTutorial();

  window.addEventListener('pagehide', () => {
    devPanel?.dispose();
    modes.dispose();
    player.dispose();
    progress.dispose();
    stats.dispose();
    community.dispose();
    daily.dispose();
    hud.dispose();
    audio.dispose();
    world.dispose();
    prefs.dispose();
  });
}

boot();
