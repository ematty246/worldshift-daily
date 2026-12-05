import type { TimePeriod } from '../environment/time-of-day.ts';
import type { ThunderEvent, WeatherOverride, WeatherState } from './weather-controller.ts';
import { WEATHER_LABELS, type WeatherCondition, type WeatherMode } from './weather-types.ts';

/**
 * Typed integration points for later subphases. Phase 7D only defines them
 * (and the snapshot/indicator builders, which are pure); 7E–7H implement the
 * consumers.
 */

/** Phase 7E – cinematic restoration: temporarily steer the atmosphere, then release it. */
export type CinematicAtmosphereHooks = {
  setAtmosphereOverride(override: WeatherOverride | null): void;
};

/** Phase 7E – celebration particles will be added as another effect kind on the per-island effect meshes. */
export type CelebrationRequest = { readonly islandId: string; readonly durationSeconds: number; readonly color: number };

/** Phase 7F – everything ambient audio needs, refreshed per frame without allocation. */
export type EnvironmentalAudioSnapshot = {
  rain: number;
  /** Snowfall 0‒1: a soft winter wind bed under falling snow (no rain or splash sounds). */
  snow: number;
  wind: number;
  gust: number;
  /** Per island id, 0‒1 waterfall / spillway activity (restoration-driven flow). */
  waterfalls: Record<string, number>;
  /** Per island id, 0‒1 industrial activity (Forge chimneys, Voltspire vents). */
  industry: Record<string, number>;
  period: TimePeriod;
  night: number;
};

export type EnvironmentalAudioHooks = {
  audioSnapshot(): Readonly<EnvironmentalAudioSnapshot>;
  onThunder(listener: (event: ThunderEvent) => void): () => void;
};

/** Phase 7G – a compact weather indicator for the HUD and accessible settings. */
export type WeatherIndicator = {
  readonly condition: WeatherCondition;
  readonly label: string;
  /** Icon key for the future HUD glyph set. */
  readonly icon: 'sun' | 'cloud' | 'rain' | 'fog' | 'storm' | 'rainbow' | 'snow';
  readonly mode: WeatherMode;
  /** Full sentence for screen readers. */
  readonly description: string;
};

const ICONS: Readonly<Record<WeatherCondition, WeatherIndicator['icon']>> = {
  clear: 'sun',
  cloudy: 'cloud',
  rain: 'rain',
  fog: 'fog',
  storm: 'storm',
  postrain: 'rainbow',
  snow: 'snow',
};

export function describeWeather(state: Pick<WeatherState, 'condition' | 'target' | 'preference' | 'transition'>): WeatherIndicator {
  const label = WEATHER_LABELS[state.condition];
  const heading = state.transition.active && state.target !== state.condition ? ` · turning ${WEATHER_LABELS[state.target].toLowerCase()}` : '';
  const source = 'fixed';
  return {
    condition: state.condition,
    label,
    icon: ICONS[state.condition],
    mode: state.preference,
    description: `${label}${heading} (${source} weather, cosmetic only)`,
  };
}

/** Phase 7H – diagnostics and adaptive budgets. */
export type WeatherDiagnostics = {
  readonly tier: 'low' | 'medium' | 'high';
  readonly rainDrops: number;
  readonly islandParticles: number;
  readonly surfaceMarks: number;
  readonly mistBanks: number;
  readonly drawCalls: number;
  /** Mean CPU time of the weather update, milliseconds (rolling). */
  readonly updateMs: number;
};
