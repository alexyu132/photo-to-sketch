// Seeded RNG for the samplers. The original used one module-level LCG
// (`pSeed`, default 1234567) that only "New variation" reseeds; this keeps
// the same generator and default seed, as a factory so tests and the
// converter can each own one.

export const DEFAULT_SEED = 1234567;

export function createRng(seed = DEFAULT_SEED) {
  let s = seed >>> 0;
  return function rng() {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
