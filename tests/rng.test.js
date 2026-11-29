import test from 'node:test';
import assert from 'node:assert/strict';
import { createRng, DEFAULT_SEED } from '../src/rng.js';

test('createRng is deterministic for a seed and differs across seeds', () => {
  const a = createRng(123), b = createRng(123), c = createRng(124);
  const seqA = [a(), a(), a()], seqB = [b(), b(), b()];
  assert.deepEqual(seqA, seqB);
  assert.notDeepEqual(seqA, [c(), c(), c()]);
  for (const v of seqA) assert.ok(v >= 0 && v < 1);
});

test('default seed is the original pSeed (1234567)', () => {
  assert.equal(DEFAULT_SEED, 1234567);
  const rng = createRng();
  const first = rng();
  // First LCG output for seed 1234567.
  const expected = (((1234567 * 1664525 + 1013904223) >>> 0) / 4294967296);
  assert.ok(Math.abs(first - expected) < 1e-12);
});
