import { ramp } from '../../shared/audio/audio-graph';
import type { MusicState } from '../../shared/audio/cinematic-score';
import { midiToHz, pentatonic, type Synth } from './Synth';

/**
 * Phase 7F: an original, procedural ambient score. Slow pads move through a
 * warm D-major progression with a soft bass and sparse bell notes; each
 * camera mode changes density and level through crossfades, never by
 * restarting. Notes are scheduled ahead on the audio clock (no drift) by a
 * timer that only runs while music is audible and the page is visible.
 */

type Chord = readonly number[];

/** Dmaj9 · Bm7 · Gmaj7(9) · Asus2 (MIDI notes). */
const PROGRESSION: readonly Chord[] = [
  [50, 62, 66, 69, 73, 76],
  [47, 59, 62, 66, 69, 74],
  [43, 59, 62, 66, 69, 71],
  [45, 57, 64, 69, 71, 76],
];

type StateShape = { readonly level: number; readonly chordSeconds: number; readonly bells: number; readonly bass: boolean; readonly brightness: number };

const SHAPES: Readonly<Record<MusicState, StateShape>> = {
  off: { level: 0, chordSeconds: 10, bells: 0, bass: false, brightness: 900 },
  splash: { level: 0.85, chordSeconds: 9, bells: 0.35, bass: true, brightness: 1300 },
  overview: { level: 0.75, chordSeconds: 9.5, bells: 0.22, bass: true, brightness: 1100 },
  tour: { level: 0.55, chordSeconds: 11, bells: 0.12, bass: false, brightness: 1000 },
  explore: { level: 0.38, chordSeconds: 13, bells: 0.06, bass: false, brightness: 850 },
  // The cinematic carries its own cues; the bed steps back but keeps the harmony.
  victory: { level: 0.35, chordSeconds: 8, bells: 0, bass: true, brightness: 1500 },
};

/**
 * Notes are handed to the audio clock this far ahead. The timer is only a feeder: if the main thread
 * stalls (a long frame, garbage collection, a busy phone) the music keeps playing what it was already
 * given, and the stall has to outlast LOOKAHEAD minus one tick before a note is late.
 */
const LOOKAHEAD = 3;
const TICK_MS = 500;

export class MusicEngine {
  private readonly ctx: AudioContext;
  private readonly synth: Synth;
  private readonly out: GainNode;
  private readonly pad: BiquadFilterNode;
  private readonly reverbSend: GainNode;
  private state: MusicState = 'off';
  private timer = 0;
  private nextChordAt = 0;
  private chordIndex = 0;
  private nextBellAt = 0;
  private random: () => number;
  /** Notes started since creation (diagnostics). */
  notes = 0;

  constructor(ctx: AudioContext, synth: Synth, output: AudioNode, reverb: AudioNode | null, random: () => number) {
    this.ctx = ctx;
    this.synth = synth;
    this.random = random;
    this.out = ctx.createGain();
    this.out.gain.value = 0;
    this.pad = ctx.createBiquadFilter();
    this.pad.type = 'lowpass';
    this.pad.frequency.value = 1100;
    this.pad.Q.value = 0.4;
    this.pad.connect(this.out);
    this.out.connect(output);
    this.reverbSend = ctx.createGain();
    this.reverbSend.gain.value = 0.55;
    this.out.connect(this.reverbSend);
    if (reverb) this.reverbSend.connect(reverb);
  }

  get current(): MusicState {
    return this.state;
  }

  /** Crossfades to another state; the progression keeps its place (no restart). */
  setState(state: MusicState): void {
    if (state === this.state) return;
    const shape = SHAPES[state];
    const now = this.ctx.currentTime;
    this.state = state;
    // `ramp` closes each approach: an unfinished setTargetAtTime on the pad filter would make it recompute
    // its coefficients for every sample of the music for the rest of the session.
    ramp(this.out.gain, shape.level, now, state === 'victory' ? 0.5 : 1.6);
    ramp(this.pad.frequency, shape.brightness, now, 2);
    if (this.nextChordAt < now) this.nextChordAt = now + 0.1;
  }

  /** Runs the scheduler (called when audio becomes audible). */
  start(): void {
    if (this.timer) return;
    this.timer = window.setInterval(() => this.schedule(), TICK_MS);
    this.schedule();
  }

  /** Stops scheduling (hidden page, muted or music at zero); sounding notes finish naturally. */
  stop(): void {
    if (!this.timer) return;
    window.clearInterval(this.timer);
    this.timer = 0;
  }

  get running(): boolean {
    return this.timer !== 0;
  }

  private schedule(): void {
    if (this.ctx.state !== 'running' || this.state === 'off') return;
    const now = this.ctx.currentTime;
    const shape = SHAPES[this.state];
    // Fell behind (tab throttled): rejoin smoothly instead of firing a backlog.
    if (this.nextChordAt < now - 0.5) this.nextChordAt = now + 0.05;
    while (this.nextChordAt < now + LOOKAHEAD) {
      this.playChord(this.nextChordAt, shape);
      this.nextChordAt += shape.chordSeconds;
      this.chordIndex = (this.chordIndex + 1) % PROGRESSION.length;
    }
    if (this.nextBellAt < now) this.nextBellAt = now + 1 + this.random() * 2;
    while (shape.bells > 0 && this.nextBellAt < now + LOOKAHEAD) {
      if (this.random() < shape.bells * 2) {
        const step = Math.floor(this.random() * 8);
        this.synth.bell(this.out, this.nextBellAt, pentatonic(74, step), 0.022 + this.random() * 0.012, 2.4);
        this.notes += 1;
      }
      this.nextBellAt += 1.6 + this.random() * 2.6;
    }
  }

  private playChord(at: number, shape: StateShape): void {
    const chord = PROGRESSION[this.chordIndex] ?? PROGRESSION[0] ?? [];
    const hold = shape.chordSeconds;
    chord.forEach((midi, i) => {
      if (i === 0) {
        if (!shape.bass) return;
        this.synth.tone(this.out, at, { freq: midiToHz(midi), attack: 1.2, decay: hold * 0.9, gain: 0.05 });
        this.notes += 1;
        return;
      }
      const stagger = i * 0.18 + this.random() * 0.15;
      // Two slightly detuned voices per note make a soft, moving pad.
      this.synth.tone(this.pad, at + stagger, { freq: midiToHz(midi), type: 'triangle', attack: 2.2, decay: hold + 2.5, gain: 0.026, detune: -5 });
      this.synth.tone(this.pad, at + stagger, { freq: midiToHz(midi), attack: 2.6, decay: hold + 2.5, gain: 0.02, detune: 6 });
      this.notes += 2;
    });
  }

  dispose(): void {
    this.stop();
    this.pad.disconnect();
    this.out.disconnect();
    this.reverbSend.disconnect();
  }
}
