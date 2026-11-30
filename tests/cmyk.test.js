// Pseudo-CMYK decomposition (src/cmyk.js), shared by Wave stripes and
// Flow Field. The decomposition is the stripes math: linear-light
// channel darknesses with partial GCR 0.7, the M boost, and the
// saturation scale — see cmyk.js for the fitting notes.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  channelDarkness, cmykWeights, cmykChannelPen, channelPen, penByHue,
  compensateColour,
} from '../src/cmyk.js';
import { getPenSet } from '../src/pens.js';

const bic = () => getPenSet('bic');
const eye = () => getPenSet('eyeye');

// Count how the sampler splits a colour over the 16 Bayer dither values.
function shares(r, g, b, pens = bic()) {
  const out = {};
  for (let k = 0; k < 16; k++) {
    const t = cmykChannelPen(r, g, b, pens, (k + 0.5) / 16).t;
    out[t] = (out[t] || 0) + 1;
  }
  return out;
}

test('channelDarkness: pure primaries give two channels, white none, black all four', () => {
  // Pure red (255,0,0): no cyan (R is full), full magenta + yellow, no black.
  assert.deepEqual(channelDarkness(255, 0, 0), { c: 0, m: 1, y: 1, k: 0 });
  assert.deepEqual(channelDarkness(0, 255, 0), { c: 1, m: 0, y: 1, k: 0 });
  assert.deepEqual(channelDarkness(0, 0, 255), { c: 1, m: 1, y: 0, k: 0 });
  assert.deepEqual(channelDarkness(255, 255, 255), { c: 0, m: 0, y: 0, k: 0 });
  // Black: partial GCR 0.7 — K is the largest single channel (0.70),
  // but the three colour channels together still outweigh it (0.30 +
  // 0.37 + 0.30), which is why Flow Field guards neutrals separately.
  const black = channelDarkness(0, 0, 0);
  assert.ok(Math.abs(black.k - 0.7) < 1e-9, `black k ${black.k}`);
  assert.ok(black.c > 0.2 && black.m > 0.2 && black.y > 0.2, `black cmy ${JSON.stringify(black)}`);
  assert.ok(black.c + black.m + black.y > black.k, 'colour channels outweigh K for black');
});

test('channelDarkness: monochrome is black only, full GCR', () => {
  // K is the minimum channel darkness (the darkest channel's complement).
  const w = channelDarkness(200, 100, 50, true);
  assert.equal(w.c, 0, 'mono c is 0');
  assert.equal(w.m, 0, 'mono m is 0');
  assert.equal(w.y, 0, 'mono y is 0');
  assert.ok(w.k > 0.4 && w.k < 0.45, `mono k ${w.k}`);
});

test('cmykWeights: orange is magenta+yellow, salmon magenta+yellow, teal cyan-led', () => {
  const orange = cmykWeights(230, 120, 40);
  assert.ok(orange.m > 0.9, `orange m ${orange.m}`);
  assert.ok(orange.y > 0.7, `orange y ${orange.y}`);
  assert.ok(orange.c < 0.1, `orange c ${orange.c}`);
  assert.ok(orange.k < 0.2, `orange k ${orange.k}`);
  const salmon = cmykWeights(240, 140, 120);
  assert.ok(salmon.m > 0.7 && salmon.y > 0.5, `salmon ${JSON.stringify(salmon)}`);
  assert.ok(salmon.c < 0.1, `salmon c ${salmon.c}`);
  const teal = cmykWeights(0, 170, 170);
  assert.ok(teal.c > teal.m && teal.c > teal.y, `teal cyan-led ${JSON.stringify(teal)}`);
  const sky = cmykWeights(120, 190, 230);
  assert.ok(sky.c > 0.7 && sky.c > sky.m, `sky cyan-led ${JSON.stringify(sky)}`);
});

test('cmykWeights: neutrals are black only (saturation guard)', () => {
  // Without the guard, grey 128 would sample 3 sky / 3 pink / 3 lime /
  // 7 black over the Bayer draws — coloured speckles in a neutral area.
  // With it, C/M/Y are scaled to zero and only K remains.
  const grey = cmykWeights(128, 128, 128);
  assert.equal(grey.c, 0, 'grey c is 0');
  assert.equal(grey.m, 0, 'grey m is 0');
  assert.equal(grey.y, 0, 'grey y is 0');
  assert.ok(grey.k > 0.54 && grey.k < 0.56, `grey k ${grey.k}`);
  const dark = cmykWeights(60, 60, 60);
  assert.equal(dark.c, 0, 'dark grey c is 0');
  assert.equal(dark.m, 0, 'dark grey m is 0');
  assert.equal(dark.y, 0, 'dark grey y is 0');
  assert.ok(dark.k > 0.66 && dark.k < 0.68, `dark grey k ${dark.k}`);
  assert.deepEqual(cmykWeights(0, 0, 0), { c: 0, m: 0, y: 0, k: 0.7 });
  assert.deepEqual(cmykWeights(255, 255, 255), { c: 0, m: 0, y: 0, k: 0 });
  // Pastels keep a reduced colour share, not zero: pastel pink still
  // has magenta/yellow weight, just less than a saturated pink.
  const pastel = cmykWeights(240, 200, 210);
  assert.ok(pastel.m > 0 && pastel.m < 0.2, `pastel m ${pastel.m}`);
  assert.ok(pastel.k > 0, `pastel k ${pastel.k}`);
});

test('channelPen: C never red/pink/black, M only pink/violet, Y red-or-lime, K black', () => {
  const pens = bic();
  for (let h = 0; h < 360; h += 15) {
    const rad = h * Math.PI / 180;
    const r = 200, g = Math.round(60 + 140 * Math.abs(Math.sin(rad))), b = Math.round(60 + 140 * Math.abs(Math.cos(rad)));
    const c = channelPen(0, r, g, b, pens, 0.5);
    assert.ok(c.hue >= 60 && c.hue <= 300, `C pen hue ${c.hue} for h=${h}`);
    assert.notEqual(c.t, 'T0', `C never black, h=${h}`);
    const m = channelPen(1, r, g, b, pens, 0.5);
    assert.ok(m.t === 'T2' || m.t === 'T7', `M is pink/violet, got ${m.t} h=${h}`);
    assert.equal(channelPen(3, r, g, b, pens, 0.5).t, 'T0', 'K is black');
  }
  // C picks by hue: teal -> turquoise, sky -> sky, green -> turquoise.
  assert.equal(channelPen(0, 0, 170, 170, pens, 0.5).t, 'T5', 'teal C is turquoise');
  assert.equal(channelPen(0, 120, 190, 230, pens, 0.5).t, 'T3', 'sky C is sky');
  // Y: warm -> red, cool -> lime.
  assert.equal(channelPen(2, 230, 120, 40, pens, 0.5).t, 'T1', 'orange Y is red');
  assert.equal(channelPen(2, 120, 190, 230, pens, 0.5).t, 'T4', 'sky Y is lime');
  // M: red hues -> pink, blue hues -> violet.
  assert.equal(channelPen(1, 228, 46, 42, pens, 0.5).t, 'T2', 'red M is pink');
  assert.equal(channelPen(1, 120, 190, 230, pens, 0.5).t, 'T7', 'sky M is violet');
});

test('channelPen: EYEYE black is never the C pen (hue-270 cap bug)', () => {
  // EYEYE black (#111012) has a meaningless hue of 270 deg from a 1-2
  // unit blue tint; without the pens[0] exclusion it ties with green
  // for orange hues and wins the C pen. Green (145 deg) is the right
  // cool pen there.
  assert.equal(channelPen(0, 243, 127, 49, eye(), 0.5).t, 'T4', 'EYEYE orange C is green');
  assert.equal(penByHue(eye(), 5).t, 'T1', 'EYEYE hue 5 is red');
  assert.equal(penByHue(eye(), 120).t, 'T4', 'EYEYE hue 120 is green');
});

test('cmykChannelPen: orange and salmon split pink/red, grey/white are black', () => {
  const orange = shares(230, 120, 40);
  assert.ok((orange.T2 || 0) >= 6, `orange pink share ${JSON.stringify(orange)}`);
  assert.ok((orange.T1 || 0) >= 5, `orange red share ${JSON.stringify(orange)}`);
  assert.ok((orange.T0 || 0) <= 2, `orange black share ${JSON.stringify(orange)}`);
  const salmon = shares(240, 140, 120);
  assert.ok((salmon.T2 || 0) >= 6, `salmon pink share ${JSON.stringify(salmon)}`);
  assert.ok((salmon.T1 || 0) >= 4, `salmon red share ${JSON.stringify(salmon)}`);
  assert.deepEqual(shares(128, 128, 128), { T0: 16 }, 'grey is all black');
  assert.deepEqual(shares(255, 255, 255), { T0: 16 }, 'white falls back to black');
  // Sky is cyan-led with a violet minority (the M channel), never lime-led.
  const sky = shares(120, 190, 230);
  assert.ok((sky.T3 || 0) + (sky.T5 || 0) >= 6, `sky cyan pens ${JSON.stringify(sky)}`);
  assert.ok((sky.T7 || 0) >= 2, `sky violet share ${JSON.stringify(sky)}`);
});

test('cmykChannelPen is deterministic in the dither value', () => {
  const pens = bic();
  for (const dt of [0, 0.3, 0.7, 0.99]) {
    assert.equal(
      cmykChannelPen(230, 120, 40, pens, dt).t,
      cmykChannelPen(230, 120, 40, pens, dt).t,
      `same dither, same pen dt=${dt}`);
  }
});

test('compensateColour matches the old stripes per-pixel compensation', () => {
  // Achromatic colours are untouched (scale 1); saturated mid-tones are
  // brightened in linear light, never darkened.
  assert.deepEqual(compensateColour(128, 128, 128, 'bic'), [128, 128, 128]);
  const [r, g, b] = compensateColour(230, 120, 40, 'bic');
  assert.ok(r >= 230 && g >= 120 && b >= 40, `comp never darkens: ${r},${g},${b}`);
  assert.ok(r <= 255 && g <= 255 && b <= 255, 'comp clamps to 255');
});
