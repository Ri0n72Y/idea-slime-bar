import type { Cell } from "../domain/spatial.ts";
export type Camera = { ox: number; oy: number; w: number };
export function project(camera: Camera, u:number,v:number) {
  return {x:camera.ox+(u-v)*camera.w/2,y:camera.oy+(u+v)*camera.w/4};
}
export function unproject(camera: Camera,x:number,y:number) {
  return {u:(x-camera.ox)/camera.w+2*(y-camera.oy)/camera.w,
    v:2*(y-camera.oy)/camera.w-(x-camera.ox)/camera.w};
}
export function gridAt(camera:Camera,x:number,y:number) {
  const {u,v}=unproject(camera,x,y);
  return {x:Math.floor(u),y:Math.floor(v)};
}
export function cellPolygon(camera:Camera,c:Pick<Cell,"x"|"y">): number[] {
  return [[c.x,c.y],[c.x+1,c.y],[c.x+1,c.y+1],[c.x,c.y+1]].flatMap(([u,v])=>{
    const p=project(camera,u,v);return [p.x,p.y];
  });
}
export function fitGrid(cells:Cell[],width:number,height:number): Camera {
  const unit={ox:0,oy:0,w:1};
  const vertices=cells.flatMap(c=>cellPolygon(unit,c));
  if(!vertices.length)return {ox:width/2,oy:height/2,w:96};
  const xs=vertices.filter((_,i)=>i%2===0),ys=vertices.filter((_,i)=>i%2===1);
  const x0=Math.min(...xs),x1=Math.max(...xs),y0=Math.min(...ys),y1=Math.max(...ys);
  const w=Math.max(1,Math.min(160,(width*.76)/(x1-x0),(height*.52)/(y1-y0)));
  return {ox:width/2-(x0+x1)*w/2,oy:height*.49-(y0+y1)*w/2,w};
}

/** Viewport-relative camera state; never persisted as logical item coordinates. */
export type GridView = {zoom:number;dx:number;dy:number};
export function viewCamera(cells:Cell[],width:number,height:number,view:GridView):Camera {
  const base=fitGrid(cells,width,height);
  return {w:base.w*view.zoom,ox:width/2+(base.ox-width/2)*view.zoom+view.dx*width,
    oy:height/2+(base.oy-height/2)*view.zoom+view.dy*height};
}
