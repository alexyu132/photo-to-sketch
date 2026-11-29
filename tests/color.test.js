import test from 'node:test';
import assert from 'node:assert/strict';
import { hexRgb, srgbToLin, linToSrgb, rgbToOklab, rgbHue, rgbHueSat } from '../src/color.js';

test('hexRgb parses 6-digit hex', () => {
  assert.deepEqual(hexRgb('#2c2d30'), [44, 45, 48]);
  assert.deepEqual(hexRgb('#e42e2a'), [228, 46, 42]);
  assert.deepEqual(hexRgb('#ffffff'), [255, 255, 255]);
});

test('srgbToLin / linToSrgb round-trip', () => {
  for (const c of [0, 1, 18, 128, 200, 255]) {
    assert.ok(Math.abs(linToSrgb(srgbToLin(c)) - c) < 0.5, `round-trip ${c}`);
  }
  assert.ok(Math.abs(srgbToLin(0)) < 1e-12);
  assert.ok(Math.abs(srgbToLin(255) - 1) < 1e-9);
});

test('rgbToOklab known values', () => {
  const [Lw] = rgbToOklab(255, 255, 255);
  const [Lb] = rgbToOklab(0, 0, 0);
  assert.ok(Lw > 0.999 && Lw <= 1.001, `white L=${Lw}`);
  assert.ok(Math.abs(Lb) < 1e-9, `black L=${Lb}`);
  // Mid grey sits near L 0.6 in OKLab (perceptual lightness).
  const [Lg] = rgbToOklab(128, 128, 128);
  assert.ok(Lg > 0.55 && Lg < 0.65, `grey L=${Lg}`);
  // A chromatic colour has non-zero a/b.
  const [, ar, br] = rgbToOklab(228, 46, 42);
  assert.ok(Math.hypot(ar, br) > 0.1, `red chroma ${Math.hypot(ar, br)}`);
  // White is achromatic.
  const [, aw, bw] = rgbToOklab(255, 255, 255);
  assert.ok(Math.hypot(aw, bw) < 1e-6);
});

test('rgbHue primary hues', () => {
  assert.ok(Math.abs(rgbHue([255, 0, 0]) - 0) < 1e-9);
  assert.ok(Math.abs(rgbHue([0, 255, 0]) - 120) < 1e-9);
  assert.ok(Math.abs(rgbHue([0, 0, 255]) - 240) < 1e-9);
  assert.ok(Math.abs(rgbHue([255, 255, 0]) - 60) < 1e-9);
  assert.equal(rgbHue([128, 128, 128]), 0); // achromatic
  assert.ok(Math.abs(rgbHue([255, 165, 0]) - 38.8) < 0.5); // orange ~39
});

test('rgbHueSat returns hue, saturation, max/min/delta', () => {
  const s = rgbHueSat(220, 40, 35);
  assert.ok(Math.abs(s.hue - 1.6) < 0.5, `hue ${s.hue}`);
  assert.ok(s.sat > 0.8 && s.sat <= 1, `sat ${s.sat}`);
  assert.equal(s.mx, 220);
  assert.equal(s.mn, 35);
  assert.equal(s.d, 185);
  const grey = rgbHueSat(100, 100, 100);
  assert.equal(grey.sat, 0);
  assert.equal(grey.d, 0);
});
