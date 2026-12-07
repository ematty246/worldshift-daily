import { describe,it } from 'node:test';
import assert from 'node:assert/strict';
import { islandBlueprint } from '../island-design/island-blueprints.ts';
import type { IslandArchetype } from '../world-types.ts';
import { interiorsOf,interiorPoint,toggleDoor } from './interiors.ts';
import { buildWalkWorld,walk,isSafe,walkHeight } from './island-walk.ts';
import { collectibleLocations } from './collectible-locations.ts';
const archetypes:readonly IslandArchetype[]=['residential','power','water','farm','factory','forest'];
void describe('walkable interiors',()=>{
 void it('uses the original roof as the sole room ceiling and does not add a second coplanar slab',()=>{
  for(const archetype of archetypes){
   const rooms=interiorsOf(islandBlueprint(archetype));
   assert.ok(rooms.length>0,archetype+' has converted buildings');
   for(const room of rooms){
    assert.ok(!('ceilingSurface' in room),room.structure.id+' has no duplicate ceiling surface');
    assert.ok(room.ceiling>room.floor,room.structure.id+' has a positive interior volume');
   }
  }
 });
 for(const archetype of archetypes)void it(archetype+' has hollow rooms, usable thresholds and reachable collectible positions',()=>{
  const bp=islandBlueprint(archetype),world=buildWalkWorld(bp,1234),rooms=interiorsOf(bp);
  assert.ok(rooms.length>0);
  for(const door of world.interiorDoors){
   const room=door.room,s=room.structure;
   assert.ok(!world.boxes.some(b=>b.id===s.id),'no whole-building collider');
   const outside=interiorPoint(s,room.doorX,room.floor,s.depth/2+0.06);
   const blocked={...outside};walk(world,blocked, -Math.sin(s.rotation)*0.1,-Math.cos(s.rotation)*0.1);
   assert.ok(Math.hypot(blocked.x-s.x,blocked.z-s.z)>=s.depth/2-0.01,s.id+' closed door blocks entry '+JSON.stringify({outside,blocked}));
   door.collider.disabled=true;door.open=1;door.target=1;
   const p={...outside};walk(world,p,-Math.sin(s.rotation)*0.13,-Math.cos(s.rotation)*0.13);
   const inside=interiorPoint(s,room.doorX,room.floor,s.depth/2-0.07);
   assert.ok(Math.hypot(p.x-inside.x,p.z-inside.z)<0.015,s.id+' doorway traversable');
   assert.ok(Math.abs(walkHeight(world,inside.x,inside.z)-room.floor)<0.001);
   assert.equal(toggleDoor(door,interiorPoint(s,room.doorX,room.floor,s.depth/2)),false,'cannot close on player');
   for(const part of room.parts){const q=interiorPoint(s,part.x,part.y,part.z);assert.equal(isSafe(world,q.x,q.z,room.floor),false,part.id+' collides');}
  }
  const locations=collectibleLocations('island-'+archetype,world);
  assert.equal(collectibleLocations('island-'+archetype,world),locations,'unchanged navigation reuses the validated registry');
  const indoor=locations.filter(p=>p.environment==='indoor').length;
  console.info(archetype+': '+indoor+' indoor, '+(locations.length-indoor)+' outdoor');
  assert.ok(indoor>0);assert.ok(locations.length>indoor);
  assert.equal(new Set(locations.map(p=>p.id)).size,locations.length);
  for(const location of locations){assert.ok(isSafe(world,location.position.x,location.position.z,location.position.y-0.035));assert.ok(location.accessibility.route.length>0);}
 });
});
