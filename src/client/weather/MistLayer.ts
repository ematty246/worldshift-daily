import * as THREE from 'three';
import { mistBankPlacements } from '../../shared/weather/weather-effects';
import { WEATHER_CAPACITY } from '../../shared/weather/weather-presets';
import { WEATHER_UNIFORMS } from './WeatherUniforms';

/**
 * Banks of fog drifting in the void BELOW the board (one draw call). They give
 * foggy and rainy weather depth between and beneath the islands while staying
 * under `BELOW_BOARD_CEILING`, so they can never pass in front of an island,
 * a port, an empty cell or a connection.
 */

const VERTEX = /* glsl */ `
#include <common>
#include <fog_pars_vertex>
varying vec2 vUv;
varying vec3 vWorld;
void main() {
  vUv = uv;
  vec4 world = modelMatrix * instanceMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  vec4 mvPosition = viewMatrix * world;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;

const FRAGMENT = /* glsl */ `
#include <common>
#include <fog_pars_fragment>
uniform vec3 uColor;
uniform float uOpacity;
uniform vec2 uDrift;
varying vec2 vUv;
varying vec3 vWorld;
float mistNoise(vec2 p) {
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
  float r = length(vUv - 0.5) * 2.0;
  float body = 1.0 - smoothstep(0.25, 1.0, r);
  vec2 q = vWorld.xz * 0.12 + uDrift;
  float n = mistNoise(q) * 0.65 + mistNoise(q * 2.3 + 5.1) * 0.35;
  float a = body * smoothstep(0.2, 0.85, n) * uOpacity;
  if (a < 0.003) discard;
  gl_FragColor = vec4(uColor, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

export class MistLayer {
  readonly mesh: THREE.InstancedMesh;
  private readonly geometry = new THREE.PlaneGeometry(1, 1);
  private readonly material: THREE.ShaderMaterial;
  private readonly uniforms = { uColor: { value: new THREE.Color(0xdfe6ec) }, uOpacity: { value: 0 }, uDrift: { value: new THREE.Vector2() } };

  constructor() {
    this.geometry.rotateX(-Math.PI / 2);
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      fog: true,
      side: THREE.DoubleSide,
      uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), ...this.uniforms },
    });
    const banks = mistBankPlacements(WEATHER_CAPACITY.mistBanks);
    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, banks.length);
    const m = new THREE.Matrix4();
    banks.forEach((b, i) => this.mesh.setMatrixAt(i, m.makeScale(b.radius * 2, 1, b.radius * 2).setPosition(b.x, b.y, b.z)));
    this.mesh.name = 'weather-mist';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -5;
    this.mesh.raycast = () => undefined;
    this.mesh.visible = false;
  }

  update(dt: number, count: number, opacity: number, color: THREE.Color, reducedMotion: boolean): void {
    this.mesh.count = Math.max(0, Math.min(this.mesh.instanceMatrix.count, count));
    this.uniforms.uOpacity.value = opacity;
    this.uniforms.uColor.value.copy(color);
    if (!reducedMotion) {
      const w = WEATHER_UNIFORMS.windDir.value;
      this.uniforms.uDrift.value.addScaledVector(w, -dt * (0.02 + 0.08 * WEATHER_UNIFORMS.windStrength.value));
    }
    this.mesh.visible = this.mesh.count > 0 && opacity > 0.01;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
  }
}
