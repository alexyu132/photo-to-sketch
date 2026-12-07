import test from 'node:test';
import assert from 'node:assert/strict';
import { convertImage } from '../src/convert.js';
import { traceLabelBoundaries } from '../src/engines/contourfill.js';
import { getPenSet } from '../src/pens.js';
import { makeImage } from './helpers.js';

const BIC = getPenSet('bic');

// A logo-like fixture: a black square on white, 120x140.
function blackSquare(W = 120, H = 140) {
  return makeImage(W, H, (x, y) => (
    (x >= 30 && x < 90 && y >= 40 && y < 100) ? [0, 0, 0] : [255, 255, 255]
  ));
}

function colourSquare(rgb, W = 120, H = 140) {
  return makeImage(W, H, (x, y) => (
    (x >= 30 && x < 90 && y >= 40 && y < 100) ? rgb : [255, 255, 255]
  ));
}

function groups(r) {
  const out = {};
  for (const m of r.svg.matchAll(/<g id="(T[0-7])"[^>]*>([\s\S]*?)<\/g>/g)) {
    out[m[1]] = (m[2].match(/<path /g) || []).length;
  }
  return out;
}

// All <path d="..."> coordinates, in bed mm.
function allCoords(svg) {
  const pts = [];
  for (const m of svg.matchAll(/<path d="([^"]+)"/g)) {
    for (const n of m[1].matchAll(/([ML])(-?[\d.]+) (-?[\d.]+)/g)) {
      pts.push([parseFloat(n[2]), parseFloat(n[3])]);
    }
  }
  return pts;
}

// The square maps to bed mm with sc = 0.9, ox = 5, oy = 7:
// x 30 -> 32, x 90 -> 86, y 40 -> 43, y 100 -> 97.
const SQ = { x0: 32, x1: 86, y0: 43, y1: 97 };

test('unit: marching-squares trace of a square is 4 corners + close', () => {
  const W = 20, H = 20;
  const labels = new Int16Array(W * H).fill(-1);
  for (let y = 5; y < 15; y++) for (let x = 5; x < 15; x++) labels[y * W + x] = 0;
  const out = traceLabelBoundaries(labels, W, H, BIC, 0.5, 0.6);
  assert.equal(out.length, 1, `one loop, got ${out.length}`);
  assert.equal(out[0].pen, BIC[0], 'black pen');
  const pts = out[0].pts;
  assert.equal(pts.length, 5, `4 corners + close, got ${JSON.stringify(pts)}`);
  const corners = new Set(pts.slice(0, 4).map((p) => p.join(',')));
  assert.deepEqual([...corners].sort(), ['15,15', '15,5', '5,15', '5,5']);
  assert.deepEqual(pts[4], pts[0], 'loop closes');
});

test('contourfill outlines-only: one 5-point rectangle, corners exact', () => {
  const r = convertImage(blackSquare(), { shading: 'contourfill', cfFill: false }, BIC);
  assert.equal(r.pathCount, 1, `one contour path, got ${r.pathCount}`);
  const d = r.svg.match(/<path d="([^"]+)"/)[1];
  const pts = [...d.matchAll(/([ML])(-?[\d.]+) (-?[\d.]+)/g)].map((m) => [m[1], +m[2], +m[3]]);
  assert.equal(pts.length, 5, `M + 4 corners, got ${d}`);
  assert.equal(pts[0][0], 'M');
  const corners = pts.slice(1).map((p) => [p[1], p[2]]);
  for (const [ex, ey] of [[SQ.x0, SQ.y0], [SQ.x1, SQ.y0], [SQ.x1, SQ.y1], [SQ.x0, SQ.y1]]) {
    assert.ok(corners.some(([x, y]) => Math.abs(x - ex) < 0.6 && Math.abs(y - ey) < 0.6),
      `corner near (${ex}, ${ey}), got ${JSON.stringify(corners)}`);
  }
});

test('contourfill fill stays inside the outline', () => {
  const r = convertImage(blackSquare(), { shading: 'contourfill' }, BIC);
  assert.ok(r.pathCount > 1, `fill adds paths, got ${r.pathCount}`);
  for (const [x, y] of allCoords(r.svg)) {
    assert.ok(x >= SQ.x0 - 0.6 && x <= SQ.x1 + 0.6, `x ${x} inside square`);
    assert.ok(y >= SQ.y0 - 0.6 && y <= SQ.y1 + 0.6, `y ${y} inside square`);
  }
});

test('contourfill red square fills solid red (near-pen colour, no blend)', () => {
  const r = convertImage(colourSquare([220, 40, 35]), { shading: 'contourfill' }, BIC);
  assert.deepEqual(groups(r), { T1: r.pathCount }, `solid red only, got ${JSON.stringify(groups(r))}`);
  assert.ok(r.pathCount > 1, 'outline + fill');
});

test('contourfill orange splits across pens with blend, stays red without', () => {
  const blended = convertImage(colourSquare([230, 120, 40]), { shading: 'contourfill' }, BIC);
  const g = groups(blended);
  assert.ok((g.T1 || 0) > 0, `orange keeps red, got ${JSON.stringify(g)}`);
  assert.ok((g.T2 || 0) > 0, `orange blends pink, got ${JSON.stringify(g)}`);
  const solid = convertImage(colourSquare([230, 120, 40]), { shading: 'contourfill', cfBlend: false }, BIC);
  assert.deepEqual(groups(solid), { T1: solid.pathCount }, `blend off: red only, got ${JSON.stringify(groups(solid))}`);
});

test('contourfill grey fills black only (neutral saturation gate)', () => {
  const r = convertImage(colourSquare([128, 128, 128]), { shading: 'contourfill' }, BIC);
  assert.deepEqual(groups(r), { T0: r.pathCount }, `grey is black-only, got ${JSON.stringify(groups(r))}`);
});

test('contourfill drops a 2x2 speck at default detail', () => {
  const img = makeImage(120, 140, (x, y) => {
    if (x >= 30 && x < 90 && y >= 40 && y < 100) return [0, 0, 0];
    if (x >= 10 && x < 12 && y >= 10 && y < 12) return [220, 40, 35]; // 4 px speck
    return [255, 255, 255];
  });
  const r = convertImage(img, { shading: 'contourfill' }, BIC);
  assert.ok(!r.svg.includes('#e42e2a'), 'speck leaves no red');
  assert.deepEqual(Object.keys(groups(r)), ['T0']);
});

test('contourfill blends per infill line, not per label', () => {
  // Red and orange share the red pen and touch, so they are one label
  // and one component — but the orange half must still blend pink while
  // the red half stays solid. (Caught by the browser check on a logo
  // with a red circle touching an orange triangle: a per-label mean
  // averaged the two colours away and nothing blended.)
  const img = makeImage(120, 140, (x, y) => {
    if (x >= 20 && x < 60 && y >= 40 && y < 100) return [220, 40, 35]; // red
    if (x >= 60 && x < 100 && y >= 40 && y < 100) return [230, 120, 40]; // orange
    return [255, 255, 255];
  });
  const r = convertImage(img, { shading: 'contourfill' }, BIC);
  const g = groups(r);
  assert.ok((g.T2 || 0) > 0, `orange half blends pink, got ${JSON.stringify(g)}`);
  assert.ok((g.T1 || 0) > 0, `red half stays red, got ${JSON.stringify(g)}`);
});

test('contourfill grid infill inks roughly twice the lines infill', () => {
  const img = colourSquare([220, 40, 35]);
  const lines = convertImage(img, { shading: 'contourfill', cfPattern: 'lines' }, BIC);
  const grid = convertImage(img, { shading: 'contourfill', cfPattern: 'grid' }, BIC);
  assert.ok(grid.totalMm > lines.totalMm * 1.5,
    `grid ${Math.round(grid.totalMm)} mm vs lines ${Math.round(lines.totalMm)} mm`);
});

test('contourfill colour off forces black only', () => {
  const r = convertImage(colourSquare([220, 40, 35]), { shading: 'contourfill', colour: false }, BIC);
  assert.deepEqual(Object.keys(groups(r)), ['T0']);
});

test('contourfill white photo draws nothing', () => {
  const white = makeImage(120, 140, () => [255, 255, 255]);
  const r = convertImage(white, { shading: 'contourfill' }, BIC);
  assert.equal(r.pathCount, 0, `white: ${r.pathCount} paths`);
});

test('contourfill is deterministic', () => {
  const img = colourSquare([230, 120, 40]);
  const a = convertImage(img, { shading: 'contourfill' }, BIC);
  const b = convertImage(img, { shading: 'contourfill' }, BIC);
  assert.equal(a.svg, b.svg);
});
