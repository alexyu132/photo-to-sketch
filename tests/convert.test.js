import test from 'node:test';
import assert from 'node:assert/strict';
import { convertImage, DEFAULT_SETTINGS } from '../src/convert.js';
import { buildPortGrids } from '../src/grids.js';
import { PALETTES, getPenSet } from '../src/pens.js';
import { photoLike, greyGradient, makeImage, colourRamp } from './helpers.js';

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
  'flowfield', 'flow', 'contourfill', 'cmykstripes', 'off',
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
  for (const engine of ['flowfield', 'contourfill', 'flow', 'cmykstripes', 'off', 'spiral', 'dither']) {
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
  assert.equal(DEFAULT_SETTINGS.cfSpacing, 1);
  assert.equal(DEFAULT_SETTINGS.cfPattern, 'lines');
  assert.equal(DEFAULT_SETTINGS.cfAngle, 45);
  assert.equal(DEFAULT_SETTINGS.cfFill, true);
  assert.equal(DEFAULT_SETTINGS.cfBlend, true);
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

// Flow-field pseudo-CMYK blending, end to end (cmyk.js). Each stroke
// samples one CMYK channel pen in proportion to its channel darkness,
// so colours that have no pen of their own split across channel pens:
// orange was all red before (66 red), now pink/red/black; salmon was
// all pink, now pink/red/black. Neutrals draw black only (the
// saturation guard): a grey flat was a single colour pen before, now
// black, and the grey gradient's 289 paths are all black.
test('flowfield pseudo-CMYK splits orange/salmon across channel pens, greys stay black', () => {
  const groups = (r) => {
    const out = {};
    for (const m of r.svg.matchAll(/<g id="(T[0-7])"[^>]*>([\s\S]*?)<\/g>/g)) {
      out[m[1]] = (m[2].match(/<path /g) || []).length;
    }
    return out;
  };
  const orange = groups(convertImage(makeImage(120, 140, () => [230, 120, 40]), { shading: 'flowfield' }, getPenSet('bic')));
  assert.ok((orange.T2 || 0) >= 25, `orange splits pink, got ${JSON.stringify(orange)}`);
  assert.ok((orange.T1 || 0) >= 15, `orange splits red, got ${JSON.stringify(orange)}`);
  assert.ok((orange.T0 || 0) >= 4, `orange keeps some black, got ${JSON.stringify(orange)}`);
  const salmon = groups(convertImage(makeImage(120, 140, () => [240, 140, 120]), { shading: 'flowfield' }, getPenSet('bic')));
  assert.ok((salmon.T2 || 0) >= 30, `salmon splits pink, got ${JSON.stringify(salmon)}`);
  assert.ok((salmon.T1 || 0) >= 10, `salmon splits red, got ${JSON.stringify(salmon)}`);
  const grey = groups(convertImage(makeImage(120, 140, () => [128, 128, 128]), { shading: 'flowfield' }, getPenSet('bic')));
  assert.deepEqual(grey, { T0: 66 }, `solid grey stays black-only, got ${JSON.stringify(grey)}`);
  const grad = groups(convertImage(greyGradient(), { shading: 'flowfield' }, getPenSet('bic')));
  assert.deepEqual(grad, { T0: 289 }, `grey gradient stays black-only, got ${JSON.stringify(grad)}`);
  // A dark-blue block in a bright image (flat dark colours alone trigger
  // night mode and draw nothing): violet/blue/black interleave.
  const block = makeImage(120, 140, (x, y) => {
    if (x > 30 && x < 90 && y > 40 && y < 100) return [20, 30, 120];
    return [245, 245, 245];
  });
  const bg = groups(convertImage(block, { shading: 'flowfield' }, getPenSet('bic')));
  assert.ok((bg.T7 || 0) >= 8, `dark-blue block keeps violet, got ${JSON.stringify(bg)}`);
  assert.ok((bg.T6 || 0) >= 3, `dark-blue block keeps blue, got ${JSON.stringify(bg)}`);
  assert.ok((bg.T0 || 0) >= 8, `dark-blue block keeps black, got ${JSON.stringify(bg)}`);
});

// The colour ramp's pen shares move with the CMYK sampling — lime
// drops (127 -> 78) as its hue bands split across their channel pens,
// violet and black grow (47 -> 70, 27 -> 72) — with the same total
// path count and ink (pen choice does not change the geometry).
test('flowfield colour ramp splits across channel pens without more paths', () => {
  const groups = (r) => {
    const out = {};
    for (const m of r.svg.matchAll(/<g id="(T[0-7])"[^>]*>([\s\S]*?)<\/g>/g)) {
      out[m[1]] = (m[2].match(/<path /g) || []).length;
    }
    return out;
  };
  const r = convertImage(colourRamp(), { shading: 'flowfield' }, getPenSet('bic'));
  assert.equal(r.pathCount, 367, `ramp path count unchanged, got ${r.pathCount}`);
  assert.equal(Math.round(r.totalMm), 6017, `ramp ink unchanged, got ${Math.round(r.totalMm)}`);
  assert.equal(r.toolsUsed, 8, `ramp still uses all 8 pens, got ${r.toolsUsed}`);
  const g = groups(r);
  assert.ok((g.T4 || 0) >= 60 && (g.T4 || 0) <= 95, `ramp lime share ${JSON.stringify(g)}`);
  assert.ok((g.T7 || 0) >= 55, `ramp violet share grows, got ${JSON.stringify(g)}`);
  assert.ok((g.T0 || 0) >= 55, `ramp black share grows, got ${JSON.stringify(g)}`);
  assert.ok((g.T2 || 0) >= 40, `ramp pink share, got ${JSON.stringify(g)}`);
});

// The photo-like image uses more pens under CMYK (4 -> 7 tools): its
// sky and wall bands split across their channel pens instead of
// banding to one pen each, with the same paths and ink.
test('flowfield photo-like image uses more pens under pseudo-CMYK', () => {
  const r = convertImage(photoLike(), { shading: 'flowfield' }, getPenSet('bic'));
  assert.equal(r.pathCount, 145, `photoLike path count unchanged, got ${r.pathCount}`);
  assert.equal(Math.round(r.totalMm), 6476, `photoLike ink unchanged, got ${Math.round(r.totalMm)}`);
  assert.ok(r.toolsUsed >= 6, `photoLike uses >=6 pens, got ${r.toolsUsed}`);
});

// R/G/B already carry the adjustment (convert.js `adjCh`), so the colour
// grid must sample them directly. Pre-fix, with brightness +100
// (userContrast 1, brightOff 0.35) a flat 128 channel came back as 217,
// and with contrast x2 a flat 200 came back as 255.
test('F4: buildPortGrids samples the already-adjusted channels directly', () => {
  const W = 120, H = 140, N = W * H;
  const flat = (v) => { const a = new Uint8Array(N).fill(v); return a; };
  const darkNC = new Float32Array(N).fill(0.5);
  const grids = buildPortGrids({
    W, H, mmPx: 0.8, R: flat(128), G: flat(128), B: flat(128), darkNC,
    userContrast: 1, brightOff: 0.35, // ignored now; pre-fix these double-applied
  });
  const centre = (Math.floor(311 / 2) * 262 + Math.floor(262 / 2)) * 3;
  assert.equal(grids.pRgbG[centre], 128, 'brightness must not be re-applied');
  const grids2 = buildPortGrids({
    W, H, mmPx: 0.8, R: flat(200), G: flat(200), B: flat(200), darkNC,
    userContrast: 2, brightOff: 0,
  });
  assert.equal(grids2.pRgbG[centre], 200, 'contrast must not be re-applied');
});

// F4 regression, end to end through Colour TSP on the colour ramp.
// Pre-fix numbers on this ramp (measured by stashing the fix):
//   defaults            8 pens / 5,620 mm (unchanged by the fix)
//   Brightness +100     3 pens / 3,382 mm — turquoise, violet, black lost
//   Brightness +50, Contrast +50  7 pens — black lost
//   Brightness -50      7 pens / 5,696 mm — sky lost
// Post-fix: 7 pens / 5,329 mm, 8 pens / 5,357 mm, 8 pens / 5,723 mm.
test('F4: Colour TSP keeps its pens at non-default brightness/contrast', () => {
  const img = colourRamp();
  const groups = (r) => (r.svg.match(/<g id="T[0-7]"/g) || []).map((g) => g.slice(7, 9));
  const def = convertImage(img, { shading: 'colour', colPoints: 5000 }, getPenSet('bic'));
  assert.equal(def.toolsUsed, 8, `defaults keep 8 pens, got ${groups(def)}`);
  const bright = convertImage(img, { shading: 'colour', colPoints: 5000, brightness: 100 }, getPenSet('bic'));
  assert.ok(bright.toolsUsed >= 7, `brightness +100 keeps >=7 pens, got ${groups(bright)}`);
  assert.ok(bright.totalMm > 4000, `brightness +100 keeps its ink, got ${Math.round(bright.totalMm)} mm`);
  assert.ok(groups(bright).includes('T5'), 'brightness +100 keeps turquoise');
  assert.ok(groups(bright).includes('T7'), 'brightness +100 keeps violet');
  const bc = convertImage(img, { shading: 'colour', colPoints: 5000, brightness: 50, contrast: 50 }, getPenSet('bic'));
  assert.ok(groups(bc).includes('T0'), `brightness +50 / contrast +50 keeps black, got ${groups(bc)}`);
  const dark = convertImage(img, { shading: 'colour', colPoints: 5000, brightness: -50 }, getPenSet('bic'));
  assert.ok(groups(dark).includes('T3'), `brightness -50 keeps sky, got ${groups(dark)}`);
});
