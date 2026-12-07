import * as THREE from 'three';
import { RESOURCE_INFO, type PortStatus, type ResourceType } from '../../shared/resource-types';
import type { PortSpec } from '../../shared/world-types';
import { MergeBuffer, normalizeGeometry, type GeometryPool } from '../utils/GeometryPool';
import type { SharedMaterials } from '../utils/MaterialPool';
import { damp } from '../utils/math';
import type { IslandKit } from '../islands/IslandKit';
import { frame, type PropFrame } from '../islands/props';
import { glyphShapes } from './ResourceGlyphs';
import { PORT_MOUNT_RADIUS, yawFor } from './ResourcePort';

const PAD_CENTER_Z = 0.16;
/** Resource symbols stand upright above the ring, centred on it, clear of the connector hardware. */
const GLYPH_SCALE = 0.4; // was 0.34 (+18%)
const BEACON_Y = 0.3;
const GLYPH_Y = 0.4;
const camLocal = new THREE.Vector3();
const parentInverse = new THREE.Matrix4();

/** Physical connector hardware, distinct per resource so ports read without colour. */
function buildConnector(f: PropFrame, resource: ResourceType): void {
  const z = 0.38;
  switch (resource) {
    case 'electricity': {
      // Lattice mast with crossarm and three insulator stacks.
      f.part('slate', 'boxBase', 0, 0.03, z, 0.05, 0.42, 0.05);
      f.part('slate', 'boxBase', 0, 0.4, z, 0.36, 0.035, 0.05);
      for (const x of [-0.15, 0, 0.15]) {
        f.part('white', 'cyl8', x, 0.435, z, 0.045, 0.02, 0.045);
        f.part('white', 'cyl8', x, 0.46, z, 0.035, 0.02, 0.035);
        f.part('energy', 'boxBase', x, 0.48, z, 0.03, 0.03, 0.03);
      }
      f.part('energy', 'boxBase', 0, 0.035, z - 0.12, 0.05, 0.012, 0.22);
      break;
    }
    case 'water': {
      // Pipe stub with flange and a valve wheel.
      f.part('metal', 'cyl8', 0, 0.12, z - 0.24, 0.12, 0.44, 0.12, 0, Math.PI / 2);
      f.part('slate', 'cyl12', 0, 0.12, z + 0.17, 0.2, 0.04, 0.2, 0, Math.PI / 2);
      f.part('metal', 'cyl8', 0, 0.18, z - 0.06, 0.04, 0.1, 0.04);
      f.part('channel', 'torus', 0, 0.29, z - 0.06, 0.24, 0.24, 0.24, 0, Math.PI / 2);
      break;
    }
    case 'food': {
      // Cargo dock: rails, crates and a small awning.
      f.part('wood', 'boxBase', -0.12, 0.03, z, 0.03, 0.03, 0.34);
      f.part('wood', 'boxBase', 0.12, 0.03, z, 0.03, 0.03, 0.34);
      f.part('wood', 'boxBase', -0.07, 0.06, z - 0.05, 0.11, 0.1, 0.11, 0.2);
      f.part('fruit', 'boxBase', 0.07, 0.06, z + 0.04, 0.1, 0.08, 0.1, -0.15);
      f.part('slate', 'boxBase', -0.17, 0.03, z - 0.1, 0.025, 0.3, 0.025);
      f.part('slate', 'boxBase', 0.17, 0.03, z - 0.1, 0.025, 0.3, 0.025);
      f.part('roof', 'prism', 0, 0.33, z - 0.1, 0.42, 0.08, 0.16);
      break;
    }
    case 'materials': {
      // Mechanical freight clamp: twin jaws around a geared coupling.
      f.part('slate', 'boxBase', 0, 0.03, z, 0.32, 0.06, 0.2);
      f.part('metal', 'boxBase', -0.11, 0.09, z + 0.04, 0.06, 0.18, 0.18, 0, 0, 0.25);
      f.part('metal', 'boxBase', 0.11, 0.09, z + 0.04, 0.06, 0.18, 0.18, 0, 0, -0.25);
      f.part('accent', 'cyl8', 0, 0.2, z - 0.08, 0.2, 0.05, 0.2, 0, Math.PI / 2);
      f.part('slate', 'cyl8', 0, 0.2, z - 0.06, 0.08, 0.08, 0.08, 0, Math.PI / 2);
      break;
    }
    case 'ecology': {
      // Living root arch with sprouting leaves.
      f.part('trunk', 'torus', 0, 0.06, z, 0.5, 0.55, 0.6, 0, 0, 0);
      f.part('moss', 'ico0', -0.17, 0.05, z, 0.1, 0.07, 0.1);
      f.part('moss', 'ico0', 0.17, 0.05, z, 0.1, 0.07, 0.1);
      f.part('foliageAlt', 'cone5', 0, 0.3, z, 0.08, 0.14, 0.08, 0, 0, 0.5);
      f.part('foliage', 'cone5', 0.05, 0.28, z, 0.07, 0.12, 0.07, 0, 0, -0.6);
      break;
    }
  }
}

type StatusLook = { ring: THREE.Material; dashes: boolean; cross: boolean; spin: number };

export class PortView {
  readonly group = new THREE.Group();
  private readonly beacon = new THREE.Group();
  private readonly glyph: THREE.Mesh;
  private readonly ring: THREE.Mesh;
  private readonly dashes: THREE.Mesh;
  private readonly cross: THREE.Mesh;
  private highlighted = false;
  private clueHighlighted = false;
  private lift = 0;
  private spin = 0;
  private status: PortStatus;

  constructor(
    readonly spec: PortSpec,
    private readonly renderer: PortRenderer,
  ) {
    this.status = spec.status;
    const glyphGeometry = renderer.glyphGeometry(spec.resource);
    this.glyph = new THREE.Mesh(glyphGeometry, renderer.glyphMaterial(spec.resource, false));
    // Upright symbol that turns about its own vertical axis to face the camera, so it stays readable
    // however the island is moved or rotated. The matrix is recomposed in onBeforeRender (no extra meshes).
    this.glyph.scale.setScalar(GLYPH_SCALE);
    this.glyph.position.y = GLYPH_Y;
    this.glyph.onBeforeRender = (_renderer, _scene, camera): void => {
      const parent = this.glyph.parent;
      if (!parent) return;
      parentInverse.copy(parent.matrixWorld).invert();
      camLocal.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(parentInverse);
      this.glyph.rotation.y = Math.atan2(camLocal.x, camLocal.z - PAD_CENTER_Z);
      this.glyph.updateMatrix();
      this.glyph.matrixWorld.multiplyMatrices(parent.matrixWorld, this.glyph.matrix);
    };
    const plinthTop = new THREE.Mesh(renderer.plinthGeometry, renderer.plinthMaterial);
    plinthTop.scale.set(0.22, 1, 0.22);
    this.beacon.add(plinthTop, this.glyph);
    this.beacon.position.set(0, BEACON_Y, PAD_CENTER_Z);

    this.ring = new THREE.Mesh(renderer.ringGeometry, renderer.lookFor(spec.resource, this.status).ring);
    this.ring.position.set(0, 0.05, PAD_CENTER_Z);
    this.dashes = new THREE.Mesh(renderer.dashGeometry, renderer.lookFor(spec.resource, 'available').ring);
    this.dashes.position.copy(this.ring.position);
    this.cross = new THREE.Mesh(renderer.crossGeometry, renderer.lookFor(spec.resource, 'incompatible').ring);
    this.cross.position.set(0, 0.06, PAD_CENTER_Z + 0.06);

    this.group.add(this.beacon, this.ring, this.dashes, this.cross);
    this.applyStatus();
  }

  getStatus(): PortStatus {
    return this.status;
  }

  setStatus(status: PortStatus): void {
    this.status = status;
    this.applyStatus();
  }

  setHighlighted(highlighted: boolean): void {
    this.highlighted = highlighted;
    this.applyStatus();
  }

  setClueHighlighted(highlighted: boolean): void {
    this.clueHighlighted = highlighted;
    this.applyStatus();
  }

  private applyStatus(): void {
    const look = this.renderer.lookFor(this.spec.resource, this.status);
    this.ring.material = look.ring;
    this.ring.visible = !look.dashes;
    this.dashes.visible = look.dashes;
    this.cross.visible = look.cross;
    this.spin = look.spin;
    this.glyph.material = this.renderer.glyphMaterial(
      this.spec.resource,
      this.highlighted || this.clueHighlighted || this.status === 'connected',
    );
  }

  update(dt: number): void {
    this.lift = damp(this.lift, this.highlighted || this.clueHighlighted ? 1 : 0, 9, dt);
    this.beacon.position.y = BEACON_Y + this.lift * 0.12;
    this.beacon.scale.setScalar(1 + this.lift * 0.25);
    if (this.spin !== 0) this.dashes.rotation.y += dt * this.spin;
  }
}

/** Builds port bays: static hardware merges into the island; status visuals stay live. */
export class PortRenderer {
  readonly ringGeometry: THREE.BufferGeometry;
  readonly dashGeometry: THREE.BufferGeometry;
  readonly crossGeometry: THREE.BufferGeometry;
  readonly plinthGeometry: THREE.BufferGeometry;
  readonly plinthMaterial: THREE.MeshStandardMaterial;
  private readonly glyphs = new Map<ResourceType, THREE.BufferGeometry>();

  constructor(
    geometries: GeometryPool,
    private readonly shared: SharedMaterials,
  ) {
    const ring = new THREE.TorusGeometry(0.31, 0.034, 4, 40);
    ring.rotateX(Math.PI / 2);
    this.ringGeometry = normalizeGeometry(ring);
    ring.dispose();

    const dashes = new MergeBuffer<'d'>();
    const segment = geometries.get('box');
    for (let i = 0; i < 10; i += 1) {
      const a = (i / 10) * Math.PI * 2;
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(Math.cos(a) * 0.31, 0, Math.sin(a) * 0.31),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -a, 0)),
        new THREE.Vector3(0.07, 0.04, 0.12),
      );
      dashes.add('d', segment, m);
    }
    this.dashGeometry = dashes.build().get('d') ?? new THREE.BufferGeometry();

    const cross = new MergeBuffer<'c'>();
    for (const angle of [Math.PI / 4, -Math.PI / 4]) {
      cross.add(
        'c',
        segment,
        new THREE.Matrix4().compose(
          new THREE.Vector3(),
          new THREE.Quaternion().setFromEuler(new THREE.Euler(0, angle, 0)),
          new THREE.Vector3(0.05, 0.04, 0.32),
        ),
      );
    }
    this.crossGeometry = cross.build().get('c') ?? new THREE.BufferGeometry();

    this.plinthGeometry = geometries.get('disc');
    this.plinthMaterial = shared.standard('port-plinth', { color: 0x26323c, roughness: 0.7 });
  }

  glyphGeometry(resource: ResourceType): THREE.BufferGeometry {
    let geometry = this.glyphs.get(resource);
    if (!geometry) {
      const raw = new THREE.ExtrudeGeometry(glyphShapes(resource), {
        depth: 0.18,
        bevelEnabled: true,
        bevelThickness: 0.03,
        bevelSize: 0.02,
        bevelSegments: 1,
      });
      // Upright (shape plane faces +Z), centred through its thickness so it can turn about its middle.
      raw.translate(0, 0, -0.09);
      geometry = normalizeGeometry(raw);
      raw.dispose();
      this.glyphs.set(resource, geometry);
    }
    return geometry;
  }

  glyphMaterial(resource: ResourceType, lit: boolean): THREE.MeshStandardMaterial {
    const color = RESOURCE_INFO[resource].color;
    return this.shared.standard(`glyph-${resource}-${lit ? 'lit' : 'dim'}`, {
      color,
      emissive: color,
      emissiveIntensity: lit ? 1 : 0.45,
      roughness: 0.5,
    });
  }

  lookFor(resource: ResourceType, status: PortStatus): StatusLook {
    const color = RESOURCE_INFO[resource].color;
    switch (status) {
      case 'inactive':
        return {
          ring: this.shared.standard('ring-inactive', { color: 0x4e5964, roughness: 0.8 }),
          dashes: false,
          cross: false,
          spin: 0,
        };
      case 'available':
        return {
          ring: this.shared.standard(`ring-available-${resource}`, {
            color,
            emissive: color,
            emissiveIntensity: 0.55,
          }),
          dashes: true,
          cross: false,
          spin: 0.6,
        };
      case 'connected':
        return {
          ring: this.shared.standard(`ring-connected-${resource}`, {
            color,
            emissive: color,
            emissiveIntensity: 1.3,
          }),
          dashes: false,
          cross: false,
          spin: 0,
        };
      case 'incompatible':
        return {
          ring: this.shared.standard('ring-incompatible', {
            color: 0xd6553f,
            emissive: 0xd6553f,
            emissiveIntensity: 0.7,
          }),
          dashes: false,
          cross: true,
          spin: 0,
        };
    }
  }

  /** Builds the port bay on an island and returns its live view. */
  build(port: PortSpec, kit: IslandKit): PortView {
    const yaw = yawFor(port.localDirection);
    const dir = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    const mount = dir.clone().multiplyScalar(PORT_MOUNT_RADIUS);
    const f = frame(kit, mount.x, mount.z, yaw);
    // Cantilevered pad with a rock bracket underneath.
    f.part('stone', 'cyl16', 0, -0.03, PAD_CENTER_Z, 0.58, 0.065, 0.58);
    f.part('slate', 'cyl16', 0, -0.05, PAD_CENTER_Z, 0.62, 0.03, 0.62);
    f.part('rock', 'cone6', 0, -0.05, PAD_CENTER_Z + 0.04, 0.36, 0.32, 0.36, 0, Math.PI);
    // Beacon plinth
    f.part('slate', 'cyl6', 0, 0, -0.02, 0.16, 0.2, 0.16);
    // Flow chevrons (shape, not colour, communicates direction)
    const chevron = (z: number, outward: boolean): void => {
      // Chevron geometry points toward −Z, so outward-facing needs a half turn.
      // Dark slate on the pale stone pad gives strong, colour-independent contrast.
      f.part('slate', 'chevron', 0, 0.045, z, 0.26, 0.07, 0.24, outward ? Math.PI : 0);
    };
    if (port.flow === 'output') chevron(PAD_CENTER_Z + 0.05, true);
    else if (port.flow === 'input') chevron(PAD_CENTER_Z + 0.05, false);
    else {
      chevron(PAD_CENTER_Z - 0.04, false);
      chevron(PAD_CENTER_Z + 0.14, true);
    }
    buildConnector(f, port.resource);

    const view = new PortView(port, this);
    view.group.position.copy(mount);
    view.group.rotation.y = yaw;
    kit.object(view.group);
    return view;
  }

  dispose(): void {
    this.ringGeometry.dispose();
    this.dashGeometry.dispose();
    this.crossGeometry.dispose();
    for (const geometry of this.glyphs.values()) geometry.dispose();
    this.glyphs.clear();
    // Shared materials and pooled geometries are disposed by their owners.
  }
}
