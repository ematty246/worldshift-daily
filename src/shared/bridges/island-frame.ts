import { cellToWorld } from '../world-layout.ts';
import type { Vec3 } from '../island-design/blueprint-types.ts';

/**
 * Phase 7G.1.3: the transform between an island's local frame and board space, in both directions. It is the same as
 * the island's scene root: rotation.y = −rotation·π/2, then the cell offset (bobbing excluded). Pure.
 */

export type IslandPlacement = { readonly cell: { readonly row: number; readonly col: number }; readonly rotation: number };

export type Planar = { readonly x: number; readonly z: number };

/** Island-local → board space (same maths as `islandToBoard`, without the height). */
export function localToBoard(p: Planar, at: IslandPlacement, gridSize = 3): { x: number; z: number } {
  const centre = cellToWorld(at.cell, gridSize);
  const theta = -at.rotation * (Math.PI / 2);
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  return { x: centre.x + p.x * c + p.z * s, z: centre.z - p.x * s + p.z * c };
}

/** Board space → island-local. */
export function boardToLocal(p: Planar, at: IslandPlacement, gridSize = 3): { x: number; z: number } {
  const centre = cellToWorld(at.cell, gridSize);
  const theta = -at.rotation * (Math.PI / 2);
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const dx = p.x - centre.x;
  const dz = p.z - centre.z;
  return { x: dx * c - dz * s, z: dx * s + dz * c };
}

/** A direction (not a position) turned from island-local to board space. */
export function directionToBoard(d: Planar, at: IslandPlacement): { x: number; z: number } {
  const theta = -at.rotation * (Math.PI / 2);
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  return { x: d.x * c + d.z * s, z: -d.x * s + d.z * c };
}

/** A direction turned from board space to island-local. */
export function directionToLocal(d: Planar, at: IslandPlacement): { x: number; z: number } {
  const theta = -at.rotation * (Math.PI / 2);
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  return { x: d.x * c - d.z * s, z: d.x * s + d.z * c };
}

/** Walker yaw (0 looks toward +z, positive turns toward +x) carried from one island's frame to another's. */
export function carryYaw(yaw: number, from: IslandPlacement, to: IslandPlacement): number {
  const board = directionToBoard({ x: Math.sin(yaw), z: Math.cos(yaw) }, from);
  const local = directionToLocal(board, to);
  return Math.atan2(local.x, local.z);
}

export function withHeight(p: Planar, y: number): Vec3 {
  return { x: p.x, y, z: p.z };
}
