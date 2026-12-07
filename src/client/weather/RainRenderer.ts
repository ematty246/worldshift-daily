import * as THREE from 'three';
import { WEATHER_CAPACITY } from '../../shared/weather/weather-presets';
import { SeededRandom } from '../../shared/seeded-random';
import { WEATHER_UNIFORMS } from './WeatherUniforms';

/**
 * Rainfall as ONE draw call. Every streak is a quad whose position, wind tilt,
 * wrapping and fading are computed in the vertex shader from a shared clock,
 * so rain costs no CPU per drop. Drops are world-stable (they wrap inside a box
 * that follows the camera's look-at point), the box always stays below the
 * camera, and drops close to the lens fade out so rain never smears over the
 * interface or hides a tap target.
 */

const VERTEX = /* glsl */ `
#include <common>
#include <fog_pars_vertex>
attribute vec4 aSeed;
uniform float uPTime;
uniform vec3 uCenter;
uniform vec3 uHalf;
uniform vec3 uFall;
uniform float uLen;
uniform float uWidthK;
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
  vec3 travelled = start + uFall * uPTime * (0.85 + 0.3 * aSeed.w);
  vec3 rel = mod(travelled - uCenter + uHalf, 2.0 * uHalf) - uHalf;
  vec3 top = uCenter + rel;
  vec3 e = abs(rel / uHalf);
  float fade = (1.0 - smoothstep(0.72, 1.0, max(e.x, e.z))) * (1.0 - smoothstep(0.82, 1.0, e.y));
  vec3 bottom = top - normalize(uFall) * uLen * (0.75 + 0.5 * aSeed.w);
  vec3 vt = (viewMatrix * vec4(top, 1.0)).xyz;
  vec3 vb = (viewMatrix * vec4(bottom, 1.0)).xyz;
  vec2 dir = normalize(vb.xy - vt.xy + vec2(1e-5, 0.0));
  vec2 side = vec2(-dir.y, dir.x);
  vec3 v = mix(vt, vb, position.y);
  float width = max(0.004, -v.z * uWidthK);
  v.xy += side * position.x * width;
  // Nothing falls inside the sheltered cylinder (the enclosed observation room): roofed over, glass all round.
  float sheltered = uShelter.w * step(length(top.xz - uShelter.xy), uShelter.z) * step(uShelterY.x, top.y) * step(top.y, uShelterY.y);
  for(int i=0;i<12;i++) {
    if(i>=uRoomCount) break;
    vec2 delta=top.xz-uRooms[i].xy;
    vec2 q=vec2(delta.x*uRoomAxes[i].x-delta.y*uRoomAxes[i].y,delta.x*uRoomAxes[i].y+delta.y*uRoomAxes[i].x);
    sheltered=max(sheltered,step(abs(q.x),uRooms[i].z)*step(abs(q.y),uRooms[i].w)*step(uRoomAxes[i].z,top.y)*step(top.y,uRoomAxes[i].w));
  }
  vAlpha = uIntensity * fade * (1.0 - sheltered) * smoothstep(uNearFade, uNearFade * 1.8, -v.z);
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
  float a = vAlpha * (1.0 - abs(vUv.x) * abs(vUv.x)) * (0.25 + 0.75 * vUv.y);
  if (a < 0.003) discard;
  gl_FragColor = vec4(uColor, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

export class RainRenderer {
  readonly mesh: THREE.Mesh;
  private readonly geometry = new THREE.BufferGeometry();
  private readonly material: THREE.ShaderMaterial;
  private readonly uniforms: {
    uCenter: { value: THREE.Vector3 };
    uHalf: { value: THREE.Vector3 };
    uFall: { value: THREE.Vector3 };
    uLen: { value: number };
    uWidthK: { value: number };
    uNearFade: { value: number };
    uIntensity: { value: number };
    uColor: { value: THREE.Color };
  };
  readonly capacity = WEATHER_CAPACITY.rainDrops;
  private drawn = 0;
  private readonly look = new THREE.Vector3();
  private readonly ray = new THREE.Vector3();

  constructor() {
    const n = this.capacity;
    const rng = new SeededRandom('worldshift-rain');
    const position = new Float32Array(n * 12);
    const seed = new Float32Array(n * 16);
    const index = new Uint16Array(n * 6);
    const corners = [-1, 0, 1, 0, 1, 1, -1, 1];
    for (let i = 0; i < n; i += 1) {
      const s = [rng.next(), rng.next(), rng.next(), rng.next()];
      for (let v = 0; v < 4; v += 1) {
        position.set([corners[v * 2] ?? 0, corners[v * 2 + 1] ?? 0, 0], (i * 4 + v) * 3);
        seed.set(s, (i * 4 + v) * 4);
      }
      index.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3], i * 6);
    }
    this.geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
    this.geometry.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
    this.geometry.setIndex(new THREE.BufferAttribute(index, 1));
    this.geometry.setDrawRange(0, 0);
    this.uniforms = {
      uCenter: { value: new THREE.Vector3() },
      uHalf: { value: new THREE.Vector3(10, 6, 10) },
      uFall: { value: new THREE.Vector3(0, -8, 0) },
      uLen: { value: 0.6 },
      uWidthK: { value: 0.0026 },
      uNearFade: { value: 3 },
      uIntensity: { value: 0 },
      uColor: { value: new THREE.Color(0xc8d2dc) },
    };
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      fog: true,
      // Streak quads are built in view space; their winding depends on the fall direction.
      side: THREE.DoubleSide,
      uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), uPTime: WEATHER_UNIFORMS.particleTime, uRooms: WEATHER_UNIFORMS.rooms, uRoomAxes: WEATHER_UNIFORMS.roomAxes, uRoomCount: WEATHER_UNIFORMS.roomCount, uShelter: WEATHER_UNIFORMS.shelter, uShelterY: WEATHER_UNIFORMS.shelterY, ...this.uniforms },
    });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = 'weather-rain';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 4;
    this.mesh.raycast = () => undefined;
    this.mesh.visible = false;
  }

  get drawCount(): number {
    return this.drawn;
  }

  /**
   * Places the rain volume around where the camera looks and sets density,
   * fall velocity and colour. `count` is already budgeted by the caller.
   */
  /** Phase 7E.1: ground-level camera (tours, exploration). The volume then surrounds the viewer at human scale. */
  private closeUp = false;

  setCloseUp(closeUp: boolean): void {
    this.closeUp = closeUp;
  }

  update(camera: THREE.Camera, count: number, rain: number, windX: number, windZ: number, wind: number, light: THREE.Color): void {
    const n = Math.max(0, Math.min(this.capacity, Math.round(count)));
    if (n !== this.drawn) {
      this.drawn = n;
      this.geometry.setDrawRange(0, n * 6);
    }
    this.mesh.visible = n > 0 && rain > 0.01;
    if (!this.mesh.visible) return;
    const eye = camera.position;
    camera.getWorldDirection(this.ray);
    if (this.closeUp) {
      // A small box around and ahead of the viewer, scaled to island people (0.19 tall): short, slower streaks.
      this.look.copy(eye).addScaledVector(this.ray, 0.9);
      this.uniforms.uCenter.value.set(this.look.x, eye.y + 0.1, this.look.z);
      this.uniforms.uHalf.value.set(1.5, 1.0, 1.5);
      this.uniforms.uFall.value.set(windX * wind * 0.5, -1.6, windZ * wind * 0.5);
      this.uniforms.uLen.value = 0.07;
      this.uniforms.uNearFade.value = 0.18;
      this.uniforms.uIntensity.value = 0.36 + 0.3 * rain;
      const lc = Math.min(1, light.r * 0.3 + light.g * 0.6 + light.b * 0.1);
      const vc = 0.55 + 0.5 * lc;
      this.uniforms.uColor.value.setRGB(vc * 0.94, vc * 0.97, vc);
      return;
    }
    // Look-at point on the board plane (y = 0); fall back to a point ahead of the camera.
    const t = this.ray.y < -0.05 ? -eye.y / this.ray.y : 20;
    this.look.copy(eye).addScaledVector(this.ray, Math.min(120, t));
    const distance = eye.distanceTo(this.look);
    const halfH = THREE.MathUtils.clamp(distance * 0.55, 3.5, 18);
    const halfV = THREE.MathUtils.clamp(distance * 0.3, 2.6, 9);
    // The volume reaches from below the board up to just under the camera (it never contains the lens).
    const top = Math.min(this.look.y + halfV * 1.5, eye.y - 0.25);
    const centreY = top - halfV;
    this.uniforms.uCenter.value.set(this.look.x, centreY, this.look.z);
    this.uniforms.uHalf.value.set(halfH, halfV, halfH);
    const speed = THREE.MathUtils.clamp(distance * 0.32, 2.4, 10.5);
    this.uniforms.uFall.value.set(windX * wind * speed * 0.55, -speed, windZ * wind * speed * 0.55);
    this.uniforms.uLen.value = THREE.MathUtils.clamp(distance * 0.028, 0.1, 0.85);
    this.uniforms.uNearFade.value = Math.max(0.6, distance * 0.22);
    this.uniforms.uIntensity.value = 0.42 + 0.33 * rain;
    // Rain catches the ambient light; it stays visible (never black) at night.
    const c = this.uniforms.uColor.value;
    // Streaks read as light catching on water: brighter than the overcast behind them, never black at night.
    const l = Math.min(1, light.r * 0.3 + light.g * 0.6 + light.b * 0.1);
    const v = 0.55 + 0.5 * l;
    c.setRGB(v * 0.94, v * 0.97, v);
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
  }
}
