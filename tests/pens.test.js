import test from 'node:test';
import assert from 'node:assert/strict';
import { PALETTES, getPenSet, nearestPen, blendPen, bayerDither } from '../src/pens.js';

test('BIC palette hexes match the sampled cap colours', () => {
  const hexes = PALETTES.bic.map((p) => p.hex);
  assert.deepEqual(hexes, [
    '#2c2d30', '#e42e2a', '#c65a93', '#08b1dc',
    '#7bae44', '#0497bd', '#2d4e9e', '#533c94',
  ]);
  assert.deepEqual(PALETTES.bic.map((p) => p.t),
    ['T0', 'T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7']);
});

test('EYEYE palette hexes match the sampled swatch colours', () => {
  const hexes = PALETTES.eyeye.map((p) => p.hex);
  assert.deepEqual(hexes, [
    '#111012', '#ad1b1d', '#e33585', '#1b90d2',
    '#139248', '#f37f31', '#1147bc', '#361b75',
  ]);
});

test('BIC pens carry measured preview colours; EYEYE does not yet', () => {
  assert.ok(PALETTES.bic.every((p) => p.previewHex), 'BIC has previewHex');
  assert.ok(PALETTES.eyeye.every((p) => !p.previewHex), 'EYEYE has no previewHex yet');
  // Preview colours are lighter than cap colours (single translucent layer).
  for (const p of PALETTES.bic) {
    assert.ok(p.previewHex !== p.hex, `${p.t} preview differs from cap`);
  }
});

test('pen hues use the plotted colour when measured (sky vs turquoise)', () => {
  const bic = PALETTES.bic;
  const sky = bic[3], turq = bic[5];
  // Cap hues of sky and turquoise are both ~192 and indistinguishable;
  // the plotted hues are ~208 (sky) and ~182 (turquoise).
  assert.ok(Math.abs(sky.hue - 208) < 6, `sky plotted hue ${sky.hue}`);
  assert.ok(Math.abs(turq.hue - 182) < 6, `turquoise plotted hue ${turq.hue}`);
  assert.ok(sky.hue - turq.hue > 15, 'sky and turquoise hues are separable');
});

test('EYEYE orange and green hues are where they should be', () => {
  const e = PALETTES.eyeye;
  assert.ok(Math.abs(e[5].hue - 28) < 8, `orange hue ${e[5].hue}`);
  assert.ok(Math.abs(e[4].hue - 145) < 10, `green hue ${e[4].hue}`);
});

test('nearestPen matches obvious colours in both sets', () => {
  const bic = getPenSet('bic'), eye = getPenSet('eyeye');
  assert.equal(nearestPen(bic, 20, 20, 20, true).t, 'T0'); // near-black
  assert.equal(nearestPen(bic, 228, 46, 42, true).t, 'T1'); // cap red
  assert.equal(nearestPen(bic, 8, 177, 220, true).t, 'T3'); // cap sky
  assert.equal(nearestPen(bic, 123, 174, 68, true).t, 'T4'); // cap lime
  assert.equal(nearestPen(eye, 243, 127, 49, true).t, 'T5'); // cap orange
  assert.equal(nearestPen(eye, 19, 146, 72, true).t, 'T4'); // cap green
  assert.equal(nearestPen(eye, 17, 16, 18, true).t, 'T0'); // near-black
});

test('nearestPen with colour off always returns black (T0)', () => {
  const bic = getPenSet('bic');
  assert.equal(nearestPen(bic, 228, 46, 42, false).t, 'T0');
  assert.equal(nearestPen(bic, 8, 177, 220, false).t, 'T0');
});

test('getPenSet falls back to BIC for unknown names', () => {
  assert.equal(getPenSet('nope'), PALETTES.bic);
  assert.equal(getPenSet('eyeye'), PALETTES.eyeye);
});

// Flow-field blending (blendPen): a colour between two pens interleaves
// them by dither value; a clear pen colour or a muted/grey colour never
// flips, whatever the dither.
test('blendPen: a solid pen colour never blends', () => {
  const bic = getPenSet('bic');
  for (const dt of [0, 0.25, 0.5, 0.75, 0.99]) {
    assert.equal(blendPen(bic, 228, 46, 42, dt).t, 'T1', `red dt=${dt}`);
    assert.equal(blendPen(bic, 8, 177, 220, dt).t, 'T3', `sky dt=${dt}`);
  }
});

test('blendPen: grey and muted colours never blend (chroma guard)', () => {
  const bic = getPenSet('bic');
  for (const dt of [0, 0.5, 0.99]) {
    assert.equal(blendPen(bic, 128, 128, 128, dt).t, 'T5', `grey dt=${dt}`);
    assert.equal(blendPen(bic, 205, 180, 140, dt).t, 'T4', `tan wall dt=${dt}`);
  }
});

test('blendPen: an exactly-between colour splits ~50/50 across dither values', () => {
  const bic = getPenSet('bic');
  // Salmon (240,140,120) sits between pink (best) and red at ratio 1.06,
  // so p ≈ 0.44: dither 0 must pick the second pen, dither ~1 the best.
  assert.equal(blendPen(bic, 240, 140, 120, 0).t, 'T1', 'salmon dt=0 -> red');
  assert.equal(blendPen(bic, 240, 140, 120, 0.99).t, 'T2', 'salmon dt=0.99 -> pink');
  let second = 0;
  for (let k = 0; k < 16; k++) {
    if (blendPen(bic, 240, 140, 120, (k + 0.5) / 16).t === 'T1') second++;
  }
  assert.ok(second >= 5 && second <= 10, `salmon second-pen count ${second}/16`);
  // Dark blue (20,30,120) is between violet (best) and blue at ratio 1.03.
  assert.equal(blendPen(bic, 20, 30, 120, 0).t, 'T6', 'dark blue dt=0 -> blue');
  assert.equal(blendPen(bic, 20, 30, 120, 0.99).t, 'T7', 'dark blue dt=0.99 -> violet');
});

test('blendPen: a colour just outside the blend zone never flips', () => {
  const bic = getPenSet('bic');
  // Teal (ratio 1.78) and dusty rose (ratio 1.62) are clearly one pen.
  for (const dt of [0, 0.5, 0.99]) {
    assert.equal(blendPen(bic, 0, 160, 170, dt).t, 'T5', `teal dt=${dt}`);
    assert.equal(blendPen(bic, 200, 130, 140, dt).t, 'T2', `dusty rose dt=${dt}`);
  }
});

test('blendPen: dark violet can blend black with violet (low rate)', () => {
  const bic = getPenSet('bic');
  // Ratio 1.31, just inside the 1.35 zone: p ≈ 0.06, so only a very low
  // dither flips — black stays dominant, a few violet strokes appear.
  assert.equal(blendPen(bic, 60, 0, 80, 0).t, 'T7', 'dark violet dt=0 -> violet');
  assert.equal(blendPen(bic, 60, 0, 80, 0.99).t, 'T0', 'dark violet dt=0.99 -> black');
});

test('bayerDither is deterministic, varies within a 16px cell, repeats every 16px', () => {
  for (const [x, y] of [[0, 0], [4, 0], [0, 4], [7, 11], [100, 60]]) {
    const v = bayerDither(x, y);
    assert.ok(v >= 0 && v < 1, `dither ${v} in [0,1)`);
    assert.equal(bayerDither(x, y), v, 'same position, same value');
    assert.equal(bayerDither(x + 16, y), v, 'repeats every 16px in x');
    assert.equal(bayerDither(x, y + 16), v, 'repeats every 16px in y');
  }
  assert.notEqual(bayerDither(0, 0), bayerDither(4, 0), 'varies across the cell');
});
