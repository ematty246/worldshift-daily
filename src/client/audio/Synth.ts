import type { GameplayCueId } from '../../shared/audio/audio-cues';
import type { ResourceType } from '../../shared/resource-types';

/**
 * Phase 7F: small procedural instruments for interface feedback, resource
 * identities and the original music. Natural sounds (water, wind, birds,
 * engines, footsteps) are recordings; only abstract feedback is synthesised.
 * Every voice is a handful of short-lived nodes that stop themselves.
 */

export type ToneOptions = {
  readonly freq: number;
  readonly type?: OscillatorType;
  readonly glideTo?: number;
  readonly attack?: number;
  readonly decay: number;
  readonly gain: number;
  readonly detune?: number;
  /** Extra partial (ratio to freq) for bell-like colour. */
  readonly partial?: number;
  readonly partialGain?: number;
};

export type NoiseOptions = {
  readonly duration: number;
  readonly filter: BiquadFilterType;
  readonly freq: number;
  readonly freqTo?: number;
  readonly q?: number;
  readonly attack?: number;
  readonly gain: number;
};

/** Semitone offsets of the D major pentatonic scale (D E F♯ A B). */
const PENTATONIC = [0, 2, 4, 7, 9];

export function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/** The n-th note of D major pentatonic upward from `baseMidi`. */
export function pentatonic(baseMidi: number, step: number): number {
  const octave = Math.floor(step / PENTATONIC.length);
  const degree = PENTATONIC[((step % PENTATONIC.length) + PENTATONIC.length) % PENTATONIC.length] ?? 0;
  return midiToHz(baseMidi + octave * 12 + degree);
}

export class Synth {
  private readonly ctx: AudioContext;
  private readonly noise: AudioBuffer;
  /** Short voices alive now (diagnostics). */
  active = 0;

  constructor(ctx: AudioContext) {
    this.ctx = ctx;
    // One second of shared white noise for every noise voice.
    this.noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    let seed = 0x1f2e3d4c;
    for (let i = 0; i < data.length; i += 1) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      data[i] = seed / 2147483648 - 1;
    }
  }

  private track(node: AudioScheduledSourceNode, nodes: AudioNode[]): void {
    this.active += 1;
    node.onended = () => {
      this.active = Math.max(0, this.active - 1);
      for (const n of nodes) n.disconnect();
    };
  }

  tone(out: AudioNode, at: number, o: ToneOptions): void {
    const ctx = this.ctx;
    const attack = o.attack ?? 0.005;
    const end = at + attack + o.decay;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(o.gain, at + attack);
    gain.gain.setTargetAtTime(0, at + attack, o.decay / 4);
    gain.connect(out);
    const osc = ctx.createOscillator();
    osc.type = o.type ?? 'sine';
    osc.frequency.setValueAtTime(o.freq, at);
    if (o.glideTo) osc.frequency.exponentialRampToValueAtTime(o.glideTo, at + attack + o.decay * 0.6);
    if (o.detune) osc.detune.value = o.detune;
    osc.connect(gain);
    const nodes: AudioNode[] = [osc, gain];
    if (o.partial) {
      const p = ctx.createOscillator();
      const pg = ctx.createGain();
      p.frequency.setValueAtTime(o.freq * o.partial, at);
      pg.gain.setValueAtTime(0, at);
      pg.gain.linearRampToValueAtTime(o.partialGain ?? o.gain * 0.3, at + attack);
      pg.gain.setTargetAtTime(0, at + attack, o.decay / 9);
      p.connect(pg);
      pg.connect(out);
      p.start(at);
      p.stop(end + 0.1);
      nodes.push(p, pg);
      p.onended = () => {
        p.disconnect();
        pg.disconnect();
      };
    }
    this.track(osc, nodes);
    osc.start(at);
    osc.stop(end + 0.15);
  }

  noiseBurst(out: AudioNode, at: number, o: NoiseOptions): void {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const filter = ctx.createBiquadFilter();
    filter.type = o.filter;
    filter.Q.value = o.q ?? 1;
    filter.frequency.setValueAtTime(o.freq, at);
    if (o.freqTo) filter.frequency.exponentialRampToValueAtTime(o.freqTo, at + o.duration);
    const gain = ctx.createGain();
    const attack = o.attack ?? Math.min(0.03, o.duration * 0.3);
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(o.gain, at + attack);
    gain.gain.setTargetAtTime(0, at + attack, Math.max(0.01, (o.duration - attack) / 3));
    src.connect(filter);
    filter.connect(gain);
    gain.connect(out);
    this.track(src, [src, filter, gain]);
    src.start(at, Math.random() * 0.5);
    src.stop(at + o.duration + 0.2);
  }

  /** The identity of each resource: short, soft and recognisable. `lift` transposes a cascade upward. */
  resource(out: AudioNode, at: number, resource: ResourceType, strength = 1, lift = 0): void {
    const k = strength;
    const up = Math.pow(2, lift / 12);
    switch (resource) {
      case 'electricity':
        this.tone(out, at, { freq: 880 * up, type: 'triangle', decay: 0.22, gain: 0.09 * k });
        this.tone(out, at + 0.06, { freq: 1320 * up, type: 'triangle', decay: 0.28, gain: 0.07 * k });
        this.noiseBurst(out, at, { duration: 0.08, filter: 'highpass', freq: 3200, gain: 0.025 * k });
        break;
      case 'water':
        this.noiseBurst(out, at, { duration: 0.38, filter: 'bandpass', freq: 950 * up, freqTo: 420 * up, q: 7, gain: 0.16 * k });
        this.tone(out, at + 0.03, { freq: 660 * up, glideTo: 520 * up, decay: 0.3, gain: 0.06 * k });
        break;
      case 'food':
        for (const [i, f] of [392, 494, 587].entries()) this.tone(out, at + i * 0.035, { freq: f * up, type: 'triangle', decay: 0.55, gain: 0.06 * k });
        break;
      case 'materials':
        this.tone(out, at, { freq: 523 * up, decay: 0.32, gain: 0.07 * k, partial: 2.76, partialGain: 0.035 * k });
        this.tone(out, at, { freq: 1440 * up, decay: 0.14, gain: 0.03 * k });
        this.noiseBurst(out, at, { duration: 0.05, filter: 'bandpass', freq: 3000, q: 3, gain: 0.04 * k });
        break;
      case 'ecology':
        this.noiseBurst(out, at, { duration: 0.55, filter: 'bandpass', freq: 2100, q: 1.6, attack: 0.16, gain: 0.05 * k });
        this.tone(out, at + 0.02, { freq: 587 * up, attack: 0.08, decay: 0.6, gain: 0.05 * k });
        this.tone(out, at + 0.1, { freq: 880 * up, attack: 0.08, decay: 0.55, gain: 0.035 * k });
        break;
    }
  }

  bell(out: AudioNode, at: number, freq: number, gain: number, decay = 1.2): void {
    this.tone(out, at, { freq, decay, gain, partial: 2.76, partialGain: gain * 0.25 });
  }

  /** Interface and gameplay feedback. */
  cue(out: AudioNode, at: number, id: GameplayCueId, strength: number, resource: ResourceType | null): void {
    const k = strength;
    switch (id) {
      case 'select':
        this.tone(out, at, { freq: 784, decay: 0.09, gain: 0.14 * k });
        this.tone(out, at, { freq: 1568, decay: 0.04, gain: 0.03 * k });
        break;
      case 'move':
        this.noiseBurst(out, at, { duration: 0.3, filter: 'bandpass', freq: 500, freqTo: 1400, q: 1.2, gain: 0.1 * k });
        this.tone(out, at + 0.02, { freq: 392, glideTo: 440, decay: 0.2, gain: 0.04 * k });
        break;
      case 'rotate-cw':
        this.noiseBurst(out, at, { duration: 0.24, filter: 'bandpass', freq: 700, freqTo: 1700, q: 1.4, gain: 0.09 * k });
        this.tone(out, at + 0.02, { freq: 523, glideTo: 659, decay: 0.18, gain: 0.05 * k });
        break;
      case 'rotate-ccw':
        this.noiseBurst(out, at, { duration: 0.24, filter: 'bandpass', freq: 1700, freqTo: 700, q: 1.4, gain: 0.09 * k });
        this.tone(out, at + 0.02, { freq: 659, glideTo: 523, decay: 0.18, gain: 0.05 * k });
        break;
      case 'place':
        this.tone(out, at, { freq: 140, glideTo: 110, decay: 0.24, gain: 0.22 * k });
        this.noiseBurst(out, at, { duration: 0.07, filter: 'lowpass', freq: 900, gain: 0.07 * k });
        break;
      case 'connect':
        if (resource) this.resource(out, at, resource, k);
        break;
      case 'disconnect':
        this.tone(out, at, { freq: 440, glideTo: 392, decay: 0.2, gain: 0.06 * k });
        this.tone(out, at + 0.13, { freq: 349, decay: 0.3, gain: 0.05 * k });
        break;
      case 'invalid':
        this.tone(out, at, { freq: 220, type: 'triangle', decay: 0.06, gain: 0.08 * k });
        this.tone(out, at + 0.09, { freq: 196, type: 'triangle', decay: 0.07, gain: 0.07 * k });
        break;
      case 'undo':
        this.noiseBurst(out, at, { duration: 0.26, filter: 'bandpass', freq: 1400, freqTo: 500, q: 1.2, gain: 0.08 * k });
        this.tone(out, at + 0.03, { freq: 587, glideTo: 440, decay: 0.2, gain: 0.045 * k });
        break;
      case 'reset':
        this.noiseBurst(out, at, { duration: 0.6, filter: 'bandpass', freq: 1800, freqTo: 300, q: 1, gain: 0.09 * k });
        this.tone(out, at + 0.1, { freq: 147, decay: 0.8, gain: 0.04 * k });
        this.tone(out, at + 0.1, { freq: 220, decay: 0.8, gain: 0.03 * k });
        break;
      case 'progress': {
        const step = Math.round(2 + k * 4);
        this.bell(out, at, pentatonic(74, step), 0.07, 0.8);
        break;
      }
      case 'achievement':
        [0, 2, 4, 5].forEach((s, i) => this.bell(out, at + i * 0.09, pentatonic(74, s), 0.06, 1.1));
        break;
      case 'medal':
        for (const f of [880, 1109, 1319]) this.bell(out, at, f, 0.045, 1.6);
        this.noiseBurst(out, at + 0.05, { duration: 0.45, filter: 'highpass', freq: 6000, gain: 0.012 });
        break;
      case 'milestone':
        for (const f of [294, 370, 440, 587]) this.tone(out, at, { freq: f, type: 'triangle', attack: 0.35, decay: 1.5, gain: 0.035 });
        break;
      case 'victory':
        [0, 2, 3, 5].forEach((s, i) => this.bell(out, at + i * 0.12, pentatonic(74, s), 0.06, 1.3));
        for (const f of [294, 440, 587]) this.tone(out, at + 0.5, { freq: f, type: 'triangle', attack: 0.2, decay: 1.6, gain: 0.03 });
        break;
      case 'exhausted':
        [440, 392, 330].forEach((f, i) => this.tone(out, at + i * 0.16, { freq: f, decay: 0.35, gain: 0.06 }));
        break;
    }
  }
}
