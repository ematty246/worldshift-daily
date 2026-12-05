import { totalClipBytes } from '../../shared/audio/audio-assets';
import { CueLimiter, cuesForAction, cuesForCommit, type GameplayCue, type GameplayCueId } from '../../shared/audio/audio-cues';
import { ACTIVATION_EVENT_TYPES, activationAllows, isActivationEvent } from '../../shared/audio/audio-activation';
import type { AudioControls, AudioDiagnostics, AudioHudModel, AudioRuntimeReport, TestSoundResult } from '../../shared/audio/audio-hooks';
import type { ListenerMode } from '../../shared/audio/audio-mix';
import { audioChange, type SettingsPatch } from '../../shared/settings/settings';
import { DEFAULT_AUDIO_SETTINGS, isSilent, loadAudioSettings, saveAudioSettings, withMuted, withVolume, type AudioChannel, type AudioSettings } from '../../shared/audio/audio-settings';
import { CinematicScore, musicForMode, type CinematicCommand, type MusicState } from '../../shared/audio/cinematic-score';
import type { PresentationAudioEvent } from '../../shared/cinematic/cinematic-hooks';
import { milestoneState } from '../../shared/community/community';
import { detectGeometricConnections, type PuzzleAction } from '../../shared/puzzle-engine';
import type { ResourceType } from '../../shared/resource-types';
import type { GameController } from '../game/GameController';
import type { CommunityController } from '../player/CommunityController';
import type { WorldEvent } from '../world/WorldStore';
import type { WorldScene } from '../world/WorldScene';
import { AudioEngine } from './AudioEngine';
import { MusicEngine } from './MusicEngine';
import { Soundscape } from './Soundscape';
import { pentatonic } from './Synth';

/**
 * Phase 7F: connects the audio system to the game. It listens to accepted
 * gameplay events, the camera director, the shared environment and weather
 * states and the player's settings; it never writes to any of them, so the
 * puzzle, saving and competitive results are untouched by sound.
 */

export type AudioDirectorDeps = {
  readonly world: WorldScene;
  readonly game: GameController;
  readonly community: CommunityController;
  /** Where audio changes are saved for a signed-in player (guests keep local storage only). */
  readonly save?: (patch: SettingsPatch) => void;
};

const local = (): Storage => window.localStorage;

export class AudioDirector implements AudioControls {
  readonly engine: AudioEngine;
  private readonly world: WorldScene;
  private settings: AudioSettings;
  private readonly save: (patch: SettingsPatch) => void;
  private soundscape: Soundscape | null = null;
  private music: MusicEngine | null = null;
  private readonly score = new CinematicScore();
  private readonly limiter = new CueLimiter();
  private readonly listeners = new Set<(model: AudioHudModel) => void>();
  private readonly cleanups: (() => void)[] = [];
  private intro = false;
  private selected: string | null = null;
  private milestones: number | null = null;
  private milestoneDay: number | null = null;

  constructor(deps: AudioDirectorDeps) {
    this.world = deps.world;
    this.save = deps.save ?? (() => undefined);
    this.settings = loadAudioSettings(local);
    this.engine = new AudioEngine(this.settings, deps.world.performance.current.tier);
    const world = deps.world;

    this.cleanups.push(
      this.engine.onReady(() => {
        const ctx = this.engine.context;
        const graph = this.engine.graph;
        if (!ctx || !graph) return;
        this.music = new MusicEngine(ctx, graph.synth, graph.mixer.buses.music, this.engine.musicReverb, this.engine.random);
        this.soundscape = new Soundscape({
          engine: this.engine,
          views: world.views,
          camera: () => world.camera.camera,
          environment: () => world.environment.state,
          weather: world.weather,
          entities: () => world.civilization.simulation.entities,
          listenerMode: () => this.listenerMode(),
          focusIsland: () => world.director.visitIsland ?? this.selected,
        });
        this.syncMusic();
      }),
    );
    // Engine status changes can happen inside an input event (a gesture handler, or a promise settling
    // right after it). Re-rendering the HUD then would overwrite a checkbox the browser just toggled,
    // before its change event: deliver them after the event has finished dispatching (Phase 7F.1).
    this.cleanups.push(this.engine.onStatus(() => this.scheduleRefresh()));
    this.cleanups.push(
      world.onFrame((frame) => {
        this.soundscape?.update(frame);
        this.engine.observeClock(performance.now());
      }),
    );
    this.cleanups.push(world.performance.onChange((profile) => this.engine.setQuality(profile.tier)));

    // ---- Gestures unlock audio (never autoplay); page visibility and focus.
    // Only events that carry user activation may start audio: on touch screens that is the end of
    // the tap (pointerup / touchend / click), never its pointerdown (Phase 7F.1 mobile fix).
    const gesture = (event: Event): void => {
      if (!event.isTrusted) return;
      const pointerType = event instanceof PointerEvent ? event.pointerType : null;
      const key = event instanceof KeyboardEvent ? event.key : null;
      if (!isActivationEvent({ type: event.type, pointerType, key })) return;
      const api = 'userActivation' in navigator ? navigator.userActivation : null;
      this.engine.gesture(activationAllows(api), pointerType ? `${event.type} (${pointerType})` : event.type);
    };
    for (const type of ACTIVATION_EVENT_TYPES) document.addEventListener(type, gesture, { capture: true, passive: true });
    this.cleanups.push(() => {
      for (const type of ACTIVATION_EVENT_TYPES) document.removeEventListener(type, gesture, { capture: true });
    });
    // Back from the back/forward cache, or the app/window regained focus: one reconciling step.
    const pageshow = (): void => this.engine.refresh();
    window.addEventListener('pageshow', pageshow);
    this.cleanups.push(() => window.removeEventListener('pageshow', pageshow));
    const visibility = (): void => {
      this.engine.visibility(document.hidden);
      if (document.hidden) this.soundscape?.release();
      this.syncMusic();
    };
    document.addEventListener('visibilitychange', visibility);
    this.cleanups.push(() => document.removeEventListener('visibilitychange', visibility));
    const focus = (): void => {
      this.engine.setFocused(true);
      this.engine.refresh();
    };
    const blur = (): void => this.engine.setFocused(false);
    window.addEventListener('focus', focus);
    window.addEventListener('blur', blur);
    this.cleanups.push(() => {
      window.removeEventListener('focus', focus);
      window.removeEventListener('blur', blur);
    });

    // ---- Gameplay (accepted events only).
    this.cleanups.push(
      world.selection.subscribe((snapshot) => {
        const next = snapshot.selected;
        if (next !== null && next !== this.selected && !world.director.active) this.cue({ id: 'select', resource: null, delay: 0, strength: 1 });
        this.selected = next;
      }),
    );
    this.cleanups.push(deps.game.onAccepted((action) => this.onAccepted(action)));
    this.cleanups.push(deps.game.onRejected(() => this.cue({ id: 'invalid', resource: null, delay: 0, strength: 1 })));
    this.cleanups.push(
      world.store.subscribe((event) => {
        if (event.type === 'puzzle') this.onCommit(event);
      }),
    );
    // ---- Presentation (cinematic, tours, exploration).
    this.cleanups.push(world.director.onEvent((event) => this.onPresentation(event)));
    this.cleanups.push(
      world.director.onModeChange((change) => {
        if (change.from === 'explore' || change.from === 'tour') {
          // Leaving the island: its close sounds stop; distant ones re-prioritise on the next pass.
          this.engine.graph?.near.stopAll(0.3);
          this.soundscape?.release();
        }
        this.syncMusic();
      }),
    );
    // ---- Community milestones reached while playing (not the first load).
    this.cleanups.push(
      deps.community.subscribe((state) => {
        if (state.status !== 'ready') return;
        const reached = milestoneState(state.data.restorations).reached.length;
        const day = state.data.challengeNumber;
        // Only a milestone crossed while watching the same day chimes (never on first load or a day switch).
        if (this.milestones !== null && this.milestoneDay === day && reached > this.milestones) this.cue({ id: 'milestone', resource: null, delay: 0.2, strength: 1 });
        this.milestones = reached;
        this.milestoneDay = day;
      }),
    );
  }

  // ------------------------------------------------------------ controls (7G hooks)
  model(): AudioHudModel {
    return {
      status: this.engine.status,
      muted: this.settings.muted,
      settings: this.settings,
      needsGesture: this.engine.lifecycle.needsGesture && !this.settings.muted,
      loading: this.engine.loadStatus(),
      music: this.music?.current ?? 'off',
      engine: this.engine.engineKind,
      clock: this.engine.clock,
    };
  }

  onChange(listener: (model: AudioHudModel) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  setVolume(channel: AudioChannel, volume: number): void {
    this.update(withVolume(this.settings, channel, volume));
  }

  setMuted(muted: boolean): void {
    this.update(withMuted(this.settings, muted));
  }

  restoreDefaults(): void {
    this.update(DEFAULT_AUDIO_SETTINGS, true);
  }

  /** From the Enable sound button (a click: activation-carrying). */
  enable(): void {
    this.engine.preferPlayback();
    if (this.settings.muted) this.update(withMuted(this.settings, false));
    this.engine.gesture(true, 'enable sound');
    this.refresh();
  }

  /** From the Test sound button (a click). */
  testSound(): Promise<TestSoundResult> {
    const result = this.engine.testSound();
    this.refresh();
    return result.finally(() => this.refresh());
  }

  report(): AudioRuntimeReport {
    return this.engine.report();
  }

  /** Persists without a ramp storm: slider `input` events call this many times a second. */
  private update(settings: AudioSettings, everything = false): void {
    const change = everything ? { audio: { muted: settings.muted, volumes: settings.volumes } } : audioChange(this.settings, settings);
    this.settings = settings;
    saveAudioSettings(local, settings);
    this.save(change);
    this.engine.applySettings(settings);
    this.syncMusic();
    this.refresh();
  }

  private refreshTimer = 0;

  private scheduleRefresh(): void {
    if (this.refreshTimer) return;
    this.refreshTimer = window.setTimeout(() => {
      this.refreshTimer = 0;
      this.refresh();
    }, 0);
  }

  private refresh(): void {
    this.syncMusic();
    const model = this.model();
    for (const l of this.listeners) l(model);
  }

  // ------------------------------------------------------------ state
  setIntroActive(active: boolean): void {
    this.intro = active;
    this.syncMusic();
  }

  private listenerMode(): ListenerMode {
    return this.world.director.mode;
  }

  private syncMusic(): void {
    const music = this.music;
    if (!music) return;
    const state: MusicState = this.score.active ? 'victory' : this.intro ? 'splash' : musicForMode(this.world.director.mode);
    music.setState(state);
    const audible = this.engine.audible && !document.hidden && !isSilent(this.settings, 'music');
    if (audible) music.start();
    else music.stop();
  }

  // ------------------------------------------------------------ gameplay
  private cue(cue: GameplayCue): void {
    const graph = this.engine.graph;
    if (!graph || !this.engine.audible) return;
    const now = this.engine.now;
    if (!this.limiter.allow(cue.id, now, cue.resource)) return;
    graph.synth.cue(graph.mixer.buses.sfx, now + cue.delay + 0.01, cue.id, cue.strength, cue.resource);
  }

  /** Public: one-off cues the HUD owns (achievement and medal presentation, a victory without cinematic). */
  play(id: GameplayCueId, delay = 0): void {
    this.cue({ id, resource: null, delay, strength: 1 });
  }

  private onAccepted(action: PuzzleAction): void {
    for (const cue of cuesForAction(action)) this.cue(cue);
  }

  private onCommit(event: Extract<WorldEvent, { type: 'puzzle' }>): void {
    if (event.source !== 'action') return;
    const byId = new Map(detectGeometricConnections(event.state).map((c) => [c.id, c.a.resource]));
    const resources: ResourceType[] = [];
    for (const id of event.newlyMatched) {
      const resource = byId.get(id);
      if (resource) resources.push(resource);
    }
    const cues = cuesForCommit({
      source: event.source,
      action: event.action,
      newlyMatched: resources,
      deactivated: event.transition.deactivated.length,
      flowsStopped: event.transition.flowsStopped.length,
      percentDelta: event.transition.percentDelta,
      victory: event.transition.victoryAchieved,
      movesExhausted: event.evaluation.outcome === 'moves_exhausted',
      settleDelay: event.baseDelay,
    });
    for (const cue of cues) this.cue(cue);
  }

  // ------------------------------------------------------------ presentation
  private onPresentation(event: PresentationAudioEvent): void {
    if (event.type === 'footstep') {
      this.soundscape?.footstep(event.surface, event.wet, event.running);
      return;
    }
    if (event.type === 'elevator') {
      this.elevatorSound(event.sound);
      return;
    }
    for (const command of this.score.handle(event)) this.perform(command);
    if (event.type === 'tour-start' || event.type === 'explore-start' || event.type === 'tour-end' || event.type === 'explore-end') this.syncMusic();
  }

  /** Subtle lift sounds (all synthesised, no new assets): doors gliding, a low hum while it moves, a soft chime on arrival. */
  private elevatorSound(sound: 'doors' | 'start' | 'arrive'): void {
    const graph = this.engine.graph;
    if (!graph || !this.engine.audible) return;
    const synth = graph.synth;
    const out = graph.mixer.buses.sfx;
    const at = this.engine.now + 0.02;
    switch (sound) {
      case 'doors':
        synth.noiseBurst(out, at, { duration: 0.8, filter: 'bandpass', freq: 520, freqTo: 360, q: 1.4, attack: 0.12, gain: 0.035 });
        synth.tone(out, at, { freq: 196, glideTo: 174, type: 'triangle', attack: 0.1, decay: 0.6, gain: 0.018 });
        break;
      case 'start':
        synth.tone(out, at, { freq: 92, glideTo: 112, attack: 0.5, decay: 3, gain: 0.03 });
        synth.noiseBurst(out, at, { duration: 3.2, filter: 'lowpass', freq: 260, attack: 0.6, gain: 0.03 });
        break;
      case 'arrive':
        synth.bell(out, at, 988, 0.035, 1.4);
        synth.bell(out, at + 0.22, 740, 0.028, 1.6);
        break;
    }
  }

  private perform(command: CinematicCommand): void {
    if (command.type === 'music') {
      this.syncMusic();
      return;
    }
    const graph = this.engine.graph;
    if (!graph || !this.engine.audible) return;
    const synth = graph.synth;
    const out = this.engine.cinematicLayer;
    if (!out) return;
    const at = this.engine.now + 0.02;
    switch (command.type) {
      case 'swell':
        synth.noiseBurst(out, at, { duration: 1.6, filter: 'lowpass', freq: 500, freqTo: 1800, attack: 0.8, gain: 0.04 });
        synth.tone(out, at, { freq: 73.4, attack: 0.7, decay: 2.2, gain: 0.07 });
        break;
      case 'resource':
        // Each activation climbs a little, so the cascade rises with the network.
        synth.resource(out, at, command.resource, command.final ? 1.25 : 0.9, Math.min(10, command.index * 2));
        break;
      case 'bloom':
        synth.bell(out, at + 0.05, pentatonic(79, command.index + 1), 0.045, 1.6);
        break;
      case 'celebrate': {
        const crowd = this.engine.clip('amb-chatter');
        if (crowd) graph.cinematic.play({ buffer: crowd.buffer, gain: 0.3, rate: 1.08, delay: 0, position: null, lowpass: 2400, offset: crowd.region.start + 2, duration: 3.4 });
        [0, 2, 4, 5, 7].forEach((step, i) => synth.bell(out, at + 0.2 + i * 0.11, pentatonic(74, step), 0.035, 1.2));
        break;
      }
      case 'resolve':
        for (const f of [146.8, 220, 293.7, 370, 440]) synth.tone(out, at, { freq: f, type: 'triangle', attack: 0.6, decay: 2.6, gain: 0.03 });
        synth.bell(out, at + 0.4, 880, 0.04, 2);
        break;
      case 'theme':
        [0, 2, 3, 5].forEach((step, i) => synth.bell(out, at + i * 0.16, pentatonic(74, step), 0.06, 1.6));
        for (const f of [146.8, 220, 293.7]) synth.tone(out, at + 0.55, { freq: f, type: 'triangle', attack: 0.25, decay: 2, gain: 0.03 });
        break;
      case 'stop':
        // Skipping: the cinematic layer fades out and is retired; nothing scheduled on it can return.
        this.engine.cutCinematicLayer(command.fade);
        break;
    }
  }

  // ------------------------------------------------------------ diagnostics (7H)
  diagnostics(): AudioDiagnostics {
    const graph = this.engine.graph;
    const emitters = graph?.emitters;
    const oneShots = (graph?.world.active ?? 0) + (graph?.near.active ?? 0) + (graph?.cinematic.active ?? 0);
    return {
      contextState: this.engine.context?.state ?? 'none',
      status: this.engine.status,
      tier: this.world.performance.current.tier,
      activeSources: (emitters?.sources ?? 0) + oneShots,
      positionalEmitters: emitters?.active ?? 0,
      positionalLimit: this.engine.positionalLimit,
      oneShots,
      oneShotLimit: this.engine.oneShotLimit,
      synthVoices: graph?.synth.active ?? 0,
      decodedBytes: this.engine.decodedBytes,
      downloadedBytes: this.engine.downloadedBytes,
      bundledBytes: totalClipBytes(),
      clipsLoaded: this.engine.loadStatus().loaded,
      updateMs: this.soundscape?.updateMs ?? 0,
      candidates: this.soundscape?.candidates ?? 0,
      music: this.music?.current ?? 'off',
    };
  }

  dispose(): void {
    window.clearTimeout(this.refreshTimer);
    for (const c of this.cleanups.splice(0)) c();
    this.music?.dispose();
    this.soundscape?.dispose();
    this.engine.dispose();
    this.listeners.clear();
  }
}
