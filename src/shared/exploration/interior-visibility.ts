import type { Interior } from './interiors';

/** Distances are island-local; the wider exit radius prevents doorway flicker. */
export const INTERIOR_ENTER_RADIUS = 0.78;
export const INTERIOR_EXIT_RADIUS = 0.98;

export function updateVisibleInteriors(
  rooms: readonly Interior[],
  visible: Set<string>,
  x: number,
  z: number,
  enabled: boolean,
): Set<string> {
  if (!enabled) { visible.clear(); return visible; }
  for (const room of rooms) {
    const id = room.structure.id;
    const dx = x - room.structure.x;
    const dz = z - room.structure.z;
    const radius = visible.has(id) ? INTERIOR_EXIT_RADIUS : INTERIOR_ENTER_RADIUS;
    if (dx * dx + dz * dz <= radius * radius) visible.add(id);
    else visible.delete(id);
  }
  return visible;
}
