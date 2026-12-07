import { isSafe, walk, walkHeight, type WalkWorld, type WalkPoint } from './island-walk.ts';
export type CollectibleLocation = {
  readonly id:string; readonly islandId:string; readonly position:{readonly x:number;readonly y:number;readonly z:number};
  readonly environment:'outdoor';
  readonly accessibility:{readonly method:'walk';readonly entrance:string;readonly clearance:number;readonly route:readonly WalkPoint[]};
};
const GRID=0.04;
const locationCache=new WeakMap<WalkWorld,Map<string,{surfaces:WalkWorld['extraSurfaces'];locations:readonly CollectibleLocation[]}>>();
/** Generated on demand, never per frame. Uses the live world's trees, rocks, furniture, slopes and boundaries.
 * Ordinary buildings are solid collision obstacles; only outdoor positions are considered.
 * Coordinates stay island-local, so the renderer's live transform handles movement and quarter turns.
 */
export function collectibleLocations(islandId:string,world:WalkWorld):readonly CollectibleLocation[]{
  const cached=locationCache.get(world)?.get(islandId);
  if(cached?.surfaces===world.extraSurfaces)return cached.locations;
  const nav:WalkWorld={...world,crowd:[]};
  const visited=new Map<string,{p:WalkPoint;parent:string|null}>();
  const queue:string[]=[];
  const key=(x:number,z:number)=>x+','+z;
  const sx=Math.round(world.entrance.x/GRID),sz=Math.round(world.entrance.z/GRID);
  const start={x:world.entrance.x,z:world.entrance.z,y:walkHeight(nav,world.entrance.x,world.entrance.z)};
  walk(nav,start,sx*GRID-start.x,sz*GRID-start.z);
  if(Math.hypot(start.x-sx*GRID,start.z-sz*GRID)>0.002)return [];
  visited.set(key(sx,sz),{p:start,parent:null});queue.push(key(sx,sz));
  for(let cursor=0;cursor<queue.length;cursor++){
    const k=queue[cursor];if(k===undefined)continue;const node=visited.get(k);if(!node)continue;
    const ix=Math.round(node.p.x/GRID),iz=Math.round(node.p.z/GRID);
    for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]){
      if(dx===undefined||dz===undefined)continue;
      const nx=ix+dx,nz=iz+dz,nk=key(nx,nz);if(visited.has(nk))continue;
      const x=nx*GRID,z=nz*GRID;if(!isSafe(nav,x,z,node.p.y))continue;
      const p={...node.p};walk(nav,p,x-p.x,z-p.z);
      if(Math.hypot(p.x-x,p.z-z)>0.002)continue;
      const reverse={...p};walk(nav,reverse,node.p.x-reverse.x,node.p.z-reverse.z);
      if(Math.hypot(reverse.x-node.p.x,reverse.z-node.p.z)>0.002)continue;
      visited.set(nk,{p,parent:k});queue.push(nk);
    }
  }
  const result:CollectibleLocation[]=[];
  for(const [k,node] of visited){
    const ix=Math.round(node.p.x/GRID),iz=Math.round(node.p.z/GRID);
    // Spacing describes useful search positions, not a fixed per-island quota.
    if(ix%2!==0||iz%2!==0)continue;
    if(ix%4!==0 && iz%4!==0)continue;
    const route:WalkPoint[]=[];let at:string|null=k;
    while(at!==null){const step=visited.get(at);if(!step)break;route.push({...step.p});at=step.parent;}
    route.reverse();
    result.push({id:islandId+':outdoors:'+ix+':'+iz,islandId,position:{x:node.p.x,y:(node.p.y??0)+0.035,z:node.p.z},environment:'outdoor',accessibility:{method:'walk',entrance:'island-entrance',clearance:0.05,route}});
  }
  const entries=locationCache.get(world)??new Map();
  entries.set(islandId,{surfaces:world.extraSurfaces,locations:result});
  locationCache.set(world,entries);
  return result;
}
