import { it } from 'node:test';
import assert from 'node:assert/strict';
import { subtractShellBox, type ShellBox } from './shell-geometry.ts';

const volume=(b:ShellBox)=>b.w*b.h*b.d;
void it('partitions nested facade solids without duplicate inward surfaces',()=>{
  const outer={x:0,y:0,z:0,w:1,h:1,d:1};
  const inner={x:0,y:0.1,z:0,w:0.8,h:0.8,d:0.8};
  const shell=subtractShellBox(outer,inner);
  assert.ok(Math.abs(shell.reduce((n,b)=>n+volume(b),0)-(1-0.512))<1e-9);
  let duplicate=subtractShellBox(outer,inner);
  for(const occupied of shell)duplicate=duplicate.flatMap(b=>subtractShellBox(b,occupied));
  assert.equal(duplicate.length,0,'an overlapping source layer adds no second shell');
});

void it('preserves exterior trim protruding beyond an occupied wall',()=>{
  const wall={x:0,y:0,z:0,w:1,h:1,d:0.1};
  const trim={x:0,y:0.2,z:0.05,w:0.4,h:0.2,d:0.08};
  const parts=subtractShellBox(trim,wall);
  assert.ok(parts.length>0);
  assert.ok(parts.every(p=>p.z-p.d/2>=0.05-1e-9));
  assert.ok(Math.abs(parts.reduce((n,b)=>n+volume(b),0)-0.0032)<1e-9);
});
