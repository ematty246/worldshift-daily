/**
 * Phase 7F: the bundled audio clips (src/client/public/audio). Every clip is
 * a mono MP3 rendered from an individually verified CC0 recording; see
 * docs/phase-7f-audio-asset-manifest.md for sources, creators and licences.
 * MP3 decodes in every target browser (desktop, Android Chrome, iOS Safari).
 */

export const AUDIO_CLIP_BYTES = {
  'amb-birds': 182448,
  'amb-chatter': 108216,
  'amb-crickets': 61560,
  'amb-gust': 30240,
  'amb-rain': 140364,
  'amb-wind': 144288,
  'bird-call': 21420,
  'clank-a': 6264,
  'clank-b': 6264,
  'clank-c': 6264,
  'engine-car': 19440,
  'engine-diesel': 36288,
  'insect-a': 4968,
  'insect-b': 4104,
  'machine-hum': 60264,
  'machine-motor': 30240,
  'machine-pump': 10584,
  'machine-vent': 38664,
  'machine-works': 24408,
  'splash-a': 4284,
  'splash-b': 4536,
  'splash-c': 4536,
  'steam-a': 11448,
  'steam-b': 11448,
  'step-1': 1728,
  'step-2': 1728,
  'step-3': 3168,
  'step-4': 3168,
  'step-5': 2880,
  'step-6': 2304,
  thunder: 78408,
  'water-fountain': 10836,
  'water-rush': 77364,
  'water-stream': 112392,
} as const;

export type AudioClipId = keyof typeof AUDIO_CLIP_BYTES;

export const AUDIO_CLIP_IDS: readonly AudioClipId[] = [
  'amb-birds',
  'amb-chatter',
  'amb-crickets',
  'amb-gust',
  'amb-rain',
  'amb-wind',
  'bird-call',
  'clank-a',
  'clank-b',
  'clank-c',
  'engine-car',
  'engine-diesel',
  'insect-a',
  'insect-b',
  'machine-hum',
  'machine-motor',
  'machine-pump',
  'machine-vent',
  'machine-works',
  'splash-a',
  'splash-b',
  'splash-c',
  'steam-a',
  'steam-b',
  'step-1',
  'step-2',
  'step-3',
  'step-4',
  'step-5',
  'step-6',
  'thunder',
  'water-fountain',
  'water-rush',
  'water-stream',
];

/** Loops play continuously (crossfaded seams); the rest are one-shots. */
export const LOOPING_CLIPS: ReadonlySet<AudioClipId> = new Set<AudioClipId>([
  'amb-birds',
  'amb-chatter',
  'amb-crickets',
  'amb-gust',
  'amb-rain',
  'amb-wind',
  'engine-car',
  'engine-diesel',
  'machine-hum',
  'machine-motor',
  'machine-pump',
  'machine-vent',
  'machine-works',
  'water-fountain',
  'water-rush',
  'water-stream',
]);

export const FOOTSTEP_CLIPS: readonly AudioClipId[] = ['step-1', 'step-2', 'step-3', 'step-4', 'step-5', 'step-6'];
export const SPLASH_CLIPS: readonly AudioClipId[] = ['splash-a', 'splash-b', 'splash-c'];
export const CLANK_CLIPS: readonly AudioClipId[] = ['clank-a', 'clank-b', 'clank-c'];
export const STEAM_CLIPS: readonly AudioClipId[] = ['steam-a', 'steam-b'];
export const INSECT_CLIPS: readonly AudioClipId[] = ['insect-a', 'insect-b'];

/** Total compressed size of every bundled clip (bytes). */
export function totalClipBytes(): number {
  let total = 0;
  for (const id of AUDIO_CLIP_IDS) total += AUDIO_CLIP_BYTES[id];
  return total;
}

export function clipUrl(base: string, id: AudioClipId): string {
  return `${base}audio/${id}.mp3`;
}
