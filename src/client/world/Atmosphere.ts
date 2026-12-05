import * as THREE from 'three';
import {
  CLOUD_HALF_EXTENTS,
  cloudPositionAt,
  generateCloudPlacements,
  generateRockPlacements,
  type CloudPlacement,
  type RockPlacement,
} from '../../shared/atmosphere-layout';
import { SeededRandom } from '../../shared/seeded-random';
import { MergeBuffer, type GeometryPool } from '../utils/GeometryPool';
import type { FrameInfo, Updatable } from '../systems/AnimationSystem';
import { generateFloatingTerrain } from './FloatingTerrain';
import { TERRAIN_DESIGNS } from '../../shared/island-design/island-terrain';
import { SUN_DIRECTION } from './WorldLighting';
import type { EnvironmentState } from '../../shared/environment/environment-state';
import type { WeatherSky } from '../../shared/weather/weather-compose';

/** Atmospheric sky at the horizon; also the fog and clear colour. */
export const HORIZON_COLOR = 0xc4d6e4;
const ATMOSPHERE_SEED = 'worldshift-atmosphere';

const SKY_VERTEX = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  vec4 pos = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = pos.xyww;
}
`;

const SKY_FRAGMENT = /* glsl */ `
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uWarm;
uniform vec3 uDeep;
uniform vec3 uAbyss;
uniform vec3 uSunColor;
uniform vec3 uSunDir;
uniform vec3 uMoonDir;
uniform vec3 uMoonColor;
uniform float uSunGlow;
uniform float uMoonGlow;
uniform float uStars;
uniform float uStarDensity;
uniform float uCoverage;
uniform float uDarkness;
uniform float uHaze;
uniform float uRainbow;
uniform float uFlash;
uniform float uSkyClouds;
uniform vec2 uCloudOffset;
varying vec3 vDir;
float skyNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = fract(sin(dot(i, vec2(127.1, 311.7))) * 43758.5453);
  float b = fract(sin(dot(i + vec2(1.0, 0.0), vec2(127.1, 311.7))) * 43758.5453);
  float c = fract(sin(dot(i + vec2(0.0, 1.0), vec2(127.1, 311.7))) * 43758.5453);
  float d = fract(sin(dot(i + vec2(1.0, 1.0), vec2(127.1, 311.7))) * 43758.5453);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
vec3 rainbowColor(float t) {
  // t: 0 outer (red) → 1 inner (violet).
  return clamp(vec3(abs(t * 6.0 - 3.0) - 1.0, 2.0 - abs(t * 6.0 - 2.0), 2.0 - abs(t * 6.0 - 4.0)), 0.0, 1.0).bgr;
}
float hash13(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.71, 0.113, 0.419));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
void main() {
  vec3 dir = normalize(vDir);
  float h = dir.y;
  vec2 flatSun = normalize(uSunDir.xz);
  float sunSide = dot(normalize(dir.xz + 1e-5), flatSun) * 0.5 + 0.5;
  // Warmer horizon on the sun side, cooler opposite.
  vec3 horizon = mix(uHorizon, uWarm, smoothstep(0.35, 1.0, sunSide) * 0.55);
  vec3 col;
  if (h >= 0.0) {
    col = mix(horizon, uZenith, pow(clamp(h, 0.0, 1.0), 0.6));
  } else {
    // Two-stage descent: luminous haze, then a deep, quiet void for depth.
    float d = clamp(-h, 0.0, 1.0);
    col = mix(horizon, uDeep, smoothstep(0.0, 0.32, d));
    col = mix(col, uAbyss, smoothstep(0.3, 1.0, d));
  }
  float sun = max(dot(dir, uSunDir), 0.0);
  col += uSunColor * uSunGlow * (pow(sun, 8.0) * 0.16 + pow(sun, 120.0) * 0.5 + smoothstep(0.9993, 0.9998, sun) * 0.9);
  // Thin bright haze band right at the horizon line; fog and rain curtains widen it.
  col = mix(col, horizon * 1.03, exp(-abs(h) * (22.0 - 16.0 * uHaze)) * (0.4 + 0.35 * uHaze));
  // Weather cloud field (Phase 7D): soft drifting cloud over the dome, including the cloud sea under the board.
  float cloudAmount = 0.0;
  if (uSkyClouds > 0.5 && uCoverage > 0.02) {
    vec2 cp = dir.xz / (abs(h) + 0.18) * 4.2 + uCloudOffset;
    float n = skyNoise(cp) * 0.55 + skyNoise(cp * 2.1 + 3.7) * 0.3 + skyNoise(cp * 4.3 - 1.9) * 0.15;
    cloudAmount = smoothstep(1.0 - uCoverage * 0.95, 1.18 - uCoverage * 0.75, n) * smoothstep(0.0, 0.05, abs(h) + 0.02);
    vec3 cloudTone = mix(horizon * 1.02, uDeep * 0.72, uDarkness * 0.85);
    col = mix(col, cloudTone, cloudAmount * (0.42 + 0.3 * uCoverage));
  }
  col = mix(col, uHorizon, uHaze * 0.22);
  // Soft lightning: a gentle glow inside the clouds, never a white screen.
  col += vec3(0.7, 0.75, 0.9) * uFlash * (0.08 + 0.22 * cloudAmount);
  // Post-rain rainbow, 42° around the antisolar point (which sits below the horizon, in view of the board camera).
  if (uRainbow > 0.001) {
    float ang = acos(clamp(dot(dir, -normalize(uSunDir)), -1.0, 1.0));
    float band = (0.757 - ang) / 0.055;
    if (band > 0.0 && band < 1.0) {
      float edge = smoothstep(0.0, 0.18, band) * smoothstep(1.0, 0.82, band);
      col += rainbowColor(band) * edge * uRainbow * 0.16 * (1.0 - cloudAmount * 0.7);
    }
  }
  // Stars: sparse, steady points (no twinkle, so nothing flickers) across the whole dome.
  if (uStars > 0.001) {
    vec3 sp = dir * 70.0;
    vec3 cell = floor(sp);
    float r = hash13(cell);
    if (r > 1.0 - 0.035 * uStarDensity) {
      vec3 centre = cell + 0.5 + (vec3(hash13(cell + 3.1), hash13(cell + 7.7), hash13(cell + 1.3)) - 0.5) * 0.6;
      float d = length(sp - centre);
      float size = 0.07 + 0.1 * fract(r * 91.7);
      float star = smoothstep(size, 0.0, d) * (0.35 + 0.5 * fract(r * 37.3));
      col += vec3(0.85, 0.9, 1.0) * star * uStars;
    }
  }
  // Moon: soft disc with faint maria and a cool halo.
  float md = dot(dir, uMoonDir);
  float disc = smoothstep(0.99915, 0.99945, md);
  float maria = 0.8 + 0.2 * hash13(floor(dir * 400.0));
  vec3 moonTone = mix(uMoonColor, vec3(0.96, 0.97, 1.0), 0.6);
  col += moonTone * uMoonGlow * (disc * maria * 0.7 + pow(max(md, 0.0), 40.0) * 0.14 + pow(max(md, 0.0), 700.0) * 0.3);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/**
 * Sky dome, drifting cloud layers and distant rock silhouettes. Placement comes
 * from `shared/atmosphere-layout`, which guarantees nothing ever passes between
 * the camera and the board within the supported orbit range.
 */
export class Atmosphere implements Updatable {
  readonly group = new THREE.Group();
  private readonly disposables: { dispose(): void }[] = [];
  /** Each mesh holds its fair-weather clouds first, then extra overcast clouds that grow in with coverage. */
  private readonly cloudMeshes: { mesh: THREE.InstancedMesh; clouds: CloudPlacement[]; thresholds: number[] }[] = [];
  private readonly rocks: { meshes: THREE.InstancedMesh[]; placements: RockPlacement[] };
  private readonly matrix = new THREE.Matrix4();
  private readonly quat = new THREE.Quaternion();
  private readonly euler = new THREE.Euler();
  private readonly pos = new THREE.Vector3();
  private readonly scale = new THREE.Vector3();
  private lastCloudTime = -1;
  /** Cloud clock: drift speeds up with the wind without ever jumping. */
  private cloudTime = 0;
  private coverage = 0;
  private windSpeed = 0.2;
  private readonly windDir = new THREE.Vector2(1, 0);
  private readonly skyMaterial: THREE.ShaderMaterial;
  private readonly cloudMaterial: THREE.MeshLambertMaterial;

  constructor(geometries: GeometryPool, cloudDensity: number) {
    const rng = new SeededRandom(ATMOSPHERE_SEED);

    // ---- Sky dome ----
    const skyGeometry = new THREE.SphereGeometry(300, 32, 16);
    const skyMaterial = new THREE.ShaderMaterial({
      vertexShader: SKY_VERTEX,
      fragmentShader: SKY_FRAGMENT,
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uZenith: { value: new THREE.Color(0x7fa6cc) },
        uHorizon: { value: new THREE.Color(HORIZON_COLOR) },
        uWarm: { value: new THREE.Color(0xecdcc4) },
        uDeep: { value: new THREE.Color(0x9cb6cc) },
        uAbyss: { value: new THREE.Color(0x5b7896) },
        uSunColor: { value: new THREE.Color(0xffe6b8) },
        uSunDir: { value: SUN_DIRECTION.clone() },
        uMoonDir: { value: new THREE.Vector3(0, -1, 0) },
        uMoonColor: { value: new THREE.Color(0xdbe6ff) },
        uSunGlow: { value: 1 },
        uMoonGlow: { value: 0 },
        uStars: { value: 0 },
        uStarDensity: { value: 1 },
        uCoverage: { value: 0 },
        uDarkness: { value: 0 },
        uHaze: { value: 0 },
        uRainbow: { value: 0 },
        uFlash: { value: 0 },
        uSkyClouds: { value: 1 },
        uCloudOffset: { value: new THREE.Vector2() },
      },
    });
    const sky = new THREE.Mesh(skyGeometry, skyMaterial);
    sky.renderOrder = -10;
    sky.frustumCulled = false;
    this.group.add(sky);
    this.disposables.push(skyGeometry, skyMaterial);
    this.skyMaterial = skyMaterial;

    // ---- Clouds: three merged puff shapes, normalised to the shared extents, instanced ----
    const cloudMaterial = new THREE.MeshLambertMaterial({
      color: 0xf3f6f9,
      emissive: 0xb9cadb,
      emissiveIntensity: 0.32,
      flatShading: true,
    });
    this.disposables.push(cloudMaterial);
    this.cloudMaterial = cloudMaterial;
    const puff = geometries.get('ico1');
    const shapes = [0, 1, 2].map((variant) => {
      const buffer = new MergeBuffer<'c'>();
      const shapeRng = rng.fork(`cloud-${variant}`);
      const blobs = 4 + variant;
      for (let i = 0; i < blobs; i += 1) {
        const t = i / (blobs - 1);
        const x = (t - 0.5) * 2.4;
        const s = 1.1 - Math.abs(t - 0.5) * 1.1 + shapeRng.range(0, 0.3);
        const m = new THREE.Matrix4().compose(
          new THREE.Vector3(x, s * 0.1 + shapeRng.range(0, 0.12), shapeRng.jitter(0.3)),
          new THREE.Quaternion().setFromEuler(new THREE.Euler(0, shapeRng.range(0, 6), 0)),
          new THREE.Vector3(s * 1.2, s * 0.62, s * 1.0),
        );
        buffer.add('c', puff, m);
      }
      const geometry = buffer.build().get('c') ?? new THREE.BufferGeometry();
      // Normalise so the shared safety maths describes the real mesh exactly.
      geometry.computeBoundingBox();
      const box = geometry.boundingBox ?? new THREE.Box3();
      const centre = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      geometry.translate(-centre.x, -centre.y, -centre.z);
      geometry.scale(
        (CLOUD_HALF_EXTENTS.x * 2) / Math.max(size.x, 1e-3),
        (CLOUD_HALF_EXTENTS.y * 2) / Math.max(size.y, 1e-3),
        (CLOUD_HALF_EXTENTS.z * 2) / Math.max(size.z, 1e-3),
      );
      this.disposables.push(geometry);
      return geometry;
    });

    const placements = generateCloudPlacements(ATMOSPHERE_SEED, cloudDensity);
    // Overcast clouds (Phase 7D): an extra, equally safe layout that grows in as coverage rises. Same draw calls.
    const overcast = generateCloudPlacements(`${ATMOSPHERE_SEED}:overcast`, cloudDensity * 0.9);
    const thresholdRng = rng.fork('overcast');
    shapes.forEach((geometry, variant) => {
      const base = placements.filter((_, index) => index % shapes.length === variant);
      const extra = overcast.filter((_, index) => index % shapes.length === variant);
      const clouds = [...base, ...extra];
      const thresholds = [...base.map(() => -1), ...extra.map(() => thresholdRng.range(0.18, 0.8))];
      const mesh = new THREE.InstancedMesh(geometry, cloudMaterial, Math.max(1, clouds.length));
      mesh.count = clouds.length;
      mesh.frustumCulled = false;
      mesh.name = `clouds-${variant}`;
      this.group.add(mesh);
      this.cloudMeshes.push({ mesh, clouds, thresholds });
    });

    // ---- Distant rock silhouettes (reuse the island terrain generator) ----
    const distant = generateFloatingTerrain({
      design: { ...TERRAIN_DESIGNS.forest, features: [], spurs: 2, depth: 3.6 },
      seed: 9127,
      occluders: [],
      depressions: [],
    });
    // Desaturated and slightly cool so they read as far away, even before fog.
    const topMaterial = new THREE.MeshLambertMaterial({ color: 0x9db394, vertexColors: true, flatShading: true });
    const bodyMaterial = new THREE.MeshLambertMaterial({ color: 0xd9dde6, vertexColors: true, flatShading: true });
    this.disposables.push(distant.top, distant.body, topMaterial, bodyMaterial);
    const rocks = generateRockPlacements(ATMOSPHERE_SEED);
    const topMesh = new THREE.InstancedMesh(distant.top, topMaterial, rocks.length);
    const bodyMesh = new THREE.InstancedMesh(distant.body, bodyMaterial, rocks.length);
    for (const mesh of [topMesh, bodyMesh]) {
      mesh.frustumCulled = false;
      this.group.add(mesh);
    }
    this.rocks = { meshes: [topMesh, bodyMesh], placements: rocks };
    this.update({ dt: 0, time: 0, reducedMotion: false });
  }

  /**
   * Phase 7D weather: cloud coverage and darkness, haze, rainbow and the soft
   * lightning glow. Uniform writes only; the extra overcast clouds grow in on
   * the next drift refresh.
   */
  applyWeather(sky: WeatherSky, windX: number, windZ: number, windSpeed: number, skyClouds: boolean): void {
    const uniforms = this.skyMaterial.uniforms;
    const set = (key: string, n: number): void => {
      const uniform = uniforms[key];
      if (uniform) uniform.value = n;
    };
    set('uCoverage', sky.coverage);
    set('uDarkness', sky.darkness);
    set('uHaze', sky.haze);
    set('uRainbow', sky.rainbow);
    set('uFlash', sky.flash);
    set('uSkyClouds', skyClouds ? 1 : 0);
    if (Math.abs(sky.coverage - this.coverage) > 0.01) {
      this.coverage = sky.coverage;
      this.lastCloudTime = -1;
    }
    this.windDir.set(windX, windZ);
    this.windSpeed = windSpeed;
  }

  /**
   * Applies the time-of-day sky: gradient colours, sun/moon discs, stars and
   * cloud tint. Only uniform and colour writes – no allocation, no recompile.
   */
  applyEnvironment(state: EnvironmentState, starDensity: number): void {
    const uniforms = this.skyMaterial.uniforms;
    const sky = state.sky;
    const setColor = (key: string, hex: number): void => {
      const value = uniforms[key]?.value;
      if (value instanceof THREE.Color) value.setHex(hex);
    };
    const setVector = (key: string, d: { x: number; y: number; z: number }): void => {
      const value = uniforms[key]?.value;
      if (value instanceof THREE.Vector3) value.set(d.x, d.y, d.z);
    };
    const setNumber = (key: string, n: number): void => {
      const uniform = uniforms[key];
      if (uniform) uniform.value = n;
    };
    setColor('uZenith', sky.zenith);
    setColor('uHorizon', sky.horizon);
    setColor('uWarm', sky.warm);
    setColor('uDeep', sky.deep);
    setColor('uAbyss', sky.abyss);
    setColor('uSunColor', sky.sunColor);
    setColor('uMoonColor', sky.moonColor);
    setVector('uSunDir', state.sunDirection);
    setVector('uMoonDir', state.moonSkyDirection);
    setNumber('uSunGlow', sky.sunGlow);
    setNumber('uMoonGlow', sky.moonGlow);
    setNumber('uStars', sky.stars);
    setNumber('uStarDensity', starDensity);
    this.cloudMaterial.color.setHex(state.clouds.color);
    this.cloudMaterial.emissive.setHex(state.clouds.emissive);
    this.cloudMaterial.emissiveIntensity = state.clouds.emissiveIntensity;
  }

  update(frame: FrameInfo): void {
    // Wind drives the drift (cloud clock and the sky field offset); reduced motion holds everything still.
    if (!frame.reducedMotion) {
      this.cloudTime += frame.dt * (0.6 + 1.8 * this.windSpeed);
      const offset = this.skyMaterial.uniforms['uCloudOffset']?.value;
      if (offset instanceof THREE.Vector2) offset.addScaledVector(this.windDir, -frame.dt * (0.004 + 0.02 * this.windSpeed));
    }
    const time = frame.reducedMotion ? 0 : this.cloudTime;
    const clockTime = frame.reducedMotion ? 0 : frame.time;
    // Drift is extremely slow; refreshing instance matrices ~15×/s is visually identical and cheaper.
    if (this.lastCloudTime >= 0 && Math.abs(clockTime - this.lastCloudTime) < 1 / 15) return;
    this.lastCloudTime = clockTime;
    for (const { mesh, clouds, thresholds } of this.cloudMeshes) {
      clouds.forEach((cloud, i) => {
        const p = cloudPositionAt(cloud, time);
        this.pos.set(p.x, p.y, p.z);
        // Long axis follows the drift direction for a natural, wind-borne look.
        const heading = cloud.angle + cloud.angularSpeed * time;
        this.euler.set(0, -heading + cloud.yaw, 0);
        this.quat.setFromEuler(this.euler);
        const threshold = thresholds[i] ?? -1;
        const grow = threshold < 0 ? 1 : Math.max(1e-4, Math.min(1, (this.coverage - threshold) / 0.2));
        const s = cloud.scale * (threshold < 0 ? 1 : grow * grow * (3 - 2 * grow));
        this.scale.set(s, s * cloud.stretchY, s * cloud.stretchZ);
        mesh.setMatrixAt(i, this.matrix.compose(this.pos, this.quat, this.scale));
      });
      mesh.instanceMatrix.needsUpdate = true;
    }
    this.rocks.placements.forEach((rock, i) => {
      this.pos.set(rock.x, rock.y + Math.sin(clockTime * 0.2 + rock.phase) * rock.bob, rock.z);
      this.euler.set(0, rock.yaw + clockTime * 0.004, 0);
      this.quat.setFromEuler(this.euler);
      this.scale.set(rock.scale, rock.scale * rock.stretchY, rock.scale);
      this.matrix.compose(this.pos, this.quat, this.scale);
      for (const mesh of this.rocks.meshes) mesh.setMatrixAt(i, this.matrix);
    });
    for (const mesh of this.rocks.meshes) mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    for (const { mesh } of this.cloudMeshes) mesh.dispose();
    for (const mesh of this.rocks.meshes) mesh.dispose();
    for (const item of this.disposables) item.dispose();
  }
}
