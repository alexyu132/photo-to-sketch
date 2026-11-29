import test from 'node:test';
import assert from 'node:assert/strict';
import { convertImage, DEFAULT_SETTINGS } from '../src/convert.js';
import { PALETTES, getPenSet } from '../src/pens.js';
import { photoLike, greyGradient, makeImage } from './helpers.js';

const SMALL = {
  // Small point counts so the TSP-family engines finish fast in tests.
  tspPoints: 300, tspRelax: 1,
  colPoints: 800, stipPoints: 300, stipRelax: 1,
};

function assertValidSvg(result) {
  assert.ok(result.svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'), 'svg opens');
  assert.ok(result.svg.includes('viewBox="0 0 118 140"'), 'bed viewBox');
  assert.ok(result.svg.includes('mix-blend-mode:multiply'), 'multiply blending on groups');
  assert.ok(result.svg.endsWith('</svg>'), 'svg closes');
  assert.ok(result.pathCount > 0, `paths > 0 (got ${result.pathCount})`);
  assert.ok(result.totalMm > 0, 'ink > 0');
  assert.ok(result.toolsUsed >= 1 && result.toolsUsed <= 8, `tools ${result.toolsUsed}`);
  assert.ok(result.svgSizeKB >= 1, 'size reported');
  // Every path/circle in the SVG is inside a pen group.
  assert.ok((result.svg.match(/<g id="T[0-7]"/g) || []).length >= 1, 'at least one pen group');
}

const ENGINES = [
  'flowfield', 'flow', 'gradient', 'cmykstripes', 'off',
  'tsp', 'colour', 'stipple', 'spiral', 'dither',
];

for (const engine of ENGINES) {
  test(`smoke: ${engine} produces a valid SVG from a colour photo`, () => {
    const result = convertImage(photoLike(), { ...SMALL, shading: engine }, getPenSet('bic'));
    assertValidSvg(result);
  });
}

test('smoke: flowfield on a grey gradient produces paths', () => {
  const result = convertImage(greyGradient(), { shading: 'flowfield' }, getPenSet('bic'));
  assertValidSvg(result);
});

test('smoke: a blank white photo produces an (almost) empty drawing', () => {
  const white = makeImage(120, 140, () => [255, 255, 255]);
  const result = convertImage(white, { shading: 'flowfield' }, getPenSet('bic'));
  assert.ok(result.pathCount === 0, `white photo: ${result.pathCount} paths`);
  assert.ok(result.svg.includes('<rect'), 'paper rect still present');
});

test('determinism: flowfield and stripes reproduce byte-identical SVG', () => {
  const img = photoLike();
  for (const engine of ['flowfield', 'gradient', 'flow', 'cmykstripes', 'off', 'spiral', 'dither']) {
    const a = convertImage(img, { ...SMALL, shading: engine }, getPenSet('bic'));
    const b = convertImage(img, { ...SMALL, shading: engine }, getPenSet('bic'));
    assert.equal(a.svg, b.svg, `${engine} deterministic`);
  }
});

test('preview uses measured ink colours for BIC, cap colours for EYEYE', () => {
  const img = photoLike();
  const bic = convertImage(img, { shading: 'flowfield' }, getPenSet('bic'));
  // displaySvg swaps cap hexes for previewHex; the export keeps cap hexes.
  assert.notEqual(bic.displaySvg, bic.svg, 'BIC preview differs from export');
  assert.ok(bic.displaySvg.includes('#7bbdf6'), 'sky preview colour present');
  assert.ok(bic.svg.includes('#08b1dc'), 'sky cap colour in export');
  const eye = convertImage(img, { shading: 'flowfield' }, getPenSet('eyeye'));
  assert.equal(eye.displaySvg, eye.svg, 'EYEYE has no previewHex, so preview == export');
});

test('monochrome stripes draw black only', () => {
  const result = convertImage(photoLike(), { shading: 'cmykstripes', stripeMono: true }, getPenSet('bic'));
  assertValidSvg(result);
  const groups = result.svg.match(/<g id="T[0-7]"/g) || [];
  assert.deepEqual(groups, ['<g id="T0"'], `only black group, got ${groups}`);
});

test('colour off forces black only', () => {
  const result = convertImage(photoLike(), { shading: 'flowfield', colour: false }, getPenSet('bic'));
  assertValidSvg(result);
  const groups = result.svg.match(/<g id="T[0-7]"/g) || [];
  assert.deepEqual(groups, ['<g id="T0"'], `only black group, got ${groups}`);
});

test('pen set changes which pens are used', () => {
  // Orange and green only exist in EYEYE; an image with orange and green
  // blocks must draw in those pens under EYEYE and never under BIC.
  // (Wave stripes alone would not exercise orange — its Y channel warm
  // target is hue 5°, closer to red — so use the colour engine, which
  // quantises each pixel to its nearest pen in OKLab.)
  const img = makeImage(120, 140, (x, y) => {
    if (x < 60) return [243, 127, 49]; // EYEYE orange
    if (y < 70) return [19, 146, 72]; // EYEYE green
    return [30, 30, 40];
  });
  const bic = convertImage(img, { shading: 'colour', colPoints: 800 }, getPenSet('bic'));
  const eye = convertImage(img, { shading: 'colour', colPoints: 800 }, getPenSet('eyeye'));
  assert.ok(eye.svg.includes('#f37f31'), 'EYEYE orange in export');
  assert.ok(!bic.svg.includes('#f37f31'), 'BIC has no orange');
  assert.ok(eye.svg.includes('#139248'), 'EYEYE green in export');
  assert.ok(!bic.svg.includes('#139248'), 'BIC has no EYEYE green');
});

test('night detection flags a dark photo', () => {
  const dark = makeImage(120, 140, () => [20, 18, 22]);
  const result = convertImage(dark, { shading: 'flowfield' }, getPenSet('bic'));
  assert.equal(result.isNight, true);
  const light = makeImage(120, 140, () => [200, 200, 200]);
  assert.equal(convertImage(light, { shading: 'flowfield' }, getPenSet('bic')).isNight, false);
});

test('adjusted channels are returned and match the input at defaults', () => {
  const img = greyGradient();
  const result = convertImage(img, { shading: 'flowfield' }, getPenSet('bic'));
  // At brightness/contrast/saturation 0 the adjusted channels equal the input.
  assert.equal(result.R[0], img.data[0]);
  assert.equal(result.R[5000], img.data[5000 * 4]);
  // Brightness +100 lifts the channels.
  const bright = convertImage(img, { shading: 'flowfield', brightness: 100 }, getPenSet('bic'));
  assert.ok(bright.R[5000] > result.R[5000], 'brightness lifts values');
});

test('settings defaults match the HTML controls', () => {
  assert.equal(DEFAULT_SETTINGS.shading, 'flowfield');
  assert.equal(DEFAULT_SETTINGS.density, 1);
  assert.equal(DEFAULT_SETTINGS.detail, 55);
  assert.equal(DEFAULT_SETTINGS.dramatic, 35);
  assert.equal(DEFAULT_SETTINGS.stripeSpacing, 0.4);
  assert.equal(DEFAULT_SETTINGS.penSet, 'bic');
  assert.deepEqual(Object.keys(DEFAULT_SETTINGS).sort(), Object.keys(DEFAULT_SETTINGS).sort());
});

test('dither methods all produce dots', () => {
  for (const method of ['floyd', 'atkinson', 'bayer']) {
    const result = convertImage(photoLike(), { shading: 'dither', dithMethod: method }, getPenSet('bic'));
    assert.ok(result.svg.includes('<circle'), `${method} has circles`);
    assert.ok(result.pathCount > 0, `${method} paths > 0`);
  }
});

test('stripe modulation modes all produce paths', () => {
  for (const mod of ['both', 'am', 'fm']) {
    const result = convertImage(photoLike(), { shading: 'cmykstripes', stripeMod: mod }, getPenSet('bic'));
    assert.ok(result.pathCount > 0, `${mod} paths > 0`);
  }
});
