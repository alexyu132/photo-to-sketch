import test from 'node:test';
import assert from 'node:assert/strict';
import { convertImage } from '../src/convert.js';
import { traceLabelBoundaries, denoiseLabels, cleanupLabels } from '../src/engines/contourfill.js';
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

test('contourfill orange fills closest pen only (no blend)', () => {
  // In-between colours band to their nearest pen: orange is closest to
  // red, so the whole square fills red. (The per-line CMYK blend used
  // to split it pink/red/black; removed 2026-12-07 — it doesn't work
  // well for this type of infill.)
  const r = convertImage(colourSquare([230, 120, 40]), { shading: 'contourfill' }, BIC);
  assert.deepEqual(groups(r), { T1: r.pathCount }, `orange is red only, got ${JSON.stringify(groups(r))}`);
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

test('contourfill touching colours sharing a pen fill in that pen', () => {
  // Red and orange share the red pen and touch, so they are one label
  // and one component — both halves fill red, the closest pen.
  const img = makeImage(120, 140, (x, y) => {
    if (x >= 20 && x < 60 && y >= 40 && y < 100) return [220, 40, 35]; // red
    if (x >= 60 && x < 100 && y >= 40 && y < 100) return [230, 120, 40]; // orange
    return [255, 255, 255];
  });
  const r = convertImage(img, { shading: 'contourfill' }, BIC);
  assert.deepEqual(groups(r), { T1: r.pathCount }, `both halves red, got ${JSON.stringify(groups(r))}`);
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

// A green ring (donut) with a 1 px staircase bridge across its hole,
// built from a label map so the bridge's colour is controlled exactly.
// The bridge is 4-connected, so cleanup alone cannot remove it.
function donutWithBridge(bridgeRgb) {
  const W = 60, H = 60, N = W * H;
  const labels = new Int16Array(N).fill(-1);
  const R = new Uint8Array(N).fill(255), G = new Uint8Array(N).fill(255), B = new Uint8Array(N).fill(255);
  for (let y = 10; y < 50; y++) for (let x = 10; x < 50; x++) {
    if (x >= 20 && x < 40 && y >= 20 && y < 40) continue; // the hole
    labels[y * W + x] = 4; R[y * W + x] = 141; G[y * W + x] = 198; B[y * W + x] = 63;
  }
  let x = 20, y = 20;
  while (x < 39 && y < 39) {
    const i = y * W + x;
    labels[i] = 4; R[i] = bridgeRgb[0]; G[i] = bridgeRgb[1]; B[i] = bridgeRgb[2];
    if ((x + y) % 2 === 0) x++; else y++;
  }
  return { W, H, R, G, B, pens: BIC, labels };
}

function crossesHole(out) {
  return out.some((c) => c.pts.some((p) => p[0] > 22 && p[0] < 38 && p[1] > 22 && p[1] < 38));
}

test('contourfill denoise breaks a pale bridge across a counter, keeps a solid line', () => {
  // A pale bridge is anti-aliased fringe: its colour is far from its
  // pen, so denoise flips it to paper and no path crosses the hole.
  // (The PCBWay logo drew exactly this: a diagonal across the counters
  // of P, B and a, joining parts that were never joined.)
  const pale = donutWithBridge([200, 230, 180]);
  denoiseLabels(pale, pale.labels);
  cleanupLabels(pale.labels, pale.W, pale.H, 65);
  const outPale = traceLabelBoundaries(pale.labels, pale.W, pale.H, BIC, 0.16, 0.625);
  assert.equal(crossesHole(outPale), false, 'pale bridge must not draw across the counter');
  // A solid bridge is a real 1 px line in the source: its colour is
  // close to its pen, so denoise keeps it and it still traces.
  const solid = donutWithBridge([141, 198, 63]);
  denoiseLabels(solid, solid.labels);
  cleanupLabels(solid.labels, solid.W, solid.H, 65);
  const outSolid = traceLabelBoundaries(solid.labels, solid.W, solid.H, BIC, 0.16, 0.625);
  assert.equal(crossesHole(outSolid), true, 'a solid thin line is real and must be kept');
});

test('contourfill detail 0 keeps a long thin diagonal line', () => {
  // A 1 px shallow diagonal (a logo underline): under 4-connectivity
  // it shatters into ~12 px runs, each under detail 0's ~300 px
  // minimum, so the whole line vanished at low detail. Cleanup now
  // joins diagonally-touching runs and keeps long components, so the
  // line survives at any detail. Bed x for img x 10..110 is ~14..104.
  const img = makeImage(120, 140, (x, y) => {
    const ly = 100 - Math.round((x - 10) * 8 / 100);
    return (x >= 10 && x <= 110 && y === ly) ? [220, 40, 35] : [255, 255, 255];
  });
  const r = convertImage(img, { shading: 'contourfill', detail: 0, cfFill: false }, BIC);
  assert.deepEqual(Object.keys(groups(r)), ['T1'], `line only, got ${JSON.stringify(groups(r))}`);
  const xs = allCoords(r.svg).map((p) => p[0]);
  assert.ok(Math.min(...xs) < 20, `line reaches its left end, min x ${Math.min(...xs)}`);
  assert.ok(Math.max(...xs) > 95, `line reaches its right end, max x ${Math.max(...xs)}`);
});

test('contourfill detail 0 keeps a small letter counter open', () => {
  // Green ring with a 10x20 px hole (a letter counter, 200 px). At
  // detail 0 the old cleanup merged paper holes under ~300 px and the
  // fill ran straight across them; now paper is never merged, so no
  // path may pass through the hole's interior (bed mm: x 56..62,
  // y 63..77 is strictly inside the hole).
  const img = makeImage(120, 140, (x, y) => {
    const inRing = x >= 40 && x < 80 && y >= 50 && y < 90;
    const inHole = x >= 55 && x < 65 && y >= 60 && y < 80;
    return (inRing && !inHole) ? [141, 198, 63] : [255, 255, 255];
  });
  const r = convertImage(img, { shading: 'contourfill', detail: 0 }, BIC);
  for (const [x, y] of allCoords(r.svg)) {
    assert.ok(!(x > 56 && x < 62 && y > 63 && y < 77),
      `path crosses the counter at (${x}, ${y})`);
  }
  // And the counter still has its own outline.
  assert.ok(r.pathCount > 1, `counter outline + fill, got ${r.pathCount}`);
});

test('unit: a traced circle is a smooth vector, not a staircase', () => {
  const W = 100, H = 100;
  const labels = new Int16Array(W * H).fill(-1);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (Math.hypot(x - 50, y - 50) < 30) labels[y * W + x] = 0;
  }
  const out = traceLabelBoundaries(labels, W, H, BIC, 0.5, 0.6);
  assert.equal(out.length, 1, 'one loop');
  const pts = out[0].pts;
  // No sharp turns: a pixel staircase turns 90 deg at every step, a
  // smooth curve turns gradually and totals one full turn.
  let maxTurn = 0, sumTurn = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1], b = pts[i], c = pts[i + 1];
    const v1x = b[0] - a[0], v1y = b[1] - a[1], v2x = c[0] - b[0], v2y = c[1] - b[1];
    const m1 = Math.hypot(v1x, v1y), m2 = Math.hypot(v2x, v2y);
    if (m1 < 1e-9 || m2 < 1e-9) continue;
    let cs = (v1x * v2x + v1y * v2y) / (m1 * m2);
    if (cs > 1) cs = 1;
    if (cs < -1) cs = -1;
    const ang = Math.acos(cs);
    maxTurn = Math.max(maxTurn, ang);
    sumTurn += ang;
  }
  assert.ok(maxTurn < 0.6, `max turn ${maxTurn.toFixed(2)} rad`);
  assert.ok(Math.abs(sumTurn - 2 * Math.PI) < 1.0, `total turn ${sumTurn.toFixed(2)} rad`);
  // And the smoothing must not shrink the shape.
  for (const p of pts) {
    const dev = Math.abs(Math.hypot(p[0] - 50, p[1] - 50) - 30);
    assert.ok(dev < 2, `radial dev ${dev.toFixed(2)} px`);
  }
});

test('unit: touching squares share one edge, drawn once in the darker pen', () => {
  // Lime square x5..15, y5..20 touching a red square x15..25,
  // y10..20: they share the edge x=15, y10..20. At the two junction
  // vertices each boundary must stay on its own label pair instead of
  // turning onto the other region's edge.
  const W = 40, H = 40;
  const labels = new Int16Array(W * H).fill(-1);
  for (let y = 5; y < 20; y++) for (let x = 5; x < 15; x++) labels[y * W + x] = 4;
  for (let y = 10; y < 20; y++) for (let x = 15; x < 25; x++) labels[y * W + x] = 1;
  const out = traceLabelBoundaries(labels, W, H, BIC, 0.5, 0.6);
  assert.equal(out.length, 4, `two lime runs + shared edge + red outer, got ${out.length}`);
  const shared = out.filter((c) => c.pts.length === 2
    && ((c.pts[0][0] === 15 && c.pts[0][1] === 10 && c.pts[1][0] === 15 && c.pts[1][1] === 20)
      || (c.pts[0][0] === 15 && c.pts[0][1] === 20 && c.pts[1][0] === 15 && c.pts[1][1] === 10)));
  assert.equal(shared.length, 1, 'shared edge drawn exactly once');
  assert.equal(shared[0].pen, BIC[1], 'shared edge in the darker pen (red)');
});
