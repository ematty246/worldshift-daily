import type { PresentationAudioEvent } from '../cinematic/cinematic-hooks.ts';
import type { CameraMode } from '../cinematic/camera-modes.ts';
import type { ResourceType } from '../resource-types.ts';

/**
 * Phase 7F: the restoration cinematic's audio, driven only by the camera
 * director's own events (the same frame clock as the pulses and blooms), so
 * there is no second timer that could drift. It also decides which music
 * the current camera mode should hear.
 */

export type MusicState = 'off' | 'splash' | 'overview' | 'tour' | 'explore' | 'victory';

export type CinematicCommand =
  | { readonly type: 'resource'; readonly resource: ResourceType; readonly final: boolean; readonly index: number }
  | { readonly type: 'bloom'; readonly index: number }
  | { readonly type: 'swell' }
  | { readonly type: 'celebrate' }
  | { readonly type: 'resolve' }
  | { readonly type: 'theme' }
  | { readonly type: 'stop'; readonly fade: number }
  | { readonly type: 'music'; readonly state: MusicState };

/** Layered activation sounds are capped; a large network still sounds like a cascade, not a wall. */
export const MAX_RESOURCE_CUES = 8;
export const MAX_BLOOM_CUES = 6;

export function musicForMode(mode: CameraMode): MusicState {
  switch (mode) {
    case 'tour':
      return 'tour';
    case 'explore':
      return 'explore';
    case 'cinematic':
      return 'victory';
    default:
      return 'overview';
  }
}

export class CinematicScore {
  private running = false;
  private resources = 0;
  private blooms = 0;
  private readonly heard = new Set<string>();
  private themePlayed = false;

  get active(): boolean {
    return this.running;
  }

  /** Commands for one director event, in order. Replays produce the same score (they are cosmetic). */
  handle(event: PresentationAudioEvent): CinematicCommand[] {
    switch (event.type) {
      case 'cinematic-start':
        this.running = true;
        this.themePlayed = false;
        return [{ type: 'music', state: 'victory' }, { type: 'swell' }];
      case 'resource-activation': {
        if (!this.running) return [];
        // The director may report a connection once per pulse; each bridge sounds once.
        if (this.heard.has(event.connectionId) || this.resources >= MAX_RESOURCE_CUES) return [];
        this.heard.add(event.connectionId);
        const index = this.resources;
        this.resources += 1;
        return [{ type: 'resource', resource: event.resource, final: event.final, index }];
      }
      case 'island-restored': {
        if (!this.running || this.blooms >= MAX_BLOOM_CUES) return [];
        const index = this.blooms;
        this.blooms += 1;
        return [{ type: 'bloom', index }];
      }
      case 'celebration':
        return [{ type: 'celebrate' }];
      case 'cinematic-beat':
        if (event.beat === 'reveal') return [{ type: 'resolve' }];
        if (event.beat === 'settle' && !this.themePlayed) {
          this.themePlayed = true;
          return [{ type: 'theme' }];
        }
        return [];
      case 'cinematic-end': {
        const out: CinematicCommand[] = [];
        if (event.skipped) out.push({ type: 'stop', fade: 0.35 });
        // Reduced motion ends at once: the result still gets its short theme.
        else if (!this.themePlayed) out.push({ type: 'theme' });
        out.push({ type: 'music', state: 'overview' });
        this.reset();
        return out;
      }
      default:
        return [];
    }
  }

  reset(): void {
    this.running = false;
    this.resources = 0;
    this.blooms = 0;
    this.heard.clear();
    this.themePlayed = false;
  }
}
