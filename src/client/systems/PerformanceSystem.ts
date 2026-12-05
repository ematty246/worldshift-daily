import type * as THREE from 'three';
import { INITIAL_ADAPTER_STATE, adaptStep, type AdapterState } from '../../shared/quality-adapter';
import type { FrameInfo, Updatable } from './AnimationSystem';

export type QualityTier = 'low' | 'medium' | 'high';
export type QualityPreference = 'auto' | QualityTier;

export type QualityProfile = {
  readonly tier: QualityTier;
  readonly maxPixelRatio: number;
  readonly shadows: boolean;
  readonly shadowMapSize: number;
  readonly antialias: boolean;
  readonly cloudDensity: number;
};

export const QUALITY_PROFILES: Readonly<Record<QualityTier, QualityProfile>> = {
  high: { tier: 'high', maxPixelRatio: 2, shadows: true, shadowMapSize: 2048, antialias: true, cloudDensity: 1 },
  medium: { tier: 'medium', maxPixelRatio: 1.75, shadows: true, shadowMapSize: 1024, antialias: true, cloudDensity: 0.75 },
  low: { tier: 'low', maxPixelRatio: 1, shadows: false, shadowMapSize: 512, antialias: false, cloudDensity: 0.45 },
};

const TIER_ORDER: readonly QualityTier[] = ['low', 'medium', 'high'];
const WINDOW_SECONDS = 2;
/** The adaptive scaler never goes below this on a dense screen: softer than this is visibly blurry. */
const MIN_PIXEL_RATIO = 1.25;
/**
 * Phones draw few CSS pixels, so a sharper ratio costs little: the medium tier may go up to 2 while the whole canvas
 * stays within about this many device pixels (a 360×780 phone gets 2.0, a tablet or laptop keeps the tier's cap).
 */
const PHONE_PIXEL_BUDGET = 1_200_000;

type NavigatorWithMemory = Navigator & { deviceMemory?: number };

function hasDeviceMemory(nav: Navigator): nav is NavigatorWithMemory {
  return 'deviceMemory' in nav;
}

/** Conservative starting tier from coarse device signals. Adaptation refines it at runtime. */
export function detectInitialTier(): QualityTier {
  const cores = navigator.hardwareConcurrency || 4;
  const memory = hasDeviceMemory(navigator) ? (navigator.deviceMemory ?? 4) : 4;
  const coarse = window.matchMedia('(pointer: coarse)').matches;
  const smallScreen = Math.min(window.screen.width, window.screen.height) < 500;
  if (cores <= 2 || memory <= 2) return 'low';
  if (coarse || smallScreen || cores <= 4 || memory <= 4) return 'medium';
  return 'high';
}

/**
 * Measures real frame times and adapts render resolution first, then the
 * quality tier, keeping interaction smooth inside Reddit's embedded view.
 */
export class PerformanceSystem implements Updatable {
  private profile: QualityProfile;
  private pixelRatio: number;
  /** CSS size of the canvas (width × height), known after the first resize. */
  private viewArea = 0;
  private frames = 0;
  private elapsed = 0;
  private warmup = 3;
  private adapter: AdapterState = INITIAL_ADAPTER_STATE;
  private measuredFps = 0;
  private readonly listeners = new Set<(profile: QualityProfile) => void>();
  /** Resolution-only changes: they resize the canvas and nothing else (no shadow or detail rebuild). */
  private readonly resolutionListeners = new Set<() => void>();

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private preference: QualityPreference,
  ) {
    this.profile = QUALITY_PROFILES[preference === 'auto' ? detectInitialTier() : preference];
    this.pixelRatio = this.ratioCap();
  }

  /** Largest ratio the current tier and screen allow. */
  private ratioCap(): number {
    let cap = this.profile.maxPixelRatio;
    // Automatic quality never draws a dense phone screen below the sharp floor, even on the Battery-saver tier: a world
    // rendered at 1x on a 3x screen is visibly blurry. Other costs (shadows, clouds, detail) are given up first.
    if (this.preference === 'auto') cap = Math.max(cap, MIN_PIXEL_RATIO);
    if (this.profile.tier === 'medium' && this.viewArea > 0) cap = Math.max(cap, Math.min(2, Math.sqrt(PHONE_PIXEL_BUDGET / this.viewArea)));
    return Math.min(window.devicePixelRatio || 1, cap);
  }

  get current(): QualityProfile {
    return this.profile;
  }

  get fps(): number {
    return this.measuredFps;
  }

  get resolutionScale(): number {
    return this.pixelRatio;
  }

  onChange(listener: (profile: QualityProfile) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onResolutionChange(listener: () => void): () => void {
    this.resolutionListeners.add(listener);
    return () => this.resolutionListeners.delete(listener);
  }

  setPreference(preference: QualityPreference): void {
    this.preference = preference;
    const tier = preference === 'auto' ? detectInitialTier() : preference;
    this.applyTier(tier);
  }

  getPreference(): QualityPreference {
    return this.preference;
  }

  /** Re-applies the current pixel ratio (after resize or tier change). */
  applyResolution(width: number, height: number): void {
    // A new screen size or orientation can change the cap: a ratio that was at the old cap follows it, one the scaler lowered stays.
    const before = this.ratioCap();
    this.viewArea = width * height;
    const after = this.ratioCap();
    if (this.pixelRatio >= before - 0.01) this.pixelRatio = after;
    else this.pixelRatio = Math.min(this.pixelRatio, after);
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(width, height, false);
  }

  /** Ignore the next frames (e.g. after the tab becomes visible again). */
  resetMeasurement(): void {
    this.frames = 0;
    this.elapsed = 0;
    this.warmup = 1;
    this.adapter = INITIAL_ADAPTER_STATE;
  }

  update(frame: FrameInfo): void {
    if (frame.dt <= 0) return;
    this.frames += 1;
    this.elapsed += frame.dt;
    if (this.elapsed < WINDOW_SECONDS) return;
    const fps = this.frames / this.elapsed;
    this.frames = 0;
    this.elapsed = 0;
    if (this.warmup > 0) {
      this.warmup -= 1;
      return;
    }
    this.measuredFps = fps;
    if (this.preference !== 'auto') return;

    // A heavy frame (the whole civilization in view after Reset Camera) must not by itself turn the picture soft: only a
    // sustained slow run lowers the resolution, and it is raised again as soon as there is clear headroom.
    const index = TIER_ORDER.indexOf(this.profile.tier);
    const lower = TIER_ORDER[index - 1];
    const decision = adaptStep(this.adapter, fps, {
      ratio: this.pixelRatio,
      floor: Math.min(MIN_PIXEL_RATIO, this.ratioCap()),
      cap: this.ratioCap(),
      canLowerTier: lower !== undefined,
    });
    this.adapter = decision.state;
    if (decision.action === 'lowerResolution' || decision.action === 'raiseResolution') this.setPixelRatio(decision.ratio);
    else if (decision.action === 'lowerTier' && lower) this.applyTier(lower);
  }

  private setPixelRatio(ratio: number): void {
    // Only the canvas size follows a new ratio; shadows, detail and effects are left as they are.
    this.pixelRatio = ratio;
    for (const listener of this.resolutionListeners) listener();
  }

  private applyTier(tier: QualityTier): void {
    this.profile = QUALITY_PROFILES[tier];
    this.pixelRatio = this.ratioCap();
    this.resetMeasurement();
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) listener(this.profile);
  }
}
