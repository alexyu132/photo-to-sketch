import test from 'node:test';
import assert from 'node:assert/strict';
import { PALETTES, getPenSet, nearestPen, bayerDither } from '../src/pens.js';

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
