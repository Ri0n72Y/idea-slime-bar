import {
  U2_CONFIG, TREE_BASE, LEAF_TEMPLATE, FRUIT_TEMPLATE, ROOT_PREFERENCE,
  zeros, vectorSum, type Vector,
} from "./config.ts";
import { BALANCE } from "./balance.ts";
import { advanceSustained, newReactionState, reactGrowth, reproductiveMass, type ReactionState } from "./reactions.ts";

export type TreeStage = "Seed" | "Seedling" | "Sapling";
export type LeafStage = "SmallLeaf" | "LargeLeaf" | "FibrousLeaf";
export type FruitStage = "FlowerBud" | "Flower" | "GreenFruit" | "MatureFruit";

export type Fruit = {
  fruitId?: string;
  stage: FruitStage;
  free: Vector; // E_free: G only, the single consumable reproductive account
  reaction: ReactionState;
  baseAffinity: Vector;
  lockedAffinity: Vector | null;
  stageStart: Vector; // read-only origin snapshot for 12G/40G affinity plasticity
};
export type Leaf = {
  id: string;
  stage: LeafStage;
  growth: Vector;
  baseAffinity: Vector;
  fruit: Fruit | null;
};
export type Tree = {
  id: string;
  stage: TreeStage;
  treeGrowth: Vector;
  treeBaseAffinity: Vector;
  reserve: Vector; // V, only Sapling has reserve
  budGrowth: Vector | null;
  leaves: Leaf[];
  nextLeafId: number;
};
export type GardenPlot = { id: string; open: boolean; soil: Vector; plant: Tree | null };

export type NightLedger = {
  soilEvaporatedV: number;
  rootAbsorbedV: number;
  reserveConsumedV: number;
  directTreeConvertedV: number;
  organConsumedV: number;
  newTreeGrowthG: number;
  newOrganGrowthG: number;
  leafEnvironmentalLossV: number;
  windNetGrowthG: number;
  ballDecayedV: number;
};
export const newLedger = (): NightLedger => ({
  soilEvaporatedV: 0, rootAbsorbedV: 0, reserveConsumedV: 0,
  directTreeConvertedV: 0, organConsumedV: 0,
  newTreeGrowthG: 0, newOrganGrowthG: 0, leafEnvironmentalLossV: 0,
  windNetGrowthG: 0, ballDecayedV: 0,
});

export function newTree(plantId: string): Tree {
  return { id: plantId, stage: "Seed", treeGrowth: zeros(), treeBaseAffinity: [...TREE_BASE],
    reserve: zeros(), budGrowth: null, leaves: [], nextLeafId: 1 };
}

function effectiveAffinity(base: Vector, growth: Vector): Vector {
  const total = vectorSum(growth);
  return base.map((x, i) => x + (total > 0 ? growth[i] / total : 0)) as Vector;
}
function inherit(template: Vector, actual: Vector, parentBase: Vector): Vector {
  return template.map((x, i) => x + BALANCE.growth.inheritanceWeight * (actual[i] - parentBase[i])) as Vector;
}
function sigmoid(x: number) { return 1 / (1 + Math.exp(-x)); }
function reserveGrowthFactor(value: number): number {
  const { reserveCurveMidpointV: mid, reserveCurveWidthV: width } = BALANCE.growth;
  const lo = sigmoid(-mid / width);
  const hi = sigmoid((U2_CONFIG.reserveCapacityV - mid) / width);
  return Math.max(0, Math.min(1, (sigmoid((value - mid) / width) - lo) / (hi - lo)));
}
function rootReserveFactor(r: number): number {
  const { rootReserveSoftStartV: start, rootReserveSpanV: span } = BALANCE.growth;
  if (r <= start) return 1;
  if (r >= U2_CONFIG.reserveCapacityV) return 0;
  return Math.log(1 + (U2_CONFIG.reserveCapacityV - r) / span) / Math.log(2);
}
function rootCap(stage: TreeStage) { return BALANCE.growth.rootCap[stage]; }

/** One explicit model hour: soil retention, one root budget, reserve budget and organ events. */
export function advancePlotOneUH(plot: GardenPlot, hour: number, random: () => number,
  events: string[], ledger: NightLedger): void {
  if (!plot.open) return;
  for (let i = 0; i < 7; i++) {
    const before = plot.soil[i];
    plot.soil[i] *= U2_CONFIG.soilRetentionPerUH;
    ledger.soilEvaporatedV += before - plot.soil[i];
  }
  const tree = plot.plant;
  if (!tree) return;

  const soilTotal = vectorSum(plot.soil);
  const stageCap = rootCap(tree.stage);
  const reserveTotal = vectorSum(tree.reserve);
  const rootBudget = stageCap * Math.log(1 + soilTotal / BALANCE.growth.rootSoilScaleV) /
    Math.log(BALANCE.growth.rootBudgetLogBase) *
    (tree.stage === "Sapling" ? rootReserveFactor(reserveTotal) : 1);
  const candidates = plot.soil.map((v, i) => Math.min(
    v * ROOT_PREFERENCE[i], stageCap * BALANCE.growth.rootChannelShare * tree.treeBaseAffinity[i],
  )) as Vector;
  const candidateSum = vectorSum(candidates);
  const scaleByRoot = candidateSum > 0 ? Math.min(1, rootBudget / candidateSum) : 0;
  const wouldAbsorb = candidateSum * scaleByRoot;
  const capacityLeft = tree.stage === "Sapling" ? Math.max(0, U2_CONFIG.reserveCapacityV - reserveTotal) : Infinity;
  const capacityScale = wouldAbsorb > 0 ? Math.min(1, capacityLeft / wouldAbsorb) : 1;
  const absorption = candidates.map(x => x * scaleByRoot * capacityScale) as Vector;
  for (let i = 0; i < 7; i++) {
    plot.soil[i] = Math.max(0, plot.soil[i] - absorption[i]);
    ledger.rootAbsorbedV += absorption[i];
    if (tree.stage === "Sapling") tree.reserve[i] += absorption[i];
    else {
      tree.treeGrowth[i] += absorption[i]; // Seed/Seedling: 1 V -> 1 G, no reserve
      ledger.directTreeConvertedV += absorption[i];
      ledger.newTreeGrowthG += absorption[i];
    }
  }
  if (tree.stage === "Seed" && vectorSum(tree.treeGrowth) >= BALANCE.growth.seedlingThresholdG - 1e-8) {
    tree.stage = "Seedling";
    events.push(`${tree.id} 萌发：Seed → Seedling（${BALANCE.growth.seedlingThresholdG}G）`);
  }
  if (tree.stage === "Seedling" && vectorSum(tree.treeGrowth) >= BALANCE.growth.saplingThresholdG - 1e-8) {
    tree.stage = "Sapling";
    // One account transfer G→V, not a second copy of the 90G.
    tree.reserve = [...tree.treeGrowth];
    tree.treeGrowth = zeros();
    tree.budGrowth = zeros();
    events.push(`${tree.id} 成为幼树：Seedling → Sapling（${BALANCE.growth.saplingThresholdG}G），首芽出生`);
    return; // Threshold occurred in this hour; no second Sapling budget in the same step.
  }
  if (tree.stage !== "Sapling") return;

  // Continue already active one-hour reactions before this hour's new Growth.
  for (const leaf of tree.leaves) if (leaf.fruit?.stage === "MatureFruit") {
    advanceSustained(leaf.fruit.free, leaf.fruit.reaction, events);
  }

  const R = vectorSum(tree.reserve);
  const refBudget = U2_CONFIG.reserveBudgetVPerUH * reserveGrowthFactor(R);
  const treeAffinity = effectiveAffinity(tree.treeBaseAffinity, tree.treeGrowth);
  const budget = tree.reserve.map((v, i) => Math.min(v, refBudget / 7 * Math.max(0, treeAffinity[i]))) as Vector;
  const remaining = [...budget] as Vector;
  const growthAdded = new Map<Leaf, Vector>();

  // Existing leaves may outnumber the CURRENT maxLeaves after a config
  // change. Split a single hourly budget among the actual leaves; never
  // grant more than its full amount or reject a valid historical save.
  const leafBudgetShare = tree.leaves.length > 0
    ? Math.min(BALANCE.growth.leafBudgetShare, 1 / tree.leaves.length) : 0;
  for (const leaf of tree.leaves) {
    const leafAffinity = effectiveAffinity(leaf.baseAffinity, leaf.growth);
    const newFruitGrowth = zeros();
    // Every channel in this uh uses the SAME pre-input fruit mass and affinity.
    // Sequential per-element recomputation would make enrichment depend on element order.
    const fruit = leaf.fruit;
    const fruitMassAtStepStart = fruit ? reproductiveMass(fruit.free, fruit.reaction) : 0;
    const fruitAffinityAtStepStart = fruit
      ? (fruit.lockedAffinity ?? effectiveAffinity(fruit.baseAffinity,
        fruit.free.map((v, i) => Math.max(0, v - fruit.stageStart[i])) as Vector)) : null;
    const enrichmentAtStepStart = fruit?.stage === "MatureFruit"
      ? BALANCE.growth.matureEnrichmentScale * Math.max(0, Math.min(1,
          (BALANCE.growth.matureEnrichmentMassCeilingG - fruitMassAtStepStart) / BALANCE.growth.matureEnrichmentWindowG)) : 1;
    for (let i = 0; i < 7; i++) {
      const grant = budget[i] * leafBudgetShare * Math.min(1, Math.max(0, leafAffinity[i]));
      if (grant <= 0) continue;
      const fruitShare = fruit ? (fruit.stage === "MatureFruit" ? BALANCE.growth.matureFruitShare : BALANCE.growth.youngFruitShare) : 0;
      const fruitGrantV = grant * fruitShare;
      // The mature-fruit factor controls how much of its nominal 40% V share
      // is actually withdrawn. Unused V stays in this parent's budget and
      // flows to Tree/Bud, with no invented environmental loss (Lead M3).
      const fruitUsedV = fruitGrantV * enrichmentAtStepStart;
      const leafV = leaf.stage === "FibrousLeaf" ? 0 : grant - fruitGrantV;
      const actualV = leafV + fruitUsedV;
      remaining[i] -= actualV;
      ledger.organConsumedV += actualV;
      ledger.reserveConsumedV += actualV;
      if (leafV > 0) {
        const efficiency = leaf.stage === "LargeLeaf" ? BALANCE.growth.largeLeafEfficiency : 1;
        const gained = leafV * efficiency * leafAffinity[i];
        leaf.growth[i] += gained;
        ledger.newOrganGrowthG += gained;
        if (leaf.stage === "LargeLeaf") ledger.leafEnvironmentalLossV += leafV * BALANCE.growth.largeLeafEnvironmentalLoss;
      }
      if (fruitUsedV > 0 && fruit && fruitAffinityAtStepStart) {
        // Factor applied to actual V uptake above; do not apply it twice.
        const gained = fruitUsedV * fruitAffinityAtStepStart[i];
        fruit.free[i] += gained;
        newFruitGrowth[i] += gained;
        ledger.newOrganGrowthG += gained;
      }
    }
    if (leaf.fruit) growthAdded.set(leaf, newFruitGrowth);
  }

  for (let i = 0; i < 7; i++) {
    const gain = Math.max(0, remaining[i]);
    if (tree.budGrowth) tree.budGrowth[i] += gain;
    else tree.treeGrowth[i] += gain;
    ledger.newTreeGrowthG += gain;
    ledger.directTreeConvertedV += gain;
    ledger.reserveConsumedV += gain;
    tree.reserve[i] = Math.max(0, tree.reserve[i] - budget[i]);
  }

  // Threshold events are state transitions, not elapsed-hour shortcuts.
  if (tree.budGrowth && vectorSum(tree.budGrowth) >= BALANCE.growth.budThresholdG - 1e-8 && tree.leaves.length < BALANCE.growth.maxLeaves) {
    const inherited = inherit(LEAF_TEMPLATE, effectiveAffinity(tree.treeBaseAffinity, tree.treeGrowth), tree.treeBaseAffinity);
    // Bud has completed its own 20G threshold; a new leaf starts an independent Growth account.
    const growth = zeros();
    const leaf: Leaf = { id: `${tree.id}:leaf:${tree.nextLeafId++}`, stage: "SmallLeaf",
      growth, baseAffinity: inherited, fruit: null };
    tree.leaves.push(leaf);
    tree.budGrowth = null;
    events.push(`${leaf.id}：Bud → SmallLeaf（${BALANCE.growth.budThresholdG}G）`);
  }
  for (const leaf of tree.leaves) {
    if (leaf.stage === "SmallLeaf" && vectorSum(leaf.growth) >= BALANCE.growth.largeLeafThresholdG - 1e-8) {
      const eff = effectiveAffinity(leaf.baseAffinity, leaf.growth);
      const fruitBase = inherit(FRUIT_TEMPLATE, eff, leaf.baseAffinity);
      leaf.baseAffinity = eff;
      leaf.growth = zeros(); // Leaf-only reset; reproductive free is continuous.
      leaf.stage = "LargeLeaf";
      leaf.fruit = { stage: "FlowerBud", free: zeros(), reaction: newReactionState(),
        baseAffinity: fruitBase, lockedAffinity: null, stageStart: zeros() };
      events.push(`${leaf.id}：SmallLeaf → LargeLeaf + FlowerBud（${BALANCE.growth.largeLeafThresholdG}G）`);
    }
    const fruit = leaf.fruit;
    if (!fruit) continue;
    const mass = reproductiveMass(fruit.free, fruit.reaction);
    if (fruit.stage === "FlowerBud" && mass >= BALANCE.growth.flowerThresholdG - 1e-8) {
      fruit.baseAffinity = effectiveAffinity(fruit.baseAffinity,
        fruit.free.map((v, i) => Math.max(0, v - fruit.stageStart[i])) as Vector);
      fruit.stageStart = [...fruit.free];
      fruit.stage = "Flower";
      events.push(`${leaf.id}：FlowerBud → Flower（生殖累计${BALANCE.growth.flowerThresholdG}G）`);
    }
    if (fruit.stage === "Flower" && mass >= BALANCE.growth.greenFruitThresholdG - 1e-8) {
      fruit.baseAffinity = effectiveAffinity(fruit.baseAffinity,
        fruit.free.map((v, i) => Math.max(0, v - fruit.stageStart[i])) as Vector);
      fruit.lockedAffinity = [...fruit.baseAffinity];
      fruit.stageStart = [...fruit.free];
      fruit.stage = "GreenFruit";
      events.push(`${leaf.id}：Flower → GreenFruit（生殖累计${BALANCE.growth.greenFruitThresholdG}G）`);
    }
    if (fruit.stage === "GreenFruit" && mass >= BALANCE.growth.matureFruitThresholdG - 1e-8) {
      fruit.stage = "MatureFruit";
      leaf.stage = "FibrousLeaf";
      events.push(`${leaf.id}：GreenFruit → MatureFruit（生殖累计${BALANCE.growth.matureFruitThresholdG}G）`);
    }
    if (fruit.stage === "MatureFruit") {
      const before = reproductiveMass(fruit.free, fruit.reaction);
      ledger.windNetGrowthG += reactGrowth(fruit.free, fruit.reaction, growthAdded.get(leaf) ?? zeros(), events);
      if (reproductiveMass(fruit.free, fruit.reaction) < 0 || before < 0) throw new Error("Invalid reproductive mass");
    }
  }
  if (vectorSum(tree.treeGrowth) >= BALANCE.growth.treeCycleThresholdG - 1e-8) {
    tree.treeBaseAffinity = effectiveAffinity(tree.treeBaseAffinity, tree.treeGrowth);
    tree.treeGrowth = zeros();
    events.push(`${tree.id}：主干${BALANCE.growth.treeCycleThresholdG}G周期塑形`);
    if (tree.budGrowth === null && tree.leaves.length < BALANCE.growth.maxLeaves) {
      tree.budGrowth = zeros();
      events.push(`${tree.id}：Growth 周期出芽`);
    }
  }
  // Model-day 04:00, not a bonus roll whenever "end day" is clicked.
  if (hour % BALANCE.growth.budCheckPeriodUH === BALANCE.growth.budCheckHourUH && tree.budGrowth === null && tree.leaves.length < BALANCE.growth.maxLeaves) {
    const chances = BALANCE.growth.budChanceByLeafCount;
    if (random() < chances[tree.leaves.length]) {
      tree.budGrowth = zeros();
      events.push(`${tree.id}：${String(BALANCE.growth.budCheckHourUH).padStart(2, "0")}:00 模型日出芽`);
    }
  }
}