export type ShellBox = { x:number;y:number;z:number;w:number;h:number;d:number };
type Box = ShellBox;
export function subtractShellBox(a:Box,b:Box):Box[] {
  const x0=Math.max(a.x-a.w/2,b.x-b.w/2),x1=Math.min(a.x+a.w/2,b.x+b.w/2);
  const y0=Math.max(a.y,b.y),y1=Math.min(a.y+a.h,b.y+b.h);
  const z0=Math.max(a.z-a.d/2,b.z-b.d/2),z1=Math.min(a.z+a.d/2,b.z+b.d/2);
  if(x0>=x1||y0>=y1||z0>=z1)return [a];
  const out:Box[]=[];
  const put=(l:number,r:number,lo:number,hi:number,f:number,t:number)=>{if(r-l>0.0001&&hi-lo>0.0001&&t-f>0.0001)out.push({x:(l+r)/2,y:lo,z:(f+t)/2,w:r-l,h:hi-lo,d:t-f});};
  put(a.x-a.w/2,x0,a.y,a.y+a.h,a.z-a.d/2,a.z+a.d/2);
  put(x1,a.x+a.w/2,a.y,a.y+a.h,a.z-a.d/2,a.z+a.d/2);
  put(x0,x1,a.y,y0,a.z-a.d/2,a.z+a.d/2);put(x0,x1,y1,a.y+a.h,a.z-a.d/2,a.z+a.d/2);
  put(x0,x1,y0,y1,a.z-a.d/2,z0);put(x0,x1,y0,y1,z1,a.z+a.d/2);return out;
}
