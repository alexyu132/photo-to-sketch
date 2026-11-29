import test from 'node:test';
import assert from 'node:assert/strict';
import { gaussBlur, bilinear, traceLine } from '../src/image.js';

test('gaussBlur leaves a constant field unchanged', () => {
  const src = new Float32Array(25).fill(7);
  const out = gaussBlur(src, 5, 5, 1.5);
  for (const v of out) assert.ok(Math.abs(v - 7) < 1e-5, `v=${v}`);
});

test('gaussBlur spreads an impulse symmetrically and preserves sum', () => {
  const src = new Float32Array(81);
  src[4 * 9 + 4] = 81; // centre impulse in a 9x9 field
  const out = gaussBlur(src, 9, 9, 1);
  let sum = 0;
  for (const v of out) sum += v;
  assert.ok(Math.abs(sum - 81) < 1e-3, `sum=${sum}`);
  assert.ok(out[4 * 9 + 4] < 81 && out[4 * 9 + 4] > 5, `peak lowered to ${out[4 * 9 + 4]}`);
  assert.ok(Math.abs(out[4 * 9 + 3] - out[4 * 9 + 5]) < 1e-6, 'symmetric in x');
  assert.ok(Math.abs(out[3 * 9 + 4] - out[5 * 9 + 4]) < 1e-6, 'symmetric in y');
  assert.ok(out[4 * 9 + 3] > out[4 * 9 + 2], 'falls off with distance');
});

test('bilinear samples corners, centre, and clamps outside', () => {
  const arr = new Float32Array([0, 10, 20, 30]); // 2x2
  assert.equal(bilinear(arr, 2, 2, 0, 0), 0);
  assert.equal(bilinear(arr, 2, 2, 1, 0), 10);
  assert.equal(bilinear(arr, 2, 2, 0, 1), 20);
  assert.equal(bilinear(arr, 2, 2, 1, 1), 30);
  assert.equal(bilinear(arr, 2, 2, 0.5, 0.5), 15);
  assert.equal(bilinear(arr, 2, 2, 5, 5), 30); // clamped to corner
  assert.equal(bilinear(arr, 2, 2, -3, -3), 0);
});

test('traceLine follows a uniform angle field in a straight line', () => {
  const W = 40, H = 40;
  const ang = new Float32Array(W * H).fill(0); // due east
  const pts = traceLine(ang, W, H, 20, 20, 2, 10, null, 0);
  assert.ok(pts.length > 5, `length ${pts.length}`);
  for (const p of pts) assert.ok(Math.abs(p[1] - 20) < 1e-9, `y=${p[1]}`);
  assert.ok(pts[0][0] < 20 && pts[pts.length - 1][0] > 20, 'goes both ways');
});

test('traceLine stops where darkness falls below the threshold', () => {
  const W = 40, H = 40;
  const ang = new Float32Array(W * H).fill(0);
  const dark = new Float32Array(W * H);
  for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) dark[y * W + x] = x < 20 ? 1 : 0;
  const pts = traceLine(ang, W, H, 10, 20, 2, 50, dark, 0.5);
  assert.ok(pts.every((p) => p[0] < 22), 'never crosses into the dark<0.5 half');
  assert.ok(pts.length > 3);
});
