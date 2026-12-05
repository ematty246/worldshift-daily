export const RESOURCE_TYPES = ['electricity', 'water', 'food', 'materials', 'ecology'] as const;
export type ResourceType = (typeof RESOURCE_TYPES)[number];

export const PORT_DIRECTIONS = ['north', 'east', 'south', 'west'] as const;
export type PortDirection = (typeof PORT_DIRECTIONS)[number];

export const PORT_FLOWS = ['input', 'output', 'bidirectional'] as const;
export type PortFlow = (typeof PORT_FLOWS)[number];

export const PORT_STATUSES = ['inactive', 'available', 'connected', 'incompatible'] as const;
export type PortStatus = (typeof PORT_STATUSES)[number];

export type ResourceInfo = {
  readonly type: ResourceType;
  readonly label: string;
  /** sRGB hex colour used consistently in 3D and UI. */
  readonly color: number;
  readonly cssColor: string;
  /** Short description of the physical connector, shown in the legend. */
  readonly connector: string;
};

export const RESOURCE_INFO: Readonly<Record<ResourceType, ResourceInfo>> = {
  electricity: {
    type: 'electricity',
    label: 'Electricity',
    color: 0xf2b544,
    cssColor: '#f2b544',
    connector: 'Insulated pylon coupling',
  },
  water: {
    type: 'water',
    label: 'Water',
    color: 0x3cc6c0,
    cssColor: '#3cc6c0',
    connector: 'Flanged pipe & valve',
  },
  food: {
    type: 'food',
    label: 'Food',
    color: 0xe58a4e,
    cssColor: '#e58a4e',
    connector: 'Cargo dock & crates',
  },
  materials: {
    type: 'materials',
    label: 'Materials',
    color: 0x9aa8c7,
    cssColor: '#9aa8c7',
    connector: 'Mechanical freight clamp',
  },
  ecology: {
    type: 'ecology',
    label: 'Ecology',
    color: 0x6fd08c,
    cssColor: '#6fd08c',
    connector: 'Living root arch',
  },
};

/** Clockwise order matches 90° clockwise rotation steps when viewed from above. */
export function rotateDirection(direction: PortDirection, quarterTurns: number): PortDirection {
  const index = PORT_DIRECTIONS.indexOf(direction);
  const turns = ((quarterTurns % 4) + 4) % 4;
  const rotated = PORT_DIRECTIONS[(index + turns) % 4];
  if (rotated === undefined) throw new Error(`Invalid direction ${direction}`);
  return rotated;
}

export function oppositeDirection(direction: PortDirection): PortDirection {
  return rotateDirection(direction, 2);
}

/**
 * Grid offsets per direction. North is towards row 0 (−Z in world space),
 * east is towards higher columns (+X).
 */
export const DIRECTION_OFFSETS: Readonly<Record<PortDirection, { dRow: number; dCol: number }>> = {
  north: { dRow: -1, dCol: 0 },
  east: { dRow: 0, dCol: 1 },
  south: { dRow: 1, dCol: 0 },
  west: { dRow: 0, dCol: -1 },
};
