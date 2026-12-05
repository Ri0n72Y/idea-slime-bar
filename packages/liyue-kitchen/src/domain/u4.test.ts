import assert from "node:assert/strict";
import test from "node:test";
import { applyCommand, fruitMass, isEdible, newGame, newOpeningGame, OPENING_FRUIT_ID, type GameState } from "./game.ts";
import { newReactionState } from "./reactions.ts";
import { zeros } from "./config.ts";
import { validateSave, saveEnvelope } from "./save.ts";
import { openingTutorial, hasDeliveredHomegrownJuice } from "./tutorial.ts";
import { enableSpatialWorld, freeCells, cellLocation, cells, allocateFruitIds, plotCell } from "./spatial.ts";
import { fitGrid, project, unproject, gridAt, viewCamera } from "../scene/plotGeometry.ts";
import { sourceKey } from "./game.ts";
import { rewardEnergy } from "./economy.ts";

const command = (g: GameState, c: Parameters<typeof applyCommand>[1]) => applyCommand(g, c);
const byKind = (g: GameState, kind: string) => {
  const x = Object.values(g.items).find(item => item.kind === kind);
  assert.ok(x, `missing ${kind}`);
  return x;
};
function mature(n = 1): GameState {
  const g = command(newGame(), { type: "PLANT_SEED", itemId: "item:seed:1", plotId: "P01" });
  const tree = g.plots.P01.plant!;
  tree.stage = "Sapling";
  for (let i = 0; i < n; i++) {
    tree.leaves.push({ id: `${tree.id}:leaf:${i + 1}`, stage: "FibrousLeaf",
      growth: zeros(), baseAffinity: [1, 1, 1, 1, 1, 1, 1],
      fruit: { stage: "MatureFruit", free: [10, 12, 13, 14, 15, 16, 20],
        baseAffinity: [1, 1, 1, 1, 1, 1, 1], lockedAffinity: [1, 1, 1, 1, 1, 1, 1],
        stageStart: zeros(), reaction: { ...newReactionState(),
          products: { "逆蒸发": 45 }, firstReaction: "逆蒸发" } } });
  }
  return g;
}
function harvested(n = 1) {
  let g = mature(n);
  const tree = g.plots.P01.plant!;
  for (const leaf of tree.leaves) {
    g = command(g, { type: "HARVEST", plotId: "P01", plantId: tree.id, leafId: leaf.id });
  }
  return g;
}
function moved(g: GameState, kind: string, slot: "peel" | "juice") {
  return command(g, { type: "MOVE_ITEM", itemId: byKind(g, kind).id,
    destination: { kind: "workbench", slot } });
}
function processed(g: GameState, kind: string, action: "PEEL" | "JUICE" | "CUP") {
  return command(g, { type: "PROCESS_ITEM", itemId: byKind(g, kind).id, action });
}

test("U4 three atomic processing steps conserve one edible E_free + Products and source", () => {
  let state = harvested();
  const source = byKind(state, "Aquamelon");
  assert.ok(isEdible(source));
  const original = structuredClone(source);
  const mass = fruitMass(source);
  const time = state.worldUH, quota = state.dayCondenseUsed;
  state = processed(moved(state, "Aquamelon", "peel"), "Aquamelon", "PEEL");
  assert.ok(!state.items[source.id]);
  const flesh = byKind(state, "PeeledFlesh");
  const shell = byKind(state, "Shell");
  assert.ok(isEdible(flesh));
  assert.deepEqual(flesh.free, original.free);
  assert.deepEqual(flesh.reaction, original.reaction);
  assert.deepEqual(flesh.baseAffinity, original.baseAffinity);
  assert.deepEqual(flesh.lockedAffinity, original.lockedAffinity);
  assert.deepEqual(flesh.source, original.source);
  assert.equal(flesh.parentItemId, original.id);
  assert.deepEqual(flesh.location, { kind: "workbench", slot: "peel" });
  assert.deepEqual(shell.location, { kind: "storage" });
  assert.ok(!Object.hasOwn(shell, "free") && !Object.hasOwn(shell, "reaction"));
  assert.equal(state.items[flesh.id].id, state.selectedItemId);

  state = processed(moved(state, "PeeledFlesh", "juice"), "PeeledFlesh", "JUICE");
  assert.ok(!state.items[flesh.id]);
  const juice = byKind(state, "RawJuice");
  assert.ok(isEdible(juice));
  assert.equal(juice.parentItemId, flesh.id);
  assert.deepEqual(juice.free, original.free);
  state = processed(state, "RawJuice", "CUP");
  assert.ok(!state.items[juice.id]);
  const cup = byKind(state, "AquamelonJuiceCup");
  assert.ok(isEdible(cup));
  assert.equal(cup.parentItemId, juice.id);
  assert.deepEqual(cup.source, original.source);
  assert.deepEqual(cup.free, original.free);
  assert.deepEqual(cup.reaction, original.reaction);
  assert.deepEqual(cup.lockedAffinity, original.lockedAffinity);
  assert.equal(fruitMass(cup), mass);
  assert.deepEqual(cup.location, { kind: "workbench", slot: "juice" });
  assert.equal(Object.keys(state.items).length, 3); // cup + shell + harvested Seed
  assert.ok(!Object.values(state.items).some(x => String(x.kind) === "EmptyCup"));
  assert.equal(state.worldUH, time);
  assert.equal(state.dayCondenseUsed, quota);
  assert.deepEqual(validateSave({ version: 6, game: state }), state);
  const replay = command(state, { type: "PROCESS_ITEM", itemId: juice.id, action: "CUP" });
  assert.deepEqual(replay.items, state.items);
  assert.equal(replay.nextObjectSeq, state.nextObjectSeq);
});

test("U4 wrong materials, wrong workbench, full slots and confirmation cannot process", () => {
  const start = harvested(2);
  const [first, second] = Object.values(start.items).filter(x => x.kind === "Aquamelon");
  assert.ok(first && second);
  assert.equal(command(start, { type: "PROCESS_ITEM", itemId: first.id, action: "PEEL" }).notice.kind, "locked");
  assert.equal(command(start, { type: "MOVE_ITEM", itemId: first.id,
    destination: { kind: "workbench", slot: "juice" } }).items[first.id].location.kind, "ground");
  let busy = command(start, { type: "MOVE_ITEM", itemId: first.id, destination: { kind: "workbench", slot: "peel" } });
  const rejected = command(busy, { type: "MOVE_ITEM", itemId: second.id,
    destination: { kind: "workbench", slot: "peel" } });
  assert.deepEqual(rejected.items, busy.items);
  assert.equal(rejected.notice.kind, "locked");
  const confirming = command(busy, { type: "REQUEST_END_DAY" });
  assert.strictEqual(command(confirming, { type: "PROCESS_ITEM", itemId: first.id, action: "PEEL" }), confirming);
  assert.strictEqual(command(confirming, { type: "MOVE_ITEM", itemId: first.id,
    destination: { kind: "storage" } }), confirming);
  busy = processed(busy, "Aquamelon", "PEEL");
  assert.equal(command(busy, { type: "PROCESS_ITEM", itemId: first.id, action: "PEEL" }).notice.kind, "locked");
  const shell = byKind(busy, "Shell");
  assert.equal(command(busy, { type: "MOVE_ITEM", itemId: shell.id,
    destination: { kind: "workbench", slot: "peel" } }).notice.kind, "locked");
  const cancelled = command(busy, { type: "REJECT_DROP", reason: "已取消拖放" });
  assert.deepEqual(cancelled.items, busy.items);
  assert.equal(Object.values(cancelled.items).filter(isEdible).length, 2);
});

test("U4 v1/v2 migrations preserve unique IDs and v3 validates workbench state", () => {
  const oldU2 = newGame() as unknown as Record<string, unknown>;
  oldU2.schemaVersion = 1; delete oldU2.selectedItemId;
  (oldU2.items as Record<string, { location: unknown }>)["item:seed:1"].location = "inventory";
  const migratedSeed = validateSave({ version: 1, game: oldU2 })!;
  assert.equal(migratedSeed.schemaVersion, 6);
  assert.deepEqual(Object.keys(migratedSeed.items), ["item:seed:1"]);
  const oldU3 = harvested() as unknown as Record<string, unknown>;
  oldU3.schemaVersion = 2;
  const migratedFruit = validateSave({ version: 2, game: oldU3 })!;
  assert.equal(migratedFruit.schemaVersion, 6);
  assert.deepEqual(migratedFruit.items, oldU3.items);
  let workbench = processed(moved(migratedFruit, "Aquamelon", "peel"), "Aquamelon", "PEEL");
  assert.deepEqual(validateSave({ version: 6, game: workbench }), workbench);
  const edible = byKind(workbench, "PeeledFlesh");
  const duplicate = structuredClone(workbench);
  duplicate.items["item:duplicate"] = { ...structuredClone(edible), id: "item:duplicate" };
  assert.equal(validateSave({ version: 6, game: duplicate }), null);
  const shell = byKind(workbench, "Shell");
  const forgedShell = structuredClone(workbench);
  (forgedShell.items as Record<string, unknown>)[shell.id] = { ...shell, free: [1, 0, 0, 0, 0, 0, 0] };
  assert.equal(validateSave({ version: 6, game: forgedShell }), null);
  workbench = moved(workbench, "PeeledFlesh", "juice");
  workbench = processed(workbench, "PeeledFlesh", "JUICE");
  assert.deepEqual(validateSave({ version: 6, game: workbench }), workbench);
});

test("opening tutorial proves homegrown cup delivery through harvest, processing and completed order, including early delivery and reload", () => {
  let g = newOpeningGame();
  assert.equal(openingTutorial(newGame()), null);
  g = command(g, { type: "ENTER_ORB", itemId: "item:seed:1" });
  g = command(g, { type: "PLANT_SEED", itemId: "item:seed:1", plotId: "P01" });
  const plant = g.plots.P01.plant!;
  plant.stage = "Sapling";
  const leaf = structuredClone(mature().plots.P01.plant!.leaves[0]);
  leaf.id = `${plant.id}:leaf:1`;
  plant.leaves.push(leaf);
  g = command(g, { type: "HARVEST", plotId: "P01", plantId: plant.id, leafId: leaf.id });
  assert.equal(hasDeliveredHomegrownJuice(g), false);
  const fruit = Object.values(g.items).find(x => x.kind === "Aquamelon" && x.id !== OPENING_FRUIT_ID)!;
  g = command(g, { type: "MOVE_ITEM", itemId: fruit.id, destination: { kind: "workbench", slot: "peel" } });
  g = command(g, { type: "PROCESS_ITEM", itemId: fruit.id, action: "PEEL" });
  g = processed(moved(g, "PeeledFlesh", "juice"), "PeeledFlesh", "JUICE");
  g = processed(g, "RawJuice", "CUP");
  assert.equal(hasDeliveredHomegrownJuice(g), false);
  const cup = byKind(g, "AquamelonJuiceCup").id;
  g = command(g, { type: "DELIVER_ORDER", orderId: "order:first", itemIds: [cup] });
  assert.equal(hasDeliveredHomegrownJuice(g), false);
  g = command(g, { type: "ACCEPT_ORDER", orderId: "order:first" });
  g = command(g, { type: "DELIVER_ORDER", orderId: "order:first", itemIds: [cup] });
  assert.equal(hasDeliveredHomegrownJuice(g), true);
  assert.equal(openingTutorial(g)?.complete, false);
  const raw = byKind(g, "RawJuice");
  g = command(g, { type: "MOVE_ITEM", itemId: raw.id, destination: { kind: "storage" } });
  g = command(g, { type: "MOVE_ITEM", itemId: OPENING_FRUIT_ID, destination: { kind: "workbench", slot: "peel" } });
  g = processed(g, "Aquamelon", "PEEL");
  g = processed(moved(g, "PeeledFlesh", "juice"), "PeeledFlesh", "JUICE");
  const openingRaw = Object.values(g.items).find(x => x.kind === "RawJuice" && x.location.kind === "workbench")!;
  g = command(g, { type: "PROCESS_ITEM", itemId: openingRaw.id, action: "CUP" });
  const openingCup = byKind(g, "AquamelonJuiceCup").id;
  const order = Object.values(g.orders).find(o => o.state === "available" && o.itemKind === "juice_cup")!;
  g = command(g, { type: "ACCEPT_ORDER", orderId: order.id });
  g = command(g, { type: "DELIVER_ORDER", orderId: order.id, itemIds: [openingCup] });
  assert.equal(openingTutorial(g)?.complete, true);
  const restored = validateSave(saveEnvelope(g));
  assert.ok(restored);
  assert.deepEqual(openingTutorial(restored), openingTutorial(g));
  const withoutHarvest = structuredClone(g);
  withoutHarvest.harvestedSources = [];
  assert.equal(hasDeliveredHomegrownJuice(withoutHarvest), false);
});

function spatialDawn(g:GameState){
  return command(command(g,{type:"REQUEST_END_DAY"}),{type:"CONFIRM_END_DAY",expectedDay:g.day});
}
test("B: D1 has nine cells, one cultivation right, and full-grid rejection does not draw randomness",()=>{
  let g=enableSpatialWorld(newOpeningGame(123));
  assert.equal(cells(g).length,9);
  assert.equal(Object.values(g.plots).filter(p=>p.open).length,1);
  assert.equal(g.plots.P01.soil.reduce((a,b)=>a+b,0).toFixed(0),"1000");
  assert.deepEqual(validateSave(saveEnvelope(g)),g);
  const rights=structuredClone(g);rewardEnergy(rights,"fixture:energy",100);
  const selected=plotCell(rights,"P03")!;
  const unlocked=command(rights,{type:"UNLOCK_PLOT",plotId:"P02",cellId:selected.id});
  assert.equal(plotCell(unlocked,"P02")?.id,selected.id);
  assert.equal(unlocked.plots.P02.open,true);assert.equal(unlocked.plots.P03.open,false);
  assert.equal(unlocked.adeptalEnergy.spentTotal,8);
  assert.deepEqual(validateSave(saveEnvelope(unlocked)),unlocked);
  const cleared=command(unlocked,{type:"SELECT_PLOT",plotId:null});assert.equal(cleared.selectedPlotId,null);
  const full=structuredClone(g);
  for(const c of cells(full))full.items["fixture:"+c.id]={id:"fixture:"+c.id,kind:"Seed",location:cellLocation(c)};
  const blocked=command(full,{type:"ENTER_ORB",itemId:"item:seed:1"});
  assert.equal(blocked.randomState,full.randomState);
  assert.deepEqual(blocked.items,full.items);
  g=command(g,{type:"ENTER_ORB",itemId:"item:seed:1"});
  assert.equal(g.items["item:seed:1"].location.kind,"ground");
  g=command(g,{type:"PLANT_SEED",plotId:"P01",itemId:"item:seed:1"});
  assert.ok(g.plots.P01.plant);
  assert.equal(g.items["item:seed:1"],undefined);
  assert.deepEqual(validateSave(saveEnvelope(g)),g);
});
test("B: competing ripe fruit, next-day retry, one collection reward and stale fruit ID rejection",()=>{
  let g=enableSpatialWorld(mature(2));
  const origin=plotCell(g,"P01")!;
  const adjacent=freeCells(g,origin,true);
  assert.equal(adjacent.length,8);
  for(const c of adjacent.slice(1))g.items["fixture:"+c.id]={id:"fixture:"+c.id,kind:"Seed",location:cellLocation(c)};
  g=spatialDawn(g);
  assert.equal(Object.keys(g.space!.pendingHarvest).length,1);
  assert.equal(g.plots.P01.plant!.leaves.filter(l=>l.fruit).length,1);
  assert.equal(g.adeptalEnergy.rewardedIds.filter(id=>id.startsWith("harvest:")).length,0);
  assert.deepEqual(validateSave(saveEnvelope(g)),g);
  const first=Object.values(g.space!.pendingHarvest)[0];
  const before=g.items[first].location;
  const blocked=command(g,{type:"MOVE_ITEM",itemId:first,destination:cellLocation(adjacent[1])});
  assert.deepEqual(blocked.items[first].location,before);
  g=command(g,{type:"MOVE_ITEM",itemId:first,destination:{kind:"storage"}});
  assert.equal(Object.keys(g.space!.pendingHarvest).length,0);
  assert.equal(g.adeptalEnergy.rewardedIds.filter(id=>id.startsWith("harvest:")).length,1);
  const reward=g.adeptalEnergy.balance;
  g=command(g,{type:"MOVE_ITEM",itemId:first,destination:{kind:"inventory"}});
  assert.equal(g.adeptalEnergy.balance,reward);
  g=spatialDawn(g);
  assert.equal(g.plots.P01.plant!.leaves.filter(l=>l.fruit).length,0);
  assert.equal(Object.keys(g.space!.pendingHarvest).length,1);
  assert.deepEqual(validateSave(saveEnvelope(g)),g);
  const plant=g.plots.P01.plant!,leaf=plant.leaves[0];
  leaf.fruit=structuredClone(mature().plots.P01.plant!.leaves[0].fruit!);
  allocateFruitIds(g);
  const stale=command(g,{type:"HARVEST",plotId:"P01",plantId:plant.id,leafId:leaf.id,fruitId:"stale"});
  assert.deepEqual(stale.items,g.items);
  g=command(g,{type:"HARVEST",plotId:"P01",plantId:plant.id,leafId:leaf.id,fruitId:leaf.fruit.fruitId});
  assert.equal(g.adeptalEnergy.rewardedIds.filter(id=>id.startsWith("harvest:")).length,2);
  assert.equal(new Set(g.harvestedSources).size,3);
  assert.deepEqual(validateSave(saveEnvelope(g)),g);
});
test("B: old ground items migrate without loss, continuous surface stacking preserves IDs and rejects invalid placement",()=>{
  const old=harvested(2);
  const g=enableSpatialWorld(old);
  assert.deepEqual(Object.keys(g.items),Object.keys(old.items));
  assert.equal(g.randomState,old.randomState);
  assert.deepEqual(g.adeptalEnergy,old.adeptalEnergy);
  assert.deepEqual(g.harvestedSources,old.harvestedSources);
  assert.deepEqual(validateSave(saveEnvelope(g)),g);
  const fruit=Object.values(g.items).filter(i=>i.kind==="Aquamelon");
  const a=command(g,{type:"MOVE_ITEM",itemId:fruit[0].id,destination:{kind:"counter",x:1320,y:530}});
  const b=command(a,{type:"MOVE_ITEM",itemId:fruit[1].id,destination:{kind:"counter",x:1320,y:530}});
  const x=b.items[fruit[0].id].location,y=b.items[fruit[1].id].location;
  assert.equal(x.kind,"counter");assert.equal(y.kind,"counter");
  assert.ok(x.kind==="counter"&&y.kind==="counter"&&y.z!>x.z!);
  const bad=command(b,{type:"MOVE_ITEM",itemId:fruit[1].id,destination:{kind:"counter",x:300,y:520}});
  assert.deepEqual(bad.items,b.items);
  assert.deepEqual(validateSave(saveEnvelope(b)),b);
});
test("B: same source fruit cycle survives real juice processing and delivery; grid projection has inverse",()=>{
  let g=enableSpatialWorld(newOpeningGame());
  const camera=fitGrid(cells(g),340,440);
  const zoomed=viewCamera(cells(g),340,440,{zoom:2,dx:.2,dy:-.1});
  for(const c of cells(g)){
    const z=project(zoomed,c.x+.5,c.y+.5);assert.deepEqual(gridAt(zoomed,z.x,z.y),{x:c.x,y:c.y});
    const p=project(camera,c.x+.5,c.y+.5);
    assert.deepEqual(gridAt(camera,p.x,p.y),{x:c.x,y:c.y});
    const q=unproject(camera,p.x,p.y);
    assert.ok(Math.abs(q.u-c.x-.5)<1e-9&&Math.abs(q.v-c.y-.5)<1e-9);
  }
  g=command(g,{type:"ENTER_ORB",itemId:"item:seed:1"});
  g=command(g,{type:"PLANT_SEED",plotId:"P01",itemId:"item:seed:1"});
  const plant=g.plots.P01.plant!;plant.stage="Sapling";
  const leaf=structuredClone(mature().plots.P01.plant!.leaves[0]);leaf.id=plant.id+":leaf:1";plant.leaves.push(leaf);
  allocateFruitIds(g);
  g=command(g,{type:"HARVEST",plotId:"P01",plantId:plant.id,leafId:leaf.id,fruitId:leaf.fruit!.fruitId});
  const fruit=Object.values(g.items).find(i=>i.kind==="Aquamelon"&&i.id!==OPENING_FRUIT_ID)!;
  assert.ok(isEdible(fruit));
  const key=sourceKey(fruit.source);
  g=command(g,{type:"MOVE_ITEM",itemId:fruit.id,destination:{kind:"workbench",slot:"peel"}});
  g=command(g,{type:"PROCESS_ITEM",itemId:fruit.id,action:"PEEL"});
  g=processed(moved(g,"PeeledFlesh","juice"),"PeeledFlesh","JUICE");
  g=processed(g,"RawJuice","CUP");
  const cup=byKind(g,"AquamelonJuiceCup");assert.ok(isEdible(cup));
  assert.equal(sourceKey(cup.source),key);
  g=command(g,{type:"ACCEPT_ORDER",orderId:"order:first"});
  g=command(g,{type:"DELIVER_ORDER",orderId:"order:first",itemIds:[cup.id]});
  assert.equal(hasDeliveredHomegrownJuice(g),true);
  assert.deepEqual(validateSave(saveEnvelope(g)),g);
});

test("B: v7 replant consumes only a real seed after the old tree has no attached fruit", () => {
  let g = enableSpatialWorld(newOpeningGame());
  g = command(g, { type: "ENTER_ORB", itemId: "item:seed:1" });
  g = command(g, { type: "PLANT_SEED", itemId: "item:seed:1", plotId: "P01" });
  const old = g.plots.P01.plant!;
  old.stage = "Sapling";
  old.leaves = structuredClone(mature(2).plots.P01.plant!.leaves);
  for (const [i, leaf] of old.leaves.entries()) leaf.id = old.id + ":leaf:" + (i + 1);
  allocateFruitIds(g);
  const harvest = (leaf: typeof old.leaves[number]) => ({
    type: "HARVEST" as const, plotId: "P01" as const, plantId: old.id, leafId: leaf.id, fruitId: leaf.fruit!.fruitId,
  });
  const first = harvest(old.leaves[0]), second = harvest(old.leaves[1]);
  g = command(g, first);
  const seed = Object.values(g.items).find(item => item.kind === "Seed")!;
  assert.ok(seed && seed.kind === "Seed" && seed.origin);
  g = command(g, { type: "ENTER_ORB", itemId: seed.id });
  assert.equal(g.items[seed.id].location.kind, "ground");
  const replant = { type: "PLANT_SEED" as const, itemId: seed.id, plotId: "P01" as const };
  const blocked = command(g, replant);
  assert.deepEqual(blocked.items, g.items);
  assert.deepEqual(blocked.plots, g.plots);
  assert.deepEqual(blocked.adeptalEnergy, g.adeptalEnergy);
  assert.equal(blocked.nextObjectSeq, g.nextObjectSeq);
  g = command(g, second);
  // A ground item on an otherwise empty cultivated cell is still a blocker.
  rewardEnergy(g, "fixture:replant-energy", 100);
  const next = freeCells(g).find(c => c.plotId === "P02") ?? freeCells(g)[0];
  g = command(g, { type: "UNLOCK_PLOT", plotId: "P02", cellId: next.id });
  const otherSeed = Object.values(g.items).find(item => item.kind === "Seed" && item.id !== seed.id)!;
  g = command(g, { type: "MOVE_ITEM", itemId: otherSeed.id, destination: cellLocation(plotCell(g, "P02")!) });
  assert.equal(g.items[otherSeed.id].location.kind, "ground");
  assert.deepEqual(validateSave(saveEnvelope(g)), g);
  const occupied = command(g, { ...replant, plotId: "P02" });
  assert.deepEqual(occupied.items, g.items);
  assert.deepEqual(occupied.plots, g.plots);
  const before = g;
  g = command(g, replant);
  assert.notEqual(g.plots.P01.plant!.id, old.id);
  assert.equal(g.plots.P01.plant!.stage, "Seed");
  assert.equal(g.items[seed.id], undefined);
  assert.deepEqual(g.plots.P01.soil, before.plots.P01.soil);
  assert.deepEqual(g.harvestedSources, before.harvestedSources);
  assert.deepEqual(g.adeptalEnergy, before.adeptalEnergy);
  assert.equal(g.opening!.plantedPlantId, old.id);
  const expectedItems = structuredClone(before.items);
  delete expectedItems[seed.id];
  assert.deepEqual(g.items, expectedItems);
  assert.deepEqual(validateSave(saveEnvelope(g)), g);
  const stale = command(g, replant);
  assert.deepEqual(stale.items, g.items);
  assert.deepEqual(stale.plots, g.plots);
});
