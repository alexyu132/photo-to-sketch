import test from 'node:test';
import assert from 'node:assert/strict';
import { pDist, pChaikin, pNnTour, pTwoOpt, pOrOpt, pFixLongJumps } from '../src/tour.js';
import { createRng } from '../src/rng.js';

function tourLen(tour) {
  let L = 0;
  for (let i = 1; i < tour.length; i++) L += pDist(tour[i], tour[i - 1]);
  return L;
}

function gridPts(n, seed = 42) {
  const rng = createRng(seed);
  return Array.from({ length: n }, () => [rng() * 118, rng() * 140]);
}

test('pNnTour visits every point exactly once, starting at pts[0]', () => {
  const pts = gridPts(50);
  const tour = pNnTour(pts);
  assert.equal(tour.length, 50);
  assert.equal(tour[0], pts[0]);
  assert.deepEqual([...tour].sort(), [...pts].sort());
});

test('pNnTour on two points is trivial', () => {
  assert.deepEqual(pNnTour([[1, 2]]), [[1, 2]]);
  assert.equal(pNnTour([[1, 2], [3, 4]]).length, 2);
});

test('pTwoOpt never lengthens a tour or drops points', () => {
  const pts = gridPts(60);
  const tour = pNnTour(pts);
  const before = tourLen(tour);
  const frozen = () => 0; // time frozen: full budget available
  const out = pTwoOpt(tour, 28, 1000, frozen);
  assert.equal(out.length, 60);
  assert.ok(tourLen(out) <= before + 1e-9, `${tourLen(out)} <= ${before}`);
  assert.deepEqual([...out].sort(), [...pts].sort());
});

test('pTwoOpt actually improves a crossed tour', () => {
  // A bowtie: NN order crosses in the middle; 2-opt must uncross it.
  const pts = [[0, 0], [10, 10], [10, 0], [0, 10], [5, 5]];
  const tour = [[0, 0], [10, 10], [10, 0], [0, 10], [5, 5]];
  const before = tourLen(tour);
  const out = pTwoOpt(tour.slice(), 10, 1000, () => 0);
  assert.ok(tourLen(out) < before, `${tourLen(out)} < ${before}`);
  assert.equal(out.length, 5);
});

test('pOrOpt never lengthens a tour or drops points', () => {
  const pts = gridPts(40);
  const tour = pNnTour(pts);
  const before = tourLen(tour);
  const out = pOrOpt(tour, 1000, () => 0);
  assert.equal(out.length, 40);
  assert.ok(tourLen(out) <= before + 1e-9);
  assert.deepEqual([...out].sort(), [...pts].sort());
});

test('pFixLongJumps shortens a tour with a long jump', () => {
  const pts = [[0, 0], [1, 0], [2, 0], [100, 100], [101, 100], [102, 100], [3, 0], [4, 0]];
  const tour = pts.slice();
  const before = tourLen(tour);
  const out = pFixLongJumps(tour, 14, 1000, () => 0);
  assert.ok(tourLen(out) < before, `${tourLen(out)} < ${before}`);
  assert.equal(out.length, pts.length);
});

test('pChaikin smooths without moving endpoints', () => {
  const pts = [[0, 0], [10, 0], [10, 10], [20, 10]];
  const out = pChaikin(pts, 1);
  assert.deepEqual(out[0], [0, 0]);
  assert.deepEqual(out[out.length - 1], [20, 10]);
  assert.equal(out.length, 8); // 1 + 2 per segment + 1
  assert.deepEqual(pChaikin(pts, 0), pts);
});
