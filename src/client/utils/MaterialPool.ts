import * as THREE from 'three';
import type { EmissiveGroup } from '../../shared/island-design/blueprint-types';
import { wetSurface } from '../../shared/island-design/environment';
import { clamp, smoothstep } from './math';
import { WEATHER_UNIFORMS } from '../weather/WeatherUniforms';

/** Shared, monotonically increasing time uniform used by wind and water shaders. */
export const SHARED_TIME: { value: number } = { value: 0 };

type MaterialSpec = {
  /** Healthy / operational base colour (sRGB hex). */
  readonly color: number;
  /** Optional explicit dormant colour; otherwise derived by desaturation. */
  readonly dormant?: number;
  /** Optional explicit flourishing colour; otherwise a gently enriched base colour. */
  readonly flourish?: number;
  readonly emissive?: number;
  /** Emissive intensity at dormant, recovering, operational, flourishing. */
  readonly glow?: readonly [number, number, number, number];
  /** Relative emissive pulse amplitude while active. */
  readonly pulse?: number;
  /** Maximum wind sway amplitude reached when flourishing. */
  readonly wind?: number;
  readonly roughness?: number;
  readonly metalness?: number;
  readonly vertexColors?: boolean;
  readonly side?: THREE.Side;
  /** See-through material (clear glass): 0‒1. Such a surface never writes depth, so what is behind it stays visible. */
  readonly opacity?: number;
  /** Smooth (per-vertex) shading for rounded organic forms; default is the faceted look. */
  readonly smooth?: boolean;
  /** How much snow settles on it (default 1; roads and timber hold less). Glowing materials never take snow. */
  readonly snow?: number;
  /** Emissive group a day/night cycle can drive (Phase 7B). */
  readonly group?: EmissiveGroup;
  /** Shader desaturation at dormant, recovering, operational, flourishing (negative enriches). */
  readonly desaturate?: readonly [number, number, number, number];
  /** How strongly rain wets this surface (1 roads, roofs and soil; 0 for lamps, screens and water). Default 1. */
  readonly wet?: number;
};

/** The solarpunk palette. Every island draws from these specs. */
const MATERIAL_SPECS = {
  // Terrain colour lives in vertex colours; restoration desaturates rather than darkens it.
  terrain: { color: 0xffffff, dormant: 0xe2ddd6, flourish: 0xffffff, vertexColors: true, desaturate: [0.5, 0.22, 0, -0.06] },
  grass: { color: 0xffffff, dormant: 0xf0ebdf, flourish: 0xfffdf6, vertexColors: true, smooth: true, desaturate: [0.62, 0.3, 0, -0.1] },
  tuft: { color: 0x558c4a, dormant: 0x83805e, flourish: 0x67a257, wind: 0.05 },
  foliage: { color: 0x4a8a50, dormant: 0x78775c, flourish: 0x5a9e5a, wind: 0.018, smooth: true },
  foliageAlt: { color: 0x82ac58, dormant: 0x949063, flourish: 0x90ba66, wind: 0.02, smooth: true },
  conifer: { color: 0x376c53, dormant: 0x5c665b, flourish: 0x3f7b5b, wind: 0.012 },
  blossom: { color: 0xe6a6b2, dormant: 0x8f8673, flourish: 0xeeb3bd, wind: 0.02, smooth: true },
  trunk: { color: 0x7a5236, snow: 0.55 },
  birch: { color: 0xece6da },
  wood: { color: 0xa9774a },
  wall: { color: 0xe8dcc3, dormant: 0xb4b0a5, flourish: 0xeee3cc },
  wallAlt: { color: 0xdcc6a0, dormant: 0xaea692 },
  roof: { color: 0xb86b46, dormant: 0x86706a, flourish: 0xbd6f48 },
  roofAlt: { color: 0x4d6270, dormant: 0x56606a },
  stone: { color: 0xbcb19c },
  path: { color: 0xd8ccb0, dormant: 0xb3ad9f, snow: 0.55 },
  slate: { color: 0x3d4a57, roughness: 0.7 },
  metal: { color: 0xa4adb5, roughness: 0.45, metalness: 0.45 },
  white: { color: 0xf4f1ea, dormant: 0xc4c4c2, roughness: 0.6 },
  window: { color: 0x2b3440, emissive: 0xffb347, glow: [0, 0.45, 1.15, 1.35], group: 'windows', wet: 0 },
  lamp: { color: 0x575247, emissive: 0xffd88a, glow: [0, 0.25, 1.5, 1.9], group: 'streetlights', wet: 0 },
  energy: { color: 0x39404a, emissive: 0xf2b544, glow: [0, 0.55, 1.3, 1.7], pulse: 0.28, group: 'signals', wet: 0 },
  indicator: { color: 0x26322b, emissive: 0x6fe39a, glow: [0, 0.35, 1.2, 1.5], pulse: 0.12, group: 'signals', wet: 0 },
  accent: { color: 0x2fa39b, dormant: 0x56706d, emissive: 0x39c9bd, glow: [0, 0.1, 0.45, 0.6], group: 'industrial' },
  channel: { color: 0x46b7c4, dormant: 0x8b7b62, emissive: 0x2a9fb0, glow: [0, 0.04, 0.2, 0.28], wet: 0 },
  // ---- Phase 7A premium palette (harmonised from the six reference images) ----
  screen: { color: 0x1d2a3a, emissive: 0x3d8bff, glow: [0, 0.35, 1.1, 1.4], pulse: 0.06, group: 'screens', wet: 0 },
  beacon: { color: 0x5a2420, emissive: 0xff4a36, glow: [0, 0.5, 1.4, 1.6], pulse: 0.5, group: 'signals', wet: 0 },
  asphalt: { color: 0xa3a39e, dormant: 0x92918c, roughness: 0.95, snow: 0.55 },
  curb: { color: 0xd8d2c6, dormant: 0xb9b6ae, snow: 0.55 },
  cobble: { color: 0xc2b6a4, dormant: 0xa9a399, snow: 0.55 },
  dirt: { color: 0xb07d4f, dormant: 0x9b8770, flourish: 0xb5814f, snow: 0.55 },
  gravel: { color: 0xe0d5b8, dormant: 0xbdb7a6, snow: 0.55 },
  sand: { color: 0xd9cba7, dormant: 0xbcb4a0, snow: 0.55 },
  plaster: { color: 0xefe4cd, dormant: 0xc1bcb1, flourish: 0xf3e8d2 },
  timber: { color: 0x5b3e2c, dormant: 0x5c5049, snow: 0.55 },
  roofTile: { color: 0xc9652f, dormant: 0x8f6d5e, flourish: 0xd06a31 },
  roofShingle: { color: 0x8c5a3a, dormant: 0x786659 },
  barnRed: { color: 0xa9362b, dormant: 0x86605a, flourish: 0xb03a2d },
  roofGreen: { color: 0x6c8f73, dormant: 0x77807a },
  concrete: { color: 0xc9c6bd, dormant: 0xaeaca6 },
  steel: { color: 0xc3c9cf, dormant: 0x9ea2a6, roughness: 0.38, metalness: 0.55 },
  steelDark: { color: 0x5d656d, roughness: 0.5, metalness: 0.45 },
  orangePaint: { color: 0xe07a33, dormant: 0x9d7b66, flourish: 0xe8833a, roughness: 0.55 },
  safety: { color: 0xe8bb3c, dormant: 0xa59a74 },
  leafRound: { color: 0x6aa84a, dormant: 0x8a8a62, flourish: 0x76b552, wind: 0.016, smooth: true },
  leafDeep: { color: 0x3f7a3f, dormant: 0x6f735a, flourish: 0x468a45, wind: 0.014, smooth: true },
  hedge: { color: 0x4f8a44, dormant: 0x75775b, flourish: 0x59964b },
  fern: { color: 0x5c9a46, dormant: 0x83825e, wind: 0.07 },
  cropPurple: { color: 0x7e4a8c, dormant: 0x857a76, flourish: 0x8a519a, wind: 0.05 },
  bark: { color: 0x6b4a33, snow: 0.55 },
  soil: { color: 0x7d5b3d, dormant: 0x8c7a62 },
  crop: { color: 0x76a849, dormant: 0xa08b5a, flourish: 0x84b555, wind: 0.08 },
  cropGold: { color: 0xdcb04e, dormant: 0xa28e68, flourish: 0xe4b955, wind: 0.09 },
  cabbage: { color: 0x8cbf6c, dormant: 0x979065, flourish: 0x98c876 },
  fruit: { color: 0xd25a44, dormant: 0x7f6a5c, flourish: 0xdc6249 },
  flower: { color: 0xf07a8c, dormant: 0x8d7f6c, wind: 0.06 },
  flowerAlt: { color: 0xf6d75a, dormant: 0x928a6a, wind: 0.06 },
  flowerViolet: { color: 0xa98be0, dormant: 0x847f78, wind: 0.06 },
  // Clear window glass: nearly invisible, so the view through it is unobstructed (the observation room's panoramic windows).
  glassClear: { color: 0xcfe9f0, roughness: 0.08, metalness: 0.1, opacity: 0.14, side: THREE.DoubleSide, snow: 0, wet: 0 },
  // Floors indoors (the lobby, the lift and the observation room): roofed over, so neither snow nor rain settles on them.
  floorInterior: { color: 0xa98156, roughness: 0.7, snow: 0, wet: 0 },
  glass: { color: 0xc4ebe5, roughness: 0.18, metalness: 0.15, emissive: 0x9fe8da, glow: [0, 0.06, 0.18, 0.28], wet: 0.2 },
  solar: { color: 0x1f3c66, roughness: 0.3, metalness: 0.35, emissive: 0x3a7bd5, glow: [0, 0.05, 0.22, 0.32], wet: 0.7 },
  moss: { color: 0x5f8c48, dormant: 0x7a795e, flourish: 0x6d9c52 },
  rock: { color: 0x958b7e },
  debris: { color: 0x6d655c },
  mushroom: { color: 0xe86f4f, dormant: 0x8c776a },
} as const satisfies Record<string, MaterialSpec>;

export type MaterialKey = keyof typeof MATERIAL_SPECS;

function deriveDormant(hex: number): THREE.Color {
  const color = new THREE.Color(hex);
  const hsl = { h: 0, s: 0, l: 0 };
  color.getHSL(hsl);
  return new THREE.Color().setHSL(hsl.h + (0.6 - hsl.h) * 0.05, hsl.s * 0.32, hsl.l * 0.82);
}

function deriveFlourish(hex: number): THREE.Color {
  const color = new THREE.Color(hex);
  const hsl = { h: 0, s: 0, l: 0 };
  color.getHSL(hsl);
  // Richer through light, not saturation, so flourishing never turns neon.
  return new THREE.Color().setHSL(hsl.h, clamp(hsl.s * 0.98, 0, 1), clamp(hsl.l * 1.05, 0, 1));
}

function applyDesaturation(material: THREE.MeshStandardMaterial, amount: { value: number }): void {
  const previous = material.onBeforeCompile.bind(material);
  material.onBeforeCompile = (shader, renderer) => {
    previous(shader, renderer);
    shader.uniforms['uDesat'] = amount;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', ['#include <common>', 'uniform float uDesat;'].join(String.fromCharCode(10)))
      .replace(
        '#include <color_fragment>',
        [
          '#include <color_fragment>',
          'float desatL = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));',
          'diffuseColor.rgb = max(mix(diffuseColor.rgb, vec3(desatL) * vec3(1.04, 1.0, 0.9), uDesat), 0.0);',
        ].join(String.fromCharCode(10)),
      );
  };
}

/**
 * Vertex wind (Phase 7A sway, Phase 7D wind field). Every swaying material
 * shares the global wind uniforms: plants lean downwind with the wind strength
 * and oscillate faster as it rises. The lean direction is converted from world
 * space into each object's own space, so rotated islands and instances still
 * bend the right way. GPU only – nothing is updated per plant on the CPU.
 */
function applyWindSway(material: THREE.MeshStandardMaterial, amplitude: { value: number }): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms['uWindPhase'] = WEATHER_UNIFORMS.windPhase;
    shader.uniforms['uWind'] = amplitude;
    shader.uniforms['uWindDir'] = WEATHER_UNIFORMS.windDir;
    shader.uniforms['uWindStrength'] = WEATHER_UNIFORMS.windStrength;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', ['#include <common>', 'uniform float uWindPhase;', 'uniform float uWind;', 'uniform vec2 uWindDir;', 'uniform float uWindStrength;'].join('\n'))
      .replace(
        '#include <begin_vertex>',
        [
          '#include <begin_vertex>',
          'float windH = max(position.y, 0.0);',
          'mat3 windM = mat3(modelMatrix);',
          '#ifdef USE_INSTANCING',
          '  vec3 windP = instanceMatrix[3].xyz;',
          '  windM = windM * mat3(instanceMatrix);',
          '#else',
          '  vec3 windP = position;',
          '#endif',
          'vec3 windLocal = transpose(windM) * vec3(uWindDir.x, 0.0, uWindDir.y);',
          'windLocal = normalize(vec3(windLocal.x, 0.0, windLocal.z) + vec3(1e-4, 0.0, 0.0));',
          'float windPhase = uWindPhase * 1.7 + windP.x * 1.3 + windP.z * 0.9;',
          'float windSway = sin(windPhase) * (0.65 + 0.35 * uWindStrength);',
          'float windLean = uWindStrength * (1.1 + 0.35 * sin(windPhase * 0.37));',
          'transformed.xz += windLocal.xz * (windLean + windSway) * uWind * windH;',
          'transformed.xz += vec2(-windLocal.z, windLocal.x) * cos(windPhase * 0.8) * uWind * 0.45 * windH;',
        ].join('\n'),
      );
  };
  material.customProgramCacheKey = () => 'worldshift-wind';
}

/**
 * Snow on up-facing surfaces, as a small fragment-shader addition (no extra meshes). One shared cover uniform
 * drives every material, so build-up and melt are a single scalar written per frame. The cover grows from the
 * flattest surfaces (roofs, ground, treetops, planks) down the slopes as it increases, so it arrives and leaves
 * gradually. `amount` scales it per material (roads and timber hold less). Chains onto an existing compile hook.
 */
export function applySnowCover(material: THREE.MeshStandardMaterial, amount: number): void {
  if (material.userData['snowCover'] === true) return;
  material.userData['snowCover'] = true;
  const previous = material.onBeforeCompile;
  const previousKey = material.customProgramCacheKey.bind(material);
  const uniform = { value: amount };
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    shader.uniforms['uSnowCover'] = WEATHER_UNIFORMS.snowCover;
    shader.uniforms['uSnowAmount'] = uniform;
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', ['#include <common>', 'uniform float uSnowCover;', 'uniform float uSnowAmount;'].join('\n')).replace(
      '#include <normal_fragment_maps>',
      [
        '#include <normal_fragment_maps>',
        'vec3 snowUp = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);',
        'float snowLo = mix(0.97, 0.3, uSnowCover);',
        'float snowK = smoothstep(snowLo, snowLo + 0.25, dot(normal, snowUp)) * smoothstep(0.0, 0.12, uSnowCover) * uSnowAmount;',
        'diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.93, 0.96, 1.0), clamp(snowK, 0.0, 1.0));',
        'roughnessFactor = mix(roughnessFactor, 0.92, snowK);',
        'metalnessFactor = mix(metalnessFactor, 0.0, snowK);',
      ].join('\n'),
    );
  };
  material.customProgramCacheKey = () => `${previousKey()}-snow`;
}

/** A material whose colour, glow and motion follow a continuous restoration level (0‒3). */
export class StatefulMaterial {
  readonly material: THREE.MeshStandardMaterial;
  private readonly colors: [THREE.Color, THREE.Color, THREE.Color, THREE.Color];
  private readonly glow: readonly [number, number, number, number];
  private readonly pulse: number;
  private readonly windMax: number;
  private readonly windUniform = { value: 0 };
  private readonly desatUniform = { value: 0 };
  private readonly desat: readonly [number, number, number, number] | null;
  private baseEmissive = 0;
  /** Emissive group driven by future lighting systems; null when the material does not glow. */
  readonly group: EmissiveGroup | null;
  private readonly roughness: number;
  private readonly wetResponse: number;
  private boost = 1;
  private windScale = 1;
  private darken = 1;
  private level = 0;

  constructor(spec: MaterialSpec) {
    const healthy = new THREE.Color(spec.color);
    const dormant = spec.dormant === undefined ? deriveDormant(spec.color) : new THREE.Color(spec.dormant);
    const flourish = spec.flourish === undefined ? deriveFlourish(spec.color) : new THREE.Color(spec.flourish);
    // Recovering sits just under halfway: life is visibly returning, but not yet healthy.
    const recovering = dormant.clone().lerp(healthy, 0.45);
    this.colors = [dormant, recovering, healthy, flourish];
    this.glow = spec.glow ?? [0, 0, 0, 0];
    this.pulse = spec.pulse ?? 0;
    this.windMax = spec.wind ?? 0;

    this.group = spec.group ?? null;
    this.roughness = spec.roughness ?? 0.88;
    this.wetResponse = spec.wet ?? (this.windMax > 0 ? 0.55 : 1);
    this.material = new THREE.MeshStandardMaterial({
      color: dormant.clone(),
      roughness: this.roughness,
      metalness: spec.metalness ?? 0,
      flatShading: spec.smooth !== true,
      vertexColors: spec.vertexColors ?? false,
      side: spec.side ?? THREE.FrontSide,
      transparent: spec.opacity !== undefined,
      opacity: spec.opacity ?? 1,
      depthWrite: spec.opacity === undefined,
    });
    if (spec.emissive !== undefined) this.material.emissive.setHex(spec.emissive);
    this.material.emissiveIntensity = 0;
    if (this.windMax > 0) applyWindSway(this.material, this.windUniform);
    this.desat = spec.desaturate ?? null;
    if (this.desat) {
      applyDesaturation(this.material, this.desatUniform);
      this.material.customProgramCacheKey = () => (this.windMax > 0 ? 'worldshift-wind-desat' : 'worldshift-desat');
    }
    // Snow lies on every dry, non-glowing surface (lamps, windows, glass and signals stay clear and readable).
    const snow = spec.emissive === undefined ? (spec.snow ?? 1) : 0;
    if (snow > 0) applySnowCover(this.material, snow);
  }

  apply(level: number): void {
    const clamped = clamp(level, 0, 3);
    this.level = clamped;
    const index = Math.min(2, Math.floor(clamped));
    const t = clamped - index;
    const from = this.colors[index];
    const to = this.colors[index + 1];
    if (from && to) this.material.color.lerpColors(from, to, t);
    if (this.darken !== 1) this.material.color.multiplyScalar(this.darken);
    if (this.desat) {
      const d0 = this.desat[index] ?? 0;
      const d1 = this.desat[index + 1] ?? d0;
      this.desatUniform.value = d0 + (d1 - d0) * t;
    }
    const g0 = this.glow[index] ?? 0;
    const g1 = this.glow[index + 1] ?? g0;
    this.baseEmissive = (g0 + (g1 - g0) * t) * this.boost;
    this.material.emissiveIntensity = this.baseEmissive;
    // Wind stays almost still while dormant and grows with life.
    this.windUniform.value = this.windMax * this.windScale * (0.12 + 0.88 * smoothstep(0.4, 3, clamped));
  }

  /** Phase 7B hook: scales this material's glow (e.g. windows brighter at night). */
  setEmissiveBoost(boost: number): void {
    if (boost === this.boost) return;
    this.boost = Math.max(0, boost);
    this.apply(this.level);
  }

  /** Phase 7D hook: wind strength multiplier for swaying materials. */
  setWindScale(scale: number): void {
    if (scale === this.windScale) return;
    this.windScale = Math.max(0, scale);
    this.apply(this.level);
  }

  /** Phase 7D hook: rain wetness (0 dry – 1 soaked) darkens and glosses the surface. */
  setWetness(wetness: number): void {
    const wet = wetSurface(this.roughness, wetness * this.wetResponse);
    this.material.roughness = wet.roughness;
    this.darken = wet.darken;
    this.apply(this.level);
  }

  tick(time: number): void {
    if (this.pulse > 0 && this.baseEmissive > 0) {
      this.material.emissiveIntensity = this.baseEmissive * (1 + this.pulse * Math.sin(time * 2.6));
    }
  }

  dispose(): void {
    this.material.dispose();
  }
}

/** Per-island material set, created lazily so islands only pay for what they use. */
export class IslandMaterials {
  private readonly materials = new Map<MaterialKey, StatefulMaterial>();
  private level = 0;

  get(key: MaterialKey): THREE.MeshStandardMaterial {
    return this.stateful(key).material;
  }

  stateful(key: MaterialKey): StatefulMaterial {
    let entry = this.materials.get(key);
    if (!entry) {
      entry = new StatefulMaterial(MATERIAL_SPECS[key]);
      entry.apply(this.level);
      this.materials.set(key, entry);
    }
    return entry;
  }

  applyLevel(level: number): void {
    this.level = level;
    for (const entry of this.materials.values()) entry.apply(level);
  }

  /** Scales the glow of one emissive group (Phase 7B day/night). Unknown groups are ignored. */
  setEmissiveBoost(group: EmissiveGroup, boost: number): void {
    for (const entry of this.materials.values()) if (entry.group === group) entry.setEmissiveBoost(boost);
  }

  /** Weather hooks (Phase 7D): wind multiplier and surface wetness for every material on the island. */
  setWeather(wind: number, wetness: number): void {
    for (const entry of this.materials.values()) {
      entry.setWindScale(wind);
      entry.setWetness(wetness);
    }
  }

  /** Number of distinct materials this island uses (performance reporting). */
  get size(): number {
    return this.materials.size;
  }

  tick(time: number): void {
    for (const entry of this.materials.values()) entry.tick(time);
  }

  dispose(): void {
    for (const entry of this.materials.values()) entry.dispose();
    this.materials.clear();
  }
}

/** Cache for materials shared across the whole scene (ports, markers, UI-in-world). */
export class SharedMaterials {
  private readonly cache = new Map<string, THREE.Material>();
  private readonly glowBase = new Map<THREE.MeshStandardMaterial, number>();
  private glowScale = 1;

  get<T extends THREE.Material>(key: string, create: () => T, guard: (material: THREE.Material) => material is T): T {
    const existing = this.cache.get(key);
    if (existing && guard(existing)) return existing;
    const material = create();
    this.cache.set(key, material);
    return material;
  }

  standard(key: string, params: THREE.MeshStandardMaterialParameters): THREE.MeshStandardMaterial {
    const material = this.get(
      `std:${key}`,
      () => new THREE.MeshStandardMaterial({ flatShading: true, roughness: 0.75, ...params }),
      (m): m is THREE.MeshStandardMaterial => m instanceof THREE.MeshStandardMaterial,
    );
    if (!this.glowBase.has(material)) {
      this.glowBase.set(material, material.emissiveIntensity);
      material.emissiveIntensity *= this.glowScale;
    }
    return material;
  }

  /**
   * Phase 7B: scales the glow of every shared standard material (bridges, links,
   * port glyphs and rings) so resource connections stay readable at night.
   * Materials created later pick the current scale up automatically.
   */
  setGlowScale(scale: number): void {
    if (scale === this.glowScale) return;
    this.glowScale = scale;
    for (const [material, base] of this.glowBase) material.emissiveIntensity = base * scale;
  }

  basic(key: string, params: THREE.MeshBasicMaterialParameters): THREE.MeshBasicMaterial {
    return this.get(
      `basic:${key}`,
      () => new THREE.MeshBasicMaterial(params),
      (m): m is THREE.MeshBasicMaterial => m instanceof THREE.MeshBasicMaterial,
    );
  }

  dispose(): void {
    for (const material of this.cache.values()) material.dispose();
    this.cache.clear();
    this.glowBase.clear();
  }
}
