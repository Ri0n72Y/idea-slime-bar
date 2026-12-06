import { useEffect, useRef, useState } from "react";
import { Application, Graphics, Polygon, Text } from "pixi.js";
import { ELEMENT_VIEW } from "../domain/config";
import { cells, cellId, type Cell } from "../domain/spatial";
import type { GameState, PlotId } from "../domain/game";
import { growthStageLabel, plotLabel } from "../uiLabels";
import { stageLabel } from "../domain/game";
import { cellPolygon, viewCamera, gridAt, project, type GridView } from "./plotGeometry";

export type SceneDropTarget = { plotId: PlotId | null; ground: { plotId: PlotId; cellId:string; x: number; y: number } | null };
type Props = {
  state: GameState; hoverPlotId: PlotId | null; selectedCellId:string|null; dragPoint:{x:number;y:number}|null;
  onChoose: (cellId:string,plotId:PlotId|null) => void;
  onCollect: (ballId:string) => void;
  onStartHarvestDrag: (plotId:PlotId,plantId:string,leafId:string,fruitId:string,pointerId:number,x:number,y:number) => void;
  onSelectItem:(id:string)=>void;
  onStartGroundDrag:(id:string,pointerId:number,x:number,y:number)=>void;
  onRegisterDropTarget:(pick:(x:number,y:number)=>SceneDropTarget)=>()=>void;
};
function label(app:Application,text:string,x:number,y:number,size:number,fill=0xf0f0da) {
  const t=new Text({text,style:{fontFamily:"Arial, sans-serif",fontSize:size,fill,align:"center"}});
  t.anchor.set(.5);t.position.set(x,y);t.eventMode="none";app.stage.addChild(t);
}
function depth(a:Cell,b:Cell) {return a.x+a.y-b.x-b.y || a.x-b.x || a.id.localeCompare(b.id);}
function draw(app:Application,p:Props,view:GridView) {
  app.stage.removeChildren().forEach(child=>child.destroy({children:true}));
  const {state}=p,w=app.screen.width,h=app.screen.height;
  if(w<=0||h<=0)return;
  const grid=cells(state).sort(depth),camera=viewCamera(grid,w,h,view),size=camera.w;
  for(const c of grid){
    const plot=c.plotId?state.plots[c.plotId]:null;
    const center=project(camera,c.x+.5,c.y+.5),points=cellPolygon(camera,c);
    const selected=p.selectedCellId===c.id||!!c.plotId&&(p.hoverPlotId===c.plotId||(!p.selectedCellId&&state.selectedPlotId===c.plotId));
    const g=new Graphics().poly(points).fill({color:plot?.open?0x658a55:0x4b6356})
      .stroke({color:selected?0xf4d78b:0x98b4a1,width:selected?3:1});
    g.hitArea=new Polygon(points);g.eventMode="static";g.cursor="pointer";
    g.on("pointertap",()=>p.onChoose(c.id,c.plotId));app.stage.addChild(g);
    if(!plot?.plant)label(app,plot?.open?"可耕":"空地",center.x,center.y,Math.max(10,Math.min(14,size*.12)));
  }
  for(const c of grid){
    const center=project(camera,c.x+.5,c.y+.5),plot=c.plotId?state.plots[c.plotId]:null;
    if(plot?.plant){
      const plant=plot.plant;
      const trunk=new Graphics().ellipse(center.x,center.y,size*.23,size*.10).fill({color:0x24392e,alpha:.45})
        .roundRect(center.x-size*.055,center.y-size*.35,size*.11,size*.35,4).fill(0x947a4c)
        .ellipse(center.x,center.y-size*.35,size*.23,size*.19).fill(plant.stage==="Sapling"?0x79a860:0xa0c97e);
      trunk.eventMode="none";app.stage.addChild(trunk);
      label(app,plotLabel(plot.id)+" "+growthStageLabel(stageLabel(state,plot.id)),center.x,center.y+size*.11,Math.max(10,size*.095));
      plant.leaves.forEach((leaf,index)=>{
        if(!leaf.fruit)return;
        const fx=center.x+(index-(plant.leaves.length-1)/2)*size*.19,fy=center.y-size*.42;
        const mature=leaf.fruit.stage==="MatureFruit",fruitId=leaf.fruit.fruitId;
        const mark=new Graphics().circle(fx,fy,Math.max(10,size*.095)).fill(mature?0xffd078:0x95bf87).stroke({color:0xf1e4b8,width:1});
        mark.eventMode="static";mark.cursor=mature?"pointer":"default";
        mark.on("pointerdown",event=>{
          event.stopPropagation();if(!mature||!fruitId||event.button!==0)return;
          const b=app.canvas.getBoundingClientRect();
          p.onStartHarvestDrag(plot.id,plant.id,leaf.id,fruitId,event.pointerId,b.left+event.global.x*b.width/app.screen.width,b.top+event.global.y*b.height/app.screen.height);
        });
        app.stage.addChild(mark);label(app,mature?"摘":"果",fx,fy,Math.max(10,size*.10),0x35291d);
      });
    }
    const item=Object.values(state.items).find(i=>i.location.kind==="ground"&&i.location.cellId===c.id);
    if(item){
      const ix=center.x,iy=center.y-size*.06;
      const mark=new Graphics().circle(ix,iy,Math.max(13,size*.14)).fill(0xc4a461)
        .stroke({color:state.selectedItemId===item.id?0xffef99:0x624923,width:2});
      mark.eventMode="static";mark.cursor="grab";
      mark.on("pointerdown",event=>{
        event.stopPropagation();if(event.button!==0)return;const b=app.canvas.getBoundingClientRect();
        p.onStartGroundDrag(item.id,event.pointerId,b.left+event.global.x*b.width/app.screen.width,b.top+event.global.y*b.height/app.screen.height);
      });
      mark.on("pointertap",event=>{event.stopPropagation();p.onSelectItem(item.id);});
      app.stage.addChild(mark);
      label(app,item.kind==="Seed"?"种":item.kind==="Shell"?"壳":item.kind==="RawJuice"?"汁":item.kind==="AquamelonJuiceCup"?"杯":item.kind==="VisitorGift"?"牌":"瓜",ix,iy,Math.max(12,size*.12),0x35291d);
    }
  }
  for(const ball of Object.values(state.looseBalls)){
    const a=ball.slot/Math.max(1,state.dayCondenseLimit)*Math.PI*2-Math.PI/2;
    const bx=w/2+Math.cos(a)*w*.43,by=h*.47+Math.sin(a)*h*.36;
    const info=ELEMENT_VIEW[ball.element];
    const mark=new Graphics().circle(bx,by,Math.max(14,size*.14)).fill(info.color).stroke({color:0xe5eddc,width:2});
    mark.eventMode="static";mark.cursor="pointer";mark.on("pointertap",()=>p.onCollect(ball.id));app.stage.addChild(mark);
    label(app,info.icon,bx,by,Math.max(12,size*.14));
  }
}
export function CrystalScene(props:Props) {
  const hostRef=useRef<HTMLDivElement>(null), appRef=useRef<Application|null>(null), ref=useRef(props);
  ref.current=props;
  const [error,setError]=useState("");
  const [view,setView]=useState<GridView>({zoom:1,dx:0,dy:0});
  const viewRef=useRef(view);viewRef.current=view;
  const pan=(dx:number,dy:number)=>setView(v=>{
    const bound=(v.zoom-1)*.7;
    const x=Math.max(-bound,Math.min(bound,v.dx+dx)),y=Math.max(-bound,Math.min(bound,v.dy+dy));
    return x===v.dx&&y===v.dy?v:{...v,dx:x,dy:y};
  });
  const zoom=(delta:number)=>setView(v=>{
    const z=Math.max(1,Math.min(3,v.zoom+delta)),bound=(z-1)*.7;
    return {zoom:z,dx:Math.max(-bound,Math.min(bound,v.dx)),dy:Math.max(-bound,Math.min(bound,v.dy))};
  });
  useEffect(()=>{
    const host=hostRef.current;if(!host)return;
    const app=new Application();let disposed=false,observer:ResizeObserver|undefined,unregister:(()=>void)|undefined;
    const pick=(clientX:number,clientY:number):SceneDropTarget=>{
      const empty={plotId:null,ground:null};
      if(!appRef.current)return empty;
      const b=app.canvas.getBoundingClientRect();
      if(!b.width||!b.height||clientX<b.left||clientX>=b.right||clientY<b.top||clientY>=b.bottom)return empty;
      const grid=cells(ref.current.state),camera=viewCamera(grid,app.screen.width,app.screen.height,viewRef.current);
      const point=gridAt(camera,(clientX-b.left)*app.screen.width/b.width,(clientY-b.top)*app.screen.height/b.height);
      const c=ref.current.state.space?.cells[cellId(point.x,point.y)];if(!c)return empty;
      return {plotId:c.plotId&&ref.current.state.plots[c.plotId].open?c.plotId:null,ground:{cellId:c.id,plotId:c.plotId??"P01",x:.5,y:.5}};
    };
    void(async()=>{
      try{
        await app.init({width:Math.max(1,host.clientWidth),height:Math.max(1,host.clientHeight),backgroundAlpha:0,antialias:true,preference:"webgl",resolution:Math.min(window.devicePixelRatio||1,2),autoDensity:true});
        if(disposed){app.destroy({removeView:true},{children:true});return;}
        appRef.current=app;app.ticker.stop();
        app.canvas.dataset.testid="crystal-canvas";app.canvas.setAttribute("aria-label","菱形洞天地块");
        app.canvas.style.width="100%";app.canvas.style.height="100%";host.appendChild(app.canvas);
        const repaint=()=>{if(disposed)return;app.renderer.resize(Math.max(1,host.clientWidth),Math.max(1,host.clientHeight));draw(app,ref.current,viewRef.current);app.renderer.render(app.stage);};
        observer=new ResizeObserver(repaint);observer.observe(host);unregister=props.onRegisterDropTarget(pick);repaint();
      }catch(cause){if(!disposed)setError("PixiJS 初始化失败："+String(cause));}
    })();
    return()=>{disposed=true;unregister?.();observer?.disconnect();if(appRef.current===app){appRef.current=null;app.destroy({removeView:true},{children:true});}};
  },[props.onRegisterDropTarget]);
  useEffect(()=>{const app=appRef.current;if(app){draw(app,props,view);app.renderer.render(app.stage);}},[props.state,props.hoverPlotId,props.selectedCellId,view]);
  const dragging=props.dragPoint!==null;
  useEffect(()=>{
    if(!dragging)return;
    let frame=0;
    const edgePan=()=>{
      const p=ref.current.dragPoint,b=hostRef.current?.getBoundingClientRect();
      if(p&&b&&viewRef.current.zoom>1&&p.x>=b.left&&p.x<=b.right&&p.y>=b.top&&p.y<=b.bottom){
        const dx=p.x>b.right-24?-.008:p.x<b.left+24?.008:0;
        const dy=p.y>b.bottom-24?-.008:p.y<b.top+24?.008:0;
        if(dx||dy)pan(dx,dy);
      }
      frame=requestAnimationFrame(edgePan);
    };
    frame=requestAnimationFrame(edgePan);return()=>cancelAnimationFrame(frame);
  },[dragging]);
  return <>
    <div className="crystal-camera-controls" aria-label="洞天镜头">
      <button type="button" onClick={()=>zoom(-.25)} disabled={view.zoom<=1}>−</button>
      <button type="button" onClick={()=>setView({zoom:1,dx:0,dy:0})}>{Math.round(view.zoom*100)}% · 全景</button>
      <button type="button" onClick={()=>zoom(.25)} disabled={view.zoom>=3}>＋</button>
      <button type="button" onClick={()=>pan(.15,0)} disabled={view.zoom<=1} aria-label="向左看">←</button>
      <button type="button" onClick={()=>pan(-.15,0)} disabled={view.zoom<=1} aria-label="向右看">→</button>
      <button type="button" onClick={()=>pan(0,.15)} disabled={view.zoom<=1} aria-label="向上看">↑</button>
      <button type="button" onClick={()=>pan(0,-.15)} disabled={view.zoom<=1} aria-label="向下看">↓</button>
    </div>
    <div className="crystal-host" ref={hostRef} data-testid="crystal-host" aria-label="菱形洞天地块">{error&&<p className="renderer-error" role="alert">{error}</p>}</div>
  </>;
}
