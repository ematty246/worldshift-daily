import * as THREE from 'three';
import { groundGlowIntensity } from '../../shared/environment/environment-state';
import type { EmissiveGroup, IslandBlueprint } from '../../shared/island-design/blueprint-types';
import { surfaceHeight } from '../../shared/island-design/island-terrain';

const VERTEX = /* glsl */ `
varying vec2 vUv;
varying vec3 vTint;
void main() {
  vUv = uv;
  vTint = instanceColor;
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}
`;

const FRAGMENT = /* glsl */ `
uniform float uGain;
varying vec2 vUv;
varying vec3 vTint;
void main() {
  float d = clamp(length(vUv - 0.5) * 2.0, 0.0, 1.0);
  // Wet ground (Phase 7D) mirrors the lamp: a slightly brighter, tighter pool.
  float a = pow(1.0 - d, 2.2 + uGain * 0.8);
  gl_FragColor = vec4(vTint * (1.0 + uGain), a);
  #include <colorspace_fragment>
}
`;

type Pool = { readonly group: 'windows' | 'streetlights' | 'industrial'; readonly color: THREE.Color; readonly radius: number };

const POOLS: Readonly<Record<string, Pool>> = {
  streetlight: { group: 'streetlights', color: new THREE.Color(0xffc063), radius: 0.62 },
  lantern: { group: 'streetlights', color: new THREE.Color(0xffb552), radius: 0.5 },
  floodlight: { group: 'industrial', color: new THREE.Color(0xa9c6ff), radius: 0.7 },
  building: { group: 'windows', color: new THREE.Color(0xffb04a), radius: 0.5 },
};

/**
 * Soft pools of light under streetlights, lanterns, floodlights and lit
 * buildings: one instanced mesh per island and no dynamic lights. Strength
 * follows the lamp's restoration glow and the hour, so dormant islands stay dark.
 */
export class GroundGlow {
  readonly mesh: THREE.InstancedMesh;
  private readonly geometry = new THREE.PlaneGeometry(1, 1);
  private readonly material: THREE.ShaderMaterial;
  private readonly groups: ('windows' | 'streetlights' | 'industrial')[] = [];
  private readonly colors: THREE.Color[] = [];
  private readonly scratch = new THREE.Color();
  private readonly boosts = new Map<EmissiveGroup, number>();
  private level = 0;
  private readonly gain = { value: 0 };

  constructor(blueprint: IslandBlueprint) {
    this.geometry.rotateX(-Math.PI / 2);
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      uniforms: { uGain: this.gain },
      blending: THREE.AdditiveBlending,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const anchors = blueprint.lights.filter((light) => POOLS[light.kind] !== undefined);
    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, Math.max(1, anchors.length));
    this.mesh.count = anchors.length;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.mesh.name = 'ground-glow';
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    const matrix = new THREE.Matrix4();
    anchors.forEach((light, index) => {
      const pool = POOLS[light.kind];
      if (!pool) return;
      const y = surfaceHeight(blueprint.terrain, light.position.x, light.position.z) + 0.02;
      matrix.makeScale(pool.radius * 2, 1, pool.radius * 2).setPosition(light.position.x, y, light.position.z);
      this.mesh.setMatrixAt(index, matrix);
      this.groups.push(pool.group);
      this.colors.push(pool.color);
      this.mesh.setColorAt(index, pool.color);
    });
    this.refresh();
  }

  setLevel(level: number): void {
    this.level = level;
    this.refresh();
  }

  /** Phase 7D: wet surfaces reflect lamplight more strongly (0 dry – 1 soaked). */
  setWetness(wetness: number): void {
    this.gain.value = Math.min(1, Math.max(0, wetness)) * 0.6;
  }

  setBoost(group: EmissiveGroup, boost: number): void {
    if (this.boosts.get(group) === boost) return;
    this.boosts.set(group, boost);
    this.refresh();
  }

  /** Per-instance colour carries the strength, so no uniform or material per light is needed. */
  private refresh(): void {
    let any = false;
    this.groups.forEach((group, index) => {
      const base = this.colors[index];
      if (!base) return;
      const strength = groundGlowIntensity(group, this.level, this.boosts.get(group) ?? 0);
      this.scratch.copy(base).multiplyScalar(strength * 0.55);
      this.mesh.setColorAt(index, this.scratch);
      if (strength > 0) any = true;
    });
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.mesh.visible = any;
  }

  dispose(): void {
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }
}
