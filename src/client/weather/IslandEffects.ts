import * as THREE from 'three';
import { EFFECT_KIND_COUNT, effectKindIndex, planFlags, planIslandParticles, planSurfaceMarks, type EffectParticleKind, type EffectTier, type TreeRef } from '../../shared/weather/weather-effects';
import type { IslandBlueprint } from '../../shared/island-design/blueprint-types';
import { WEATHER_UNIFORMS } from './WeatherUniforms';

/**
 * Every environmental effect of one island – chimney smoke, steam, mist, dust,
 * falling leaves, waterfall and fountain spray, sparks, fireflies, pollen,
 * rain puddles, splash rings and a wind flag – in ONE mesh and ONE draw call.
 * Geometry is built once; the vertex shader animates everything from a shared
 * clock and the shared wind, so the CPU only writes ~14 strengths per island.
 * The mesh is parented to the island's float group: effects follow the
 * island's cell, rotation and bobbing in island-local space.
 */

const VERTEX = /* glsl */ `
#include <common>
#include <fog_pars_vertex>
attribute vec3 aOrigin;
attribute vec4 aSeed;
attribute vec4 aShape;
attribute vec3 aColor;
attribute float aKind;
uniform float uPTime;
uniform vec3 uWind;
uniform float uLevels[${EFFECT_KIND_COUNT}];
uniform vec3 uLight;
varying vec2 vUv;
varying vec3 vColor;
varying float vAlpha;
varying float vKind;
void main() {
  int kind = int(aKind + 0.5);
  float strength = uLevels[kind];
  vUv = position.xy;
  vKind = aKind;
  vColor = aColor;
  vAlpha = 0.0;
  // Wind in island space (the float group is rotation + translation only).
  vec3 windW = vec3(uWind.x, 0.0, uWind.z);
  vec3 windL = (vec4(windW, 0.0) * modelMatrix).xyz;
  float windAmt = length(windW);
  float age = fract(uPTime * aShape.w + aSeed.x);
  float wave = sin(age * 3.14159);
  vec2 jit = (aSeed.yz - 0.5) * 2.0;
  vec3 p = aOrigin;
  float size = aShape.z;
  float alpha = strength;
  int mode = 0; // 0 billboard, 1 flat, 2 pole, 3 flag
  bool lit = true;
  if (kind == 0 || kind == 9) {
    // Chimney smoke / industrial exhaust: rises, widens, bends downwind.
    p += vec3(jit.x, 0.0, jit.y) * aShape.x * (0.4 + age);
    p.y += aShape.y * age * (1.0 - 0.35 * min(windAmt, 1.0));
    p += windL * age * age * 1.5;
    size *= 0.5 + 1.8 * age;
    alpha *= smoothstep(0.0, 0.12, age) * (1.0 - smoothstep(0.45, 1.0, age)) * (kind == 9 ? 0.62 : 0.55);
  } else if (kind == 1) {
    // Steam: quick, bright, dissipates fast.
    p += vec3(jit.x, 0.0, jit.y) * aShape.x * (0.3 + age);
    p.y += aShape.y * age;
    p += windL * age * 1.1;
    size *= 0.5 + 1.5 * age;
    alpha *= smoothstep(0.0, 0.1, age) * (1.0 - smoothstep(0.3, 1.0, age)) * 0.5;
  } else if (kind == 2) {
    // Mist: large, slow, low and faint.
    float a = aSeed.w * 6.2832 + uPTime * 0.03 * (0.5 + aSeed.y);
    p += vec3(cos(a), 0.0, sin(a)) * aShape.x * (0.35 + 0.65 * aSeed.z);
    p.y += aShape.y * wave;
    p += windL * 0.35 * age;
    size *= 0.75 + 0.5 * wave;
    alpha *= wave * 0.16;
  } else if (kind == 3) {
    // Dry-field dust: skims low and drifts with the wind.
    p += vec3(jit.x, 0.0, jit.y) * aShape.x;
    p += windL * age * 1.8;
    p.y += 0.03 + aShape.y * age * aSeed.w;
    size *= 0.7 + age;
    alpha *= wave * 0.3;
  } else if (kind == 4) {
    // Falling leaves: drop from the canopy, flutter and blow downwind.
    p += vec3(jit.x, 0.0, jit.y) * aShape.x;
    p.y += aShape.y * age;
    p += windL * age * 2.0;
    p.x += sin(age * 19.0 + aSeed.w * 6.0) * 0.04;
    p.z += cos(age * 15.0 + aSeed.w * 4.0) * 0.04;
    alpha *= smoothstep(0.0, 0.08, age) * (1.0 - smoothstep(0.8, 1.0, age));
  } else if (kind == 5) {
    // Spray: droplets thrown up and out of a splash point, falling back.
    p += vec3(jit.x, 0.0, jit.y) * aShape.x * (0.3 + 1.4 * age);
    p.y += aShape.y * 4.0 * age * (1.0 - age);
    p += windL * 0.35 * age;
    size *= 0.7 + 0.8 * age;
    alpha *= (1.0 - age) * 0.75;
  } else if (kind == 6) {
    // Sparks: short bursts, never continuous.
    float burst = step(0.78, fract(uPTime * 0.21 + aSeed.w));
    p += vec3(jit.x, 0.0, jit.y) * aShape.x * age * 2.0;
    p.y += aShape.y * 4.0 * age * (1.0 - age);
    alpha *= (1.0 - age) * burst;
    lit = false;
  } else if (kind == 7) {
    // Fireflies: slow wander and a soft, slow glow (period ~5 s; no flicker).
    float t = uPTime * (0.25 + 0.2 * aSeed.y);
    p += vec3(sin(t + aSeed.z * 20.0), 0.4 * sin(t * 0.7 + aSeed.w * 9.0), cos(t * 0.8 + aSeed.y * 13.0)) * aShape.x;
    alpha *= smoothstep(0.35, 1.0, 0.5 + 0.5 * sin(uPTime * 1.25 + aSeed.x * 40.0));
    lit = false;
  } else if (kind == 8) {
    // Pollen: tiny motes drifting with the breeze.
    float t = uPTime * 0.2 + aSeed.z * 10.0;
    p += vec3(sin(t) * aShape.x * jit.x, aShape.y * wave, cos(t * 0.8) * aShape.x * jit.y);
    p += windL * 0.6 * age;
    alpha *= wave * 0.8;
    lit = false;
  } else if (kind == 10) {
    // Puddle: appears as the ground soaks (each at its own wetness).
    mode = 1;
    alpha = smoothstep(0.25 + aSeed.x * 0.35, 0.5 + aSeed.x * 0.35, strength) * 0.7;
  } else if (kind == 11) {
    // Splash ring: expands and fades, at a new spot every cycle.
    mode = 1;
    float cycle = floor(uPTime * aShape.w + aSeed.x);
    p.xz += (vec2(fract(sin(cycle * 12.9898 + aSeed.y * 78.2) * 437.5), fract(sin(cycle * 39.34 + aSeed.z * 11.1) * 921.7)) - 0.5) * 0.35;
    size *= 0.35 + 1.1 * age;
    alpha *= (1.0 - age) * 0.8;
  } else if (kind == 12) {
    mode = 2;
  } else if (kind == 13) {
    mode = 3;
  }
  vAlpha = alpha;
  if (!lit) vColor = aColor; else vColor = aColor * uLight;
  if (alpha < 0.003) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec4 mvPosition;
  if (mode == 1) {
    p.xz += position.xy * size;
    mvPosition = modelViewMatrix * vec4(p, 1.0);
  } else if (mode == 2) {
    // Flagpole: a thin upright strip turned toward the camera.
    vec4 world = modelMatrix * vec4(p + vec3(0.0, (position.y * 0.5 + 0.5) * size, 0.0), 1.0);
    vec3 right = normalize(vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]));
    world.xyz += right * position.x * 0.011;
    mvPosition = viewMatrix * world;
  } else if (mode == 3) {
    // Flag: streams downwind, waves harder as the wind rises, droops in calm air.
    vec2 dir = normalize(windL.xz + vec2(1e-3, 0.0));
    float u = position.x * 0.5 + 0.5;
    float v = position.y * 0.5 + 0.5;
    float flutter = sin(u * 7.0 - uPTime * (3.0 + 6.0 * windAmt)) * (0.012 + 0.03 * windAmt) * u;
    float droop = (1.0 - smoothstep(0.05, 0.5, windAmt)) * u * 0.1;
    vec3 q = p + vec3(dir.x, 0.0, dir.y) * u * 0.13 + vec3(-dir.y, 0.0, dir.x) * flutter;
    q.y += size - 0.075 * (1.0 - v) - droop * 0.7;
    mvPosition = modelViewMatrix * vec4(q, 1.0);
  } else {
    mvPosition = modelViewMatrix * vec4(p, 1.0);
    mvPosition.xy += position.xy * size;
  }
  // Nothing drifts across the lens in close-ups.
  vAlpha *= smoothstep(0.5, 1.4, -mvPosition.z);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;

const FRAGMENT = /* glsl */ `
#include <common>
#include <fog_pars_fragment>
uniform vec3 uSky;
varying vec2 vUv;
varying vec3 vColor;
varying float vAlpha;
varying float vKind;
void main() {
  int kind = int(vKind + 0.5);
  float d = length(vUv);
  float a;
  vec3 col = vColor;
  if (kind == 4) {
    a = 1.0 - smoothstep(0.6, 1.0, length(vUv * vec2(1.0, 1.9)));
  } else if (kind == 6 || kind == 7 || kind == 8) {
    a = exp(-d * d * 5.0);
    col *= 1.0 + exp(-d * d * 18.0);
  } else if (kind == 10) {
    // Puddle: a dark wet patch mirroring the sky, with a soft sheen toward one edge.
    a = 1.0 - smoothstep(0.55, 1.0, length(vUv * vec2(1.0, 1.45)));
    float sheen = smoothstep(-0.2, 0.9, vUv.x * 0.6 + vUv.y * 0.8) * (1.0 - smoothstep(0.5, 0.95, d));
    col = mix(vec3(0.07, 0.08, 0.1), uSky, 0.32 + 0.3 * sheen);
  } else if (kind == 11) {
    a = smoothstep(0.16, 0.0, abs(d - 0.72));
  } else if (kind == 12 || kind == 13) {
    a = 1.0;
  } else {
    a = pow(max(0.0, 1.0 - d), 1.6);
  }
  a *= vAlpha;
  if (a < 0.004) discard;
  gl_FragColor = vec4(col, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

type Element = {
  readonly kind: EffectParticleKind;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly seed: readonly [number, number, number, number];
  readonly shape: readonly [number, number, number, number];
  readonly color: number;
  readonly tier: EffectTier;
};

const POLE_COLOR = 0xd8dadc;

/** Builds the element list (tier-sorted) for one island. */
export function buildIslandElements(blueprint: IslandBlueprint, trees: readonly TreeRef[], seed: number): Element[] {
  const elements: Element[] = [];
  for (const p of planIslandParticles(blueprint, trees, seed).particles) {
    elements.push({ kind: p.kind, x: p.origin.x, y: p.origin.y, z: p.origin.z, seed: p.seed, shape: [p.spread, p.rise, p.size, p.rate], color: p.color, tier: p.tier });
  }
  for (const m of planSurfaceMarks(blueprint, seed)) {
    const rate = m.kind === 'splash' ? 0.9 + m.seed * 0.7 : 0;
    elements.push({ kind: m.kind, x: m.x, y: m.y, z: m.z, seed: [m.seed, (m.seed * 7.31) % 1, (m.seed * 3.17) % 1, (m.seed * 5.71) % 1], shape: [0, 0, m.size, rate], color: m.kind === 'splash' ? 0xe6eef4 : 0x8a9aa6, tier: m.tier });
  }
  for (const f of planFlags(blueprint)) {
    elements.push({ kind: 'pole', x: f.x, y: f.y, z: f.z, seed: [0, 0, 0, 0], shape: [0, 0, f.height, 0], color: POLE_COLOR, tier: 1 });
    elements.push({ kind: 'flag', x: f.x, y: f.y, z: f.z, seed: [0, 0, 0, 0], shape: [0, 0, f.height, 0], color: f.color, tier: 1 });
  }
  return elements.sort((a, b) => a.tier - b.tier);
}

export class IslandEffects {
  readonly mesh: THREE.Mesh;
  readonly levels = new Float32Array(EFFECT_KIND_COUNT);
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  /** Elements drawn per tier (low, medium, high); far islands draw the low prefix. */
  readonly tierCounts: [number, number, number] = [0, 0, 0];
  private drawn = -1;
  /** Puddles and splash rings on this island (all tiers). */
  readonly marks: number;

  constructor(blueprint: IslandBlueprint, trees: readonly TreeRef[], seed: number) {
    const elements = buildIslandElements(blueprint, trees, seed);
    const n = elements.length;
    this.marks = elements.filter((e) => e.kind === 'puddle' || e.kind === 'splash').length;
    const corners = new Float32Array(n * 12);
    const origin = new Float32Array(n * 12);
    const seeds = new Float32Array(n * 16);
    const shape = new Float32Array(n * 16);
    const colors = new Float32Array(n * 12);
    const kinds = new Float32Array(n * 4);
    const index = new Uint16Array(n * 6);
    const color = new THREE.Color();
    const quad = [-1, -1, 1, -1, 1, 1, -1, 1];
    elements.forEach((e, i) => {
      color.setHex(e.color);
      const kind = effectKindIndex(e.kind);
      for (let v = 0; v < 4; v += 1) {
        const k = i * 4 + v;
        corners.set([quad[v * 2] ?? 0, quad[v * 2 + 1] ?? 0, 0], k * 3);
        origin.set([e.x, e.y, e.z], k * 3);
        seeds.set(e.seed, k * 4);
        shape.set(e.shape, k * 4);
        colors.set([color.r, color.g, color.b], k * 3);
        kinds[k] = kind;
      }
      index.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3], i * 6);
      for (let t = e.tier; t < 3; t += 1) this.tierCounts[t] = i + 1;
    });
    // Tiers with nothing of their own inherit the lower tier's prefix.
    if (this.tierCounts[1] < this.tierCounts[0]) this.tierCounts[1] = this.tierCounts[0];
    if (this.tierCounts[2] < this.tierCounts[1]) this.tierCounts[2] = this.tierCounts[1];
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(corners, 3));
    this.geometry.setAttribute('aOrigin', new THREE.BufferAttribute(origin, 3));
    this.geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
    this.geometry.setAttribute('aShape', new THREE.BufferAttribute(shape, 4));
    this.geometry.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    this.geometry.setAttribute('aKind', new THREE.BufferAttribute(kinds, 1));
    this.geometry.setIndex(new THREE.BufferAttribute(index, 1));
    // The shader moves everything inside the island's effect bounds.
    this.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.9, 0), blueprint.effectBounds.radius + 0.9);
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      fog: true,
      side: THREE.DoubleSide,
      uniforms: {
        ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
        uPTime: WEATHER_UNIFORMS.particleTime,
        uWind: WEATHER_UNIFORMS.windVector,
        uLight: WEATHER_UNIFORMS.light,
        uSky: WEATHER_UNIFORMS.sky,
        uLevels: { value: this.levels },
      },
    });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = 'weather-effects';
    this.mesh.renderOrder = 3;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.raycast = () => undefined;
    this.setDrawCount(this.tierCounts[2]);
  }

  /** Number of elements (particles, marks, flag parts) available. */
  get capacity(): number {
    return this.geometry.index ? this.geometry.index.count / 6 : 0;
  }

  /** Elements currently drawn. */
  get drawCount(): number {
    return Math.max(0, this.drawn);
  }

  setDrawCount(count: number): void {
    const n = Math.max(0, Math.min(this.capacity, Math.floor(count)));
    if (n === this.drawn) return;
    this.drawn = n;
    this.geometry.setDrawRange(0, n * 6);
  }

  /** Hides the draw call entirely when nothing is visible. */
  refreshVisibility(): void {
    let any = false;
    for (let i = 0; i < this.levels.length; i += 1) if ((this.levels[i] ?? 0) > 0.003) any = true;
    this.mesh.visible = any && this.drawn > 0;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
  }
}
