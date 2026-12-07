import type { IslandBlueprint, StructureSpec, Vec3 } from '../island-design/blueprint-types.ts';
import { surfaceHeight } from '../island-design/island-terrain.ts';
import type { IslandArchetype } from '../world-types.ts';

export type InteriorPart = { id: string; x: number; y: number; z: number; w: number; h: number; d: number; role: 'wall' | 'furniture'; style: string };
export type Interior = { structure: StructureSpec; floor: number; ceiling: number; doorWidth: number; doorX: number; parts: readonly InteriorPart[]; theme: IslandArchetype };
export type InteriorTerrainCutout = { readonly x: number; readonly z: number; readonly width: number; readonly depth: number; readonly rotation: number };
const kinds = new Set(['house-tudor','house-gable','cottage','house-saltbox','house-hip','control-hall','workshop','pump-house','sluice-house','timber-house','barn','farmhouse','equipment-shed','factory-hall','warehouse','office','log-cabin']);
export const WALL = 0.018;
export const DOOR_WIDTH = 0.16;
export function hasInterior(s: StructureSpec): boolean { return kinds.has(s.kind); }
export function interiorPoint(s: StructureSpec, x: number, y: number, z: number): Vec3 {
  const c = Math.cos(s.rotation), n = Math.sin(s.rotation);
  return { x: s.x + x*c + z*n, y, z: s.z - x*n + z*c };
}
export function interiorLocal(s: StructureSpec, x: number, z: number): { x: number; z: number } {
  const c = Math.cos(s.rotation), n = Math.sin(s.rotation), dx=x-s.x, dz=z-s.z;
  return { x: dx*c-dz*n, z: dx*n+dz*c };
}
const cache = new WeakMap<IslandBlueprint, readonly Interior[]>();
export function interiorsOf(bp: IslandBlueprint): readonly Interior[] {
  const cached = cache.get(bp); if (cached) return cached;
  const result = bp.structures.filter(hasInterior).map(s => {
    let floor = -Infinity;
    // Sample the whole rotated footprint so the flat floor is set by its actual terrain support, not just five points.
    const spacing = 0.025;
    for (let x=-s.width/2; x<=s.width/2+1e-9; x+=spacing) for (let z=-s.depth/2; z<=s.depth/2+1e-9; z+=spacing) {
      const p=interiorPoint(s,x,0,z); floor=Math.max(floor,surfaceHeight(bp.terrain,p.x,p.z));
    }
    if (!Number.isFinite(floor)) floor = s.y + 0.075;
    const ceiling=Math.max(s.y+s.height, floor+0.205);
    const parts: InteriorPart[]=[];
    const add=(id:string,x:number,z:number,w:number,d:number,h:number,style:string,role:InteriorPart['role']='furniture')=>parts.push({id,x,y:floor,z,w,d,h,style,role});
    add('west-wall',-s.width/2+WALL/2,0,WALL,s.depth,ceiling-floor,'wall','wall');
    add('east-wall',s.width/2-WALL/2,0,WALL,s.depth,ceiling-floor,'wall','wall');
    add('back-wall',0,-s.depth/2+WALL/2,s.width,WALL,ceiling-floor,'wall','wall');
    const doorX=s.kind==='pump-house'?-0.105:0;
    const leftWing=s.width/2+doorX-DOOR_WIDTH/2,rightWing=s.width/2-doorX-DOOR_WIDTH/2;
    add('front-left',-s.width/2+leftWing/2,s.depth/2-WALL/2,leftWing,WALL,ceiling-floor,'wall','wall');
    add('front-right',s.width/2-rightWing/2,s.depth/2-WALL/2,rightWing,WALL,ceiling-floor,'wall','wall');
    const left=-s.width/2+0.06, right=s.width/2-0.055, back=-s.depth/2+0.07;
    const domestic=bp.archetype==='residential'||bp.archetype==='forest'||s.kind==='farmhouse'||s.kind==='timber-house';
    if(domestic) {
      add('bed',left,back,0.075,Math.min(0.13,s.depth*0.38),0.045,'bed');
      add('wardrobe',right,back,0.055,0.065,0.13,'cabinet');
      if(s.width>=0.44) add('sofa',left,s.depth*0.12,0.065,0.09,0.065,'sofa');
      add('table',right,s.depth*0.12,0.045,0.055,0.065,'table');
    } else {
      const styles=bp.archetype==='power'?['battery','panel','workbench']:bp.archetype==='water'?['pump','filter','panel']:bp.archetype==='farm'?['hay','crate','workbench']:['machine','crate','workbench'];
      add('equipment-a',left,back,0.065,0.09,0.1,styles[0]??'crate');
      add('equipment-b',right,back,0.055,0.07,0.12,styles[1]??'crate');
      if(s.width>=0.4) add('workbench',bp.archetype==='water'?right:left,s.depth*0.18,0.055,0.065,0.065,styles[2]??'table');
    }
    return {structure:s,floor,ceiling,doorX,doorWidth:DOOR_WIDTH,parts,theme:bp.archetype};
  });
  cache.set(bp,result); return result;
}
/** Terrain mesh regions replaced by a building's floor and its continuous doorway apron. */
export function interiorTerrainCutouts(bp: IslandBlueprint): readonly InteriorTerrainCutout[] {
  const out: InteriorTerrainCutout[]=[];
  for(const room of interiorsOf(bp)) {
    const s=room.structure;
    out.push({x:s.x,z:s.z,width:s.width,depth:s.depth,rotation:s.rotation});
    const apron=interiorPoint(s,room.doorX,0,s.depth/2+0.12);
    out.push({x:apron.x,z:apron.z,width:room.doorWidth+0.07,depth:0.24,rotation:s.rotation});
  }
  return out;
}
/** Flat room floor and a smooth threshold apron, using the same heights as the renderer. */
export function interiorFloor(bp:IslandBlueprint,x:number,z:number,ground:number):number {
  for(const room of interiorsOf(bp)) {
    const s=room.structure,p=interiorLocal(s,x,z);
    if(Math.abs(p.x)<=s.width/2 && Math.abs(p.z)<=s.depth/2) return Math.max(ground,room.floor);
    const distance=p.z-s.depth/2;
    if(Math.abs(p.x-room.doorX)<=room.doorWidth/2+0.035 && distance>=0 && distance<=0.24) {
      const end=interiorPoint(s,p.x,0,s.depth/2+0.24);
      const low=surfaceHeight(bp.terrain,end.x,end.z);
      return Math.max(ground,room.floor+(low-room.floor)*distance/0.24);
    }
  }
  return ground;
}
export type InteriorDoor = { room: Interior; open: number; target: number };
export function doorNear(doors:readonly InteriorDoor[],p:Vec3):InteriorDoor|null {
  let best:InteriorDoor|null=null,dist=0.24;
  for(const door of doors){ const s=door.room.structure,q=interiorLocal(s,p.x,p.z); const d=Math.hypot(q.x-door.room.doorX,q.z-s.depth/2); if(d<dist && Math.abs(p.y-door.room.floor)<0.15){best=door;dist=d;} } return best;
}
export function toggleDoor(door:InteriorDoor,p:Vec3):boolean {
  const s=door.room.structure,q=interiorLocal(s,p.x,p.z);
  if(door.target===1 && Math.abs(q.x-door.room.doorX)<door.room.doorWidth/2+0.06 && Math.abs(q.z-s.depth/2)<0.09) return false;
  door.target=door.target===1?0:1; return true;
}
