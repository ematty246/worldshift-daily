import type { StructureSpec } from '../../shared/island-design/blueprint-types';
import { toward } from '../../shared/island-design/blueprint-kit';
import { sectorPrism, towerModel, type PrismMesh, type TowerSector } from '../../shared/island-design/tower-model';
import {
  CABIN_DOOR_HALF,
  CABIN_HALF,
  CABIN_HEIGHT,
  CABIN_U,
  CABIN_V,
  DOOR_HALF_WIDTH,
  DOOR_HEIGHT,
  ENTRANCE_ANGLE,
  FOOT_RADIUS,
  HANDRAIL_HEIGHT,
  LOBBY_HEIGHT,
  PATH_HALF_WIDTH,
  ROOF_RADIUS,
  ROOM_HEIGHT,
  ROOM_INNER_RADIUS,
  ROOM_RADIUS,
  SHAFT_INNER_RADIUS,
  SHAFT_RADIUS,
  WINDOW_HEAD,
  WINDOW_SILL,
  watchtowerOf,
} from '../../shared/island-design/watchtower';
import type { MaterialKey } from '../utils/MaterialPool';
import { compose, type ArchetypeBuilder, type ArchetypeEnvironment, type ElevatorRig, type IslandKit } from './IslandKit';
import * as THREE from 'three';
import { frame, fenceRect, pipe } from './props';
import { chimney, door, dormer, flowerBox, footprintDip, gableRoof, halfTimber, hipRoof, plinth, structureFrame, windowAt } from './props-architecture';
import { bench, road, streetlight } from './props-infrastructure';
import { TreeBatch, boulders, bushes, dressIsland, forest } from './props-nature';
import { buildWaterSystem } from './WaterSystemBuilder';

type HouseOptions = {
  floors: 1 | 2;
  wall: MaterialKey;
  lower: MaterialKey;
  roof: 'gable' | 'cross' | 'hip' | 'saltbox';
  roofMaterial: MaterialKey;
  timber: boolean;
  dormers: boolean;
  chimney: boolean;
  balcony: boolean;
  shutters: MaterialKey | null;
};

const HOUSE_STYLES: Readonly<Record<string, HouseOptions>> = {
  'house-tudor': { floors: 2, wall: 'plaster', lower: 'stone', roof: 'cross', roofMaterial: 'roofTile', timber: true, dormers: true, chimney: true, balcony: false, shutters: null },
  'house-gable': { floors: 2, wall: 'plaster', lower: 'plaster', roof: 'gable', roofMaterial: 'roofTile', timber: false, dormers: false, chimney: true, balcony: true, shutters: 'roofGreen' },
  cottage: { floors: 1, wall: 'wallAlt', lower: 'stone', roof: 'cross', roofMaterial: 'roofTile', timber: false, dormers: false, chimney: true, balcony: false, shutters: 'timber' },
  'house-saltbox': { floors: 2, wall: 'plaster', lower: 'stone', roof: 'saltbox', roofMaterial: 'roofShingle', timber: true, dormers: false, chimney: true, balcony: false, shutters: null },
  'house-hip': { floors: 1, wall: 'wall', lower: 'stone', roof: 'hip', roofMaterial: 'roofAlt', timber: false, dormers: false, chimney: false, balcony: false, shutters: 'roofAlt' },
};

/** Timber-framed miniature home: stone base, framed windows, pitched tiled roof. */
function house(kit: IslandKit, s: StructureSpec, o: HouseOptions): void {
  const f = structureFrame(kit, s);
  const w = s.width;
  const d = s.depth;
  const base = 0.06;
  plinth(f, w + 0.05, d + 0.05, base, footprintDip(kit, s));
  const floorH = o.floors === 2 ? (s.height - base) / 2 : s.height - base;
  // Ground floor.
  f.part(o.lower, 'boxBase', 0, base, 0, w, floorH, d);
  let top = base + floorH;
  let uw = w;
  let ud = d;
  if (o.floors === 2) {
    // Upper floor jetties out slightly, Tudor fashion.
    const jetty = o.timber ? 0.025 : 0;
    uw = w + jetty * 2;
    ud = d + jetty * 2;
    f.part('timber', 'boxBase', 0, top - 0.012, 0, uw + 0.01, 0.02, ud + 0.01);
    f.part(o.wall, 'boxBase', 0, top, 0, uw, floorH, ud);
    if (o.timber) {
      halfTimber(f, 'z+', uw, ud / 2, top, floorH);
      halfTimber(f, 'z-', uw, ud / 2, top, floorH);
      halfTimber(f, 'x+', ud, uw / 2, top, floorH);
      halfTimber(f, 'x-', ud, uw / 2, top, floorH);
    }
    top += floorH;
  }
  // Windows on every floor and face.
  const style = { glass: 'window' as const, frame: o.timber ? ('timber' as const) : ('white' as const), ...(o.shutters ? { shutters: o.shutters } : {}) };
  for (let floor = 0; floor < o.floors; floor += 1) {
    const y = base + floor * floorH + floorH * 0.32;
    const fw = floor === 0 ? w : uw;
    const fd = floor === 0 ? d : ud;
    const wh = Math.min(0.1, floorH * 0.42);
    for (const u of [-fw * 0.3, fw * 0.3]) {
      windowAt(f, 'z+', u, y, fd / 2, 0.075, wh, style);
      windowAt(f, 'z-', u, y, fd / 2, 0.075, wh, style);
      if (floor === 0 && kit.rng.chance(0.6)) flowerBox(f, u, y - 0.03, fd / 2, 0.1);
    }
    windowAt(f, 'x+', 0, y, fw / 2, 0.075, wh, style);
    windowAt(f, 'x-', 0, y, fw / 2, 0.075, wh, style);
  }
  door(f, 0, base, d / 2, 0.075, Math.min(0.15, floorH * 0.72), 'timber', o.timber ? 'timber' : 'white');
  // Porch canopy.
  f.part(o.roofMaterial, 'prism', 0, base + Math.min(0.15, floorH * 0.72) + 0.02, d / 2 + 0.04, 0.16, 0.05, 0.09, Math.PI / 2);

  // Roof.
  const trim = o.timber ? 'timber' : 'white';
  if (o.roof === 'hip') {
    hipRoof(f, uw, ud, top, uw * 0.42, o.roofMaterial, trim);
  } else if (o.roof === 'cross') {
    // Main ridge along X with a front-facing cross gable.
    const rf = frame(kit, s.x, s.z, s.rotation + Math.PI / 2, 1, s.y);
    gableRoof(rf, ud, uw, top, 0.62, o.roofMaterial, trim);
    const cp = f.toIsland(0, 0, ud * 0.22);
    const cf = frame(kit, cp.x, cp.z, s.rotation, 1, s.y);
    const cw = uw * 0.5;
    const cd = ud * 0.56;
    gableRoof(cf, cw, cd, top, 0.95, o.roofMaterial, trim, 0.04, 3);
    cf.part(o.wall, 'prism', 0, top, cd / 2 - 0.012, cw, cw * 0.95, 0.02);
    windowAt(cf, 'z+', 0, top + 0.05, cd / 2, 0.06, 0.07, { glass: 'window', frame: trim, sill: false });
    if (o.dormers) {
      dormer(rf, -1, uw * 0.25, top, ud + 0.12, (ud + 0.12) * 0.62, o.wall, o.roofMaterial, trim);
      dormer(rf, 1, -uw * 0.25, top, ud + 0.12, (ud + 0.12) * 0.62, o.wall, o.roofMaterial, trim);
    }
  } else if (o.roof === 'saltbox') {
    gableRoof(f, uw, ud, top, 0.5, o.roofMaterial, trim);
    // Lean-to at the back.
    f.part(o.lower, 'boxBase', 0, base, -d / 2 - 0.08, w * 0.8, floorH * 0.8, 0.16);
    f.part(o.roofMaterial, 'box', 0, base + floorH * 0.85, -d / 2 - 0.08, w * 0.86, 0.02, 0.24, 0, 0.35);
  } else {
    gableRoof(f, uw, ud, top, 0.58, o.roofMaterial, trim);
  }
  if (o.chimney) chimney(f, uw * 0.24, top, -ud * 0.22, uw * 0.42 + 0.06);
  if (o.balcony) {
    const y = base + floorH;
    f.part('timber', 'boxBase', 0, y - 0.01, d / 2 + 0.05, w * 0.6, 0.016, 0.1);
    for (let i = 0; i <= 6; i += 1) f.part('timber', 'boxBase', -w * 0.3 + (i / 6) * w * 0.6, y, d / 2 + 0.095, 0.008, 0.06, 0.008);
    f.part('timber', 'boxBase', 0, y + 0.06, d / 2 + 0.095, w * 0.6, 0.01, 0.012);
  }
}

function prismGeometry(mesh: PrismMesh): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(mesh.positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(mesh.normals, 3));
  return geometry;
}

const identity = new THREE.Matrix4();

/** A sector of the tower (an annular wedge), merged into the island's mesh for `material`. */
function sector(kit: IslandKit, material: MaterialKey, cx: number, cz: number, shape: TowerSector): void {
  kit.partMatrix(material, prismGeometry(sectorPrism(cx, cz, shape)), identity);
}

/**
 * The frame round a doorway on the tower's entrance axis: two jambs and a lintel (island-local, oriented along the door).
 * `radius` is where the doorway cuts the wall, `depth` how far the frame reaches through it.
 */
function doorFrame(kit: IslandKit, cx: number, cz: number, radius: number, depth: number, bottom: number, height: number): void {
  const half = DOOR_HALF_WIDTH + 0.006;
  const spot = (v: number): { x: number; z: number } => ({ x: cx + CABIN_U.x * radius + CABIN_V.x * v, z: cz + CABIN_U.z * radius + CABIN_V.z * v });
  for (const side of [-1, 1]) {
    const q = spot(side * half);
    kit.part('steelDark', 'boxBase', q.x, bottom, q.z, depth, height, 0.014, -ENTRANCE_ANGLE);
  }
  const top = spot(0);
  kit.part('steelDark', 'boxBase', top.x, bottom + height - 0.008, top.z, depth, 0.016, half * 2 + 0.014, -ENTRANCE_ANGLE);
}

/**
 * Haven's round white observation tower, lighthouse style. A white cylindrical shaft stands on a low plinth. A doorway
 * in its foot opens into a small lobby and the elevator car; above the lobby the shaft is solid, with columns of lit
 * windows up its side. It carries a round deck: an enclosed observation room with glass all the way round (clear, so
 * the view is unobstructed) and a door to the open balcony, and a roof. Dark metal railings run round the balcony.
 * There is no stair: the footpath winds up the hill to the door, and the elevator is the way up (see `buildElevator`).
 * Every height, radius and angle comes from the blueprint (`watchtowerOf` / `towerModel`), the same description the
 * collision uses. All static parts merge into the island's per-material meshes (no extra draw calls).
 */
function watchtower(kit: IslandKit, env: ArchetypeEnvironment, s: StructureSpec): void {
  const view = watchtowerOf(kit.blueprint);
  if (!view) return;
  const { x, z } = view;
  const g = s.y;
  const deck = view.deckY;
  const model = towerModel(view, (px, pz) => kit.ground(px, pz));

  // Plinth: a low stone footing (it reaches down to the hill) with the lobby floor on top.
  kit.part('rock', 'cyl12', x, g - 0.16, z, FOOT_RADIUS * 2.2, 0.16 + 0.004, FOOT_RADIUS * 2.2);
  kit.part('stone', 'cyl20', x, g - 0.05, z, FOOT_RADIUS * 2, 0.05 + 0.01, FOOT_RADIUS * 2);
  kit.part('floorInterior', 'cyl20', x, g + 0.005, z, SHAFT_INNER_RADIUS * 2 + 0.01, 0.004, SHAFT_INNER_RADIUS * 2 + 0.01);

  // The shaft: the lobby's wall (cut away at the doorway), a lintel over the doorway, and solid white stone above the lobby.
  for (const wall of model.lobbyWall) sector(kit, 'white', x, z, wall);
  sector(kit, 'white', x, z, model.lobbyLintel);
  kit.part('white', 'cyl20', x, model.shaftBottom, z, SHAFT_RADIUS * 2, model.shaftTop - model.shaftBottom, SHAFT_RADIUS * 2);
  for (let y = g + 0.7; y < deck - 0.2; y += 0.45) kit.part('curb', 'cyl20', x, y, z, SHAFT_RADIUS * 2.07, 0.022, SHAFT_RADIUS * 2.07);
  // Lobby ceiling lamp and the lamp over the door (they glow with the windows at night).
  kit.part('lamp', 'cyl8', x, g + LOBBY_HEIGHT - 0.012, z, 0.14, 0.012, 0.14);
  const lampOver = { x: x + CABIN_U.x * (SHAFT_RADIUS + 0.03), z: z + CABIN_U.z * (SHAFT_RADIUS + 0.03) };
  kit.part('lamp', 'sphere', lampOver.x, g + LOBBY_HEIGHT - 0.02, lampOver.z, 0.04, 0.04, 0.04);
  doorFrame(kit, x, z, (SHAFT_RADIUS + SHAFT_INNER_RADIUS) / 2, 0.05, g, DOOR_HEIGHT);

  // Windows up the shaft: a dark frame with a pane that glows at night.
  for (const w of model.shaftWindows) {
    const cx = x + Math.cos(w.angle) * SHAFT_RADIUS;
    const cz = z + Math.sin(w.angle) * SHAFT_RADIUS;
    kit.part('steelDark', 'boxBase', cx, w.y - 0.1, cz, 0.024, 0.2, 0.075, -w.angle);
    kit.part('window', 'boxBase', cx + Math.cos(w.angle) * 0.004, w.y - 0.08, cz + Math.sin(w.angle) * 0.004, 0.026, 0.16, 0.052, -w.angle);
  }

  // The deck boards and the cornice beneath them.
  for (const slab of model.deck) sector(kit, slab.top === deck ? 'white' : 'curb', x, z, slab);

  // The observation room: sill and head walls, window frames, clear glass between slim posts, a lintel over the door to the balcony.
  for (const wall of [...model.roomSill, ...model.roomHead]) sector(kit, 'white', x, z, wall);
  sector(kit, 'white', x, z, model.roomLintel);
  for (const frame of model.roomFrames) sector(kit, 'steelDark', x, z, frame);
  for (const glass of model.roomGlass) sector(kit, 'glassClear', x, z, glass);
  const mid = (ROOM_RADIUS + ROOM_INNER_RADIUS) / 2;
  for (const angle of model.mullions) kit.part('steelDark', 'boxBase', x + Math.cos(angle) * mid, deck + WINDOW_SILL - 0.004, z + Math.sin(angle) * mid, 0.034, WINDOW_HEAD - WINDOW_SILL + 0.008, 0.016, -angle);
  doorFrame(kit, x, z, mid, 0.05, deck, DOOR_HEIGHT);
  // Interior: a timber floor and warm ceiling lamps (they glow at night with the other windows).
  kit.part('floorInterior', 'cyl20', x, deck, z, ROOM_INNER_RADIUS * 2 - 0.004, 0.004, ROOM_INNER_RADIUS * 2 - 0.004);
  for (let i = 0; i < 3; i += 1) {
    const angle = ENTRANCE_ANGLE + Math.PI * (0.5 + (i * 2) / 3);
    kit.part('lamp', 'cyl8', x + Math.cos(angle) * 0.27, deck + ROOM_HEIGHT - 0.012, z + Math.sin(angle) * 0.27, 0.07, 0.012, 0.07);
  }

  // The roof: a white eave, a dark flat dome and a lantern on top.
  kit.part('white', 'cyl20', x, deck + ROOM_HEIGHT, z, ROOF_RADIUS * 2, 0.022, ROOF_RADIUS * 2);
  kit.part('slate', 'domeSmooth', x, deck + ROOM_HEIGHT + 0.022, z, (ROOF_RADIUS - 0.02) * 2, 0.06, (ROOF_RADIUS - 0.02) * 2);
  kit.part('lamp', 'sphere', x, deck + ROOM_HEIGHT + 0.036, z, 0.03, 0.03, 0.03);

  // The balcony's dark metal railing (a top and a middle rail on posts) with lamps on a few posts.
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  for (const rail of model.deckRails) pipe(kit, 'steelDark', a.set(rail.from.x, rail.from.y, rail.from.z), b.set(rail.to.x, rail.to.y, rail.to.z), 0.0065);
  for (const post of model.deckPosts) kit.part('steelDark', 'boxBase', post.x, post.bottom, post.z, 0.013, post.top - post.bottom, 0.013);
  for (const post of model.lanterns) kit.part('lamp', 'sphere', post.x, post.top + 0.002, post.z, 0.05, 0.06, 0.05);

  // The stairway up the rock slope to the door: solid stone steps carried down to the hill, a low cheek wall and a handrail each side.
  for (const step of model.path) kit.part('stone', 'boxBase', step.x, step.bottom, step.z, step.length + 0.004, step.top - step.bottom, step.width, -step.angle);
  const climb = { x: Math.cos(ENTRANCE_ANGLE), z: Math.sin(ENTRANCE_ANGLE) };
  for (const side of [-1, 1]) {
    const off = side * (PATH_HALF_WIDTH + 0.012);
    const rail = view.path.map((p) => new THREE.Vector3(p.x - climb.z * off, p.y + HANDRAIL_HEIGHT * 0.75, p.z + climb.x * off));
    for (let i = 0; i < rail.length - 1; i += 1) {
      const from = rail[i];
      const to = rail[i + 1];
      if (from && to) pipe(kit, 'steelDark', from, to, 0.0055);
    }
    view.path.forEach((p, i) => {
      if (i % 3 === 0) kit.part('steelDark', 'boxBase', p.x - climb.z * off, Math.max(0, p.y - 0.02), p.z + climb.x * off, 0.012, HANDRAIL_HEIGHT * 0.75 + 0.02, 0.012);
    });
  }

  kit.effects.elevator = buildElevator(kit, env, x, z);
}

/**
 * The elevator car: a small steel box with a timber floor, a lamp in its ceiling and two sliding doors on the side that
 * faces the entrance. It is one group of a few merged meshes that moves as a whole; `set` places it and opens or shuts
 * the doors. It uses the island's own materials, so its lamp glows at night with the rest.
 */
function buildElevator(kit: IslandKit, env: ArchetypeEnvironment, x: number, z: number): ElevatorRig {
  const c = CABIN_HALF;
  const h = CABIN_HEIGHT;
  const wall = 0.01;
  const body = kit.subMerge((add) => {
    const box = (u: number, y: number, v: number, du: number, dy: number, dv: number): void => add('boxBase', compose(u, y, v, du, dy, dv, 0, 0, 0, new THREE.Matrix4()));
    box(-(c + wall), 0, 0, wall * 2, h, 2 * (c + wall * 2));
    box(-wall, 0, c + wall, 2 * (c + wall), h, wall * 2);
    box(-wall, 0, -(c + wall), 2 * (c + wall), h, wall * 2);
    box(-wall, h, 0, 2 * (c + wall * 2), 0.02, 2 * (c + wall * 2));
    // The two jambs beside the doors, and a handrail on the back wall.
    const jamb = (c + wall * 2 - CABIN_DOOR_HALF) / 2;
    box(c - wall, 0, CABIN_DOOR_HALF + jamb, wall * 2, h, jamb * 2);
    box(c - wall, 0, -(CABIN_DOOR_HALF + jamb), wall * 2, h, jamb * 2);
  });
  const floor = kit.subMerge((add) => add('boxBase', compose(-wall, 0, 0, 2 * (c + wall), 0.014, 2 * (c + wall), 0, 0, 0, new THREE.Matrix4())));
  const lamp = kit.subMerge((add) => {
    add('boxBase', compose(-wall, h - 0.008, 0, 0.12, 0.008, 0.12, 0, 0, 0, new THREE.Matrix4()));
  });
  const panel = kit.subMerge((add) => add('boxBase', compose(-(c - 0.002), h * 0.55, c * 0.55, 0.006, 0.05, 0.03, 0, 0, 0, new THREE.Matrix4())));
  const leaf = kit.subMerge((add) => add('boxBase', compose(0, 0.004, 0, 0.012, h - 0.01, CABIN_DOOR_HALF, 0, 0, 0, new THREE.Matrix4())));
  env.disposables.push(body, floor, lamp, panel, leaf);

  const group = new THREE.Group();
  group.name = 'watchtower:elevator';
  group.position.set(x, 0, z);
  // Local x is the way the doors face (towards the entrance), local z their left.
  group.rotation.y = -ENTRANCE_ANGLE;
  const make = (geometry: THREE.BufferGeometry, material: MaterialKey): THREE.Mesh => {
    const mesh = new THREE.Mesh(geometry, kit.materials.get(material));
    mesh.castShadow = false;
    group.add(mesh);
    return mesh;
  };
  make(body, 'steel');
  make(floor, 'floorInterior');
  make(lamp, 'lamp');
  make(panel, 'indicator');
  const left = make(leaf, 'steelDark');
  const right = make(leaf, 'steelDark');
  kit.object(group);

  const set = (floorY: number, doorOpen: number): void => {
    group.position.y = floorY;
    const open = Math.min(1, Math.max(0, doorOpen));
    // Closed, each leaf covers half the opening; open, it has slid sideways in front of its jamb.
    const reach = CABIN_DOOR_HALF / 2 + open * CABIN_DOOR_HALF;
    left.position.set(c + 0.014, 0, reach);
    right.position.set(c + 0.014, 0, -reach);
  };
  // The car starts in the lobby with its doors open.
  set(kit.blueprint.structures.find((st) => st.kind === 'watchtower')?.y ?? 0, 1);
  return { set };
}

function gazebo(kit: IslandKit, s: StructureSpec): void {
  const f = structureFrame(kit, s);
  const r = s.width / 2;
  f.part('stone', 'cyl8', 0, footprintDip(kit, s) - 0.04, 0, r * 2, 0.07 - footprintDip(kit, s), r * 2);
  for (let i = 0; i < 6; i += 1) {
    const a = (i / 6) * Math.PI * 2;
    f.part('timber', 'boxBase', Math.cos(a) * r * 0.82, 0.03, Math.sin(a) * r * 0.82, 0.022, 0.22, 0.022);
  }
  f.part('roofTile', 'cone6', 0, 0.25, 0, r * 2.3, 0.16, r * 2.3);
  f.part('timber', 'ico0', 0, 0.42, 0, 0.03, 0.03, 0.03);
  f.part('wood', 'boxBase', 0, 0.06, -r * 0.4, r * 1.1, 0.014, 0.06);
}

function garden(kit: IslandKit, s: StructureSpec): void {
  const f = structureFrame(kit, s);
  f.part('soil', 'boxBase', 0, -0.02, 0, s.width - 0.04, 0.045, s.depth - 0.04);
  const veg = kit.instances('cabbage', 'blob', { kind: 'grow', min: 0.3 }, 1.5, 'detail', 'crop');
  const blooms = kit.instances('flowerViolet', 'ico0', { kind: 'appear', from: 1.4, to: 2.3 }, 0.6, 'detail', 'vegetation');
  for (let i = 0; i < 4; i += 1) {
    for (let j = 0; j < 2; j += 1) {
      const p = f.toIsland(-s.width * 0.33 + i * s.width * 0.22, 0.03, -s.depth * 0.2 + j * s.depth * 0.4);
      if ((i + j) % 2 === 0) veg.add(p.x, p.y, p.z, 0.06, 0.045, 0.06);
      else blooms.add(p.x, p.y + 0.02, p.z, 0.045);
    }
  }
  fenceRect(kit, f, s.width, s.depth, 'white', true, 0.09);
}

export const residentialIsland: ArchetypeBuilder = {
  build(kit, env) {
    const bp = kit.blueprint;
    for (const spec of bp.roads) {
      road(kit, spec);
    }
    for (const s of bp.structures) {
      const style = HOUSE_STYLES[s.kind];
      if (style) house(kit, s, style);
      else if (s.kind === 'watchtower') watchtower(kit, env, s);
      else if (s.kind === 'gazebo') gazebo(kit, s);
      else if (s.kind === 'garden') garden(kit, s);
    }
    buildWaterSystem(kit, env, { banks: 'stone' });
    for (const light of bp.lights) if (light.kind === 'streetlight') streetlight(kit, light, 'classic');

    // Benches and planters around the square.
    const square = bp.roads.find((r) => r.id === 'square')?.points[0] ?? { x: 0, z: 0 };
    for (let i = 0; i < 4; i += 1) {
      const a = Math.PI / 4 + (i * Math.PI) / 2;
      const bx = square.x + Math.cos(a) * 0.43;
      const bz = square.z + Math.sin(a) * 0.43;
      bench(kit, bx, bz, Math.atan2(square.x - bx, square.z - bz));
    }
    // Hedges along front gardens, hill rocks and a few planters.
    const hedgePoints: { x: number; z: number }[] = [];
    for (const s of bp.structures.filter((x) => x.entrance && x.kind !== 'watchtower')) {
      for (const side of [-1, 1]) {
        const p = toward({ x: s.x, z: s.z }, square, s.depth / 2 + 0.14);
        const c = Math.cos(s.rotation);
        const n = Math.sin(s.rotation);
        hedgePoints.push({ x: p.x + side * c * (s.width * 0.45), z: p.z - side * n * (s.width * 0.45) });
      }
    }
    bushes(kit, hedgePoints, 'hedge', 0.11);
    // The hill's boulder clusters sit beside the observation tower and its footpath, not on them.
    boulders(kit, -2.0, 0.15, 0.16, 3, true);
    boulders(kit, -0.6, -1.5, 0.14, 3, true);
    boulders(kit, -1.55, -1.25, 0.18, 4, true);

    const trees = new TreeBatch(kit);
    const hill = bp.terrain.features[0];
    forest(kit, trees, {
      count: 22,
      minSpacing: 0.3,
      margin: 0.9,
      pick: (x, z) => (hill && Math.hypot(x - hill.x, z - hill.z) < hill.radius + 0.1 ? (kit.rng.chance(0.6) ? 'pine' : 'oak') : kit.rng.pick(['oak', 'oak', 'birch', 'blossom', 'pine'] as const)),
      scale: [0.62, 0.9],
    });
    dressIsland(kit, { tufts: 70, flowers: 46, debris: 18, boulders: 30 });
  },
};
