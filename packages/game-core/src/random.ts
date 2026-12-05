/** Preserve the xorshift32 sequence and its explicit unsigned state. */
export function nextRandom(state: { randomState: number }): number {
  let x = state.randomState >>> 0;
  x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
  state.randomState = x >>> 0;
  return state.randomState / 0x100000000;
}
