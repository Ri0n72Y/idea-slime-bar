import { PLOT_IDS, OPENING_SOURCE, sourceKey, type GameState, type ItemLocation, type PlotId } from "./game.ts";

export type Cell = { id: string; x: number; y: number; plotId: PlotId | null };
export type SpatialWorld = { cells: Record<string, Cell>; pendingHarvest: Record<string, string>; nextLayer: number };
export type SurfaceKind = "storage" | "inventory" | "counter" | "workshop-ground";
export const cellId = (x: number, y: number) => `cell:${x}:${y}`;
const offsets = [[0,0],[0,-1],[1,-1],[1,0],[0,1],[-1,1],[-1,0],[-1,-1],[1,1]] as const;
export const SURFACE_POLYGON = [0,514,135,444,510,444,510,405,1090,405,1090,444,1460,444,1600,514,1600,572,1215,580,1180,568,1080,492,1040,480,560,480,520,492,420,568,385,580,0,580];
export const FLOOR_POLYGON = [550,735,1050,735,1180,845,1600,845,1600,865,0,865,0,845,420,845];
export const STORAGE_RECT = [40,610,325,210] as const;
export const INVENTORY_RECT = [1230,610,330,210] as const;
const blockedRects = [[40,480,200,65],[245,495,175,62],[420,335,78,133]] as const;
const inside = (x: number, y: number, polygon: readonly number[]) => {
  let result = false;
  for (let i = 0, j = polygon.length - 2; i < polygon.length; j = i, i += 2) {
    const ax = polygon[i], ay = polygon[i+1], bx = polygon[j], by = polygon[j+1];
    if ((ay > y) !== (by > y) && x < (bx-ax)*(y-ay)/(by-ay)+ax) result = !result;
  }
  return result;
};
const inRect = (x: number, y: number, [left,top,w,h]: readonly number[]) => x >= left && x <= left+w && y >= top && y <= top+h;
export function isSurfaceKind(kind: string): kind is SurfaceKind {
  return kind === "storage" || kind === "inventory" || kind === "counter" || kind === "workshop-ground";
}
export function validSurfacePoint(kind: SurfaceKind, x: number, y: number): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  return [-24,24].every(dx => [-24,24].every(dy => {
    const u = x+dx, v = y+dy;
    if (kind === "storage") return inRect(u,v,STORAGE_RECT);
    if (kind === "inventory") return inRect(u,v,INVENTORY_RECT);
    if (kind === "workshop-ground") return inside(u,v,FLOOR_POLYGON);
    return inside(u,v,SURFACE_POLYGON);
  })) && (kind !== "counter" || !blockedRects.some(([a,b,w,h]) =>
    x+24 > a && x-24 < a+w && y+24 > b && y-24 < b+h));
}
const defaults: Record<SurfaceKind, readonly [number,number]> = {
  storage: [202,720], inventory: [1395,720], counter: [1320,530], "workshop-ground": [800,790],
};
export function surfaceLocation(state: GameState, kind: SurfaceKind, x?: number, y?: number): ItemLocation | null {
  if (!state.space) return null;
  if((x===undefined)!==(y===undefined))return null;
  const [a,b] = defaults[kind];
  let px=x??a,py=y??b;
  if(x===undefined){
    const candidates:[[number,number],...[number,number][]]=[[a,b]];
    if(kind==="storage"||kind==="inventory"){
      const [left,top,w,h]=kind==="storage"?STORAGE_RECT:INVENTORY_RECT;
      for(let v=top+30;v<=top+h-30;v+=52)for(let u=left+30;u<=left+w-30;u+=52)candidates.push([u,v]);
    }
    const free=candidates.find(([u,v])=>validSurfacePoint(kind,u,v)&&!Object.values(state.items).some(i=>{
      const loc=i.location;return loc.kind===kind&&"x" in loc&&"y" in loc&&typeof loc.x==="number"&&typeof loc.y==="number"&&Math.abs(loc.x-u)<48&&Math.abs(loc.y-v)<48;
    }));
    if(free)[px,py]=free;
  }
  if (!validSurfacePoint(kind,px,py)) return null;
  return { kind, x:px, y:py, z:state.space.nextLayer++ } as ItemLocation;
}
export function cells(state: GameState): Cell[] { return Object.values(state.space?.cells ?? {}); }
export function plotCell(state: GameState, plotId: PlotId): Cell | undefined {
  return cells(state).find(cell => cell.plotId === plotId);
}
export function isCellFree(state: GameState, cell: Cell, exceptItem?: string, exceptPlant?: string): boolean {
  const plant = cell.plotId ? state.plots[cell.plotId].plant : null;
  return (!plant || plant.id === exceptPlant) &&
    !Object.values(state.items).some(item => item.id !== exceptItem && item.location.kind === "ground" && item.location.cellId === cell.id);
}
export function cellLocation(cell: Cell): ItemLocation {
  return { kind:"ground", cellId:cell.id, plotId:cell.plotId ?? "P01", x:0.5, y:0.5 };
}
export function freeCells(state: GameState, origin?: Cell, neighborsOnly = false, exceptItem?: string): Cell[] {
  const a = origin ?? {x:0,y:0};
  return cells(state).filter(c => isCellFree(state,c,exceptItem) &&
    (!neighborsOnly || (Math.max(Math.abs(c.x-a.x),Math.abs(c.y-a.y)) === 1)))
    .sort((u,v) => (Math.abs(u.x-a.x)+Math.abs(u.y-a.y))-(Math.abs(v.x-a.x)+Math.abs(v.y-a.y)) || u.x-v.x || u.y-v.y);
}
/** No player expansion command is exposed until cost and unlock are approved. */
export function addCell(world: SpatialWorld, x: number, y: number, plotId: PlotId | null = null): Cell {
  const id = cellId(x,y);
  if (!Number.isSafeInteger(x)||!Number.isSafeInteger(y)||Object.hasOwn(world.cells,id)) throw new Error("地格坐标无效或重复");
  if (Object.keys(world.cells).length && !Object.values(world.cells).some(c => Math.abs(c.x-x)+Math.abs(c.y-y) === 1))
    throw new Error("地格须与现有地面相邻");
  return world.cells[id] = { id,x,y,plotId };
}
export function normalizeSurfaces(state: GameState): void {
  if (!state.space) return;
  for (const item of Object.values(state.items)) {
    const loc = item.location;
    if (!isSurfaceKind(loc.kind)) continue;
    if ("z" in loc && loc.z !== undefined) continue;
    const xy = "x" in loc && "y" in loc ? loc : undefined;
    const target = surfaceLocation(state,loc.kind,xy?.x,xy?.y);
    if (!target) throw new Error("物品没有合法台面位置："+item.id);
    item.location = target;
  }
}
/** The old tuple remains a deterministic historical fruit identity; no reward replay. */
export function enableSpatialWorld(previous: GameState): GameState {
  if (previous.space) return previous;
  const state = structuredClone(previous);
  const world: SpatialWorld = {cells:{},pendingHarvest:{},nextLayer:1};
  state.space = world;
  state.schemaVersion = 7;
  for (const [x,y] of offsets.slice().sort((a,b) => Math.abs(a[0])+Math.abs(a[1])-Math.abs(b[0])-Math.abs(b[1]))) {
    const index = offsets.findIndex(o => o[0]===x && o[1]===y);
    addCell(world,x,y,PLOT_IDS[index] ?? null);
  }
  for (const plot of Object.values(state.plots)) for (const leaf of plot.plant?.leaves ?? []) {
    if (leaf.fruit) leaf.fruit.fruitId ??= "legacy:"+encodeURIComponent(`${plot.id}/${plot.plant!.id}/${leaf.id}`);
  }
  const ground = Object.values(state.items).filter(i=>i.location.kind==="ground").sort((a,b)=>a.id.localeCompare(b.id));
  for (const item of ground) {
    const loc = item.location;
    if (loc.kind !== "ground") continue;
    let target = freeCells(state,plotCell(state,loc.plotId))[0];
    if (!target) {
      const origin=plotCell(state,loc.plotId)??{x:0,y:0};
      const boundary=cells(state).flatMap(c=>[[c.x+1,c.y],[c.x-1,c.y],[c.x,c.y+1],[c.x,c.y-1]])
        .filter(([x,y])=>!Object.hasOwn(world.cells,cellId(x,y)))
        .sort((a,b)=>Math.abs(a[0]-origin.x)+Math.abs(a[1]-origin.y)-Math.abs(b[0]-origin.x)-Math.abs(b[1]-origin.y)||a[0]-b[0]||a[1]-b[1]);
      target=addCell(world,boundary[0][0],boundary[0][1]);
    }
    item.location = cellLocation(target);
  }
  normalizeSurfaces(state);
  return state;
}
export function allocateFruitIds(state: GameState): void {
  if (!state.space) return;
  for (const plot of Object.values(state.plots)) for (const leaf of plot.plant?.leaves ?? [])
    if (leaf.fruit && !leaf.fruit.fruitId) leaf.fruit.fruitId = `fruit:${state.nextObjectSeq++}`;
}
export function validSpatialState(state: GameState): boolean {
  const world = state.space;
  if (!world || !world.cells || typeof world.cells !== "object" || Array.isArray(world.cells) ||
      !world.pendingHarvest || typeof world.pendingHarvest !== "object" || Array.isArray(world.pendingHarvest) ||
      !Number.isSafeInteger(world.nextLayer) || world.nextLayer < 1) return false;
  const grid = cells(state);
  if (grid.length < 9 || !offsets.every(([x,y])=>Object.hasOwn(world.cells,cellId(x,y)))) return false;
  const rights = new Set<string>(), visited = new Set<string>();
  for (const [id,c] of Object.entries(world.cells)) {
    if (!c || c.id !== id || !Number.isSafeInteger(c.x) || !Number.isSafeInteger(c.y) || cellId(c.x,c.y) !== id ||
        (c.plotId !== null && (!PLOT_IDS.includes(c.plotId) || rights.has(c.plotId)))) return false;
    if (c.plotId) rights.add(c.plotId);
  }
  if (rights.size !== PLOT_IDS.length || world.cells[cellId(0,0)].plotId !== "P01") return false;
  const queue = [grid[0]];
  for (let n=0;n<queue.length;n++) {
    const c=queue[n]; if (visited.has(c.id)) continue; visited.add(c.id);
    for (const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1]]) {
      const next=world.cells[cellId(c.x+dx,c.y+dy)]; if(next&&!visited.has(next.id))queue.push(next);
    }
  }
  if (visited.size !== grid.length) return false;
  const occupied = new Set<string>(), layers = new Set<number>(), activeFruit = new Set<string>();
  const archived = new Set(state.harvestedSources.filter(k=>k.split("/").length===4).map(k=>k.split("/")[3]));
  if (archived.size !== state.harvestedSources.filter(k=>k.split("/").length===4).length || [...archived].some(id=>/^fruit:\d+$/.test(id)&&Number(id.slice(6))>=state.nextObjectSeq)) return false;
  for (const plot of Object.values(state.plots)) if (plot.plant) {
    const c=plotCell(state,plot.id); if(!c)return false; occupied.add(c.id);
    for(const leaf of plot.plant.leaves) if(leaf.fruit) {
      const id=leaf.fruit.fruitId;
      if(typeof id!=="string" || !id || id.includes("/") || activeFruit.has(id) || archived.has(id))return false;
      if(/^fruit:\d+$/.test(id) && Number(id.slice(6))>=state.nextObjectSeq)return false;
      activeFruit.add(id);
    }
  }
  for (const item of Object.values(state.items)) {
    const loc=item.location;
    if(loc.kind==="ground"){
      if(!loc.cellId || !world.cells[loc.cellId] || occupied.has(loc.cellId))return false;
      const c=world.cells[loc.cellId]; if(loc.plotId!==(c.plotId??"P01")||loc.x!==0.5||loc.y!==0.5)return false;
      occupied.add(loc.cellId);
    } else if(isSurfaceKind(loc.kind)) {
      if(!("x" in loc)||!("y" in loc)||!("z" in loc)||typeof loc.x!=="number"||typeof loc.y!=="number"||typeof loc.z!=="number"||
        !validSurfacePoint(loc.kind,loc.x,loc.y)||!Number.isSafeInteger(loc.z)||loc.z<1||loc.z>=world.nextLayer||layers.has(loc.z))return false;
      layers.add(loc.z);
    }
  }
  for(const key of state.harvestedSources) if(key.split("/").length===4 &&
    !state.adeptalEnergy.rewardedIds.includes("harvest:"+key) && !Object.hasOwn(world.pendingHarvest,key))return false;
  for(const [key,id] of Object.entries(world.pendingHarvest)){
    const item=state.items[id];
    if(!item||item.kind!=="Aquamelon"||item.location.kind!=="ground"||sourceKey(item.source)!==key||
      !state.harvestedSources.includes(key)||key===sourceKey(OPENING_SOURCE)||
      state.adeptalEnergy.rewardedIds.includes("harvest:"+key)||
      Object.values(state.items).some(i=>i.kind==="Seed"&&i.origin&&sourceKey(i.origin)===key))return false;
  }
  for (const item of Object.values(state.items)) if (item.kind==="Aquamelon" && item.source.fruitId &&
    !state.adeptalEnergy.rewardedIds.includes("harvest:"+sourceKey(item.source)) &&
    world.pendingHarvest[sourceKey(item.source)]!==item.id) return false;
  return true;
}
