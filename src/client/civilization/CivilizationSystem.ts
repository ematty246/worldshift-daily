import * as THREE from 'three';
import type { EnvironmentState } from '../../shared/environment/environment-state';
import { SHIRT_COLORS, PANTS_COLORS, HAIR_COLORS, SKIN_COLORS, VEHICLE_COLORS, DEER_COLORS, BIRD_COLORS, BUTTERFLY_COLORS } from '../../shared/civilization/civil-roster';
import { CivilSimulation } from '../../shared/civilization/civil-sim';
import { humanPose, type HumanPose } from '../../shared/civilization/civil-pose';
import { QUALITY_ORDER, type CivilEntity, type QualityTier, type VehicleKind } from '../../shared/civilization/civil-types';
import type { CrowdSlot } from '../../shared/civilization/civil-collision';
import type { FrameInfo } from '../systems/AnimationSystem';
import type { CivilWeather } from '../../shared/civilization/civil-schedule';
import type { IslandView } from '../islands/IslandView';
import { ModelLibrary } from './models/ModelLibrary';
import { ModelRenderer, type RendererStats } from './models/ModelRenderer';

/**
 * Renders the Phase 7C civilization. The simulation (shared, pure) produces
 * island-local transforms; this class draws them with three instanced meshes per
 * island – boxes (bodies), cylinders (wheels) and emissive lamps – parented
 * under the island's `float` group so they travel, rotate and bob with it.
 * No entity is raycastable, none owns a light, and nothing is persisted.
 */

const HUMAN_PARTS = 7;
const VEHICLE_BODY_PARTS = 4;
const WHEELS = 4;
const LAMPS = 4;
const ANIMAL_PARTS = 9;
const H = 0.15; // figure height in island units (door openings are ~0.17)

type Box = { x: number; y: number; z: number; sx: number; sy: number; sz: number; tone: 'main' | 'dark' | 'glass' | 'accent' };
type VehicleShape = { body: readonly Box[]; wheel: { r: number; w: number; track: number; front: number; back: number }; lamp: { y: number; z: number; x: number } };

const VEHICLES: Readonly<Record<VehicleKind, VehicleShape>> = {
  car: { body: [{ x: 0, y: 0.04, z: 0, sx: 0.085, sy: 0.04, sz: 0.2, tone: 'main' }, { x: 0, y: 0.075, z: -0.01, sx: 0.07, sy: 0.034, sz: 0.1, tone: 'glass' }], wheel: { r: 0.025, w: 0.014, track: 0.047, front: 0.065, back: -0.065 }, lamp: { y: 0.045, z: 0.1, x: 0.03 } },
  van: { body: [{ x: 0, y: 0.055, z: -0.02, sx: 0.09, sy: 0.07, sz: 0.2, tone: 'main' }, { x: 0, y: 0.06, z: 0.085, sx: 0.08, sy: 0.05, sz: 0.04, tone: 'glass' }], wheel: { r: 0.027, w: 0.015, track: 0.05, front: 0.07, back: -0.07 }, lamp: { y: 0.05, z: 0.1, x: 0.032 } },
  tractor: { body: [{ x: 0, y: 0.06, z: 0.04, sx: 0.1, sy: 0.07, sz: 0.2, tone: 'main' }, { x: 0, y: 0.13, z: -0.04, sx: 0.09, sy: 0.08, sz: 0.09, tone: 'glass' }, { x: 0, y: 0.175, z: -0.04, sx: 0.11, sy: 0.012, sz: 0.11, tone: 'main' }], wheel: { r: 0.045, w: 0.03, track: 0.07, front: 0.09, back: -0.04 }, lamp: { y: 0.1, z: 0.14, x: 0.04 } },
  pickup: { body: [{ x: 0, y: 0.05, z: 0.03, sx: 0.09, sy: 0.04, sz: 0.2, tone: 'main' }, { x: 0, y: 0.085, z: 0.05, sx: 0.08, sy: 0.034, sz: 0.07, tone: 'glass' }, { x: 0, y: 0.075, z: -0.06, sx: 0.085, sy: 0.02, sz: 0.08, tone: 'dark' }], wheel: { r: 0.027, w: 0.015, track: 0.05, front: 0.07, back: -0.07 }, lamp: { y: 0.05, z: 0.13, x: 0.03 } },
  truck: { body: [{ x: 0, y: 0.045, z: 0.1, sx: 0.09, sy: 0.07, sz: 0.09, tone: 'main' }, { x: 0, y: 0.065, z: -0.04, sx: 0.1, sy: 0.09, sz: 0.2, tone: 'accent' }, { x: 0, y: 0.06, z: 0.13, sx: 0.08, sy: 0.03, sz: 0.012, tone: 'glass' }], wheel: { r: 0.03, w: 0.018, track: 0.055, front: 0.1, back: -0.09 }, lamp: { y: 0.04, z: 0.15, x: 0.033 } },
  forklift: { body: [{ x: 0, y: 0.05, z: -0.01, sx: 0.07, sy: 0.05, sz: 0.11, tone: 'main' }, { x: 0, y: 0.12, z: 0.06, sx: 0.015, sy: 0.14, sz: 0.015, tone: 'dark' }, { x: 0, y: 0.03, z: 0.1, sx: 0.06, sy: 0.01, sz: 0.07, tone: 'dark' }, { x: 0, y: 0.1, z: -0.03, sx: 0.07, sy: 0.012, sz: 0.07, tone: 'dark' }], wheel: { r: 0.02, w: 0.012, track: 0.04, front: 0.03, back: -0.05 }, lamp: { y: 0.07, z: 0.07, x: 0.025 } },
  cart: { body: [{ x: 0, y: 0.04, z: 0, sx: 0.07, sy: 0.035, sz: 0.14, tone: 'main' }, { x: 0, y: 0.095, z: 0, sx: 0.07, sy: 0.01, sz: 0.1, tone: 'accent' }], wheel: { r: 0.02, w: 0.012, track: 0.037, front: 0.045, back: -0.045 }, lamp: { y: 0.05, z: 0.07, x: 0.022 } },
};

type Slot = { readonly entity: CivilEntity; readonly body: number; readonly wheels: number; readonly lamps: number; hidden: boolean };

const tmp = {
  base: new THREE.Matrix4(),
  local: new THREE.Matrix4(),
  rot: new THREE.Matrix4(),
  trans: new THREE.Matrix4(),
  scale: new THREE.Matrix4(),
  out: new THREE.Matrix4(),
  color: new THREE.Color(),
  lamp: new THREE.Color(),
  dim: new THREE.Color(0x6a6a70),
  warm: new THREE.Color(0xfff0c0),
  red: new THREE.Color(0xff2c24),
  redDim: new THREE.Color(0x4a1816),
  pose: { legL: 0, legR: 0, armL: 0, armR: 0, lean: 0, drop: 0, bob: 0, look: 0 } as HumanPose,
};
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);

const colorCache = new Map<number, THREE.Color>();
function hex(value: number): THREE.Color {
  let c = colorCache.get(value);
  if (!c) {
    c = new THREE.Color(value);
    colorCache.set(value, c);
  }
  return c;
}

function bodyCount(e: CivilEntity): number {
  switch (e.spec.kind) {
    case 'human':
      return HUMAN_PARTS;
    case 'vehicle':
      return VEHICLE_BODY_PARTS;
    default:
      return ANIMAL_PARTS;
  }
}

class IslandBatch {
  readonly slots: Slot[] = [];
  readonly bodies: THREE.InstancedMesh;
  readonly wheels: THREE.InstancedMesh;
  readonly lamps: THREE.InstancedMesh;

  /** Entities currently drawn by a downloaded model; their silhouette boxes stay hidden. */
  isModelled: (e: CivilEntity) => boolean = () => false;

  constructor(readonly view: IslandView, entities: readonly CivilEntity[], boxGeo: THREE.BufferGeometry, cylGeo: THREE.BufferGeometry, bodyMat: THREE.Material, wheelMat: THREE.Material, lampMat: THREE.Material) {
    let body = 0;
    let wheels = 0;
    let lamps = 0;
    const sorted = [...entities].sort((a, b) => QUALITY_ORDER.indexOf(a.spec.tier) - QUALITY_ORDER.indexOf(b.spec.tier));
    for (const entity of sorted) {
      const isVehicle = entity.spec.kind === 'vehicle';
      this.slots.push({ entity, body, wheels, lamps, hidden: false });
      body += bodyCount(entity);
      if (isVehicle) {
        wheels += WHEELS;
        lamps += LAMPS;
      }
    }
    this.bodies = this.makeMesh(boxGeo, bodyMat, Math.max(1, body));
    this.wheels = this.makeMesh(cylGeo, wheelMat, Math.max(1, wheels));
    this.lamps = this.makeMesh(boxGeo, lampMat, Math.max(1, lamps));
    this.wheels.visible = wheels > 0;
    this.lamps.visible = lamps > 0;
    view.float.add(this.bodies, this.wheels, this.lamps);
    for (const slot of this.slots) this.paintStatic(slot);
    if (this.bodies.instanceColor) this.bodies.instanceColor.needsUpdate = true;
    if (this.wheels.instanceColor) this.wheels.instanceColor.needsUpdate = true;
  }

  private makeMesh(geo: THREE.BufferGeometry, mat: THREE.Material, count: number): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geo, mat, count);
    mesh.name = 'civilization';
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.raycast = () => undefined;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < count; i += 1) {
      mesh.setMatrixAt(i, ZERO);
      mesh.setColorAt(i, tmp.dim);
    }
    mesh.count = 0;
    return mesh;
  }

  /** Limits how many slots are drawn for a quality tier (slots are ordered by tier). */
  applyQuality(tier: QualityTier): void {
    const limit = QUALITY_ORDER.indexOf(tier);
    let body = 0;
    let wheels = 0;
    let lamps = 0;
    for (const s of this.slots) {
      if (QUALITY_ORDER.indexOf(s.entity.spec.tier) > limit) break;
      body = s.body + bodyCount(s.entity);
      if (s.entity.spec.kind === 'vehicle') {
        wheels = s.wheels + WHEELS;
        lamps = s.lamps + LAMPS;
      }
    }
    this.bodies.count = body;
    this.wheels.count = wheels;
    this.lamps.count = lamps;
    this.bodies.visible = body > 0;
    this.wheels.visible = wheels > 0;
    this.lamps.visible = lamps > 0;
    for (const s of this.slots) s.hidden = false;
  }

  drawnEntities(): number {
    let n = 0;
    for (const s of this.slots) if (s.entity.presence > 0.001 && s.body < this.bodies.count) n += 1;
    return n;
  }

  private paintStatic(slot: Slot): void {
    const e = slot.entity;
    const set = (i: number, c: THREE.Color): void => {
      this.bodies.setColorAt(slot.body + i, c);
    };
    const look = e.spec.look;
    switch (e.spec.kind) {
      case 'human': {
        const shirts = SHIRT_COLORS[e.spec.role] ?? SHIRT_COLORS.resident ?? [0xffffff];
        const shirt = hex(shirts[look.shirt % shirts.length] ?? 0xffffff);
        const pants = hex(PANTS_COLORS[look.pants % PANTS_COLORS.length] ?? 0x333333);
        const skin = tmp.color.copy(hex(SKIN_COLORS[0])).lerp(hex(SKIN_COLORS[1]), look.skin).clone();
        set(0, shirt);
        set(1, skin);
        const hatColour = look.hat === 1 ? (e.spec.role === 'worker' ? 0xf5c518 : 0xf2f2ec) : look.hat === 2 ? 0xd8b86a : look.hat === 3 ? 0x3a5a8a : (HAIR_COLORS[look.hair] ?? 0x222222);
        set(2, hex(hatColour));
        set(3, shirt);
        set(4, shirt);
        set(5, pants);
        set(6, pants);
        break;
      }
      case 'vehicle': {
        const palette = VEHICLE_COLORS[e.spec.vehicleKind ?? 'car'];
        const main = hex(palette[look.shirt % palette.length] ?? 0xcccccc);
        const shape = VEHICLES[e.spec.vehicleKind ?? 'car'];
        for (let i = 0; i < VEHICLE_BODY_PARTS; i += 1) {
          const box = shape.body[i];
          set(i, box ? (box.tone === 'main' ? main : box.tone === 'accent' ? hex(0xe37b24) : box.tone === 'glass' ? hex(0x2a3a4a) : hex(0x30343a)) : main);
        }
        for (let i = 0; i < WHEELS; i += 1) this.wheels.setColorAt(slot.wheels + i, hex(0x1c1c20));
        break;
      }
      case 'deer': {
        const c = hex(DEER_COLORS[look.shirt % DEER_COLORS.length] ?? 0x9a6a3c);
        for (let i = 0; i < ANIMAL_PARTS; i += 1) set(i, i === 8 ? hex(0xf0e8d8) : c);
        break;
      }
      case 'bird': {
        const palette = BIRD_COLORS[e.spec.archetype];
        const c = hex(palette[look.shirt % palette.length] ?? 0x888888);
        for (let i = 0; i < ANIMAL_PARTS; i += 1) set(i, i === 3 ? hex(0xe8a030) : c);
        break;
      }
      case 'butterfly': {
        const c = hex(BUTTERFLY_COLORS[look.shirt % BUTTERFLY_COLORS.length] ?? 0xf2a33a);
        for (let i = 0; i < ANIMAL_PARTS; i += 1) set(i, c);
        break;
      }
    }
  }

  update(night: number): void {
    const bodies = this.bodies;
    const limit = bodies.count;
    for (const slot of this.slots) {
      if (slot.body >= limit) break;
      const e = slot.entity;
      if (e.presence <= 0.002 || this.isModelled(e)) {
        if (!slot.hidden) {
          this.hideSlot(slot);
          slot.hidden = true;
        }
        continue;
      }
      slot.hidden = false;
      const scale = e.presence * e.spec.look.size;
      tmp.base.makeRotationY(e.heading);
      tmp.base.setPosition(e.x, e.y, e.z);
      tmp.scale.makeScale(scale, scale, scale);
      tmp.base.multiply(tmp.scale);
      switch (e.spec.kind) {
        case 'human':
          this.drawHuman(slot);
          break;
        case 'vehicle':
          this.drawVehicle(slot, night);
          break;
        case 'deer':
          this.drawDeer(slot);
          break;
        case 'bird':
          this.drawBird(slot);
          break;
        case 'butterfly':
          this.drawButterfly(slot);
          break;
      }
    }
    bodies.instanceMatrix.needsUpdate = true;
    if (this.wheels.count > 0) {
      this.wheels.instanceMatrix.needsUpdate = true;
      this.lamps.instanceMatrix.needsUpdate = true;
      if (this.lamps.instanceColor) this.lamps.instanceColor.needsUpdate = true;
    }
  }

  private hideSlot(slot: Slot): void {
    const n = bodyCount(slot.entity);
    for (let i = 0; i < n; i += 1) this.bodies.setMatrixAt(slot.body + i, ZERO);
    if (slot.entity.spec.kind === 'vehicle') {
      for (let i = 0; i < WHEELS; i += 1) this.wheels.setMatrixAt(slot.wheels + i, ZERO);
      for (let i = 0; i < LAMPS; i += 1) this.lamps.setMatrixAt(slot.lamps + i, ZERO);
    }
  }

  /** Writes base · T(px,py,pz) · Rx(rx) · T(0,-pivot,0) · S(sx,sy,sz) into `mesh[index]`. */
  private put(mesh: THREE.InstancedMesh, index: number, px: number, py: number, pz: number, rx: number, ry: number, pivot: number, sx: number, sy: number, sz: number): void {
    tmp.local.makeRotationY(ry);
    tmp.local.setPosition(px, py, pz);
    if (rx !== 0) {
      tmp.rot.makeRotationX(rx);
      tmp.local.multiply(tmp.rot);
    }
    if (pivot !== 0) {
      tmp.trans.makeTranslation(0, -pivot, 0);
      tmp.local.multiply(tmp.trans);
    }
    tmp.scale.makeScale(sx, sy, sz);
    tmp.local.multiply(tmp.scale);
    tmp.out.multiplyMatrices(tmp.base, tmp.local);
    mesh.setMatrixAt(index, tmp.out);
  }

  private drawHuman(slot: Slot): void {
    const e = slot.entity;
    const p = humanPose(e, tmp.pose);
    const i = slot.body;
    const legLen = H * 0.46;
    const torsoH = H * 0.36;
    const hipY = legLen - p.drop * H;
    const lean = p.lean;
    // legs (pivot at hip, extend down)
    this.put(this.bodies, i + 5, -H * 0.085, hipY, 0, p.legL, 0, legLen / 2, H * 0.1, legLen, H * 0.11);
    this.put(this.bodies, i + 6, H * 0.085, hipY, 0, p.legR, 0, legLen / 2, H * 0.1, legLen, H * 0.11);
    // torso: leaned about the hips
    const ty = hipY + Math.cos(lean) * torsoH * 0.5;
    const tz = Math.sin(lean) * torsoH * 0.5;
    this.put(this.bodies, i, 0, ty, tz, lean, 0, 0, H * 0.3, torsoH, H * 0.17);
    const shoulderY = hipY + Math.cos(lean) * torsoH * 0.92;
    const shoulderZ = Math.sin(lean) * torsoH * 0.92;
    const armLen = H * 0.34;
    this.put(this.bodies, i + 3, -H * 0.2, shoulderY, shoulderZ, p.armL + lean, 0, armLen / 2, H * 0.085, armLen, H * 0.095);
    this.put(this.bodies, i + 4, H * 0.2, shoulderY, shoulderZ, p.armR + lean, 0, armLen / 2, H * 0.085, armLen, H * 0.095);
    const headY = hipY + Math.cos(lean) * torsoH + H * 0.1;
    const headZ = Math.sin(lean) * torsoH;
    this.put(this.bodies, i + 1, 0, headY, headZ, 0, p.look, 0, H * 0.2, H * 0.2, H * 0.2);
    this.put(this.bodies, i + 2, 0, headY + H * 0.085, headZ, 0, p.look, 0, H * 0.235, H * 0.075, H * 0.235);
  }

  private drawVehicle(slot: Slot, night: number): void {
    const e = slot.entity;
    const shape = VEHICLES[e.spec.vehicleKind ?? 'car'];
    for (let i = 0; i < VEHICLE_BODY_PARTS; i += 1) {
      const b = shape.body[i];
      if (b) this.put(this.bodies, slot.body + i, b.x, b.y, b.z, 0, 0, 0, b.sx, b.sy, b.sz);
      else this.bodies.setMatrixAt(slot.body + i, ZERO);
    }
    const w = shape.wheel;
    let k = 0;
    for (const z of [w.front, w.back]) {
      for (const side of [-1, 1]) {
        // cylinders: axis Y → rotate to X axis, then spin
        tmp.local.makeRotationZ(Math.PI / 2);
        tmp.local.setPosition(side * w.track, w.r, z);
        tmp.rot.makeRotationY(e.phase * side);
        tmp.local.multiply(tmp.rot);
        tmp.scale.makeScale(w.r * 2, w.w, w.r * 2);
        tmp.local.multiply(tmp.scale);
        tmp.out.multiplyMatrices(tmp.base, tmp.local);
        this.wheels.setMatrixAt(slot.wheels + k, tmp.out);
        k += 1;
      }
    }
    const on = Math.min(1, Math.max(0, (night - 0.25) / 0.45)) * (e.presence > 0.3 ? 1 : 0);
    const lampSize = 0.016;
    k = 0;
    for (const end of [1, -1]) {
      for (const side of [-1, 1]) {
        this.put(this.lamps, slot.lamps + k, side * shape.lamp.x, shape.lamp.y, end * shape.lamp.z, 0, 0, 0, lampSize, lampSize, lampSize * 0.6);
        if (end > 0) tmp.lamp.copy(tmp.dim).lerp(tmp.warm, on);
        else tmp.lamp.copy(tmp.redDim).lerp(tmp.red, on);
        this.lamps.setColorAt(slot.lamps + k, tmp.lamp);
        k += 1;
      }
    }
  }

  private drawDeer(slot: Slot): void {
    const e = slot.entity;
    const i = slot.body;
    const s = 0.1;
    const swing = Math.sin(e.phase) * 0.55 * e.walk;
    const graze = e.aux;
    this.put(this.bodies, i, 0, s * 0.62, 0, 0, 0, 0, s * 0.42, s * 0.4, s * 0.85);
    const neckTilt = 0.5 + graze * 0.9;
    this.put(this.bodies, i + 1, 0, s * 0.75, s * 0.36, neckTilt, 0, -s * 0.15, s * 0.14, s * 0.4, s * 0.14);
    const hx = s * 0.36 + Math.sin(neckTilt) * s * 0.3;
    const hy = s * 0.75 + Math.cos(neckTilt) * s * 0.3 - graze * s * 0.45;
    this.put(this.bodies, i + 2, 0, hy, hx, 0.3 + graze * 0.6, 0, 0, s * 0.13, s * 0.14, s * 0.26);
    const legs: readonly [number, number, number][] = [[-1, 1, 1], [1, 1, -1], [-1, -1, -1], [1, -1, 1]];
    legs.forEach(([sx, sz, dir], n) => this.put(this.bodies, i + 3 + n, sx * s * 0.14, s * 0.46, sz * s * 0.34, swing * dir, 0, s * 0.23, s * 0.07, s * 0.46, s * 0.07));
    this.put(this.bodies, i + 7, 0, s * 0.72, -s * 0.44, -0.5, 0, 0, s * 0.07, s * 0.07, s * 0.14);
    this.put(this.bodies, i + 8, 0, s * 0.45, -s * 0.43, 0, 0, 0, s * 0.1, s * 0.1, s * 0.02);
  }

  private drawBird(slot: Slot): void {
    const e = slot.entity;
    const i = slot.body;
    const s = 0.05;
    const flap = e.state === 'fly' ? Math.sin(e.phase) * 0.9 : 0;
    this.put(this.bodies, i, 0, s * 0.4, 0, 0, 0, 0, s * 0.5, s * 0.45, s * 0.95);
    this.put(this.bodies, i + 1, 0, s * 0.62, s * 0.5, 0, 0, 0, s * 0.3, s * 0.3, s * 0.3);
    this.put(this.bodies, i + 2, 0, s * 0.45, -s * 0.5, 0.3, 0, 0, s * 0.18, s * 0.04, s * 0.6);
    this.put(this.bodies, i + 3, 0, s * 0.6, s * 0.72, 0, 0, 0, s * 0.07, s * 0.07, s * 0.2);
    for (const side of [-1, 1]) {
      const n = side < 0 ? 4 : 5;
      const rest = e.state === 'fly' ? 0 : -1.0;
      const a = side * (rest + flap);
      tmp.local.makeTranslation(side * s * 0.22, s * 0.5, 0);
      tmp.rot.makeRotationZ(a);
      tmp.local.multiply(tmp.rot);
      tmp.trans.makeTranslation(side * s * 0.45, 0, 0);
      tmp.local.multiply(tmp.trans);
      tmp.scale.makeScale(s * 0.9, s * 0.05, s * 0.5);
      tmp.local.multiply(tmp.scale);
      tmp.out.multiplyMatrices(tmp.base, tmp.local);
      this.bodies.setMatrixAt(i + n, tmp.out);
    }
    for (let n = 6; n < ANIMAL_PARTS; n += 1) this.bodies.setMatrixAt(i + n, ZERO);
  }

  private drawButterfly(slot: Slot): void {
    const e = slot.entity;
    const i = slot.body;
    const s = 0.035;
    const flap = Math.sin(e.phase) * 0.9;
    this.put(this.bodies, i, 0, 0, 0, 0, 0, 0, s * 0.12, s * 0.12, s * 0.6);
    for (const side of [-1, 1]) {
      tmp.local.makeRotationY(0);
      tmp.rot.makeRotationZ(side * (0.5 + flap));
      tmp.local.multiply(tmp.rot);
      tmp.trans.makeTranslation(side * s * 0.45, 0, 0);
      tmp.local.multiply(tmp.trans);
      tmp.scale.makeScale(s * 0.9, s * 0.03, s * 0.8);
      tmp.local.multiply(tmp.scale);
      tmp.out.multiplyMatrices(tmp.base, tmp.local);
      this.bodies.setMatrixAt(i + (side < 0 ? 1 : 2), tmp.out);
    }
    for (let n = 3; n < ANIMAL_PARTS; n += 1) this.bodies.setMatrixAt(i + n, ZERO);
  }

  dispose(): void {
    this.view.float.remove(this.bodies, this.wheels, this.lamps);
    this.bodies.dispose();
    this.wheels.dispose();
    this.lamps.dispose();
  }
}

export type CivilizationStats = { readonly models: RendererStats; readonly library: { readonly loaded: number; readonly requested: number; readonly failed: number }; readonly drawCalls: number; readonly instances: number; readonly visibleEntities: number; readonly wanted: { humans: number; vehicles: number; wildlife: number }; readonly tier: QualityTier };

export class CivilizationSystem {
  readonly simulation: CivilSimulation;
  private readonly batches: IslandBatch[] = [];
  private readonly boxGeo = new THREE.BoxGeometry(1, 1, 1);
  private readonly cylGeo = new THREE.CylinderGeometry(0.5, 0.5, 1, 10);
  private readonly bodyMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  private readonly wheelMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  private readonly lampMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
  private quality: QualityTier;
  private enabled = true;
  /** Phase 7D: cosmetic weather response (rain sends residents to their doors). */
  private weather: () => CivilWeather | undefined = () => undefined;

  constructor(
    views: ReadonlyMap<string, IslandView>,
    private readonly environment: () => EnvironmentState,
    quality: QualityTier,
    reducedMotion: boolean,
    private readonly camera: () => THREE.Camera,
  ) {
    this.quality = quality;
    const refs = [...views.values()].map((v) => ({ id: v.state.id, archetype: v.state.archetype, seed: v.state.seed }));
    this.simulation = new CivilSimulation(refs, { quality, reducedMotion });
    for (const v of views.values()) {
      const entities = this.simulation.entities.filter((e) => e.spec.islandId === v.state.id);
      const batch = new IslandBatch(v, entities, this.boxGeo, this.cylGeo, this.bodyMat, this.wheelMat, this.lampMat);
      batch.applyQuality(quality);
      this.batches.push(batch);
    }
    // Generated trees and rocks are solid to people, animals and vehicles too (island-local, like everything else).
    for (const v of views.values()) {
      this.simulation.setScenery(v.state.id, v.trees, v.rocks.map((r) => ({ x: r.x, z: r.z, radius: r.radius, top: { y: r.top } })));
    }
    this.levels = new Map(views);
    this.renderer = new ModelRenderer(this.library, quality);
    for (const b of this.batches) b.isModelled = (e) => this.renderer.isModelled(e);
    void this.library.preload();
  }

  readonly library = new ModelLibrary();
  private readonly renderer: ModelRenderer;

  private readonly levels: Map<string, IslandView>;

  setQuality(quality: QualityTier): void {
    this.quality = quality;
    this.renderer.setTier(quality);
    this.simulation.setQuality(quality);
    for (const b of this.batches) b.applyQuality(quality);
  }

  /** Phase 7G.2: where the first-person explorer stands (island-local), so people and vehicles give way to them. `null` when nobody explores. */
  setPlayer(islandId: string | null, x = 0, z = 0, y = 0): void {
    this.simulation.setPlayer(islandId, x, z, y);
  }

  /** Phase 7G.2: the people, animals and vehicles near a point, as circles the explorer's camera cannot enter. */
  crowdNear(islandId: string, x: number, z: number, reach: number, out: CrowdSlot[]): number {
    return this.enabled ? this.simulation.crowdNear(islandId, x, z, reach, out) : 0;
  }

  /** Phase 7D: supplies the current rain/storm levels; the navigation and scheduling logic is unchanged. */
  setWeatherSource(source: () => CivilWeather | undefined): void {
    this.weather = source;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.renderer.releaseAll();
    for (const b of this.batches) {
      b.bodies.visible = enabled && b.bodies.count > 0;
      b.wheels.visible = enabled && b.wheels.count > 0;
      b.lamps.visible = enabled && b.lamps.count > 0;
    }
  }

  /** Phase 7E: islands celebrating, with an envelope (rise, hold, fade) driven per frame. */
  private readonly parties = new Map<string, { t: number; duration: number; x: number; z: number }>();

  /**
   * Starts a short celebration on the given islands around a gathering point
   * (island-local). People already walking or sitting are not interrupted, and
   * everyone returns to the normal schedule as it fades. Never touches the
   * simulation, so time of day and weather keep driving behaviour.
   */
  celebrate(islands: readonly { readonly id: string; readonly x: number; readonly z: number; readonly delay?: number }[], duration = 3.6): void {
    for (const island of islands) this.parties.set(island.id, { t: -(island.delay ?? 0), duration, x: island.x, z: island.z });
  }

  stopCelebration(): void {
    for (const id of this.parties.keys()) this.renderer.setCelebration(id, 0, 0, 0);
    this.parties.clear();
  }

  private stepCelebrations(dt: number): void {
    for (const [id, party] of this.parties) {
      party.t += dt;
      const t = party.t;
      const strength = t <= 0 ? 0 : Math.min(1, t / 0.6, Math.max(0, (party.duration - t) / 1.2));
      this.renderer.setCelebration(id, strength, party.x, party.z);
      if (t >= party.duration) {
        this.renderer.setCelebration(id, 0, 0, 0);
        this.parties.delete(id);
      }
    }
  }

  update(frame: FrameInfo): void {
    if (!this.enabled) return;
    this.stepCelebrations(frame.dt);
    this.simulation.setReducedMotion(frame.reducedMotion);
    const env = this.environment();
    this.bodyMat.emissive.setRGB(0.1 * env.night, 0.115 * env.night, 0.16 * env.night);
    this.wheelMat.emissive.copy(this.bodyMat.emissive);
    const before = this.simulation.stepCount;
    this.simulation.step(frame.dt, { minutesOfDay: env.minutesOfDay, daylight: env.daylight, night: env.night, weather: this.weather() }, (id) => this.levels.get(id)?.getLevel() ?? 0);
    this.renderer.update(frame.dt, this.simulation.entities, this.levels, this.camera(), env.night, frame.reducedMotion);
    if (this.simulation.stepCount === before && !frame.reducedMotion && !this.library.status().loaded) return;
    for (const b of this.batches) b.update(env.night);
  }

  stats(): CivilizationStats {
    let instances = 0;
    let drawCalls = 0;
    let visible = 0;
    for (const b of this.batches) {
      instances += b.bodies.count + b.wheels.count + b.lamps.count;
      drawCalls += (b.bodies.visible && b.bodies.count > 0 ? 1 : 0) + (b.wheels.visible && b.wheels.count > 0 ? 1 : 0) + (b.lamps.visible && b.lamps.count > 0 ? 1 : 0);
      visible += b.drawnEntities();
    }
    const lib = this.library.status();
    return { models: this.renderer.stats(), library: { loaded: lib.loaded, requested: lib.requested, failed: lib.failed.length }, drawCalls, instances, visibleEntities: visible, wanted: this.simulation.population(), tier: this.quality };
  }

  dispose(): void {
    this.renderer.dispose();
    this.library.dispose();
    for (const b of this.batches) b.dispose();
    this.batches.length = 0;
    this.boxGeo.dispose();
    this.cylGeo.dispose();
    this.bodyMat.dispose();
    this.wheelMat.dispose();
    this.lampMat.dispose();
  }
}
