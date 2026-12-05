import * as THREE from 'three';
import { CELEBRATION_BUDGETS } from '../../shared/cinematic/cinematic-hooks';
import type { QualityTier } from '../systems/PerformanceSystem';
import type { FrameInfo, Updatable } from '../systems/AnimationSystem';

/**
 * Phase 7E: golden confetti and rising motes over restored islands. One
 * instanced mesh, a fixed budget per quality tier, no lights, no
 * post-processing, and hidden whenever nothing is in flight. It never changes
 * the time of day, the weather or exposure.
 */

type Particle = {
  readonly position: THREE.Vector3;
  readonly velocity: THREE.Vector3;
  readonly spin: THREE.Vector3;
  readonly rotation: THREE.Euler;
  readonly color: THREE.Color;
  life: number;
  readonly maxLife: number;
  readonly size: number;
  readonly mote: boolean;
  delay: number;
};

const PALETTE = [0xffd36b, 0xffe9a8, 0xfff6dd, 0xf2b84b, 0x9fe6ff, 0xb6f09a, 0xff9f7a];

export class CelebrationEffects implements Updatable {
  readonly mesh: THREE.InstancedMesh;
  private readonly particles: Particle[] = [];
  private readonly capacity: number;
  private budget: number = CELEBRATION_BUDGETS.medium;
  private reduced = false;
  private readonly matrix = new THREE.Matrix4();
  private readonly quat = new THREE.Quaternion();
  private readonly scale = new THREE.Vector3();
  private readonly tint = new THREE.Color();
  private seed = 1;

  constructor() {
    this.capacity = CELEBRATION_BUDGETS.high;
    const geometry = new THREE.PlaneGeometry(1, 0.6);
    const material = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, transparent: true, depthWrite: false, fog: false });
    this.mesh = new THREE.InstancedMesh(geometry, material, this.capacity);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(this.capacity * 3), 3);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.count = 0;
    this.mesh.renderOrder = 4;
    this.mesh.name = 'celebration-effects';
  }

  setQuality(tier: QualityTier): void {
    this.budget = CELEBRATION_BUDGETS[tier];
  }

  setReducedMotion(reduced: boolean): void {
    this.reduced = reduced;
  }

  /** Particles in flight (7H diagnostics). */
  get active(): number {
    return this.particles.length;
  }

  get limit(): number {
    return this.reduced ? Math.round(this.budget * 0.3) : this.budget;
  }

  private random(): number {
    // Small deterministic generator: bursts look the same on every replay and never use Math.random.
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  /** A burst over one island (world position of its centre), after `delay` seconds. */
  burst(center: THREE.Vector3, share: number, delay = 0): void {
    const room = this.limit - this.particles.length;
    const count = Math.max(0, Math.min(room, Math.round(this.limit * share)));
    for (let i = 0; i < count; i += 1) {
      const mote = this.reduced || i % 3 === 0;
      const angle = this.random() * Math.PI * 2;
      const radius = 0.3 + this.random() * 1.5;
      const position = new THREE.Vector3(center.x + Math.cos(angle) * radius, center.y + (mote ? 0.3 + this.random() * 0.6 : 1.6 + this.random() * 0.8), center.z + Math.sin(angle) * radius);
      const velocity = mote
        ? new THREE.Vector3((this.random() - 0.5) * 0.1, 0.25 + this.random() * 0.35, (this.random() - 0.5) * 0.1)
        : new THREE.Vector3(Math.cos(angle) * (0.3 + this.random() * 0.5), 0.9 + this.random() * 1.1, Math.sin(angle) * (0.3 + this.random() * 0.5));
      const colorHex = mote ? PALETTE[i % 2] : PALETTE[Math.floor(this.random() * PALETTE.length)];
      this.particles.push({
        position,
        velocity,
        spin: new THREE.Vector3((this.random() - 0.5) * 9, (this.random() - 0.5) * 9, (this.random() - 0.5) * 9),
        rotation: new THREE.Euler(this.random() * 6, this.random() * 6, this.random() * 6),
        color: new THREE.Color(colorHex ?? 0xffd36b),
        life: 0,
        maxLife: mote ? 2.4 + this.random() * 1.4 : 2.6 + this.random() * 1.6,
        size: mote ? 0.05 + this.random() * 0.04 : 0.07 + this.random() * 0.05,
        mote,
        delay: delay + this.random() * 0.35,
      });
    }
  }

  clear(): void {
    this.particles.length = 0;
    this.mesh.count = 0;
    this.mesh.visible = false;
  }

  update(frame: FrameInfo): void {
    if (this.particles.length === 0) {
      if (this.mesh.visible) this.clear();
      return;
    }
    const dt = Math.min(frame.dt, 0.1);
    let count = 0;
    for (let i = this.particles.length - 1; i >= 0; i -= 1) {
      const p = this.particles[i];
      if (!p) continue;
      if (p.delay > 0) {
        p.delay -= dt;
        continue;
      }
      p.life += dt;
      if (p.life >= p.maxLife || count >= this.capacity) {
        this.particles.splice(i, 1);
        continue;
      }
      const slow = this.reduced ? 0.35 : 1;
      if (p.mote) {
        p.velocity.y *= Math.exp(-0.6 * dt);
      } else {
        // Confetti: gravity with strong air drag and a gentle flutter.
        p.velocity.y -= 1.6 * dt;
        p.velocity.multiplyScalar(Math.exp(-1.8 * dt));
        p.velocity.x += Math.sin(p.life * 5 + i) * 0.25 * dt;
      }
      p.position.addScaledVector(p.velocity, dt * slow);
      if (!this.reduced) {
        p.rotation.x += p.spin.x * dt;
        p.rotation.y += p.spin.y * dt;
        p.rotation.z += p.spin.z * dt;
      }
      const fade = Math.min(1, p.life * 4) * Math.min(1, (p.maxLife - p.life) / 0.8);
      const size = p.size * (p.mote ? 0.6 + 0.4 * fade : 1);
      this.scale.set(size, size, size);
      this.quat.setFromEuler(p.rotation);
      this.mesh.setMatrixAt(count, this.matrix.compose(p.position, this.quat, this.scale));
      this.tint.copy(p.color).multiplyScalar(0.35 + 0.65 * fade);
      this.mesh.setColorAt(count, this.tint);
      count += 1;
    }
    this.mesh.count = count;
    this.mesh.visible = count > 0;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  dispose(): void {
    this.clear();
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    if (this.mesh.material instanceof THREE.Material) this.mesh.material.dispose();
    this.mesh.dispose();
  }
}
