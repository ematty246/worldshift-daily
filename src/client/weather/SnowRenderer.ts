import * as THREE from 'three';
import { WEATHER_CAPACITY } from '../../shared/weather/weather-presets';
import { SeededRandom } from '../../shared/seeded-random';
import { WEATHER_UNIFORMS } from './WeatherUniforms';

/**
 * Snowfall as ONE instanced draw call. Every flake is an instance of a single
 * quad; its position, wrap-around, drift and fade are computed in the vertex
 * shader from the shared particle clock, so snow costs no CPU per flake. Flakes
 * differ in size and speed (a hash per instance), sway sideways on their own
 * phase, lean with the wind and wrap inside a box that follows the camera's
 * look-at point. Flakes near the lens fade out so they never smear over the
 * interface. It reuses the rain renderer's volume placement.
 */

const VERTEX = /* glsl */ `
#include <common>
#include <fog_pars_vertex>
attribute vec4 aSeed;
uniform float uPTime;
uniform vec3 uCenter;
uniform vec3 uHalf;
uniform vec3 uFall;
uniform float uSize;
uniform float uSway;
uniform float uNearFade;
uniform float uIntensity;
uniform vec4 uRooms[12];
uniform vec4 uRoomAxes[12];
uniform int uRoomCount;
uniform vec4 uShelter;
uniform vec2 uShelterY;
varying float vAlpha;
varying vec2 vUv;
void main() {
  vec3 start = (aSeed.xyz * 2.0 - 1.0) * 64.0;
  float speed = 0.55 + 0.9 * aSeed.w;
  vec3 travelled = start + uFall * uPTime * speed;
  float phase = aSeed.x * 40.0 + aSeed.z * 17.0;
  travelled.x += sin(uPTime * (0.5 + aSeed.w * 0.8) + phase) * uSway;
  travelled.z += cos(uPTime * (0.4 + aSeed.y * 0.7) + phase * 1.3) * uSway;
  vec3 rel = mod(travelled - uCenter + uHalf, 2.0 * uHalf) - uHalf;
  vec3 pos = uCenter + rel;
  vec3 e = abs(rel / uHalf);
  float fade = (1.0 - smoothstep(0.72, 1.0, max(e.x, e.z))) * (1.0 - smoothstep(0.82, 1.0, e.y));
  float size = uSize * (0.45 + 1.1 * aSeed.w * aSeed.w + 0.35 * aSeed.y);
  vec3 v = (viewMatrix * vec4(pos, 1.0)).xyz;
  // Never thinner than a pixel or two, so distant flakes stay visible as soft specks.
  size = max(size, -v.z * 0.0032);
  v.xy += position.xy * size;
  // Nothing falls inside the sheltered cylinder (the enclosed observation room).
  float sheltered = uShelter.w * step(length(pos.xz - uShelter.xy), uShelter.z) * step(uShelterY.x, pos.y) * step(pos.y, uShelterY.y);
  for(int i=0;i<12;i++) {
    if(i>=uRoomCount) break;
    vec2 delta=pos.xz-uRooms[i].xy;
    vec2 q=vec2(delta.x*uRoomAxes[i].x-delta.y*uRoomAxes[i].y,delta.x*uRoomAxes[i].y+delta.y*uRoomAxes[i].x);
    sheltered=max(sheltered,step(abs(q.x),uRooms[i].z)*step(abs(q.y),uRooms[i].w)*step(uRoomAxes[i].z,pos.y)*step(pos.y,uRoomAxes[i].w));
  }
  vAlpha = uIntensity * fade * (1.0 - sheltered) * smoothstep(uNearFade, uNearFade * 1.8, -v.z) * (0.55 + 0.45 * aSeed.y);
  vUv = position.xy;
  vec4 mvPosition = vec4(v, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;

const FRAGMENT = /* glsl */ `
#include <common>
#include <fog_pars_fragment>
uniform vec3 uColor;
varying float vAlpha;
varying vec2 vUv;
void main() {
  float d = length(vUv);
  float a = vAlpha * (1.0 - smoothstep(0.35, 1.0, d));
  if (a < 0.003) discard;
  gl_FragColor = vec4(uColor, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

export class SnowRenderer {
  readonly mesh: THREE.Mesh;
  private readonly geometry = new THREE.InstancedBufferGeometry();
  private readonly material: THREE.ShaderMaterial;
  private readonly uniforms: {
    uCenter: { value: THREE.Vector3 };
    uHalf: { value: THREE.Vector3 };
    uFall: { value: THREE.Vector3 };
    uSize: { value: number };
    uSway: { value: number };
    uNearFade: { value: number };
    uIntensity: { value: number };
    uColor: { value: THREE.Color };
  };
  readonly capacity = WEATHER_CAPACITY.snowFlakes;
  private drawn = 0;
  private closeUp = false;
  private readonly look = new THREE.Vector3();
  private readonly ray = new THREE.Vector3();

  constructor() {
    const n = this.capacity;
    const rng = new SeededRandom('worldshift-snow');
    const seed = new Float32Array(n * 4);
    for (let i = 0; i < n * 4; i += 1) seed[i] = rng.next();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    this.geometry.setIndex(new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 0, 2, 3]), 1));
    this.geometry.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 4));
    this.geometry.instanceCount = 0;
    this.uniforms = {
      uCenter: { value: new THREE.Vector3() },
      uHalf: { value: new THREE.Vector3(10, 6, 10) },
      uFall: { value: new THREE.Vector3(0, -1.2, 0) },
      uSize: { value: 0.03 },
      uSway: { value: 0.5 },
      uNearFade: { value: 3 },
      uIntensity: { value: 0 },
      uColor: { value: new THREE.Color(0xf4f8ff) },
    };
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      fog: true,
      side: THREE.DoubleSide,
      uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), uPTime: WEATHER_UNIFORMS.particleTime, uRooms: WEATHER_UNIFORMS.rooms, uRoomAxes: WEATHER_UNIFORMS.roomAxes, uRoomCount: WEATHER_UNIFORMS.roomCount, uShelter: WEATHER_UNIFORMS.shelter, uShelterY: WEATHER_UNIFORMS.shelterY, ...this.uniforms },
    });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = 'weather-snow';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 4;
    this.mesh.raycast = () => undefined;
    this.mesh.visible = false;
  }

  get drawCount(): number {
    return this.drawn;
  }

  /** Ground-level camera (tours, exploration): a small volume at human scale. */
  setCloseUp(closeUp: boolean): void {
    this.closeUp = closeUp;
  }

  /** `count` is already budgeted by the caller (quality tier, particle preference, reduced motion). */
  update(camera: THREE.Camera, count: number, snow: number, windX: number, windZ: number, wind: number, light: THREE.Color): void {
    const n = Math.max(0, Math.min(this.capacity, Math.round(count)));
    if (n !== this.drawn) {
      this.drawn = n;
      this.geometry.instanceCount = n;
    }
    this.mesh.visible = n > 0 && snow > 0.01;
    if (!this.mesh.visible) return;
    const eye = camera.position;
    camera.getWorldDirection(this.ray);
    const lc = Math.min(1, light.r * 0.3 + light.g * 0.6 + light.b * 0.1);
    // Flakes read as soft white by day and stay clearly visible (never grey-black) at night.
    const v = 0.74 + 0.26 * lc;
    this.uniforms.uColor.value.setRGB(v * 0.97, v * 0.99, v);
    if (this.closeUp) {
      this.look.copy(eye).addScaledVector(this.ray, 0.9);
      this.uniforms.uCenter.value.set(this.look.x, eye.y + 0.1, this.look.z);
      this.uniforms.uHalf.value.set(1.5, 1.0, 1.5);
      this.uniforms.uFall.value.set(windX * wind * 0.35, -0.32, windZ * wind * 0.35);
      this.uniforms.uSize.value = 0.0042;
      this.uniforms.uSway.value = 0.06;
      this.uniforms.uNearFade.value = 0.18;
      this.uniforms.uIntensity.value = 0.55 + 0.3 * snow;
      return;
    }
    const t = this.ray.y < -0.05 ? -eye.y / this.ray.y : 20;
    this.look.copy(eye).addScaledVector(this.ray, Math.min(120, t));
    const distance = eye.distanceTo(this.look);
    const halfH = THREE.MathUtils.clamp(distance * 0.55, 3.5, 18);
    const halfV = THREE.MathUtils.clamp(distance * 0.3, 2.6, 9);
    const top = Math.min(this.look.y + halfV * 1.5, eye.y - 0.25);
    this.uniforms.uCenter.value.set(this.look.x, top - halfV, this.look.z);
    this.uniforms.uHalf.value.set(halfH, halfV, halfH);
    // Snow falls slowly and drifts with the wind (about a fifth of rain's speed).
    const speed = THREE.MathUtils.clamp(distance * 0.075, 0.55, 2.1);
    this.uniforms.uFall.value.set(windX * wind * speed * 1.1, -speed, windZ * wind * speed * 1.1);
    this.uniforms.uSize.value = THREE.MathUtils.clamp(distance * 0.0045, 0.018, 0.09);
    this.uniforms.uSway.value = THREE.MathUtils.clamp(distance * 0.05, 0.3, 1.1);
    this.uniforms.uNearFade.value = Math.max(0.6, distance * 0.22);
    this.uniforms.uIntensity.value = 0.6 + 0.3 * snow;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
  }
}
