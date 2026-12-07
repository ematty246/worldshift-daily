import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { islandBlueprint } from '../island-design/island-blueprints.ts';
import type { IslandArchetype } from '../world-types.ts';
import { interiorFloor, interiorPoint, interiorTerrainCutouts, interiorsOf } from './interiors.ts';
import { surfaceHeight } from '../island-design/island-terrain.ts';
import { subtractTerrainCutout, type TerrainVertex } from './terrain-cutouts.ts';

const archetypes=['residential','power','water','farm','factory','forest'] as const satisfies readonly IslandArchetype[];

void describe('building terrain cutouts and floor heights',()=>{
  for(const archetype of archetypes)void it(`${archetype} has non-overlapping floors and continuous entrance heights`,()=>{
    const bp=islandBlueprint(archetype),rooms=interiorsOf(bp),cutouts=interiorTerrainCutouts(bp);
    assert.equal(cutouts.length,rooms.length*2,'one footprint cutout and one entrance apron per room');
    for(let i=0;i<rooms.length;i++){
      const room=rooms[i];assert.ok(room);const s=room.structure,footprint=cutouts[i*2],apron=cutouts[i*2+1];assert.ok(footprint&&apron);
      assert.equal(footprint.x,s.x);assert.equal(footprint.z,s.z);assert.equal(footprint.width,s.width);assert.equal(footprint.depth,s.depth);
      const center=interiorPoint(s,0,0,0);
      assert.equal(interiorFloor(bp,center.x,center.z,surfaceHeight(bp.terrain,center.x,center.z)),room.floor,'rendered floor and collision share one height');
      const end=interiorPoint(s,room.doorX,0,s.depth/2+0.24);
      assert.ok(apron.width>=room.doorWidth&&apron.depth===0.24,'terrain is removed exactly beneath the rendered doorway apron');
      assert.ok(Math.abs(interiorFloor(bp,end.x,end.z,surfaceHeight(bp.terrain,end.x,end.z))-surfaceHeight(bp.terrain,end.x,end.z))<1e-8,'apron ends at the terrain height');
      const inside=interiorPoint(s,room.doorX,0,s.depth/2-0.001),outside=interiorPoint(s,room.doorX,0,s.depth/2+0.001);
      const yi=interiorFloor(bp,inside.x,inside.z,surfaceHeight(bp.terrain,inside.x,inside.z));
      const yo=interiorFloor(bp,outside.x,outside.z,surfaceHeight(bp.terrain,outside.x,outside.z));
      assert.ok(Math.abs(yi-yo)<0.03,'the narrow doorway transition has no sudden height step');
    }
  });

  void it('subtracts a rotated footprint from a terrain triangle without retaining interior vertices',()=>{
    const cut={x:0.1,z:-0.05,width:0.8,depth:0.4,rotation:Math.PI/4};
    const triangle:TerrainVertex[]=[[-2,0,-2,0.2,0.3,0.4],[2,0,-2,0.2,0.3,0.4],[0,0,2,0.2,0.3,0.4]];
    const remaining=subtractTerrainCutout(triangle,cut);
    assert.ok(remaining.length>=2);
    for(const polygon of remaining)for(const p of polygon){
      const dx=p[0]-cut.x,dz=p[2]-cut.z,c=Math.cos(cut.rotation),s=Math.sin(cut.rotation);
      const x=dx*c-dz*s,z=dx*s+dz*c;
      assert.ok(Math.abs(x)>=cut.width/2-1e-8||Math.abs(z)>=cut.depth/2-1e-8,'no terrain vertices remain inside the floor footprint');
    }
  });
});
