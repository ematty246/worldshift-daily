import { cellToWorld } from '../world-layout.ts';
import type { GridCell, Rotation } from '../world-types.ts';
import type { Vec3 } from './blueprint-types.ts';

/**
 * Island-local ⇄ world transforms matching IslandView: the root sits on the
 * logical cell centre and turns by −rotation × 90° about Y. Metadata stays
 * island-local, so it remains valid whenever an island moves or rotates.
 */

export function islandYaw(rotation: Rotation): number {
  return -rotation * (Math.PI / 2);
}

export function islandToWorld(point: Vec3, cell: GridCell, rotation: Rotation): Vec3 {
  const yaw = islandYaw(rotation);
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const centre = cellToWorld(cell);
  return { x: centre.x + point.x * c + point.z * s, y: point.y, z: centre.z - point.x * s + point.z * c };
}

export function worldToIsland(point: Vec3, cell: GridCell, rotation: Rotation): Vec3 {
  const yaw = islandYaw(rotation);
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const centre = cellToWorld(cell);
  const dx = point.x - centre.x;
  const dz = point.z - centre.z;
  return { x: dx * c - dz * s, y: point.y, z: dx * s + dz * c };
}

/** Rotates an island-local heading (yaw) into world space. */
export function headingToWorld(heading: number, rotation: Rotation): number {
  return heading + islandYaw(rotation);
}
