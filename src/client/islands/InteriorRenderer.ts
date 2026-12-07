import * as THREE from 'three';
import { interiorsOf, interiorPoint, type Interior } from '../../shared/exploration/interiors';
import type { StructureSpec } from '../../shared/island-design/blueprint-types';
import type { MaterialKey } from '../utils/MaterialPool';
import type { IslandKit } from './IslandKit';
import { PropFrame } from './props';

import { subtractShellBox, type ShellBox as Box } from '../../shared/exploration/shell-geometry';
class InteriorFrame extends PropFrame {
  private readonly shellVolumes: Box[] = [];
  constructor(kit:IslandKit,private readonly room:Interior){
    const s=room.structure; super(kit,s.x,s.y,s.z,s.rotation);
    this.animatedDoor = true;
    const f=new PropFrame(kit,s.x,0,s.z,s.rotation);
    // These surfaces close permanent terrain cutouts, so they must survive furniture visibility changes.
    f.part('floorInterior','boxBase',0,room.floor-0.008,0,s.width,0.008,s.depth);
    // Broad, shallow steps approximate the approach ramp; no step exceeds the movement step tolerance.
    for(let i=0;i<24;i++){
      const z=s.depth/2+(i+0.5)*0.01,p=interiorPoint(s,room.doorX,0,s.depth/2+0.24);
      const y=room.floor+(kit.ground(p.x,p.z)-room.floor)*(i+0.5)/24;
      f.part('stone','boxBase',room.doorX,y-0.012,z,room.doorWidth+0.07,0.012,0.01);
    }
    kit.captureInterior(s.id,()=>{
    for(const p of room.parts){
      // The hollowed original facade owns the perimeter. These records still define collision walls.
      if(p.role==='wall')continue;
      const mat:MaterialKey=p.style==='hay'?'cropGold':['battery','panel','pump','filter','machine'].includes(p.style)?'steelDark':'wood';
      f.part(mat,'boxBase',p.x,p.y,p.z,p.w,p.h,p.d);
      if(p.style==='bed'){f.part('white','boxBase',p.x,p.y+p.h,p.z,p.w,0.012,p.d);f.part('wallAlt','boxBase',p.x,p.y+p.h+0.012,p.z-p.d*0.3,p.w*0.8,0.012,p.d*0.25);}
      if(p.style==='sofa')f.part('wallAlt','boxBase',p.x-p.w*0.35,p.y+p.h,p.z,p.w*0.3,0.035,p.d);
      if(['panel','battery','pump','machine','filter'].includes(p.style))f.part('screen','boxBase',p.x,p.y+p.h*0.6,p.z+p.d/2+0.001,p.w*0.65,p.h*0.25,0.003);
      if(p.style==='cabinet')for(const y of [0.04,0.08])f.part('timber','boxBase',p.x,p.y+y,p.z+p.d/2+0.002,p.w,0.006,0.004);
    }
    f.part('lamp','boxBase',0,room.ceiling-0.009,0,0.06,0.008,0.04);
    const door=new THREE.Mesh(kit.geometries.get('boxBase'),kit.materials.get(room.theme==='forest'||room.theme==='residential'?'timber':'steelDark'));
    door.scale.set(room.doorWidth,0.19,0.014);door.rotation.y=s.rotation;door.name=s.id+':door';
    const origin=interiorPoint(s,room.doorX,room.floor,s.depth/2);
    door.position.set(origin.x,origin.y,origin.z);kit.exteriorObject(door);
    kit.effects.interiorDoors.set(s.id,{set(open:number){const p=interiorPoint(s,room.doorX+open*room.doorWidth,room.floor,s.depth/2);door.position.set(p.x,p.y,p.z);}});
    });
  }
  override part(...args:Parameters<PropFrame['part']>):this {
    const [material,geometry,x,y,z,w,h,d,ry=0,rx=0,rz=0]=args;
    const room=this.room,s=room.structure,base=room.floor-s.y,top=room.ceiling-s.y;
    // Cut the inhabited volume and entrance from the original facade. Roofs and exterior detail stay in their original styles.
    if((geometry==='boxBase'||geometry==='box') && ry===0&&rx===0&&rz===0){
      let pieces:Box[]=[{x,y:geometry==='box'?y-h/2:y,z,w,h,d}];
      for(const cut of [
        // Reserve the slab's physical volume in foundations as well as in the terrain.
        {x:0,y:base-0.008,z:0,w:s.width,h:0.008,d:s.depth},
        {x:0,y:base,z:0,w:s.width-0.036,h:top-base,d:s.depth-0.036},
        {x:room.doorX,y:base-0.025,z:s.depth/2+0.08,w:room.doorWidth,h:0.215,d:0.24},
      ])pieces=pieces.flatMap(p=>subtractShellBox(p,cut));
      // Clipping each decorative solid independently gives overlapping plinths and facade layers
      // identical inward-facing cut surfaces. Partition their union before submitting any faces.
      for(const occupied of this.shellVolumes) {
        pieces=pieces.flatMap(p=>subtractShellBox(p,occupied));
        if(pieces.length===0)break;
      }
      for(const p of pieces){
        this.shellVolumes.push(p);
        super.part(material,'boxBase',p.x,p.y,p.z,p.w,p.h,p.d);
      }
    }else if(['prism','gambrel','halfCyl','pyramid'].includes(geometry)&&y>s.height*0.45){super.part(material,geometry,x,Math.max(y,top),z,w,h,d,ry,rx,rz);}
    else if(y>=top || Math.abs(x)>s.width/2+0.035 || Math.abs(z)>s.depth/2+0.16 || y+h<base){super.part(...args);}
    return this;
  }
}
export function furnishedFrame(kit:IslandKit,s:StructureSpec):PropFrame|null {
  const room=interiorsOf(kit.blueprint).find(r=>r.structure.id===s.id);
  return room?new InteriorFrame(kit,room):null;
}
