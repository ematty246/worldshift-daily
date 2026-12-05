import { clipUrl, type AudioClipId } from '../../shared/audio/audio-assets';

/**
 * Phase 7F.1: simplified sound through plain <audio> elements, for browsers
 * where Web Audio is missing or keeps refusing to start after real taps. It
 * plays the island ambience bed (wind and birds) only: no positional sound,
 * music or cues. Like everything else it starts only inside a user gesture
 * (`play()` is called synchronously there) and never works around a refusal.
 *
 * Note: iOS ignores `volume` on media elements (always full); mute still works.
 */

const BED: readonly { readonly id: AudioClipId; readonly level: number }[] = [
  { id: 'amb-wind', level: 0.55 },
  { id: 'amb-birds', level: 0.4 },
];

export type MediaResult = { readonly ok: true } | { readonly ok: false; readonly error: string };

export class MediaFallback {
  private readonly elements: { readonly el: HTMLAudioElement; readonly level: number }[] = [];
  private started = false;
  private paused = false;
  private gain = 1;
  /** Last play() failure (diagnostics). */
  lastError: string | null = null;

  private readonly baseUrl: string;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  get active(): boolean {
    return this.started && !this.paused;
  }

  /** Must be called synchronously inside a user gesture. Resolves with the browser's answer. */
  start(gain: number): Promise<MediaResult> {
    this.gain = gain;
    if (this.elements.length === 0) {
      for (const b of BED) {
        const el = new Audio(clipUrl(this.baseUrl, b.id));
        el.loop = true;
        el.preload = 'auto';
        this.elements.push({ el, level: b.level });
      }
    }
    this.started = true;
    this.paused = false;
    this.applyGain();
    return Promise.all(this.elements.map((e) => e.el.play())).then(
      (): MediaResult => {
        this.lastError = null;
        return { ok: true };
      },
      (error: unknown): MediaResult => {
        this.started = false;
        this.lastError = errorName(error);
        return { ok: false, error: this.lastError };
      },
    );
  }

  setGain(gain: number): void {
    this.gain = gain;
    this.applyGain();
  }

  /** Hidden page or muted: pause (returning needs a gesture on some browsers; `resume` is tried then). */
  pause(): void {
    if (!this.started) return;
    this.paused = true;
    for (const e of this.elements) e.el.pause();
  }

  resume(): void {
    if (!this.started || !this.paused) return;
    this.paused = false;
    for (const e of this.elements)
      void e.el.play().catch((error: unknown) => {
        this.lastError = errorName(error);
      });
  }

  stop(): void {
    this.started = false;
    this.paused = false;
    for (const e of this.elements) {
      e.el.pause();
      e.el.removeAttribute('src');
      e.el.load();
    }
    this.elements.length = 0;
  }

  private applyGain(): void {
    for (const e of this.elements) {
      // Read-only on iOS (setting it is harmless there).
      e.el.volume = Math.min(1, Math.max(0, this.gain * e.level));
      e.el.muted = this.gain <= 0;
    }
  }
}

/** A one-off clip through a media element (the Test sound's second path). Call inside a gesture. */
export function playMediaClip(baseUrl: string, id: AudioClipId, volume: number): Promise<MediaResult> {
  const el = new Audio(clipUrl(baseUrl, id));
  el.volume = Math.min(1, Math.max(0, volume));
  return el.play().then(
    (): MediaResult => ({ ok: true }),
    (error: unknown): MediaResult => ({ ok: false, error: errorName(error) }),
  );
}

export function errorName(error: unknown): string {
  if (error instanceof Error) return error.name && error.name !== 'Error' ? `${error.name}: ${error.message}` : error.message;
  return String(error);
}
