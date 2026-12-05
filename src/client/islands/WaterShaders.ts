import * as THREE from 'three';
import { SHARED_TIME } from '../utils/MaterialPool';
import { smoothstep } from '../utils/math';
import { WEATHER_UNIFORMS } from '../weather/WeatherUniforms';

/**
 * Stylised water (Phase 7A). Every still body and gently flowing channel of an
 * island lives in ONE surface mesh (per-vertex edge distance and flow
 * vectors), and every steep fall lives in ONE translucent sheet mesh. Both
 * read a restoration level: murky and sluggish when dormant, clear and lively
 * when flourishing. Phase 7D weather drives every water body through shared
 * uniforms: wind chop and wind-aligned waves, layered rain rings, duller
 * reflections under cloud and churning waterfall foam.
 */

const SURFACE_VERTEX = /* glsl */ `
#include <common>
#include <fog_pars_vertex>
attribute float aEdge;
attribute vec2 aFlow;
varying vec3 vWorld;
varying float vEdge;
varying vec2 vFlow;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  vEdge = aEdge;
  vFlow = mat2(modelMatrix[0].xz, modelMatrix[2].xz) * aFlow;
  vec4 mvPosition = viewMatrix * world;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;

const SURFACE_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform float uClean;
uniform float uFlow;
uniform float uRain;
uniform float uChop;
uniform float uDetail;
uniform vec2 uWindDir;
uniform vec3 uDeepClean;
uniform vec3 uShallowClean;
uniform vec3 uDeepMurky;
uniform vec3 uShallowMurky;
uniform vec3 uSky;
uniform vec3 uSunDir;
uniform vec3 uTint;
uniform vec3 uSpecColor;
uniform float uGlow;
varying vec3 vWorld;
varying float vEdge;
varying vec2 vFlow;
#include <common>
#include <fog_pars_fragment>
void main() {
  vec3 deep = mix(uDeepMurky, uDeepClean, uClean);
  vec3 shallow = mix(uShallowMurky, uShallowClean, uClean);
  vec3 col = mix(deep, shallow, smoothstep(0.25, 1.0, vEdge));
  float t = uTime * (0.25 + uFlow * 0.75);
  // Analytic ripple normal; wind adds chop and waves running downwind.
  float amp = 0.12 + 0.16 * uChop;
  float wx = cos(vWorld.x * 6.0 + t * 1.9) * 0.5 + cos((vWorld.x + vWorld.z) * 9.0 + t * 2.6) * 0.3;
  float wz = cos(vWorld.z * 5.3 - t * 1.5) * 0.5 + cos((vWorld.x - vWorld.z) * 8.0 - t * 2.2) * 0.3;
  float along = dot(vWorld.xz, uWindDir);
  float windWave = cos(along * 11.0 - uTime * (2.4 + 3.0 * uChop)) * uChop * (0.55 + 0.45 * uDetail);
  wx += uWindDir.x * windWave;
  wz += uWindDir.y * windWave;
  // Rain: rings spreading from random points (two layers on higher quality tiers).
  float rainRing = 0.0;
  if (uRain > 0.001) {
    for (int layer = 0; layer < 2; layer++) {
      float scale = layer == 0 ? 4.0 : 6.7;
      if (layer == 1 && uDetail < 0.5) break;
      vec2 g = vWorld.xz * scale + float(layer) * 3.17;
      vec2 cell = floor(g);
      float hsh = fract(sin(dot(cell, vec2(12.9898, 78.233))) * 43758.5453);
      vec2 centre = vec2(fract(hsh * 13.7), fract(hsh * 7.31)) * 0.5 + 0.25;
      float age = fract(uTime * (0.8 + 0.5 * hsh) + hsh * 5.0);
      float dist = length(fract(g) - centre);
      float ring = smoothstep(0.06, 0.0, abs(dist - age * 0.42)) * (1.0 - age) * step(hsh, 0.35 + 0.6 * uRain);
      rainRing += ring;
    }
    rainRing *= uRain;
    wx += rainRing * 1.6;
    wz += rainRing * 1.2;
  }
  vec3 n = normalize(vec3(wx * amp, 1.0, wz * amp));
  vec3 viewDir = normalize(cameraPosition - vWorld);
  float fres = pow(1.0 - max(dot(n, viewDir), 0.0), 3.0);
  col = mix(col, uSky, fres * (0.35 + 0.3 * uClean));
  vec3 h = normalize(uSunDir + viewDir);
  float spec = pow(max(dot(n, h), 0.0), 90.0);
  col += spec * uSpecColor * (0.35 + 0.6 * uClean);
  // Caustic shimmer in clear water.
  float c = sin(vWorld.x * 11.0 + t * 2.1) * sin(vWorld.z * 10.0 - t * 1.7);
  col += smoothstep(0.55, 1.0, c) * 0.06 * uClean * (1.0 - vEdge);
  // Flow streaks along channels.
  float speed = length(vFlow);
  if (speed > 0.001) {
    vec2 dir = vFlow / speed;
    vec2 perp = vec2(-dir.y, dir.x);
    float along = dot(vWorld.xz, dir) * 16.0 - uTime * (1.5 + 5.0 * uFlow) * speed;
    float streak = smoothstep(0.82, 1.0, sin(along + sin(dot(vWorld.xz, perp) * 34.0) * 1.6));
    col = mix(col, vec3(0.93, 0.98, 0.97), streak * (0.18 + 0.35 * uFlow));
  }
  // Rain: bright ring crests and a slightly duller, greyer surface.
  col = mix(col, col * 0.9 + vec3(0.03), uRain * 0.5);
  col += rainRing * 0.16;
  // Soft foam lip where water meets stone.
  float foam = smoothstep(0.86, 1.0, vEdge);
  col = mix(col, vec3(0.92, 0.96, 0.94), foam * (0.25 + 0.35 * uFlow));
  // Time of day: light tint, plus a faint cool glow from restored water at night.
  // Broad moon glitter on restored water after dark.
  col += uSpecColor * pow(max(dot(n, h), 0.0), 18.0) * 0.32 * uGlow * (0.4 + 0.6 * uClean);
  col *= uTint;
  col += vec3(0.1, 0.32, 0.38) * uGlow * uClean * (0.45 + 0.55 * (1.0 - vEdge));
  float alpha = mix(0.93, 0.74, smoothstep(0.5, 1.0, vEdge));
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

const FALL_VERTEX = /* glsl */ `
#include <common>
#include <fog_pars_vertex>
varying vec2 vUv;
void main() {
  vUv = uv;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;

const FALL_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform float uFlow;
uniform float uChop;
uniform float uRain;
uniform vec3 uColor;
uniform vec3 uFoam;
uniform vec3 uTint;
uniform float uGlow;
varying vec2 vUv;
#include <common>
#include <fog_pars_fragment>
float fallNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = fract(sin(dot(i, vec2(127.1, 311.7))) * 43758.5453);
  float b = fract(sin(dot(i + vec2(1.0, 0.0), vec2(127.1, 311.7))) * 43758.5453);
  float c = fract(sin(dot(i + vec2(0.0, 1.0), vec2(127.1, 311.7))) * 43758.5453);
  float d = fract(sin(dot(i + vec2(1.0, 1.0), vec2(127.1, 311.7))) * 43758.5453);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
void main() {
  float lanes = 9.0;
  float lane = floor(vUv.x * lanes);
  float seed = fract(sin(lane * 12.9898) * 43758.5453);
  float speed = 0.5 + uFlow * 1.8 + seed * 0.4;
  float streak = fract(vUv.y * 2.4 - uTime * speed + seed);
  float bright = smoothstep(0.0, 0.25, streak) * (1.0 - smoothstep(0.35, 0.9, streak));
  float lip = 1.0 - smoothstep(0.0, 0.12, vUv.y);
  float landing = smoothstep(0.82, 1.0, vUv.y);
  // Churning foam texture racing down the sheet; heavier where it lands, after rain and in wind.
  float churn = fallNoise(vec2(vUv.x * 7.0, vUv.y * 5.0 - uTime * (1.2 + uFlow * 2.6)));
  float foamy = smoothstep(0.55 - 0.15 * (uRain + uChop) * 0.5, 0.95, churn) * (0.35 + 0.65 * landing + 0.25 * lip);
  vec3 col = mix(uColor, uFoam, clamp(bright * 0.7 + lip * 0.5 + landing * 0.8 + foamy * 0.6 * uFlow, 0.0, 1.0));
  float edge = smoothstep(0.0, 0.2, vUv.x) * smoothstep(0.0, 0.2, 1.0 - vUv.x);
  float alpha = edge * (0.25 + 0.6 * uFlow) * (0.72 + 0.28 * bright) + landing * 0.2 * uFlow;
  col = col * uTint + vec3(0.08, 0.26, 0.32) * uGlow * uFlow * (0.3 + bright);
  gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.95));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

function fogUniforms(): Record<string, THREE.IUniform> {
  return THREE.UniformsUtils.clone(THREE.UniformsLib.fog);
}

/**
 * Time-of-day look shared by all water on every island (Phase 7B). One set of
 * uniform objects drives every water and waterfall material, so changing the
 * hour costs a handful of writes, never a shader recompile.
 */
export const WATER_ENVIRONMENT = {
  sky: { value: new THREE.Color(0xd4e6f2) },
  sunDir: { value: new THREE.Vector3(0.6, 0.58, 0.52).normalize() },
  tint: { value: new THREE.Color(0xffffff) },
  specular: { value: new THREE.Color(0xffffff) },
  glow: { value: 0 },
};

export type WaterEnvironmentValues = {
  readonly sky: number;
  readonly tint: number;
  readonly specular: number;
  readonly glow: number;
  readonly lightDirection: { readonly x: number; readonly y: number; readonly z: number };
};

export function applyWaterEnvironment(values: WaterEnvironmentValues): void {
  WATER_ENVIRONMENT.sky.value.setHex(values.sky);
  WATER_ENVIRONMENT.tint.value.setHex(values.tint);
  WATER_ENVIRONMENT.specular.value.setHex(values.specular);
  WATER_ENVIRONMENT.glow.value = values.glow;
  WATER_ENVIRONMENT.sunDir.value.set(values.lightDirection.x, values.lightDirection.y, values.lightDirection.z).normalize();
}

/** Shared look of every still or flowing surface on one island. */
export class WaterSurfaceMaterial {
  readonly material: THREE.ShaderMaterial;
  private readonly clean: THREE.IUniform<number> = { value: 0 };
  private readonly flow: THREE.IUniform<number> = { value: 0 };

  constructor() {
    this.material = new THREE.ShaderMaterial({
      vertexShader: SURFACE_VERTEX,
      fragmentShader: SURFACE_FRAGMENT,
      fog: true,
      transparent: true,
      uniforms: {
        ...fogUniforms(),
        uTime: SHARED_TIME,
        uClean: this.clean,
        uFlow: this.flow,
        uRain: WEATHER_UNIFORMS.rain,
        uChop: WEATHER_UNIFORMS.chop,
        uDetail: WEATHER_UNIFORMS.waterDetail,
        uWindDir: WEATHER_UNIFORMS.windDir,
        uDeepClean: { value: new THREE.Color(0x167f93) },
        uShallowClean: { value: new THREE.Color(0x58d0c6) },
        uDeepMurky: { value: new THREE.Color(0x4b5548) },
        uShallowMurky: { value: new THREE.Color(0x7f7d63) },
        uSky: WATER_ENVIRONMENT.sky,
        uSunDir: WATER_ENVIRONMENT.sunDir,
        uTint: WATER_ENVIRONMENT.tint,
        uSpecColor: WATER_ENVIRONMENT.specular,
        uGlow: WATER_ENVIRONMENT.glow,
      },
    });
  }

  apply(level: number): void {
    this.clean.value = smoothstep(0.3, 2.6, level);
    this.flow.value = smoothstep(0, 3, level);
  }

  dispose(): void {
    this.material.dispose();
  }
}

/** Translucent sheets of falling water; thin trickles when dormant. */
export class WaterfallMaterial {
  readonly material: THREE.ShaderMaterial;
  private readonly flow: THREE.IUniform<number> = { value: 0 };
  private readonly color: THREE.IUniform<THREE.Color> = { value: new THREE.Color(0x8a9a8c) };
  private readonly murky = new THREE.Color(0x8a9a8c);
  private readonly clear = new THREE.Color(0x5cc9d0);

  constructor() {
    this.material = new THREE.ShaderMaterial({
      vertexShader: FALL_VERTEX,
      fragmentShader: FALL_FRAGMENT,
      fog: true,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        ...fogUniforms(),
        uTime: SHARED_TIME,
        uFlow: this.flow,
        uChop: WEATHER_UNIFORMS.chop,
        uRain: WEATHER_UNIFORMS.rain,
        uColor: this.color,
        uFoam: { value: new THREE.Color(0xf4fbf8) },
        uTint: WATER_ENVIRONMENT.tint,
        uGlow: WATER_ENVIRONMENT.glow,
      },
    });
  }

  apply(level: number): void {
    this.flow.value = smoothstep(0, 3, level);
    this.color.value.lerpColors(this.murky, this.clear, smoothstep(0.3, 2.4, level));
  }

  dispose(): void {
    this.material.dispose();
  }
}

/** Accumulates water surface pieces into one geometry with edge/flow attributes. */
export class SurfaceWriter {
  private readonly positions: number[] = [];
  private readonly edges: number[] = [];
  private readonly flows: number[] = [];
  private readonly indices: number[] = [];

  private vertex(x: number, y: number, z: number, edge: number, fx: number, fz: number): number {
    this.positions.push(x, y, z);
    this.edges.push(edge);
    this.flows.push(fx, fz);
    return this.positions.length / 3 - 1;
  }

  /** Still disc (reservoir, pool, pond, basin). */
  disc(x: number, y: number, z: number, radius: number, segments = 36): void {
    const centre = this.vertex(x, y, z, 0, 0, 0);
    const rings = [0.55, 0.85, 1];
    const starts = rings.map((f) => {
      const start = this.positions.length / 3;
      for (let i = 0; i < segments; i += 1) {
        const a = (i / segments) * Math.PI * 2;
        this.vertex(x + Math.cos(a) * radius * f, y, z + Math.sin(a) * radius * f, f, 0, 0);
      }
      return start;
    });
    const first = starts[0] ?? 0;
    for (let i = 0; i < segments; i += 1) this.indices.push(centre, first + ((i + 1) % segments), first + i);
    for (let r = 0; r < starts.length - 1; r += 1) {
      const a = starts[r] ?? 0;
      const b = starts[r + 1] ?? 0;
      for (let i = 0; i < segments; i += 1) {
        const j = (i + 1) % segments;
        this.indices.push(a + i, a + j, b + i, a + j, b + j, b + i);
      }
    }
  }

  /** Flowing strip along horizontal-ish points (channels, streams). */
  strip(points: readonly THREE.Vector3[], width: number, speed = 1): void {
    if (points.length < 2) return;
    let prevL = -1;
    let prevC = -1;
    let prevR = -1;
    points.forEach((p, i) => {
      const next = points[Math.min(points.length - 1, i + 1)] ?? p;
      const prev = points[Math.max(0, i - 1)] ?? p;
      const dx = next.x - prev.x;
      const dz = next.z - prev.z;
      const len = Math.hypot(dx, dz) || 1;
      const sx = -dz / len;
      const sz = dx / len;
      const fx = (dx / len) * speed;
      const fz = (dz / len) * speed;
      const l = this.vertex(p.x + sx * width * 0.5, p.y, p.z + sz * width * 0.5, 1, fx, fz);
      const c = this.vertex(p.x, p.y, p.z, 0.3, fx, fz);
      const r = this.vertex(p.x - sx * width * 0.5, p.y, p.z - sz * width * 0.5, 1, fx, fz);
      if (prevL >= 0) {
        this.indices.push(prevL, l, prevC, l, c, prevC, prevC, c, prevR, c, r, prevR);
      }
      prevL = l;
      prevC = c;
      prevR = r;
    });
  }

  get empty(): boolean {
    return this.indices.length === 0;
  }

  build(): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('aEdge', new THREE.Float32BufferAttribute(this.edges, 1));
    geometry.setAttribute('aFlow', new THREE.Float32BufferAttribute(this.flows, 2));
    geometry.setIndex(this.indices);
    // Make sure every face points up regardless of construction order.
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    return geometry;
  }
}

/** Accumulates falling sheets (uv.x across, uv.y downstream). */
export class FallWriter {
  private readonly positions: number[] = [];
  private readonly uvs: number[] = [];
  private readonly indices: number[] = [];

  sheet(points: readonly THREE.Vector3[], width: number, spread = 0.5): void {
    if (points.length < 2) return;
    const cols = 3;
    const base = this.positions.length / 3;
    const total = points.reduce((sum, p, i) => (i === 0 ? 0 : sum + p.distanceTo(points[i - 1] ?? p)), 0) || 1;
    let travelled = 0;
    points.forEach((p, i) => {
      if (i > 0) travelled += p.distanceTo(points[i - 1] ?? p);
      const next = points[Math.min(points.length - 1, i + 1)] ?? p;
      const prev = points[Math.max(0, i - 1)] ?? p;
      const dx = next.x - prev.x;
      const dz = next.z - prev.z;
      const len = Math.hypot(dx, dz) || 1;
      const sx = -dz / len;
      const sz = dx / len;
      const v = travelled / total;
      const w = width * (1 + v * spread);
      for (let c = 0; c <= cols; c += 1) {
        const u = c / cols;
        this.positions.push(p.x + sx * (u - 0.5) * w, p.y, p.z + sz * (u - 0.5) * w);
        this.uvs.push(u, v);
      }
    });
    for (let r = 0; r < points.length - 1; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const a = base + r * (cols + 1) + c;
        const b = a + cols + 1;
        this.indices.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
  }

  get empty(): boolean {
    return this.indices.length === 0;
  }

  build(): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    geometry.setIndex(this.indices);
    geometry.computeBoundingSphere();
    return geometry;
  }
}
