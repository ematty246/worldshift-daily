import type { AudioPlatform } from './audio-activation.ts';
import type { AudioStatus } from './audio-lifecycle.ts';
import type { AudioQuality } from './audio-mix.ts';
import type { AudioChannel, AudioSettings } from './audio-settings.ts';
import type { MusicState } from './cinematic-score.ts';

/**
 * Typed seams for later phases. Phase 7F implements the audio; 7G (premium
 * HUD) and 7H (adaptive quality and diagnostics) consume these.
 */

/** Phase 7G: everything a premium audio settings panel and mute indicator need. */
export type AudioHudModel = {
  readonly status: AudioStatus;
  readonly muted: boolean;
  readonly settings: AudioSettings;
  /** True when an "Enable sound" action should be offered (autoplay blocked, interrupted). */
  readonly needsGesture: boolean;
  readonly loading: { readonly loaded: number; readonly loading: number; readonly failed: number };
  readonly music: MusicState;
  /** Phase 7F.1: what is producing sound — full Web Audio, the simplified media fallback, or nothing. */
  readonly engine: 'webaudio' | 'fallback' | 'none';
  /** Whether the running context's clock was seen advancing (a "running" context can still be stalled). */
  readonly clock: AudioClock;
};

export type AudioClock = 'unknown' | 'advancing' | 'stalled';

/** Phase 7F.1: the outcome of the Test sound button (signal measured at the output, before the speaker). */
export type TestSoundResult = {
  readonly path: 'webaudio' | 'media' | 'none';
  /** A test signal was measured at the Web Audio output (or the media element played). */
  readonly signal: boolean;
  readonly levelDb: number | null;
  readonly detail: string;
};

/** Phase 7F.1: the expandable diagnostics panel (all values read live; nothing here changes audio). */
export type AudioRuntimeReport = {
  readonly platform: AudioPlatform;
  readonly userAgent: string;
  readonly embedded: boolean;
  readonly contextState: string;
  readonly sampleRate: number | null;
  readonly baseLatency: number | null;
  readonly currentTime: number | null;
  readonly clock: AudioClock;
  readonly activation: { readonly supported: boolean; readonly isActive: boolean; readonly hasBeenActive: boolean };
  readonly lastGesture: string | null;
  readonly attempts: number;
  readonly failedAttempts: number;
  readonly buffers: { readonly loaded: number; readonly loading: number; readonly failed: number };
  readonly activeSources: number;
  readonly gains: { readonly master: number; readonly music: number; readonly sfx: number; readonly ambience: number; readonly exploration: number; readonly cinematic: number };
  readonly outputDb: number | null;
  readonly assetErrors: readonly string[];
  readonly resumeErrors: readonly string[];
  readonly visibility: string;
  readonly focused: boolean;
  readonly fallback: 'off' | 'active' | 'failed';
  readonly audioSession: string | null;
};

export type AudioControls = {
  model(): AudioHudModel;
  onChange(listener: (model: AudioHudModel) => void): () => void;
  setVolume(channel: AudioChannel, volume: number): void;
  setMuted(muted: boolean): void;
  restoreDefaults(): void;
  /** Must be called from a user gesture handler. */
  enable(): void;
  /** Must be called from a user gesture handler (click). Plays a short, clearly audible cue. */
  testSound(): Promise<TestSoundResult>;
  report(): AudioRuntimeReport;
};

/** Phase 7H: diagnostics of the audio system. */
export type AudioDiagnostics = {
  readonly contextState: string;
  readonly status: AudioStatus;
  readonly tier: AudioQuality;
  /** Buffer sources alive now (loops, fading loops and one-shots). */
  readonly activeSources: number;
  /** Positional loops assigned now / allowed. */
  readonly positionalEmitters: number;
  readonly positionalLimit: number;
  /** One-shot voices sounding now / allowed per pool. */
  readonly oneShots: number;
  readonly oneShotLimit: number;
  /** Procedural synth voices sounding now (interface, music, cinematic). */
  readonly synthVoices: number;
  /** Bytes of decoded PCM held in memory. */
  readonly decodedBytes: number;
  /** Compressed bytes downloaded this session / bundled in total. */
  readonly downloadedBytes: number;
  readonly bundledBytes: number;
  readonly clipsLoaded: number;
  /** Rolling mean milliseconds per soundscape pass. */
  readonly updateMs: number;
  readonly candidates: number;
  readonly music: MusicState;
};
