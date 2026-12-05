import * as THREE from 'three';
import { RESOURCE_INFO, type ResourceType } from '../../shared/resource-types';
import type { BridgeState } from '../../shared/restoration-presentation';
import type { SharedMaterials } from '../utils/MaterialPool';
import type { GeometryKey, GeometryPool } from '../utils/GeometryPool';
import type { FrameInfo, Updatable } from '../systems/AnimationSystem';
import type { PortAnchor } from './ResourcePort';

export type BridgeHandle = {
  readonly id: string;
  readonly resource: ResourceType;
  dispose(): void;
};

/**
 * Extension point for resource bridges between ports. Phase 3 will call
 * `createBridge` from validated connections; Phase 2 only exercises it from
 * the development preview.
 */
export type ConnectionRendererApi = {
  createBridge(id: string, from: PortAnchor, to: PortAnchor, resource: ResourceType): BridgeHandle;
  clear(): void;
};

type Bridge = {
  handle: BridgeHandle;
  curve: THREE.CubicBezierCurve3;
  tube: THREE.Mesh;
  packets: THREE.InstancedMesh;
  geometry: THREE.TubeGeometry;
};

const PACKETS = 4;
const LINK_SEGMENTS = 36;
const LINK_RADIUS = 0.055;

/**
 * A physical link between two facing, compatible ports. Endpoints are resolved
 * every frame so the bridge follows islands as they glide and turn.
 */
export type LinkSpec = {
  readonly id: string;
  readonly resource: ResourceType;
  readonly from: () => PortAnchor;
  readonly to: () => PortAnchor;
  /** Simulation-derived look: delivering, standby or interrupted. */
  readonly state: BridgeState;
  /** +1 when resources flow from `from` to `to`, -1 for the reverse. */
  readonly direction: 1 | -1;
  /** Seconds before packets start (so they follow the cascade wave). */
  readonly delay: number;
};

/** Per-resource packet look: shape, colour, size, speed and how many ride the bridge at once. */
const PACKET_LOOKS: Readonly<Record<ResourceType, { geometry: GeometryKey; color: number; size: number; speed: number; count: number }>> = {
  electricity: { geometry: 'ico0', color: 0xffe08a, size: 0.1, speed: 0.9, count: 4 },
  water: { geometry: 'ico1', color: 0x8fe8ef, size: 0.1, speed: 0.45, count: 5 },
  food: { geometry: 'box', color: 0xf2a66a, size: 0.1, speed: 0.3, count: 3 },
  materials: { geometry: 'box', color: 0xc9d3e6, size: 0.11, speed: 0.26, count: 3 },
  ecology: { geometry: 'pyramid', color: 0xa6e38f, size: 0.11, speed: 0.36, count: 4 },
};

type Link = {
  spec: LinkSpec;
  readonly mesh: THREE.Mesh;
  geometry: THREE.TubeGeometry;
  curve: THREE.CubicBezierCurve3;
  packets: THREE.InstancedMesh | null;
  wait: number;
  /** Last endpoints the geometry was built for. */
  readonly fromAt: THREE.Vector3;
  readonly toAt: THREE.Vector3;
  appear: number;
};

function archCurve(from: PortAnchor, to: PortAnchor): THREE.CubicBezierCurve3 {
  const span = from.position.distanceTo(to.position);
  const lift = new THREE.Vector3(0, Math.min(1.2, 0.3 + span * 0.18), 0);
  return new THREE.CubicBezierCurve3(
    from.position.clone(),
    from.position.clone().addScaledVector(from.normal, span * 0.3).add(lift),
    to.position.clone().addScaledVector(to.normal, span * 0.3).add(lift),
    to.position.clone(),
  );
}

/** Phase 7E: an energy pulse running along a real bridge, in the direction resources flow. */
type Pulse = { readonly connectionId: string; wait: number; t: number; readonly duration: number; readonly size: number; readonly color: THREE.Color };

/** Instances per pulse: a resource-coloured head, a gold core and two fading trail beads. */
const PULSE_PARTS = 4;
const MAX_PULSES = 24;
const PULSE_GOLD = new THREE.Color(0xffd36b);

/** Arched conduit bridges with travelling resource packets. */
export class ConnectionRenderer implements ConnectionRendererApi, Updatable {
  readonly group = new THREE.Group();
  private readonly pulses: Pulse[] = [];
  private pulseMesh: THREE.InstancedMesh | null = null;
  private readonly pulseColor = new THREE.Color();
  private readonly bridges = new Map<string, Bridge>();
  private readonly links = new Map<string, Link>();
  private readonly matrix = new THREE.Matrix4();
  private readonly point = new THREE.Vector3();
  private readonly quat = new THREE.Quaternion();
  private readonly scale = new THREE.Vector3(0.14, 0.14, 0.14);
  private readonly up = new THREE.Vector3(0, 1, 0);

  constructor(
    private readonly shared: SharedMaterials,
    private readonly geometries: GeometryPool,
  ) {
    this.group.name = 'connections';
  }

  createBridge(id: string, from: PortAnchor, to: PortAnchor, resource: ResourceType): BridgeHandle {
    this.remove(id);
    const curve = archCurve(from, to);
    const geometry = new THREE.TubeGeometry(curve, 40, 0.06, 6, false);
    const color = RESOURCE_INFO[resource].color;
    const tube = new THREE.Mesh(
      geometry,
      this.shared.standard(`bridge-${resource}`, { color, emissive: color, emissiveIntensity: 0.45, roughness: 0.5 }),
    );
    tube.castShadow = true;
    const packets = new THREE.InstancedMesh(
      this.geometries.get('ico0'),
      this.shared.basic(`packet-${resource}`, { color: new THREE.Color(color).lerp(new THREE.Color(0xffffff), 0.45) }),
      PACKETS,
    );
    packets.frustumCulled = false;
    this.group.add(tube, packets);
    const handle: BridgeHandle = { id, resource, dispose: () => this.remove(id) };
    this.bridges.set(id, { handle, curve, tube, packets, geometry });
    return handle;
  }

  /**
   * Gameplay bridges: makes the set of physical links equal to `specs`, adding
   * new ones, keeping existing ones and removing obsolete ones. These show that
   * ports are connected; they carry no moving packets because nothing flows yet
   * (active delivery arrives with resource simulation).
   */
  setLinks(specs: readonly LinkSpec[]): void {
    const wanted = new Set(specs.map((spec) => spec.id));
    for (const [id, link] of this.links) {
      if (wanted.has(id)) continue;
      this.group.remove(link.mesh);
      link.geometry.dispose();
      if (link.packets) {
        this.group.remove(link.packets);
        link.packets.dispose();
      }
      this.links.delete(id);
    }
    for (const spec of specs) {
      const existing = this.links.get(spec.id);
      if (existing) {
        const startsDelivering = spec.state === 'delivering' && existing.spec.state !== 'delivering';
        existing.spec = spec;
        existing.mesh.material = this.linkMaterial(spec.resource, spec.state);
        if (startsDelivering) existing.wait = spec.delay;
        continue;
      }
      const from = spec.from();
      const to = spec.to();
      const curve = archCurve(from, to);
      const geometry = new THREE.TubeGeometry(curve, LINK_SEGMENTS, LINK_RADIUS, 6, false);
      const mesh = new THREE.Mesh(geometry, this.linkMaterial(spec.resource, spec.state));
      mesh.castShadow = true;
      mesh.frustumCulled = false;
      mesh.name = `link:${spec.id}`;
      mesh.geometry.setDrawRange(0, 0);
      this.group.add(mesh);
      this.links.set(spec.id, { spec, mesh, geometry, curve, packets: null, wait: spec.delay, fromAt: from.position.clone(), toAt: to.position.clone(), appear: 0 });
    }
  }

  /** Tube material per resource and state: bright while delivering, muted on standby, dark when interrupted. */
  private linkMaterial(resource: ResourceType, state: BridgeState): THREE.MeshStandardMaterial {
    const base = new THREE.Color(RESOURCE_INFO[resource].color);
    if (state === 'delivering') {
      return this.shared.standard(`link-${resource}-delivering`, { color: base, emissive: base, emissiveIntensity: 0.6, roughness: 0.5 });
    }
    if (state === 'standby') {
      const muted = base.clone().lerp(new THREE.Color(0x9aa3ab), 0.35);
      return this.shared.standard(`link-${resource}-standby`, { color: muted, emissive: muted, emissiveIntensity: 0.14, roughness: 0.7 });
    }
    const dark = base.clone().lerp(new THREE.Color(0x343b42), 0.6);
    return this.shared.standard(`link-${resource}-interrupted`, { color: dark, emissive: 0x000000, emissiveIntensity: 0, roughness: 0.85 });
  }

  /** Number of bridges currently showing a delivering flow (for diagnostics and tests). */
  deliveringCount(): number {
    let count = 0;
    for (const link of this.links.values()) if (link.spec.state === 'delivering') count += 1;
    return count;
  }

  private ensurePackets(link: Link): THREE.InstancedMesh {
    if (link.packets) return link.packets;
    const look = PACKET_LOOKS[link.spec.resource];
    const packets = new THREE.InstancedMesh(
      this.geometries.get(look.geometry),
      this.shared.basic(`flow-${link.spec.resource}`, { color: look.color }),
      look.count,
    );
    packets.frustumCulled = false;
    packets.name = `packets:${link.spec.id}`;
    this.group.add(packets);
    link.packets = packets;
    return packets;
  }

  private updatePackets(link: Link, frame: FrameInfo): void {
    const flowing = link.spec.state === 'delivering';
    if (flowing && link.wait > 0) link.wait -= frame.dt;
    const show = flowing && link.wait <= 0 && link.appear >= 1;
    if (!show) {
      if (link.packets) link.packets.visible = false;
      return;
    }
    const look = PACKET_LOOKS[link.spec.resource];
    const packets = this.ensurePackets(link);
    packets.visible = true;
    for (let i = 0; i < look.count; i += 1) {
      // Reduced motion: packets sit evenly spaced along the bridge instead of travelling.
      const phase = frame.reducedMotion ? (i + 0.5) / look.count : (frame.time * look.speed + i / look.count) % 1;
      const t = link.spec.direction === 1 ? phase : 1 - phase;
      link.curve.getPointAt(t, this.point);
      const pulse = link.spec.resource === 'electricity' && !frame.reducedMotion ? 1 + 0.35 * Math.sin(frame.time * 9 + i * 1.7) : 1;
      // Fade in and out near the ports so packets appear to come from and go into the islands.
      const edge = Math.min(1, Math.min(t, 1 - t) * 8);
      const size = look.size * pulse * edge;
      this.scale.set(size, size, size);
      this.quat.setFromAxisAngle(this.up, frame.reducedMotion ? 0 : frame.time * 2 + i);
      packets.setMatrixAt(i, this.matrix.compose(this.point, this.quat, this.scale));
    }
    packets.instanceMatrix.needsUpdate = true;
  }

  /**
   * Phase 7E: sends a glowing pulse along a drawn bridge. Only bridges that
   * exist (and therefore match the simulation) can pulse; unknown ids are
   * ignored. Cosmetic only. Returns false when nothing was queued.
   */
  pulse(connectionId: string, delay: number, final = false): boolean {
    const link = this.links.get(connectionId);
    if (!link || link.spec.state !== 'delivering') return false;
    if (this.pulses.length >= MAX_PULSES) this.pulses.shift();
    const color = new THREE.Color(RESOURCE_INFO[link.spec.resource].color);
    this.pulses.push({ connectionId, wait: Math.max(0, delay), t: 0, duration: final ? 1.15 : 0.85, size: final ? 0.34 : 0.24, color });
    return true;
  }

  clearPulses(): void {
    this.pulses.length = 0;
    if (this.pulseMesh) this.pulseMesh.visible = false;
  }

  /** Pulses currently travelling (7H diagnostics). */
  activePulses(): number {
    return this.pulses.filter((p) => p.wait <= 0).length;
  }

  /** World-space midpoint of a drawn bridge (the cinematic frames the final connection with it). */
  linkMidpoint(connectionId: string, target = new THREE.Vector3()): THREE.Vector3 | null {
    const link = this.links.get(connectionId);
    return link ? link.curve.getPointAt(0.5, target) : null;
  }

  private ensurePulseMesh(): THREE.InstancedMesh {
    if (this.pulseMesh) return this.pulseMesh;
    const material = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
    const mesh = new THREE.InstancedMesh(this.geometries.get('ico1'), material, MAX_PULSES * PULSE_PARTS);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PULSES * PULSE_PARTS * 3), 3);
    mesh.frustumCulled = false;
    mesh.renderOrder = 3;
    mesh.name = 'victory-pulses';
    this.group.add(mesh);
    this.pulseMesh = mesh;
    return mesh;
  }

  private updatePulses(frame: FrameInfo): void {
    if (this.pulses.length === 0) {
      if (this.pulseMesh) this.pulseMesh.visible = false;
      return;
    }
    const mesh = this.ensurePulseMesh();
    let count = 0;
    for (let i = this.pulses.length - 1; i >= 0; i -= 1) {
      const pulse = this.pulses[i];
      if (!pulse) continue;
      if (pulse.wait > 0) {
        pulse.wait -= frame.dt;
        continue;
      }
      pulse.t += frame.dt / pulse.duration;
      const link = this.links.get(pulse.connectionId);
      if (!link || pulse.t >= 1) {
        this.pulses.splice(i, 1);
        continue;
      }
      // Reduced motion: a steady glow at the bridge's middle that fades, instead of a travelling head.
      const progress = frame.reducedMotion ? 0.5 : 1 - Math.pow(1 - pulse.t, 1.6);
      const fade = frame.reducedMotion ? Math.sin(Math.PI * pulse.t) : Math.min(1, pulse.t * 6) * Math.min(1, (1 - pulse.t) * 5);
      for (let part = 0; part < PULSE_PARTS; part += 1) {
        const lag = part < 2 ? 0 : (part - 1) * 0.07;
        const along = Math.min(1, Math.max(0, progress - lag));
        const t = link.spec.direction === 1 ? along : 1 - along;
        link.curve.getPointAt(t, this.point);
        const size = pulse.size * (part === 1 ? 0.5 : part === 0 ? 1 : 0.62 - part * 0.12);
        this.scale.set(size, size, size);
        this.quat.identity();
        mesh.setMatrixAt(count, this.matrix.compose(this.point, this.quat, this.scale));
        const strength = fade * (part === 0 ? 0.85 : part === 1 ? 1 : 0.55 / part);
        this.pulseColor.copy(part === 1 ? PULSE_GOLD : pulse.color).multiplyScalar(strength);
        mesh.setColorAt(count, this.pulseColor);
        count += 1;
      }
    }
    mesh.count = count;
    mesh.visible = count > 0;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }

  linkCount(): number {
    return this.links.size;
  }

  private updateLinks(frame: FrameInfo): void {
    for (const link of this.links.values()) {
      const from = link.spec.from();
      const to = link.spec.to();
      if (from.position.distanceToSquared(link.fromAt) > 1e-6 || to.position.distanceToSquared(link.toAt) > 1e-6) {
        link.geometry.dispose();
        link.curve = archCurve(from, to);
        link.geometry = new THREE.TubeGeometry(link.curve, LINK_SEGMENTS, LINK_RADIUS, 6, false);
        link.mesh.geometry = link.geometry;
        link.fromAt.copy(from.position);
        link.toAt.copy(to.position);
      }
      link.appear = frame.reducedMotion ? 1 : Math.min(1, link.appear + frame.dt / 0.5);
      const eased = 1 - Math.pow(1 - link.appear, 3);
      const index = link.geometry.index;
      const total = index ? index.count : link.geometry.attributes['position']?.count ?? 0;
      // Grow the tube out from its start, in whole segments.
      link.geometry.setDrawRange(0, Math.floor((total / LINK_SEGMENTS) * Math.ceil(eased * LINK_SEGMENTS)));
      this.updatePackets(link, frame);
    }
  }

  remove(id: string): void {
    const bridge = this.bridges.get(id);
    if (!bridge) return;
    this.group.remove(bridge.tube, bridge.packets);
    bridge.geometry.dispose();
    bridge.packets.dispose();
    this.bridges.delete(id);
  }

  clear(): void {
    for (const id of [...this.bridges.keys()]) this.remove(id);
  }

  update(frame: FrameInfo): void {
    this.updateLinks(frame);
    this.updatePulses(frame);
    // Developer-preview bridges use a fixed packet size (the shared scratch objects were reused above).
    this.scale.set(0.14, 0.14, 0.14);
    this.quat.identity();
    for (const bridge of this.bridges.values()) {
      for (let i = 0; i < PACKETS; i += 1) {
        const t = (frame.time * 0.35 + i / PACKETS) % 1;
        bridge.curve.getPointAt(t, this.point);
        bridge.packets.setMatrixAt(i, this.matrix.compose(this.point, this.quat, this.scale));
      }
      bridge.packets.instanceMatrix.needsUpdate = true;
    }
  }

  dispose(): void {
    this.setLinks([]);
    this.clear();
    if (this.pulseMesh) {
      this.pulseMesh.removeFromParent();
      if (this.pulseMesh.material instanceof THREE.Material) this.pulseMesh.material.dispose();
      this.pulseMesh.dispose();
      this.pulseMesh = null;
    }
  }
}
