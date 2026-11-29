import test from 'node:test';
import assert from 'node:assert/strict';
import {
  simplify, rdp, chaikinPass, smoothFlowLine, pathLen, thinSine,
  orderNN, mergeStrokes,
} from '../src/geometry.js';

const line = (n) => Array.from({ length: n }, (_, i) => [i, 0]);

test('pathLen sums segment lengths', () => {
  assert.equal(pathLen([[0, 0], [3, 4]]), 5);
  assert.equal(pathLen([[0, 0]]), 0);
  assert.equal(pathLen([[0, 0], [1, 0], [1, 1], [0, 1]]), 3);
});

test('simplify drops points closer than minDist, keeps endpoints', () => {
  const pts = [[0, 0], [0.5, 0], [1, 0], [5, 0], [5.5, 0], [10, 0]];
  assert.deepEqual(simplify(pts, 2), [[0, 0], [5, 0], [10, 0]]);
  assert.deepEqual(simplify([[0, 0], [1, 1]], 1), [[0, 0], [1, 1]]);
  assert.deepEqual(simplify([[0, 0]], 1), [[0, 0]]);
});

test('rdp collapses collinear runs but keeps a corner', () => {
  assert.deepEqual(rdp(line(11), 0.5), [[0, 0], [10, 0]]);
  const corner = [[0, 0], [5, 0], [10, 0], [10, 5], [10, 10]];
  const out = rdp(corner, 0.5);
  assert.deepEqual(out, [[0, 0], [10, 0], [10, 10]]);
  // A staircase within eps collapses; a bump above eps survives.
  const bump = [[0, 0], [5, 0], [5, 2], [10, 0]];
  assert.equal(rdp(bump, 0.5).length, 4);
  assert.equal(rdp(bump, 3).length, 2);
});

test('chaikinPass inserts quarter points and keeps endpoints', () => {
  const out = chaikinPass([[0, 0], [10, 0], [10, 10]]);
  assert.deepEqual(out[0], [0, 0]);
  assert.deepEqual(out[out.length - 1], [10, 10]);
  assert.equal(out.length, 6); // 1 + 2 per segment + 1
  assert.deepEqual(out[1], [2.5, 0]);
  assert.deepEqual(out[2], [7.5, 0]);
});

test('smoothFlowLine smooths gentle stretches but keeps sharp corners', () => {
  // Gentle curve: Chaikin output is longer than the input.
  const gentle = [[0, 0], [5, 1], [10, 0], [15, -1], [20, 0]];
  assert.ok(smoothFlowLine(gentle).length > gentle.length);
  // Hard 90-degree corner stays a hard corner: the corner point survives.
  const corner = [[0, 0], [10, 0], [10, 0.1], [10, 10]];
  const out = smoothFlowLine(corner);
  assert.ok(out.some((p) => p[0] === 10 && Math.abs(p[1]) < 0.2), 'corner kept');
});

test('thinSine keeps peaks/troughs and thins flats', () => {
  const pts = [];
  for (let i = 0; i <= 40; i++) pts.push([i, Math.sin(i * Math.PI / 5) * 5]);
  const out = thinSine(pts, false, 4);
  assert.ok(out.length < pts.length, `${out.length} < ${pts.length}`);
  assert.deepEqual(out[0], pts[0]);
  assert.deepEqual(out[out.length - 1], pts[pts.length - 1]);
  // Peaks survive: a point near y=+5 and one near y=-5 remain.
  assert.ok(out.some((p) => p[1] > 4.5));
  assert.ok(out.some((p) => p[1] < -4.5));
});

test('orderNN visits every path once, starting from the first', () => {
  const pen = { t: 'T0' };
  const a = { pts: [[0, 0], [1, 0]], pen };
  const b = { pts: [[100, 100], [101, 100]], pen };
  const c = { pts: [[2, 0], [3, 0]], pen };
  const out = orderNN([a, b, c]);
  assert.equal(out.length, 3);
  assert.equal(out[0], a);
  // c is adjacent to a, so it comes before the far-away b.
  assert.equal(out[1], c);
  assert.equal(out[2], b);
  assert.deepEqual(out[1].pts[0], [2, 0]);
});

test('orderNN reverses a path when its far end is closer', () => {
  const pen = { t: 'T0' };
  const a = { pts: [[0, 0], [10, 0]], pen };
  const b = { pts: [[11, 0], [20, 0]], pen };
  const c = { pts: [[30, 0], [21, 0]], pen }; // far end (21,0) is nearer
  const out = orderNN([a, b, c]);
  assert.equal(out[2], c);
  assert.deepEqual(out[2].pts[0], [21, 0]); // reversed
});

test('mergeStrokes joins touching endpoints, never far ones', () => {
  const pen = { t: 'T0' };
  const a = { pts: [[0, 0], [10, 0]], pen };
  const b = { pts: [[10.05, 0], [20, 0]], pen }; // within tol
  const c = { pts: [[50, 50], [60, 50]], pen }; // far away
  const out = mergeStrokes([a, b, c], 0.5);
  assert.equal(out.length, 2);
  assert.equal(out[0].pts.length, 3); // joined a+b (shared point deduped)
  assert.deepEqual(out[1].pts, c.pts); // far path untouched (new wrapper object)
});

test('mergeStrokes does not merge across the contour flag', () => {
  const pen = { t: 'T0' };
  const a = { pts: [[0, 0], [10, 0]], pen };
  const b = { pts: [[10.05, 0], [20, 0]], pen, contour: true };
  const out = mergeStrokes([a, b], 0.5);
  assert.equal(out.length, 2);
});
