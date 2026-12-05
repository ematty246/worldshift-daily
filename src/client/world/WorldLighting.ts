import * as THREE from 'three';
import { CELL_SPACING } from '../../shared/world-layout';
import { DEFAULT_LIGHTING, type EnvironmentLighting } from '../../shared/island-design/environment';

/** Direction toward the sun – low, warm, from the south-east so models read in 3/4 view. */
export const SUN_DIRECTION = new THREE.Vector3(0.6, 0.58, 0.52).normalize();

/** Warm low sun, cool sky fill and earthy bounce – a soft late-morning look with readable form. */
export class WorldLighting {
  readonly group = new THREE.Group();
  readonly sun: THREE.DirectionalLight;
  private readonly hemisphere: THREE.HemisphereLight;
  private readonly fill: THREE.DirectionalLight;

  constructor() {
    this.hemisphere = new THREE.HemisphereLight(0xd2e2f2, 0x8d7c66, 1.2);
    this.sun = new THREE.DirectionalLight(0xffeccc, 2.45);
    this.sun.position.copy(SUN_DIRECTION).multiplyScalar(30);
    this.sun.target.position.set(0, 0, 0);
    const extent = CELL_SPACING * 1.75;
    const cam = this.sun.shadow.camera;
    cam.left = -extent;
    cam.right = extent;
    cam.top = extent;
    cam.bottom = -extent;
    cam.near = 5;
    cam.far = 70;
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.035;
    this.sun.shadow.radius = 3;
    this.fill = new THREE.DirectionalLight(0xb4c9ee, 0.4);
    this.fill.position.set(-14, 8, -10);
    this.group.add(this.hemisphere, this.sun, this.sun.target, this.fill);
  }

  /**
   * Applies an environment lighting state; the Phase 7B environment rig drives this every time the hour moves.
   * The single directional light is the sun by day and the moon by night.
   * DEFAULT_LIGHTING reproduces the constructor values exactly.
   */
  applyEnvironment(lighting: EnvironmentLighting = DEFAULT_LIGHTING, shadowStrength = 1, hemisphereBonus = 0): void {
    this.sun.color.setHex(lighting.sunColor);
    this.sun.intensity = lighting.sunIntensity;
    this.sun.position.set(lighting.sunDirection.x, lighting.sunDirection.y, lighting.sunDirection.z).normalize().multiplyScalar(30);
    this.hemisphere.color.setHex(lighting.skyColor);
    this.hemisphere.groundColor.setHex(lighting.groundColor);
    this.hemisphere.intensity = lighting.hemisphereIntensity + hemisphereBonus;
    this.fill.color.setHex(lighting.fillColor);
    this.fill.intensity = lighting.fillIntensity;
    this.sun.shadow.intensity = shadowStrength;
  }

  configureShadows(enabled: boolean, mapSize: number): void {
    this.sun.castShadow = enabled;
    if (this.sun.shadow.mapSize.x !== mapSize) {
      this.sun.shadow.mapSize.set(mapSize, mapSize);
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
    }
  }

  dispose(): void {
    this.sun.shadow.map?.dispose();
    this.sun.dispose();
    this.fill.dispose();
    this.hemisphere.dispose();
  }
}
