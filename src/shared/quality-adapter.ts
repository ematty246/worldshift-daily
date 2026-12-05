/**
 * The decision half of adaptive render quality, free of the renderer so it can be tested.
 *
 * Quality is lowered only after several slow measuring windows in a row, and raised only after several clearly fast
 * ones, with a pause after every change (hysteresis), so the picture never flip-flops between sharp and soft. Resolution
 * is always the last thing given up: other costs go first, and the pixel ratio never falls below `floor`.
 */

export type AdapterState = { readonly slow: number; readonly fast: number; readonly cooldown: number };
export const INITIAL_ADAPTER_STATE: AdapterState = { slow: 0, fast: 0, cooldown: 0 };

export type AdapterAction = 'none' | 'lowerResolution' | 'lowerTier' | 'raiseResolution';

/** Below this the game is not smooth enough (the target is a steady 30 or better). */
export const SLOW_FPS = 32;
/** Above this there is clear headroom to bring the sharpness back. */
export const FAST_FPS = 50;
export const SLOW_WINDOWS = 3;
export const FAST_WINDOWS = 3;
/** Windows to wait after any change before judging again (the new resolution needs a fair measurement). */
export const COOLDOWN_WINDOWS = 2;
export const RATIO_STEP = 0.25;

export type AdapterContext = {
  readonly ratio: number;
  /** The lowest ratio that still looks sharp: the scaler never goes below it. */
  readonly floor: number;
  /** The highest ratio the tier and screen allow. */
  readonly cap: number;
  readonly canLowerTier: boolean;
};

export function adaptStep(state: AdapterState, fps: number, context: AdapterContext): { readonly state: AdapterState; readonly action: AdapterAction; readonly ratio: number } {
  if (state.cooldown > 0) return { state: { slow: 0, fast: 0, cooldown: state.cooldown - 1 }, action: 'none', ratio: context.ratio };
  const slow = fps < SLOW_FPS ? state.slow + 1 : 0;
  const fast = fps > FAST_FPS ? state.fast + 1 : 0;
  if (slow >= SLOW_WINDOWS) {
    const cooldown = COOLDOWN_WINDOWS;
    if (context.ratio > context.floor + 0.01) return { state: { slow: 0, fast: 0, cooldown }, action: 'lowerResolution', ratio: Math.max(context.floor, context.ratio - RATIO_STEP) };
    if (context.canLowerTier) return { state: { slow: 0, fast: 0, cooldown }, action: 'lowerTier', ratio: context.ratio };
    return { state: { slow: 0, fast: 0, cooldown: 0 }, action: 'none', ratio: context.ratio };
  }
  if (fast >= FAST_WINDOWS && context.ratio < context.cap - 0.01) {
    return { state: { slow: 0, fast: 0, cooldown: COOLDOWN_WINDOWS }, action: 'raiseResolution', ratio: Math.min(context.cap, context.ratio + RATIO_STEP) };
  }
  return { state: { slow, fast, cooldown: 0 }, action: 'none', ratio: context.ratio };
}
