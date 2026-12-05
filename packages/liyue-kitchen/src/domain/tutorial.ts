import { OPENING_SOURCE, sourceKey, type GameState } from "./game.ts";

/** Derived from real harvested material and completed cup orders, not day or a saved flag. */
export function hasDeliveredHomegrownJuice(state: GameState): boolean {
  const harvested = new Set(state.harvestedSources);
  const openingKey = sourceKey(OPENING_SOURCE);
  const delivered = new Set(Object.values(state.orders)
    .filter(order => order.state === "completed" && order.itemKind === "juice_cup")
    .flatMap(order => order.deliveredItemIds));
  return Object.values(state.juiceBatches ?? {}).some(batch => {
    const key = sourceKey(batch.source);
    return key !== openingKey && harvested.has(key) &&
      Object.entries(batch.delivered).some(([itemId, ml]) =>
        batch.cupMl > 0 && ml === batch.cupMl && delivered.has(itemId));
  });
}

export function openingTutorial(state: GameState) {
  if (!state.opening) return null;
  const planted = !!state.opening.plantedPlantId;
  const openingCup = !!state.opening.firstCupOrderId;
  const homegrown = hasDeliveredHomegrownJuice(state);
  return { planted, openingCup, homegrown, complete: planted && openingCup && homegrown };
}
