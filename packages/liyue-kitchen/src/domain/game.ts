import { nextRandom } from "../../../game-core/src/index.ts";
/** U2 authoritative world state. No React, PixiJS or browser APIs in this module. */
import { ELEMENTS, U2_CONFIG, elementIndex, vectorSum, zeros, type Element, type Vector } from "./config.ts";
import { advancePlotOneUH, newLedger, newTree, type GardenPlot, type NightLedger, type TreeStage } from "./growth.ts";
import { newReactionState, reproductiveMass, type ReactionState } from "./reactions.ts";
import { processWorkbench, type ProcessAction } from "./processing.ts";
import { ECONOMY_CANDIDATE, newEnergyAccount, rewardEnergy, unlockPlot, type EnergyAccount } from "./economy.ts";
import { acceptOrder, advanceOrdersAtMorning, createOrder, deliverOrder, initialOrders, type KitchenOrder } from "./orders.ts";
import { reconcileDiscoveries, type DiscoveryId, type DiscoveryRecord } from "./discovery.ts";
import { newLabor, newTechnology, purchaseCollectBag, type LaborRecord, type TechnologyRecord } from "./technology.ts";
import { interactVisitor, newVisitor, type VisitorAction, type VisitorState } from "./visitors.ts";
import { BALANCE } from "./balance.ts";
import { allocateFruitIds, cellLocation, freeCells, isCellFree, isSurfaceKind, normalizeSurfaces, plotCell, surfaceLocation, type SpatialWorld } from "./spatial.ts";

export const PLOT_IDS = ["P01", "P02", "P03", "P04", "P05", "P06", "P07"] as const;
export type PlotId = (typeof PLOT_IDS)[number];
export type Plot = GardenPlot & { id: PlotId };
export type Notice = Readonly<{ kind: "info" | "success" | "locked"; message: string }>;
export type GameEvent = { id: string; day: number; worldUH: number; kind: string; message: string; fact?: string; sourceId?: string };
/** A world item has one persistent ID and exactly one location. */
export type WorkbenchSlot = "peel" | "juice";
export type ItemLocation =
  | { kind: "inventory"; x?: number; y?: number; z?: number }
  | { kind: "storage"; x?: number; y?: number; z?: number }
  | { kind: "counter"; x: number; y: number; z?: number }
  | { kind: "workshop-ground"; x: number; y: number; z?: number }
  | { kind: "ground"; plotId: PlotId; x: number; y: number; cellId?: string }
  | { kind: "workbench"; slot: WorkbenchSlot };
export type SourceIdentity = { plotId: PlotId; plantId: string; leafId: string; fruitId?: string };
export type SeedItem = { id: string; kind: "Seed"; location: ItemLocation; origin?: SourceIdentity; affinity?: Vector };
export type EdibleKind = "Aquamelon" | "PeeledFlesh" | "RawJuice" | "AquamelonJuiceCup";
export type EdibleItem = {
  id: string; kind: EdibleKind; location: ItemLocation; source: SourceIdentity;
  free: Vector; reaction: ReactionState; baseAffinity: Vector; lockedAffinity: Vector | null;
  parentItemId?: string;
  batchId?: string; volumeMl?: number;
};
export type AquamelonItem = EdibleItem & { kind: "Aquamelon" };
export type ShellItem = {
  id: string; kind: "Shell"; location: ItemLocation; source: SourceIdentity;
  parentItemId: string; // no edible E_free or Products on a shell
  traits?: Vector;
};
export type VisitorGiftItem = { id: string; kind: "VisitorGift"; location: ItemLocation;
  visitorId: string; eventId: string; title: string };
export type GameItem = SeedItem | EdibleItem | ShellItem | VisitorGiftItem;
export function isEdible(item: GameItem): item is EdibleItem {
  return item.kind !== "Seed" && item.kind !== "Shell" && item.kind !== "VisitorGift";
}
export function fruitMass(item: EdibleItem): number {
  return reproductiveMass(item.free, item.reaction);
}

export type ElementBall = { id: string; element: Element; initialV: number; createdUH: number; slot: number };
export type NightReport = {
  fromDay: number; toDay: number; fromUH: number; toUH: number;
  ledger: NightLedger;
  plots: Record<PlotId, {
    soilBefore: Vector; soilAfter: Vector; reserveBefore: Vector; reserveAfter: Vector;
    treeGrowthBefore: Vector; treeGrowthAfter: Vector;
    stageBefore: TreeStage | null; stageAfter: TreeStage | null;
    leafCountBefore: number; leafCountAfter: number;
    fruitCountAfter: number;
  }>;
  events: string[];
};
export const OPENING_SOURCE: SourceIdentity = { plotId: "P01", plantId: "opening", leafId: "initial-fruit" };
export const OPENING_SEED_ID = "item:seed:1";
export const OPENING_FRUIT_ID = "item:aquamelon:opening";
export const OPENING_SEED_POSITION = { x: 800, y: 790 } as const;
export type JuiceBatch = { source: SourceIdentity; traits: Vector; totalMl: number; cupMl: number; delivered: Record<string, number> };
export type OpeningState = {
  affinity: Vector; plantedPlantId: string | null; firstCupOrderId: string | null;
};
export const sourceKey = (source: SourceIdentity) => `${source.plotId}/${source.plantId}/${source.leafId}${source.fruitId ? "/" + source.fruitId : ""}`;
export type GameState = {
  /** Older worlds have no opening tutorial. The live store enables capacity
   * accounting for their subsequent juicing without minting legacy material. */
  opening?: OpeningState;
  juiceBatches?: Record<string, JuiceBatch>;
  schemaVersion: 6 | 7;
  space?: SpatialWorld;
  day: number;
  worldUH: number;
  phase: "DAY_WORK" | "DAY_CONFIRM";
  pendingEndDay: number | null;
  adeptalEnergy: EnergyAccount;
  orders: Record<string, KitchenOrder>;
  /** Harvested source IDs remain valid even if the parent plant is later replaced. */
  harvestedSources: string[];
  discoveries: Partial<Record<DiscoveryId, DiscoveryRecord>>;
  technology: { collectBag: TechnologyRecord | null };
  labor: LaborRecord;
  visitor: VisitorState;
  plots: Record<PlotId, Plot>;
  selectedPlotId: PlotId | null;
  selectedItemId: string | null;
  items: Record<string, GameItem>;
  looseBalls: Record<string, ElementBall>;
  heldElements: Vector; // actual V acquired, not extra material copies
  dayCondenseUsed: number;
  dayCondenseLimit: number;
  nextObjectSeq: number;
  randomState: number;
  eventLog: GameEvent[];
  lastNightReport: NightReport | null;
  notice: Notice;
};
export type Command =
  | { type: "SELECT_PLOT"; plotId: PlotId | null }
  | { type: "UNLOCK_PLOT"; plotId: PlotId; cellId?: string }
  | { type: "ENTER_ORB"; itemId: string }
  | { type: "PLANT_SEED"; itemId: string; plotId: PlotId }
  | { type: "HARVEST"; plotId: PlotId; plantId: string; leafId: string; fruitId?: string; destination?: ItemLocation }
  | { type: "SELECT_ITEM"; itemId: string }
  | { type: "MOVE_ITEM"; itemId: string; destination: ItemLocation }
  | { type: "PROCESS_ITEM"; itemId: string; action: ProcessAction }
  | { type: "ACCEPT_ORDER"; orderId: string }
  | { type: "DELIVER_ORDER"; orderId: string; itemIds: string[] }
  | { type: "REJECT_DROP"; reason: string }
  | { type: "CONDENSE" }
  | { type: "COLLECT_BALL"; ballId: string }
  | { type: "COLLECT_ALL_BALLS" }
  | { type: "UNLOCK_TECH"; techId: "collectBag" }
  | { type: "TALK_VISITOR"; visitorId: string; action: VisitorAction }
  | { type: "WATER_PLOT"; element: Element; plotId: PlotId }
  | { type: "REQUEST_END_DAY" }
  | { type: "CANCEL_END_DAY" }
  | { type: "CONFIRM_END_DAY"; expectedDay: number };

export function newGame(seed = 0x17a5b7e1): GameState {
  const plots = Object.fromEntries(PLOT_IDS.map((id, i) => [id, {
    id, open: i === 0, soil: zeros(), plant: null,
  }])) as Record<PlotId, Plot>;
  return {
    schemaVersion: 6, day: 1, worldUH: 0, phase: "DAY_WORK", pendingEndDay: null,
    adeptalEnergy: newEnergyAccount(), orders: initialOrders(), harvestedSources: [],
    discoveries: { A00: { id: "A00", completedAtDay: 1,
      eventId: "event:initial-seed", sourceId: "item:seed:1" } },
    technology: newTechnology(), labor: newLabor(), visitor: newVisitor(),
    plots, selectedPlotId: null, selectedItemId: null,
    items: { "item:seed:1": { id: "item:seed:1", kind: "Seed", location: { kind: "inventory" } } },
    looseBalls: {}, heldElements: zeros(), dayCondenseUsed: 0,
    dayCondenseLimit: U2_CONFIG.condensesPerDay, nextObjectSeq: 2,
    randomState: (seed >>> 0) || 1,
    eventLog: [{ id: "event:initial-seed", day: 1, worldUH: 0, kind: "seed",
      message: "获得唯一开局种子 item:seed:1", fact: "SEED_OBTAINED",
      sourceId: "item:seed:1" }], lastNightReport: null,
    notice: { kind: "info", message: "先点「前往园地」，再将物品栏中的种子拖到开放的空地格播种。" },
  };
}

/** Explicit live-game initialization. The original constructor remains the
 * legacy scenario used by older snapshots and existing domain simulations. */
export function newOpeningGame(seed = 0x17a5b7e1): GameState {
  const state = newGame(seed);
  const weights = ELEMENTS.map(() => nextRandom(state)) as Vector;
  const total = vectorSum(weights);
  const affinity = weights.map(v => v / total * ELEMENTS.length) as Vector;
  state.opening = { affinity, plantedPlantId: null, firstCupOrderId: null };
  state.juiceBatches = {};
  state.plots.P01.soil = affinity.map(v => v / ELEMENTS.length * U2_CONFIG.soilCapacityV) as Vector;
  state.items[OPENING_SEED_ID] = { id: OPENING_SEED_ID, kind: "Seed", affinity: [...affinity],
    location: { kind: "workshop-ground", ...OPENING_SEED_POSITION } };
  state.items[OPENING_FRUIT_ID] = { id: OPENING_FRUIT_ID, kind: "Aquamelon",
    location: { kind: "storage" }, source: { ...OPENING_SOURCE }, free: zeros(),
    reaction: newReactionState(), baseAffinity: [...affinity], lockedAffinity: [...affinity] };
  state.orders = { "order:first": { ...createOrder("order:first", 1, "juice_cup", true), quantity: 1 } };
  state.notice = { kind: "info", message: "将工坊地面种子拖进水晶球，再进入园地播种；仓储水瓜可以加工交单。" };
  return state;
}

/** Upgrade future processing in a loaded historical world without changing
 * the identity, amount or behavior of already processed legacy items. */
export function enableCurrentProcessing(state: GameState): GameState {
  return state.juiceBatches === undefined ? { ...state, juiceBatches: {} } : state;
}

export { nextRandom };
function event(state: GameState, kind: string, message: string, fact?: string, sourceId?: string) {
  state.eventLog.push({ id: `event:${state.nextObjectSeq++}`, day: state.day,
    worldUH: state.worldUH, kind, message, ...(fact && sourceId ? { fact, sourceId } : {}) });
  if (state.eventLog.length > 240) state.eventLog.splice(0, state.eventLog.length - 240);
}
function collectActualBall(state: GameState, ball: ElementBall, manual: boolean): boolean {
  const amount = ball.initialV * Math.pow(0.5,
    (state.worldUH - ball.createdUH) / U2_CONFIG.ballHalfLifeUH);
  delete state.looseBalls[ball.id];
  if (amount < U2_CONFIG.ballMinimumCollectV) return false;
  state.heldElements[elementIndex(ball.element)] += amount;
  event(state, "collect", `收集 ${ball.id}：${ball.element} ${amount.toFixed(3)}V`,
    "BALL_COLLECTED", ball.id);
  if (manual && state.labor.manualBallIds.length < BALANCE.technology.manualRequired &&
      !state.labor.manualBallIds.includes(ball.id)) {
    state.labor.manualBallIds.push(ball.id);
    if (state.labor.manualBallIds.length === BALANCE.technology.manualRequired) event(state, "labor",
      `已亲手收集${BALANCE.technology.manualRequired}枚不同元素球`, "THIRD_MANUAL_COLLECTION", ball.id);
  }
  return true;
}
function notice(state: GameState, kind: Notice["kind"], message: string) {
  state.notice = { kind, message };
  return state;
}
function work(state: GameState): boolean { return state.phase === "DAY_WORK"; }
function validPlot(state: GameState, id: PlotId): Plot | null {
  return Object.hasOwn(state.plots, id) ? state.plots[id] : null;
}
function snapshotPlot(plot: Plot) {
  return {
    soil: [...plot.soil] as Vector,
    reserve: [...(plot.plant?.reserve ?? zeros())] as Vector,
    treeGrowth: [...(plot.plant?.treeGrowth ?? zeros())] as Vector,
    stage: plot.plant?.stage ?? null,
    leaves: plot.plant?.leaves.length ?? 0,
  };
}

function redeemHarvest(state: GameState,item: EdibleItem) {
  const key=sourceKey(item.source);
  if(state.adeptalEnergy.rewardedIds.includes("harvest:"+key))return;
  const seedId=`item:seed:${state.nextObjectSeq++}`;
  state.items[seedId]={id:seedId,kind:"Seed",location:{kind:"storage"},origin:{...item.source}};
  rewardEnergy(state,"harvest:"+key,ECONOMY_CANDIDATE.matureHarvest);
  if(state.space)delete state.space.pendingHarvest[key];
  event(state,"harvest",`采摘 ${item.source.leafId} → ${item.id} + ${seedId}；${fruitMass(item).toFixed(3)}G`,"FRUIT_HARVESTED",item.id);
}
function detachFruit(state:GameState,plot:Plot,leaf:NonNullable<Plot["plant"]>["leaves"][number],location:ItemLocation,redeem:boolean){
  const fruit=leaf.fruit!;
  const id=`item:aquamelon:${state.nextObjectSeq++}`;
  const item:AquamelonItem={id,kind:"Aquamelon",location,source:{plotId:plot.id,plantId:plot.plant!.id,leafId:leaf.id,fruitId:fruit.fruitId},
    free:[...fruit.free],baseAffinity:[...fruit.baseAffinity],reaction:{...structuredClone(fruit.reaction),charged:false,burning:false},
    lockedAffinity:fruit.lockedAffinity?[...fruit.lockedAffinity]:null};
  leaf.fruit=null; state.items[id]=item;
  const key=sourceKey(item.source);state.harvestedSources.push(key);
  if(redeem){redeemHarvest(state,item);state.selectedItemId=id;}
  else state.space!.pendingHarvest[key]=id;
}

/** Every successful command atomically returns a cloned next state. Invalid identity is a no-op. */
export function applyCommand(previous: GameState, command: Command): GameState {
  const result = applyDomainCommand(previous, command);
  if (result !== previous) {
    normalizeSurfaces(result);
    const known = new Set(previous.eventLog.map(e => e.id));
    reconcileDiscoveries(result, result.eventLog.filter(e => !known.has(e.id)));
  }
  return result;
}
function applyDomainCommand(previous: GameState, command: Command): GameState {
  if (command.type === "SELECT_PLOT") {
    if(command.plotId===null){if(!previous.space)return previous;const state=structuredClone(previous);state.selectedPlotId=null;return notice(state,"info","已选中空地，可选择未使用的开垦权益。");}
    const p = validPlot(previous, command.plotId);
    if (!p) return previous;
    const state = structuredClone(previous);
    if (!p.open && state.space) state.selectedPlotId=null;
    if (!p.open) return notice(state, "locked", `${p.id} 尚未开垦。消耗 ${ECONOMY_CANDIDATE.plotCosts[p.id as keyof typeof ECONOMY_CANDIDATE.plotCosts]} 洞天仙力可开垦。`);
    state.selectedPlotId = state.selectedPlotId === p.id ? null : p.id;
    return notice(state, state.selectedPlotId ? "success" : "info",
      state.selectedPlotId ? `已选中 ${p.id}，可以播种或浇灌。` : `已取消选择 ${p.id}。`);
  }
  if (command.type === "REJECT_DROP") {
    if (!work(previous)) return previous;
    return notice(structuredClone(previous), "locked", command.reason);
  }
  if (command.type === "CANCEL_END_DAY") {
    if (previous.phase !== "DAY_CONFIRM") return previous;
    const state = structuredClone(previous);
    state.phase = "DAY_WORK"; state.pendingEndDay = null;
    return notice(state, "info", "已取消结束今日；世界时间没有推进。");
  }
  if (command.type === "CONFIRM_END_DAY") {
    if (previous.phase !== "DAY_CONFIRM" || previous.pendingEndDay !== command.expectedDay ||
      previous.day !== command.expectedDay) return previous;
    const state = structuredClone(previous);
    const fromDay = state.day, fromUH = state.worldUH;
    allocateFruitIds(state);
    const ripe = PLOT_IDS.flatMap(id => (state.plots[id].plant?.leaves ?? []).flatMap(leaf => leaf.fruit?.stage === "MatureFruit" && leaf.fruit.fruitId ? [{ id, leafId:leaf.id, fruitId:leaf.fruit.fruitId }] : []));
    const ledger = newLedger();
    const oldSnapshots = Object.fromEntries(PLOT_IDS.map(id => [id, snapshotPlot(state.plots[id])])) as
      Record<PlotId, ReturnType<typeof snapshotPlot>>;
    const nightEvents: string[] = [];
    const grownPlots = new Set<PlotId>();
    // Never multiply a single-hour result by K. Time is advanced one actual model hour at a time.
    for (let n = 0; n < U2_CONFIG.nightUH; n++) {
      state.worldUH++;
      for (const id of PLOT_IDS) {
        const events: string[] = [];
        const beforeGrowth = ledger.newTreeGrowthG + ledger.newOrganGrowthG;
        advancePlotOneUH(state.plots[id], state.worldUH, () => nextRandom(state), events, ledger);
        allocateFruitIds(state);
        if (ledger.newTreeGrowthG + ledger.newOrganGrowthG > beforeGrowth + 1e-9) grownPlots.add(id);
        for (const description of events) {
          nightEvents.push(`第 ${state.worldUH}uh · ${id} · ${description}`);
          event(state, "growth", description,
            description.includes("→ MatureFruit") ? "FRUIT_MATURED" : undefined,
            state.plots[id].plant?.id);
        }
      }
    }
    if (state.space) for (const candidate of ripe.sort((a,b)=>a.fruitId.localeCompare(b.fruitId))) {
      const plot=state.plots[candidate.id], leaf=plot.plant?.leaves.find(l=>l.id===candidate.leafId);
      const origin=plotCell(state,plot.id);
      if(!origin||!leaf?.fruit||leaf.fruit.fruitId!==candidate.fruitId)continue;
      const target=freeCells(state,origin,true)[0];
      if(!target)continue;
      detachFruit(state,plot,leaf,cellLocation(target),false);
      nightEvents.push(`${plot.id} 成熟水瓜已自然落地`);
    }
    // Loose balls age only as a consequence of the committed world-time progression.
    for (const ball of Object.values(state.looseBalls)) {
      const remaining = ball.initialV * Math.pow(0.5, (state.worldUH - ball.createdUH) / U2_CONFIG.ballHalfLifeUH);
      ledger.ballDecayedV += ball.initialV - Math.max(0, remaining);
      if (remaining < U2_CONFIG.ballMinimumCollectV) delete state.looseBalls[ball.id];
    }
    const plots = Object.fromEntries(PLOT_IDS.map(id => {
      const before = oldSnapshots[id], after = snapshotPlot(state.plots[id]);
      return [id, {
        soilBefore: before.soil, soilAfter: after.soil,
        reserveBefore: before.reserve, reserveAfter: after.reserve,
        treeGrowthBefore: before.treeGrowth, treeGrowthAfter: after.treeGrowth,
        stageBefore: before.stage, stageAfter: after.stage,
        leafCountBefore: before.leaves, leafCountAfter: after.leaves,
        fruitCountAfter: state.plots[id].plant?.leaves.filter(l => l.fruit).length ?? 0,
      }];
    })) as NightReport["plots"];
    state.day++;
    // One completed, nutrient-fed night is the first verifiable planting-cycle reward.
    for (const id of PLOT_IDS) {
      const tree = state.plots[id].plant;
      if (!tree || !grownPlots.has(id)) continue;
      if (rewardEnergy(state, `cycle:${tree.id}`, ECONOMY_CANDIDATE.growthCycle)) {
        event(state, "reward", `有效种植周期 ${tree.id}：+${ECONOMY_CANDIDATE.growthCycle} 仙力`, "GROWTH_CONFIRMED", tree.id);
        nightEvents.push(`${id} 实际生长：获得 ${ECONOMY_CANDIDATE.growthCycle} 仙力。`);
      }
    }
    const orderEvents = advanceOrdersAtMorning(state);
    for (const description of orderEvents) {
      nightEvents.push(description);
      event(state, "order", description);
    }
    state.phase = "DAY_WORK";
    state.pendingEndDay = null;
    state.dayCondenseUsed = 0;
    state.dayCondenseLimit = U2_CONFIG.condensesPerDay;
    state.lastNightReport = { fromDay, toDay: state.day, fromUH, toUH: state.worldUH, ledger, plots, events: nightEvents };
    event(state, "morning", `次晨第 ${state.day} 天，凝聚额度已恢复。`);
    return notice(state, "success", `第 ${fromDay} 天结算完成：经过 ${U2_CONFIG.nightUH}uh，今日凝聚额度已重置。`);
  }
  if (!work(previous)) return previous;
  const state = structuredClone(previous);
  switch (command.type) {
    case "TALK_VISITOR": {
      if (command.visitorId !== state.visitor.id)
        return notice(state, "locked", "未知访客，不可执行对话。");
      const result = interactVisitor(state, command.action);
      if (!result.ok) return notice(state, "locked", result.reason);
      if (result.fact && result.sourceId)
        event(state, "visitor", result.message, result.fact, result.sourceId);
      return notice(state, "success", result.message);
    }
    case "UNLOCK_TECH": {
      if (command.techId !== "collectBag") return notice(state, "locked", "未知工具。");
      const result = purchaseCollectBag(state);
      if (!result.ok) return notice(state, "locked", result.reason);
      event(state, "technology", `收集袋已解锁，扣除 ${result.cost} 仙力`,
        "TECH_UNLOCKED", "collectBag");
      return notice(state, "success", "已解锁收集袋，可一次收取场上全部元素球。");
    }
    case "UNLOCK_PLOT": {
      const originalCell = plotCell(state,command.plotId);
      const targetCell = state.space && command.cellId ? state.space.cells[command.cellId] : originalCell;
      if(state.space && (!originalCell || !targetCell || !isCellFree(state,targetCell) || (targetCell.plotId !== null && targetCell.plotId !== command.plotId && state.plots[targetCell.plotId].open)))
        return notice(state,"locked","该地格不可开垦或已占用。");
      const result = unlockPlot(state, command.plotId);
      if (!result.ok) return notice(state, "locked", result.reason);
      if(originalCell && targetCell && originalCell !== targetCell){
        originalCell.plotId=targetCell.plotId; targetCell.plotId=command.plotId;
        for(const item of Object.values(state.items))if(item.location.kind==="ground"&&item.location.cellId===originalCell.id)item.location.plotId=originalCell.plotId??"P01";
      }
      event(state, "unlock", `${command.plotId} 已开垦，花费 ${result.cost} 仙力`);
      state.selectedPlotId = command.plotId;
      return notice(state, "success", `已开垦 ${command.plotId}，花费 ${result.cost} 仙力。`);
    }
    case "ACCEPT_ORDER": {
      const result = acceptOrder(state, command.orderId);
      if (!result.ok) return notice(state, "locked", result.reason);
      event(state, "order", result.message, "ORDER_ACCEPTED", command.orderId);
      return notice(state, "success", result.message);
    }
    case "DELIVER_ORDER": {
      const result = deliverOrder(state, command.orderId, command.itemIds);
      if (!result.ok) return notice(state, "locked", result.reason);
      event(state, "order", `${command.orderId}: ${result.itemIds.join(",")}；${result.message}`,
        "ORDER_DELIVERED", command.orderId);
      event(state, "order", `实际交付 ${state.orders[command.orderId].itemKind}`,
        state.orders[command.orderId].itemKind === "aquamelon" ?
          "FRUIT_ORDER_DELIVERED" : "JUICE_ORDER_DELIVERED", command.orderId);
      return notice(state, "success", result.message);
    }
    case "ENTER_ORB": {
      const item = Object.hasOwn(state.items, command.itemId) ? state.items[command.itemId] : null;
      if (!item || item.location.kind === "ground") return notice(state, "locked", "物品已在园地或不存在。");
      if(state.space){
        const candidates=freeCells(state);
        if(!candidates.length)return notice(state,"locked","洞天地面已满，物品未移动。");
        item.location=cellLocation(candidates[Math.floor(nextRandom(state)*candidates.length)]);
        event(state,"move",`物品 ${item.id} 已进入园地地面`);
        return notice(state,"success","物品已进入园地，点击水晶球继续操作。");
      }
      // Central P01 remains open; independent random offsets keep the object
      // near the center rather than consuming it in the planting command.
      item.location = { kind: "ground", plotId: "P01",
        x: 0.5 + (nextRandom(state) - 0.5) * 0.07,
        y: 0.5 + (nextRandom(state) - 0.5) * 0.07 };
      event(state, "move", `物品 ${item.id} 已进入园地地面`);
      return notice(state, "success", "物品已进入园地，点击水晶球进入园地继续操作。");
    }
    case "PLANT_SEED": {
      const p = validPlot(state, command.plotId);
      const seed = Object.hasOwn(state.items, command.itemId) ? state.items[command.itemId] : null;
      if (!seed || seed.kind !== "Seed" || (seed.location.kind !== "inventory" && seed.location.kind !== "ground") ||
          (state.opening && seed.id === OPENING_SEED_ID && seed.location.kind !== "ground")) return notice(state, "locked", "种子已不存在，无法再次播种。");
      if(state.space&&seed.location.kind!=="ground")return notice(state,"locked","先将种子放入洞天，再播种。");
      if (!p || !p.open) return notice(state, "locked", "此地格未开垦，种子未消耗。");
      const old = p.plant;
      if (old) {
        // Keep the existing recycle rule: only a harvested tree with no attached fruit may be replaced.
        const harvested = state.harvestedSources.some(key =>
          key.startsWith(`${p.id}/${old.id}/`));
        if (!harvested || old.leaves.some(leaf => leaf.fruit !== null))
          return notice(state, "locked", "此格仍在生长或有未采果实，不能更换植株。");
      }
      if (state.space) {
        const cell = plotCell(state, p.id);
        // Only the verified recyclable tree and the consumed seed may be ignored.
        if (!cell || !isCellFree(state, cell, seed.id, old?.id))
          return notice(state, "locked", "地格已占用，种子未消耗。");
      }
      if (old) event(state, "recycle", `清理已采收植株 ${old.id}，在 ${p.id} 开启下一轮种植`);
      const tree = newTree(`plant:${state.nextObjectSeq++}`);
      if (seed.affinity) tree.treeBaseAffinity = [...seed.affinity];
      p.plant = tree;
      if (state.opening && seed.id === OPENING_SEED_ID) state.opening.plantedPlantId = tree.id;
      delete state.items[seed.id];
      if (state.selectedItemId === seed.id) state.selectedItemId = null;
      state.selectedPlotId = p.id;
      event(state, "plant", `种植 ${tree.id} 到 ${p.id}，消耗 ${seed.id}`, "TREE_PLANTED", tree.id);
      return notice(state, "success", `已在 ${p.id} 播下水瓜种子${state.opening && state.day === 1 ? "，首日土壤已充盈。" : "，开始凝聚元素并浇灌。"}`);
    }
    case "HARVEST": {
      const p = validPlot(state, command.plotId);
      if (!p?.open || p.plant?.id !== command.plantId) {
        return notice(state, "locked", "地格或植株身份已失效，未采摘。");
      }
      const leaf = p.plant.leaves.find(l => l.id === command.leafId);
      if (!leaf?.fruit || leaf.fruit.stage !== "MatureFruit") {
        return notice(state, "locked", "只有成熟且尚未采摘的水瓜可以采收。");
      }
      if(state.space){
        const existingId=leaf.fruit.fruitId;
        if(command.fruitId!==existingId)return notice(state,"locked","果实身份已改变，未采摘。");
        if(!existingId)return notice(state,"locked","果实身份缺失，未采摘。");
        const dest=command.destination;
        let location:ItemLocation|null;
        if(dest?.kind==="ground"){
          const cell=dest.cellId?state.space.cells[dest.cellId]:plotCell(state,dest.plotId);
          location=cell&&isCellFree(state,cell)?cellLocation(cell):null;
        }else if(!dest)location=surfaceLocation(state,"storage");
        else if(isSurfaceKind(dest.kind)&&dest.kind!=="workshop-ground"){
          const xy="x" in dest&&"y" in dest?dest:undefined;
          location=surfaceLocation(state,dest.kind,xy?.x,xy?.y);
        }else location=null;
        if(!location)return notice(state,"locked","目标无法容纳水瓜，未采摘。");
        detachFruit(state,p,leaf,location,true);
        return notice(state,"success","已采摘成熟水瓜，并留种至工坊仓储。");
      }
      const fruit = leaf.fruit;
      // The original edible account leaves the tree. Never keep two owners.
      const id = `item:aquamelon:${state.nextObjectSeq++}`;
      const groundCount = Object.values(state.items).filter(
        item => item.location.kind === "ground").length;
      const item: AquamelonItem = {
        id, kind: "Aquamelon",
        location: { kind: "ground", plotId: p.id,
          x: 0.36 + (groundCount % 3) * 0.07, y: 0.69 + (Math.floor(groundCount / 3) % 2) * 0.06 },
        source: { plotId: p.id, plantId: p.plant.id, leafId: leaf.id },
        free: [...fruit.free], baseAffinity: [...fruit.baseAffinity],
        reaction: { ...structuredClone(fruit.reaction), charged: false, burning: false },
        lockedAffinity: fruit.lockedAffinity ? [...fruit.lockedAffinity] : null,
      };
      leaf.fruit = null;
      state.items[id] = item;
      const sourceKey = `${p.id}/${p.plant.id}/${leaf.id}`;
      state.harvestedSources.push(sourceKey);
      // One seed originates from exactly one real mature fruit. This makes every
      // subsequent cycle possible even if the corresponding commission expires.
      const seedId = `item:seed:${state.nextObjectSeq++}`;
      state.items[seedId] = { id: seedId, kind: "Seed", location: { kind: "inventory" },
        origin: { ...item.source } };
      state.selectedItemId = id;
      rewardEnergy(state, `harvest:${sourceKey}`, ECONOMY_CANDIDATE.matureHarvest);
      event(state, "harvest", `采摘 ${leaf.id} → ${id} + ${seedId}；${fruitMass(item).toFixed(3)}G`, "FRUIT_HARVESTED", id);
      return notice(state, "success",
        `成熟水瓜已采摘（${id}），留种 ${seedId}，获得 ${ECONOMY_CANDIDATE.matureHarvest} 仙力。`);
    }
    case "SELECT_ITEM": {
      const item = Object.hasOwn(state.items, command.itemId) ? state.items[command.itemId] : null;
      if (!item) return notice(state, "locked", "物品不存在。");
      state.selectedItemId = state.selectedItemId === item.id ? null : item.id;
      return notice(state, "info", state.selectedItemId ? `选中 ${item.id}` : "已取消物品选择。");
    }
    case "MOVE_ITEM": {
      const item = Object.hasOwn(state.items, command.itemId) ? state.items[command.itemId] : null;
      if (!item) return notice(state, "locked", "物品不存在或无法搬运。");
      const dest = command.destination;
      if (!state.space && item.kind === "Seed" && !(item.location.kind === "ground" && dest.kind === "ground"))
        return notice(state, "locked", "种子需先进入水晶球，再在园地地面移动或播种。");
      if (dest.kind !== "inventory" && dest.kind !== "storage" && dest.kind !== "ground" &&
          dest.kind !== "workbench" && !(state.space && isSurfaceKind(dest.kind)))
        return notice(state, "locked", "未知放置位置。");
      if (dest.kind === "workbench") {
        if (dest.slot !== "peel" && dest.slot !== "juice")
          return notice(state, "locked", "未知工作台。");
        if (dest.slot === "peel" ? item.kind !== "Aquamelon" :
          item.kind !== "PeeledFlesh" && item.kind !== "RawJuice")
          return notice(state, "locked", "工作台不接受这种材料。");
        if (Object.values(state.items).some(other => other.id !== item.id &&
            other.location.kind === "workbench" && other.location.slot === dest.slot))
          return notice(state, "locked", "工作台已被占用，材料未移动。");
      }
      if(state.space){
        if(item.kind==="Aquamelon"&&dest.kind==="workshop-ground"&&state.space.pendingHarvest[sourceKey(item.source)]===item.id)
          return notice(state,"locked","先将落果收进柜台、仓储或合法设备。");
        let location:ItemLocation|null=null;
        if(dest.kind==="ground"){
          const cell=dest.cellId?state.space.cells[dest.cellId]:plotCell(state,dest.plotId);
          if(cell&&isCellFree(state,cell,item.id))location=cellLocation(cell);
        }else if(dest.kind==="workbench")location=dest;
        else if(isSurfaceKind(dest.kind)){
          const xy="x" in dest&&"y" in dest?dest:undefined;
          location=surfaceLocation(state,dest.kind,xy?.x,xy?.y);
        }
        if(!location)return notice(state,"locked","目标位置无效或已占用，物品未移动。");
        if(item.kind==="Aquamelon" && location.kind!=="ground" && state.space.pendingHarvest[sourceKey(item.source)]===item.id)
          redeemHarvest(state,item);
        item.location=location; state.selectedItemId=item.id;
        event(state,"move",`移动 ${item.id} → ${location.kind}`);
        return notice(state,"success","物品已移动。");
      }
      if (dest.kind === "ground" && (
        !validPlot(state, dest.plotId)?.open ||
        !Number.isFinite(dest.x) || !Number.isFinite(dest.y) ||
        dest.x < 0 || dest.x > 1 || dest.y < 0 || dest.y > 1
      )) return notice(state, "locked", "地面位置无效或地格尚未开垦。");
      if (JSON.stringify(item.location) === JSON.stringify(dest)) return previous;
      item.location = structuredClone(dest);
      state.selectedItemId = item.id;
      event(state, "move", `移动 ${item.id} → ${dest.kind}`);
      return notice(state, "success", `${item.id} 已移至${dest.kind === "inventory" ? "物品栏" : dest.kind === "storage" ? "仓储" :
        dest.kind === "workbench" ? (dest.slot === "peel" ? "剥壳台" : "榨汁台") : "水晶球地面"}。`);
    }
    case "PROCESS_ITEM": {
      const result = processWorkbench(state, command.itemId, command.action);
      if (!result.ok) return notice(state, "locked", result.reason);
      event(state, "process", `${result.inputId} → ${result.outputIds.join(" + ")}`,
        command.action === "PEEL" ? "FRUIT_PEELED" :
          command.action === "CUP" ? "JUICE_CUPPED" : "FRUIT_JUICED",
        command.action === "PEEL" ? result.outputIds[1] : result.outputIds[0]);
      return notice(state, "success", result.message);
    }
    case "CONDENSE": {
      if (state.dayCondenseUsed >= state.dayCondenseLimit) return notice(state, "locked", "今日凝聚额度已用尽。");
      const element = ELEMENTS[Math.floor(nextRandom(state) * 7)];
      const ball: ElementBall = { id: `ball:${state.nextObjectSeq++}`, element,
        initialV: U2_CONFIG.ballInitialV, createdUH: state.worldUH, slot: state.dayCondenseUsed };
      state.looseBalls[ball.id] = ball;
      state.dayCondenseUsed++;
      event(state, "condense", `凝聚 ${ball.id}：${element}，初始 ${U2_CONFIG.ballInitialV}V`);
      return notice(state, "success", `元素球已凝聚（初始 ${U2_CONFIG.ballInitialV}V）。请点击水晶球旁的元素球收集。`);
    }
    case "COLLECT_BALL": {
      const ball = Object.hasOwn(state.looseBalls, command.ballId) ?
        state.looseBalls[command.ballId] : null;
      if (!ball) return previous;
      if (!collectActualBall(state, ball, true))
        return notice(state, "locked", "元素球已消散。未获得养分。");
      return notice(state, "success", `收集了 ${ball.element} 元素球。请选择地格浇灌。`);
    }
    case "COLLECT_ALL_BALLS": {
      if (!state.technology.collectBag)
        return notice(state, "locked", "尚未解锁收集袋。");
      const balls = Object.values(state.looseBalls);
      if (!balls.length) return notice(state, "locked", "场上没有可收集的元素球。");
      let collected = 0;
      for (const ball of balls) if (collectActualBall(state, ball, false)) collected++;
      return notice(state, collected ? "success" : "locked",
        `收集袋取回 ${collected} 枚元素球。原始元素量和每日额度不变。`);
    }
    case "WATER_PLOT": {
      const p = validPlot(state, command.plotId);
      if (!p || !p.open) return notice(state, "locked", "不可向锁定或未知地格浇灌。");
      const idx = ELEMENTS.indexOf(command.element);
      if (idx < 0 || state.heldElements[idx] <= 0) return notice(state, "locked", "没有可用的该元素养分。");
      const amount = state.heldElements[idx];
      state.heldElements[idx] = 0;
      p.soil[idx] += amount;
      const total = vectorSum(p.soil);
      let overflow = 0;
      if (total > U2_CONFIG.soilCapacityV) {
        const ratio = U2_CONFIG.soilCapacityV / total;
        overflow = total - U2_CONFIG.soilCapacityV;
        for (let i = 0; i < 7; i++) p.soil[i] *= ratio;
      }
      event(state, "water", `灌注 ${command.element} ${amount.toFixed(3)}V → ${p.id}; soil overflow ${overflow.toFixed(3)}V`,
        "SOIL_WATERED", `${p.id}/${command.element}`);
      if (!state.labor.wateredElements.includes(command.element)) {
        state.labor.wateredElements.push(command.element);
        if (state.labor.wateredElements.length === BALANCE.technology.wateredElementsRequired) event(state, "discovery",
          "两种不同元素首次注入土壤", "SECOND_ELEMENT_WATERED", `${p.id}/${command.element}`);
      }
      return notice(state, "success", `${p.id} 土壤已浇灌 ${command.element}；夜间将按根系规则吸收。`);
    }
    case "REQUEST_END_DAY": {
      state.phase = "DAY_CONFIRM";
      state.pendingEndDay = state.day;
      return notice(state, "info", "确认结束今日？尚未收集的元素球会随世界时间推进而消散。");
    }
  }
}

export function remainingCondenses(state: GameState): number {
  return state.dayCondenseLimit - state.dayCondenseUsed;
}
export function stageLabel(state: GameState, plotId: PlotId): string {
  const plot = state.plots[plotId];
  if (!plot.open) return "锁定";
  if (!plot.plant) return "空地";
  const tree = plot.plant;
  const fruit = tree.leaves.find(l => l.fruit)?.fruit;
  const large = tree.leaves.some(l => l.stage === "LargeLeaf");
  return fruit ? `${tree.stage} · ${fruit.stage}` : tree.leaves.length
    ? `${tree.stage} · ${large ? "肥厚叶" : "小叶"}` : tree.budGrowth ? `${tree.stage} · 芽` : tree.stage;
}