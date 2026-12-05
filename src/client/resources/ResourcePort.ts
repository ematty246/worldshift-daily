import * as THREE from 'three';
import type { PortDirection } from '../../shared/resource-types';
import type { PortSpec } from '../../shared/world-types';
import { ISLAND_RADIUS } from '../../shared/world-layout';

/** Unit vectors for each direction in an island's local frame (north = −Z). */
export const DIRECTION_VECTORS: Readonly<Record<PortDirection, THREE.Vector3>> = {
  north: new THREE.Vector3(0, 0, -1),
  east: new THREE.Vector3(1, 0, 0),
  south: new THREE.Vector3(0, 0, 1),
  west: new THREE.Vector3(-1, 0, 0),
};

/** Where a port's bay is mounted, measured from the island centre. */
export const PORT_MOUNT_RADIUS = ISLAND_RADIUS * 0.9;
/** Where a resource bridge would physically attach (outer lip of the bay). */
export const PORT_ATTACH_RADIUS = ISLAND_RADIUS + 0.42;

/** Yaw that rotates local +Z to face the given direction. */
export function yawFor(direction: PortDirection): number {
  const v = DIRECTION_VECTORS[direction];
  return Math.atan2(v.x, v.z);
}

/** A port's logical attachment, resolved in world space for connection rendering. */
export type PortAnchor = {
  readonly portId: string;
  readonly position: THREE.Vector3;
  /** Outward facing unit vector in world space. */
  readonly normal: THREE.Vector3;
};

export function localAttachPoint(port: PortSpec, target = new THREE.Vector3()): THREE.Vector3 {
  return target.copy(DIRECTION_VECTORS[port.localDirection]).multiplyScalar(PORT_ATTACH_RADIUS).setY(0.08);
}

/** Resolves a port anchor from the island's current world transform. */
export function resolvePortAnchor(port: PortSpec, islandFrame: THREE.Object3D): PortAnchor {
  islandFrame.updateWorldMatrix(true, false);
  const position = localAttachPoint(port).applyMatrix4(islandFrame.matrixWorld);
  const normal = DIRECTION_VECTORS[port.localDirection]
    .clone()
    .transformDirection(islandFrame.matrixWorld)
    .setY(0)
    .normalize();
  return { portId: port.id, position, normal };
}
