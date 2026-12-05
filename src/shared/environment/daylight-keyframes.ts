import { MINUTES_PER_DAY, normalizeMinutes } from './time-of-day.ts';

/**
 * The look of the world at selected moments of the local day. Between two
 * keyframes every value is interpolated continuously (smoothstep eased), so the
 * environment depends on the real hour *and* minute – 10:00 and 15:00 differ.
 *
 * Colours are sRGB hex. 10:00 reproduces the Phase 7A look (`DEFAULT_LIGHTING`).
 * Glow values multiply the restoration glow of an emissive group: dormant
 * islands stay unlit (their glow is 0) however high these are.
 */
export type Keyframe = {
  readonly at: number;
  /** Key light colour/intensity while it is the sun, and while it is the moon. */
  readonly sun: number;
  readonly sunI: number;
  readonly moon: number;
  readonly moonI: number;
  readonly hSky: number;
  readonly hGround: number;
  readonly hI: number;
  readonly fill: number;
  readonly fillI: number;
  readonly zen: number;
  readonly hor: number;
  readonly warm: number;
  readonly deep: number;
  readonly abyss: number;
  readonly fog: number;
  readonly fogN: number;
  readonly fogF: number;
  readonly exp: number;
  readonly cloud: number;
  readonly cloudE: number;
  readonly cloudEI: number;
  readonly win: number;
  readonly lamp: number;
  readonly sig: number;
  readonly scr: number;
  readonly ind: number;
  /** Water: reflected sky, light tint, specular colour, faint night glow (0‒1). */
  readonly wSky: number;
  readonly wTint: number;
  readonly wSpec: number;
  readonly wGlow: number;
  /** Multiplier for bridge, link and port glow so connections read at night. */
  readonly glow: number;
};

export type NumericKey = Exclude<keyof Keyframe, 'at'>;

const m = (h: number, min = 0): number => h * 60 + min;

export const NIGHT_FRAME: Keyframe = {
  at: 0, sun: 0xffb070, sunI: 0, moon: 0xa8c0ff, moonI: 1.3,
  hSky: 0x6a8cd2, hGround: 0x2e3e6c, hI: 1.08, fill: 0x7090dc, fillI: 0.75,
  zen: 0x0a1233, hor: 0x223870, warm: 0x2e437e, deep: 0x14234e, abyss: 0x0b1636,
  fog: 0x223870, fogN: 60, fogF: 270, exp: 1.12,
  cloud: 0x6f80ac, cloudE: 0x1f2a4d, cloudEI: 0.25,
  win: 2.3, lamp: 2.3, sig: 1.6, scr: 1.5, ind: 1.9,
  wSky: 0x5870b0, wTint: 0x8098d8, wSpec: 0xd0deff, wGlow: 0.7, glow: 1.9,
};

export const KEYFRAMES: readonly Keyframe[] = [
  NIGHT_FRAME,
  { ...NIGHT_FRAME, at: m(5), moonI: 1.2, hI: 1.05, zen: 0x0d1840, hor: 0x2c3f78, warm: 0x4a4a82, fog: 0x2c3f78, win: 1.25, lamp: 1.5 },
  // Dawn: the moon fades out before the sun takes over the shadows.
  { ...NIGHT_FRAME, at: m(5, 30), sunI: 0.05, moonI: 0.05, hSky: 0x7f8cc0, hGround: 0x4a4458, hI: 0.98, fill: 0x8a90c8, fillI: 0.5, zen: 0x233a7a, hor: 0x7a6a9c, warm: 0xc08ca0, deep: 0x3c4a80, abyss: 0x1b2552, fog: 0x7a6a9c, fogN: 50, fogF: 230, exp: 1.06, cloud: 0x9a8cb4, cloudE: 0x4a3f6a, cloudEI: 0.3, win: 1.9, lamp: 1.9, sig: 1.4, scr: 1.3, ind: 1.5, wSky: 0x8a82b4, wTint: 0xa8a0d0, wSpec: 0xffc8b8, wGlow: 0.4, glow: 1.6 },
  { at: m(6), sun: 0xffa868, sunI: 0.6, moon: 0xa9c0ff, moonI: 0, hSky: 0xb8bcd8, hGround: 0x6a5a58, hI: 0.9, fill: 0xb0a8d0, fillI: 0.32, zen: 0x4a6aa8, hor: 0xf2b08c, warm: 0xffc09a, deep: 0xc29a98, abyss: 0x66688c, fog: 0xe8b898, fogN: 48, fogF: 215, exp: 1.04, cloud: 0xffd2b8, cloudE: 0xb88c94, cloudEI: 0.3, win: 0.95, lamp: 1.1, sig: 1.2, scr: 1.1, ind: 1.1, wSky: 0xf4c4a8, wTint: 0xffe0cc, wSpec: 0xffc890, wGlow: 0.25, glow: 1.3 },
  { at: m(6, 30), sun: 0xffc98c, sunI: 1.35, moon: 0xa9c0ff, moonI: 0, hSky: 0xd2d6e6, hGround: 0x8a7860, hI: 1.0, fill: 0xc0c4e8, fillI: 0.36, zen: 0x6a90c8, hor: 0xf0cdb0, warm: 0xffd6ae, deep: 0xc4b0a6, abyss: 0x7a86a4, fog: 0xe6c8ac, fogN: 52, fogF: 225, exp: 1.02, cloud: 0xfff0e2, cloudE: 0xd8b8a8, cloudEI: 0.32, win: 0.7, lamp: 0.8, sig: 1.05, scr: 0.95, ind: 0.95, wSky: 0xf0d8c4, wTint: 0xfff0e4, wSpec: 0xffd8a0, wGlow: 0.12, glow: 1.15 },
  { at: m(8), sun: 0xffe0b0, sunI: 2.0, moon: 0xa9c0ff, moonI: 0, hSky: 0xd4e2f2, hGround: 0x8c7c64, hI: 1.12, fill: 0xb8cbee, fillI: 0.4, zen: 0x78a2d0, hor: 0xcfdbe4, warm: 0xf0dcc0, deep: 0xa4bccc, abyss: 0x607e9c, fog: 0xcfdbe2, fogN: 62, fogF: 262, exp: 1.0, cloud: 0xf8f4ec, cloudE: 0xc4d0dc, cloudEI: 0.32, win: 0.14, lamp: 0.04, sig: 0.85, scr: 0.75, ind: 0.8, wSky: 0xdae8f2, wTint: 0xffffff, wSpec: 0xfff0d0, wGlow: 0, glow: 1.05 },
  // 10:00 is the Phase 7A look (DEFAULT_LIGHTING and the original sky).
  { at: m(10), sun: 0xffeccc, sunI: 2.45, moon: 0xa9c0ff, moonI: 0, hSky: 0xd2e2f2, hGround: 0x8d7c66, hI: 1.2, fill: 0xb4c9ee, fillI: 0.4, zen: 0x7fa6cc, hor: 0xc4d6e4, warm: 0xecdcc4, deep: 0x9cb6cc, abyss: 0x5b7896, fog: 0xc4d6e4, fogN: 75, fogF: 290, exp: 1.0, cloud: 0xf3f6f9, cloudE: 0xb9cadb, cloudEI: 0.32, win: 0.08, lamp: 0, sig: 0.8, scr: 0.7, ind: 0.75, wSky: 0xd4e6f2, wTint: 0xffffff, wSpec: 0xffffff, wGlow: 0, glow: 1 },
  { at: m(12), sun: 0xfff3dc, sunI: 2.6, moon: 0xa9c0ff, moonI: 0, hSky: 0xd8eafc, hGround: 0x8c7e68, hI: 1.26, fill: 0xb0ccf4, fillI: 0.42, zen: 0x5c9ae4, hor: 0xb6d8f4, warm: 0xe2e6e0, deep: 0x9cc2e2, abyss: 0x6892c2, fog: 0xb6d8f2, fogN: 82, fogF: 310, exp: 1.0, cloud: 0xffffff, cloudE: 0xc2d4e8, cloudEI: 0.3, win: 0.06, lamp: 0, sig: 0.8, scr: 0.7, ind: 0.75, wSky: 0xd0e8fa, wTint: 0xffffff, wSpec: 0xffffff, wGlow: 0, glow: 1 },
  { at: m(15), sun: 0xffedc6, sunI: 2.4, moon: 0xa9c0ff, moonI: 0, hSky: 0xd6e2f0, hGround: 0x8e7c62, hI: 1.16, fill: 0xb8c8ec, fillI: 0.4, zen: 0x6a9ad6, hor: 0xbcd6ec, warm: 0xf0e0c0, deep: 0x9ab8d4, abyss: 0x6484aa, fog: 0xbcd4e8, fogN: 76, fogF: 296, exp: 1.0, cloud: 0xfbf6ec, cloudE: 0xc4cedc, cloudEI: 0.32, win: 0.08, lamp: 0, sig: 0.8, scr: 0.7, ind: 0.75, wSky: 0xd4e4f0, wTint: 0xfffaf0, wSpec: 0xfff0d4, wGlow: 0, glow: 1 },
  { at: m(16), sun: 0xffdea0, sunI: 2.1, moon: 0xa9c0ff, moonI: 0, hSky: 0xdadce2, hGround: 0x8c7660, hI: 1.08, fill: 0xc4c4e0, fillI: 0.38, zen: 0x6c8ccc, hor: 0xd4d4d8, warm: 0xf4d8b0, deep: 0xa0b0c8, abyss: 0x607496, fog: 0xd6d2cc, fogN: 70, fogF: 280, exp: 1.0, cloud: 0xfff0dc, cloudE: 0xd0c4c4, cloudEI: 0.34, win: 0.1, lamp: 0.02, sig: 0.85, scr: 0.75, ind: 0.8, wSky: 0xe8dcc8, wTint: 0xfff0dc, wSpec: 0xffe4b0, wGlow: 0, glow: 1.02 },
  // Golden hour.
  { at: m(17, 30), sun: 0xffa05a, sunI: 1.8, moon: 0xa9c0ff, moonI: 0, hSky: 0xeac8b0, hGround: 0x8a6a50, hI: 0.98, fill: 0xd49c94, fillI: 0.32, zen: 0x5a6cb0, hor: 0xffb47a, warm: 0xff985a, deep: 0xcf8878, abyss: 0x6a5a88, fog: 0xf0b48a, fogN: 58, fogF: 250, exp: 1.0, cloud: 0xffcfa4, cloudE: 0xe0907c, cloudEI: 0.4, win: 0.6, lamp: 0.55, sig: 1.0, scr: 0.9, ind: 0.95, wSky: 0xffc490, wTint: 0xffe8d2, wSpec: 0xffbe78, wGlow: 0.05, glow: 1.12 },
  { at: m(18, 15), sun: 0xff7a4a, sunI: 0.55, moon: 0xa9c0ff, moonI: 0.12, hSky: 0xb892a8, hGround: 0x5c4658, hI: 0.84, fill: 0xa086b0, fillI: 0.32, zen: 0x38458a, hor: 0xff8e74, warm: 0xff6e5c, deep: 0xaa607c, abyss: 0x4b4074, fog: 0xc87c84, fogN: 52, fogF: 240, exp: 1.02, cloud: 0xe8988c, cloudE: 0x8c5a78, cloudEI: 0.36, win: 1.4, lamp: 1.4, sig: 1.3, scr: 1.15, ind: 1.2, wSky: 0xe8909a, wTint: 0xf2c0c4, wSpec: 0xff9a7a, wGlow: 0.15, glow: 1.4 },
  // Dusk: the sun has set; both key lights are faint here so the shadow switch is invisible.
  { at: m(18, 30), sun: 0xff6a44, sunI: 0.05, moon: 0xb8b0e8, moonI: 0.05, hSky: 0x8a84b8, hGround: 0x433d5a, hI: 0.98, fill: 0x8a80c0, fillI: 0.5, zen: 0x2f3a7c, hor: 0xb87a9c, warm: 0xd8708a, deep: 0x7a4e88, abyss: 0x3a3462, fog: 0x7e6296, fogN: 52, fogF: 245, exp: 1.04, cloud: 0xb08aa8, cloudE: 0x5a4a82, cloudEI: 0.32, win: 1.8, lamp: 1.8, sig: 1.4, scr: 1.3, ind: 1.4, wSky: 0xa88ab4, wTint: 0xb4a4d4, wSpec: 0xffa0a0, wGlow: 0.3, glow: 1.6 },
  { at: m(18, 45), sun: 0xff6a44, sunI: 0, moon: 0xb4b8f0, moonI: 0.5, hSky: 0x6e7ab8, hGround: 0x363a58, hI: 1.0, fill: 0x6c80c4, fillI: 0.55, zen: 0x232f70, hor: 0x74609c, warm: 0xa05f96, deep: 0x463e82, abyss: 0x232658, fog: 0x5a5090, fogN: 54, fogF: 255, exp: 1.08, cloud: 0x8a84b4, cloudE: 0x363e76, cloudEI: 0.28, win: 2.0, lamp: 2.1, sig: 1.5, scr: 1.4, ind: 1.6, wSky: 0x7a84bc, wTint: 0x8a98d0, wSpec: 0xd0c8ff, wGlow: 0.45, glow: 1.75 },
  { ...NIGHT_FRAME, at: m(19, 45) },
];

const FIELDS: readonly NumericKey[] = [
  'sun', 'sunI', 'moon', 'moonI', 'hSky', 'hGround', 'hI', 'fill', 'fillI', 'zen', 'hor', 'warm', 'deep', 'abyss', 'fog', 'fogN', 'fogF', 'exp',
  'cloud', 'cloudE', 'cloudEI', 'win', 'lamp', 'sig', 'scr', 'ind', 'wSky', 'wTint', 'wSpec', 'wGlow', 'glow',
];

const COLOR_FIELDS: ReadonlySet<NumericKey> = new Set<NumericKey>(['sun', 'moon', 'hSky', 'hGround', 'fill', 'zen', 'hor', 'warm', 'deep', 'abyss', 'fog', 'cloud', 'cloudE', 'wSky', 'wTint', 'wSpec']);

/** Interpolates two sRGB hex colours channel-wise. */
export function lerpHex(a: number, b: number, t: number): number {
  const ar = (a >> 16) & 255;
  const ag = (a >> 8) & 255;
  const ab = a & 255;
  const r = Math.round(ar + (((b >> 16) & 255) - ar) * t);
  const g = Math.round(ag + (((b >> 8) & 255) - ag) * t);
  const bl = Math.round(ab + ((b & 255) - ab) * t);
  return (r << 16) | (g << 8) | bl;
}

export type InterpolatedFrame = { [K in NumericKey]: number };

export function createInterpolatedFrame(): InterpolatedFrame {
  return {
    sun: 0, sunI: 0, moon: 0, moonI: 0, hSky: 0, hGround: 0, hI: 0, fill: 0, fillI: 0, zen: 0, hor: 0, warm: 0, deep: 0, abyss: 0,
    fog: 0, fogN: 0, fogF: 0, exp: 0, cloud: 0, cloudE: 0, cloudEI: 0, win: 0, lamp: 0, sig: 0, scr: 0, ind: 0, wSky: 0, wTint: 0, wSpec: 0, wGlow: 0, glow: 0,
  };
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

/**
 * Samples the cyclic keyframe table at a local time, writing into `target`
 * (no allocation). The last frame blends back into the first across midnight.
 */
export function sampleKeyframes(minutes: number, target: InterpolatedFrame, frames: readonly Keyframe[] = KEYFRAMES): InterpolatedFrame {
  const time = normalizeMinutes(minutes);
  let index = frames.length - 1;
  for (let i = 0; i < frames.length; i += 1) {
    const frame = frames[i];
    if (frame && frame.at <= time) index = i;
    else break;
  }
  const from = frames[index] ?? NIGHT_FRAME;
  const next = frames[(index + 1) % frames.length] ?? NIGHT_FRAME;
  const span = normalizeMinutes(next.at - from.at) || MINUTES_PER_DAY;
  const t = smooth(Math.min(1, Math.max(0, normalizeMinutes(time - from.at) / span)));
  for (const key of FIELDS) {
    target[key] = COLOR_FIELDS.has(key) ? lerpHex(from[key], next[key], t) : from[key] + (next[key] - from[key]) * t;
  }
  return target;
}
