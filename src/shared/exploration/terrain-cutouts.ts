import type { InteriorTerrainCutout } from './interiors.ts';

/** Position and colour carried through terrain triangle clipping. */
export type TerrainVertex = [number, number, number, number, number, number];
type Plane = (vertex: TerrainVertex) => number;

function clip(poly: readonly TerrainVertex[], distance: Plane): TerrainVertex[] {
  const out: TerrainVertex[]=[];
  for(let i=0;i<poly.length;i++){
    const a=poly[i],b=poly[(i+1)%poly.length];if(!a||!b)continue;
    const da=distance(a),db=distance(b),insideA=da>=-1e-9,insideB=db>=-1e-9;
    if(insideA)out.push(a);
    if(insideA!==insideB){const t=da/(da-db);out.push([a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t,a[2]+(b[2]-a[2])*t,a[3]+(b[3]-a[3])*t,a[4]+(b[4]-a[4])*t,a[5]+(b[5]-a[5])*t]);}
  }
  return out;
}

/** Exact polygon difference for one triangle and one rotated rectangular terrain cutout. */
export function subtractTerrainCutout(poly: TerrainVertex[], cut: InteriorTerrainCutout): TerrainVertex[][] {
  const c=Math.cos(cut.rotation),s=Math.sin(cut.rotation),hw=cut.width/2,hd=cut.depth/2;
  const local=(p:TerrainVertex):[number,number]=>{const dx=p[0]-cut.x,dz=p[2]-cut.z;return[dx*c-dz*s,dx*s+dz*c];};
  const planes:Plane[]=[p=>hw-local(p)[0],p=>hw+local(p)[0],p=>hd-local(p)[1],p=>hd+local(p)[1]];
  let remaining=[poly];const outside:TerrainVertex[][]=[];
  for(const plane of planes){
    const next:TerrainVertex[][]=[];
    for(const part of remaining){
      const out=clip(part,p=>-plane(p)),inside=clip(part,plane);
      if(out.length>=3)outside.push(out);
      if(inside.length>=3)next.push(inside);
    }
    remaining=next;if(remaining.length===0)break;
  }
  return outside;
}
