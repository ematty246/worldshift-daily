import type { AudioHudModel } from './audio-hooks.ts';

/**
 * Phase 7F.1: one honest sentence about the audio state for the settings
 * panel. It never claims sound is playing just because mute is off: "running"
 * is only said once the context runs *and* its clock was seen advancing.
 */
export type AudioStateTone = 'ok' | 'info' | 'warn';

export type AudioStateLine = { readonly text: string; readonly tone: AudioStateTone };

export function describeAudioState(model: Pick<AudioHudModel, 'status' | 'muted' | 'engine' | 'clock'>): AudioStateLine {
  if (model.muted) return { text: 'Muted. Unmute to hear sound.', tone: 'info' };
  if (model.engine === 'fallback') return { text: 'Full audio could not start here; simplified ambience is playing.', tone: 'warn' };
  switch (model.status) {
    case 'unavailable':
      return { text: 'Audio failed to initialise on this device. The game works fully without sound.', tone: 'warn' };
    case 'locked':
      return { text: 'Audio is off until you tap Enable sound (or anywhere in the game).', tone: 'info' };
    case 'starting':
      return { text: 'Starting audio…', tone: 'info' };
    case 'blocked':
      return { text: 'The browser is blocking playback. Tap Enable sound.', tone: 'warn' };
    case 'paused':
      return { text: 'Audio is paused.', tone: 'info' };
    case 'running':
      if (model.clock === 'stalled') return { text: 'Audio is running but its clock is stuck, so nothing can be heard. Try Test sound, or reload.', tone: 'warn' };
      if (model.clock === 'advancing') return { text: 'Audio is running. Use Test sound to check your speaker and volume.', tone: 'ok' };
      return { text: 'Audio started; checking output…', tone: 'info' };
  }
}
