// Conversion pipeline: image data + settings + pen set -> SVG.
// This is the old runConvert() with its DOM reads replaced by a plain
// `settings` object and its closure state replaced by one explicit `ctx`
// object that the engine modules share. No DOM access in here, so it is
// importable in Node for tests.
//
// `imageData` is { width, height, data } (RGBA Uint8ClampedArray), already
// rotated and downscaled by the caller (app.js). `settings` carries
// numbers for numeric controls, booleans for checkboxes, strings for
// selects — see DEFAULT_SETTINGS. `pens` is one of the PALETTES lists.
// Returns { svg, displaySvg, pathCount, totalMm, toolsUsed, svgSizeKB,
//   isNight, R, G, B, W, H } — R/G/B are the brightness/contrast/
// saturation-adjusted channels, so the caller can show the adjusted
// image in the Original tab.

import { BEDW, BEDH, MARG, LINE_W } from './constants.js';
import { srgbToLin } from './color.js';
import { PLOT_ORDER, nearestPen } from './pens.js';
import { gaussBlur } from './image.js';
import { simplify, pathLen, orderNN, mergeStrokes } from './geometry.js';
import { buildPortGrids } from './grids.js';
import { buildField } from './field.js';
import { pNnTour } from './tour.js';
import { flowPass, flowFieldPass } from './engines/flow.js';
import { cmykStripePass } from './engines/stripes.js';
import { contourFillPass } from './engines/contourfill.js';
import { portTSP, portColour, portStipple, portSpiral, portDither } from './engines/ported.js';
import { contourPass } from './engines/contours.js';
import { createRng, DEFAULT_SEED } from './rng.js';

// Engines ported from Photo to Plot: each is a complete drawing of its own,
// so they skip the shared Density/cap group and the contour pass.
export const PORTED = { tsp: 1, colour: 1, stipple: 1, spiral: 1, dither: 1 };

// Defaults mirror the HTML controls' initial values.
export const DEFAULT_SETTINGS = {
  shading: "flowfield",
  density: 1, detail: 55, dramatic: 35, densityCap: 100,
  brightness: 0, contrast: 0, saturation: 0,
  flowSpacing: 1, smooth: 2.5, adaptiveSmooth: true,
  strokeLen: 1,
  cfSpacing: 1, cfPattern: "lines", cfAngle: 45, cfFill: true, cfBlend: true,
  stripeSpacing: 0.4, stripeAmp: 0.4, stripeLen: 1.5,
  stripeMod: "both", stripeGaps: false, stripeMono: false,
  tspPoints: 6000, tspGamma: 3, tspEdge: 1.2, tspRelax: 3, tspSmooth: 1,
  colPoints: 5000, colPaper: 0.92, colSat: 0.025, colSmooth: true,
  stipRelax: 4, stipPoints: 4000, stipGamma: 2.5, stipR: 0.8, stipVary: true,
  spirPitch: 2.4, spirMod: 0.9, spirPaper: 0.05,
  dithCell: 2, dithDot: 1, dithMethod: "floyd",
  fillWhite: true, colour: true,
  penSet: "bic",
};

// `seedOrRng` is either a seed number (a fresh deterministic RNG is
// created per call — what tests use) or an RNG function (the app passes
// one persistent RNG for the session, matching the original's global
// `pSeed`: the sampler state advances across conversions, and only "New
// variation" reseeds it).
export function convertImage(imageData, settings, pens, seedOrRng = DEFAULT_SEED) {
  const rng = typeof seedOrRng === "function" ? seedOrRng : createRng(seedOrRng);
  const s = Object.assign({}, DEFAULT_SETTINGS, settings || {});
  const W = imageData.width, H = imageData.height;
  const data = imageData.data;
  const N = W * H;
  const mmPx = Math.min((BEDW - 2 * MARG) / W, (BEDH - 2 * MARG) / H); // mm per image px at plot scale

  const lum = new Float32Array(N), R = new Uint8Array(N), G = new Uint8Array(N), B = new Uint8Array(N);
  // Brightness/contrast apply to the image itself, before any processing:
  // each channel is remapped the same way, so every engine downstream —
  // luminance tone, per-channel stripes, wave colours — sees the adjusted image.
  const brightOff = s.brightness / 100 * 0.35; // -0.35..+0.35
  let userContrast = 1 + s.contrast / 100; // 0..2
  if (userContrast < 0.05) userContrast = 0.05;
  const adjCh = function (c) { return Math.min(255, Math.max(0, Math.round(((c / 255 - 0.5) * userContrast + 0.5 + brightOff) * 255))); };
  let satF = 1 + s.saturation / 100; // 0..2; 1 = unchanged
  if (satF < 0.05) satF = 0.05;
  let mean = 0;
  for (let i = 0; i < N; i++) {
    const lr = data[i * 4], lg = data[i * 4 + 1], lb = data[i * 4 + 2];
    const ll = 0.2126 * lr + 0.7152 * lg + 0.0722 * lb; // saturation pivots on luminance, so tone is preserved
    R[i] = adjCh(ll + (lr - ll) * satF);
    G[i] = adjCh(ll + (lg - ll) * satF);
    B[i] = adjCh(ll + (lb - ll) * satF);
    lum[i] = 0.2126 * R[i] + 0.7152 * G[i] + 0.0722 * B[i];
    mean += lum[i];
  }
  mean /= N;
  const isNight = mean < 92;

  // Tone remap: dramatic, then density cap. Brightness/contrast are already
  // in the channels (above), so lum carries them here and lumAdj == lum at
  // dramatic 0. At defaults (brightness 0, contrast 0, cap 100%) dark is
  // unchanged from before.
  const dram = s.dramatic / 100; // 0..1
  const gamma = 1 - 0.45 * dram, contrastD = 1 + 0.7 * dram;
  const densityCap = s.densityCap / 100; // 0.2..1
  const lumAdj = new Float32Array(N);
  for (let i = 0; i < N; i++) { lumAdj[i] = lum[i]; }
  const dark = new Float32Array(N);
  const darkNC = new Float32Array(N); // same tone pipeline without the cap — the ported engines' darkness source
  const darkLin = new Float32Array(N); // linear-light darkness (1 - linear luminance): the physical ink coverage a tone needs
  for (let i = 0; i < N; i++) {
    let v = lumAdj[i] / 255;
    v = Math.pow(v, gamma);
    v = (v - 0.5) * contrastD + 0.5;
    v = Math.min(1, Math.max(0, v));
    const d = 1 - v;
    darkNC[i] = d;
    darkLin[i] = 1 - srgbToLin(v * 255);
    dark[i] = d > densityCap ? densityCap : d; // cap: no area shades darker than the cap, so top tone levels stop triggering
  }

  // Edge detection smooths more at low contour detail, so fine texture
  // (brick, foliage, noise) stops producing edges at all instead of
  // surviving the threshold. Detail is read here because the blur feeds
  // the Sobel pass.
  const detail = s.detail / 100;
  const blur = gaussBlur(lumAdj, W, H, 1.05 + (1 - detail) * 1.35);
  // Sobel on blurred luminance.
  const gx = new Float32Array(N), gy = new Float32Array(N), mag = new Float32Array(N);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const a = y * W + x;
    const sx = -blur[a - W - 1] - 2 * blur[a - 1] - blur[a + W - 1] + blur[a - W + 1] + 2 * blur[a + 1] + blur[a + W + 1];
    const sy = -blur[a - W - 1] - 2 * blur[a - W] - blur[a - W + 1] + blur[a + W - 1] + 2 * blur[a + W] + blur[a + W + 1];
    gx[a] = sx; gy[a] = sy; mag[a] = Math.hypot(sx, sy);
  }
  // Smoothed flow field: tangent to gradient, flat areas -> 45 deg.
  const fx = gaussBlur(gx, W, H, 3), fy = gaussBlur(gy, W, H, 3);
  const flow = new Float32Array(N);
  const d45x = Math.cos(Math.PI / 4), d45y = Math.sin(Math.PI / 4);
  for (let i = 0; i < N; i++) {
    let vx = -fy[i], vy = fx[i];
    const m = Math.hypot(vx, vy);
    const flat = Math.min(1, Math.max(0, 1 - mag[i] / 60)); // 1 = flat
    if (m < 1e-4) { vx = d45x; vy = d45y; }
    else {
      vx /= m; vy /= m;
      vx = vx * (1 - flat) + d45x * flat;
      vy = vy * (1 - flat) + d45y * flat;
      const mm = Math.hypot(vx, vy) || 1;
      vx /= mm; vy /= mm;
    }
    flow[i] = Math.atan2(vy, vx);
  }

  const density = s.density;
  const fillWhite = s.fillWhite;
  const colour = s.colour;
  // Paper test per pixel.
  function isPaper(idx) {
    if (!fillWhite) return dark[idx] < 0.10;
    if (isNight) return lumAdj[idx] < 45;
    return lumAdj[idx] > 245;
  }
  // Pen assignment per ~3 mm cell, by majority vote over the cell's pixels:
  // a whole cell's strokes share one pen, so colour regions stay coherent
  // blocks instead of flipping pens wherever two palette colours are close.
  const cellPx = Math.max(6, Math.round(3 / mmPx));
  const cellCols = Math.ceil(W / cellPx), cellRows = Math.ceil(H / cellPx);
  const cellPen = new Array(cellCols * cellRows);
  for (let cyy = 0; cyy < cellRows; cyy++) for (let cxx = 0; cxx < cellCols; cxx++) {
    if (!colour) { cellPen[cyy * cellCols + cxx] = pens[0]; continue; }
    const votes = {};
    let bestPen = pens[0], bestN = -1;
    for (let yyy = cyy * cellPx; yyy < Math.min(H, (cyy + 1) * cellPx); yyy += 3)
      for (let xxx = cxx * cellPx; xxx < Math.min(W, (cxx + 1) * cellPx); xxx += 3) {
        const pp = nearestPen(pens, R[yyy * W + xxx], G[yyy * W + xxx], B[yyy * W + xxx], true);
        const nn2 = (votes[pp.t] = (votes[pp.t] || 0) + 1);
        if (nn2 > bestN) { bestN = nn2; bestPen = pp; }
      }
    cellPen[cyy * cellCols + cxx] = bestPen;
  }
  function penAtPx(px, py) {
    const ax = Math.min(cellCols - 1, Math.max(0, Math.floor(px / cellPx)));
    const ay = Math.min(cellRows - 1, Math.max(0, Math.floor(py / cellPx)));
    return cellPen[ay * cellCols + ax];
  }

  const strokes = []; // {pts, pen} or {circle, pen}
  function addStroke(pts, forcedPen, simpDist) {
    if (pts.length < 2) return;
    const L = pathLen(pts);
    if (L < 3) return;
    const mid = pts[Math.floor(pts.length / 2)];
    const pen = forcedPen || penAtPx(mid[0], mid[1]);
    strokes.push({ pts: simplify(pts, simpDist || 1.4), pen: pen });
  }

  // Shared context for the engines. Grids/field are built lazily: the
  // ported engines build the grids themselves, the field engines need
  // both, and Wave stripes needs neither.
  const ctx = {
    W, H, N, mmPx, R, G, B, lumAdj, dark, darkNC, darkLin,
    gx, gy, mag, flow,
    grids: null, field: null,
    pens, penSetName: s.penSet,
    s, density, densityCap, fillWhite, colour, isNight, detail,
    strokes, rdpEps: Math.min(1.5, Math.max(0.4, 0.1 / mmPx)), // RDP tolerance: 0.1 mm, in image px
    rng,
    addStroke, penAtPx, isPaper,
    ensureGrids() {
      if (!ctx.grids) {
        ctx.grids = buildPortGrids({ W, H, mmPx, R, G, B, darkNC });
      }
      return ctx.grids;
    },
  };

  const shading = s.shading;
  // Shared direction field + FDoG edge response, built once for the
  // engines that trace along them (flow field and the contour pass).
  // Contour + fill traces its own sharp boundaries and needs neither.
  if (shading === "flowfield" || shading === "flow" || shading === "off") {
    ctx.ensureGrids();
    ctx.field = buildField(ctx.grids, { W, H, mmPx }, s.smooth, s.adaptiveSmooth);
  }
  if (shading === "flow") flowPass(ctx, 1);
  else if (shading === "flowfield") flowFieldPass(ctx);
  else if (shading === "contourfill") contourFillPass(ctx);
  else if (shading === "cmykstripes") cmykStripePass(ctx);
  else if (shading === "tsp") portTSP(ctx);
  else if (shading === "colour") portColour(ctx);
  else if (shading === "stipple") portStipple(ctx);
  else if (shading === "spiral") portSpiral(ctx);
  else if (shading === "dither") portDither(ctx);

  // Wave stripes draws no contours — the stripes carry the image alone.
  // The ported engines are complete drawings too, so they skip contours.
  // Contour + fill draws its own sharp contours and must not get the
  // blurred FDoG pass on top of them.
  if (shading !== "cmykstripes" && shading !== "contourfill" && !PORTED[shading]) {
    contourPass(ctx);
  }

  // ---- Build SVG fitted to bed 118x140mm ----
  const sc = Math.min((BEDW - MARG * 2) / W, (BEDH - MARG * 2) / H);
  const ox = (BEDW - W * sc) / 2, oy = (BEDH - H * sc) / 2;
  const byTool = {};
  strokes.forEach(function (st) { (byTool[st.pen.t] = byTool[st.pen.t] || []).push(st); });
  // Per-pen output ordering: first join paths whose endpoints nearly touch
  // (0.15 mm — a join shorter than the line width, so it draws nothing
  // visible and saves a lift), then nearest-neighbour order with reversal.
  // Dot groups are ordered by a bucket NN tour over their centres. Drawing
  // order within a pen never changes what is drawn, only how far the pen
  // travels lifted and how often it lifts.
  function orderGroup(list) {
    let paths = [], circles = [];
    let i;
    for (i = 0; i < list.length; i++) { if (list[i].circle) circles.push(list[i]); else paths.push(list[i]); }
    let out = [];
    if (paths.length) { out = out.concat(orderNN(mergeStrokes(paths, 0.15 / sc))); }
    if (circles.length > 1) {
      const cpts = circles.map(function (st) {
        const p = [ox + st.circle[0] * sc, oy + st.circle[1] * sc];
        p._s = st;
        return p;
      });
      circles = pNnTour(cpts).map(function (p) { return p._s; });
    }
    return out.concat(circles);
  }
  let totalMm = 0, pathCount = 0;
  const parts = [];
  Object.keys(byTool).sort(function (a, b) { return PLOT_ORDER.indexOf(a) - PLOT_ORDER.indexOf(b); }).forEach(function (t) {
    const pen = pens.filter(function (p) { return p.t === t; })[0];
    parts.push('<g id="' + t + '" data-tool="' + t + '" data-pen="' + pen.name + '" stroke="' + pen.hex + '" style="mix-blend-mode:multiply" fill="none" stroke-linecap="round" stroke-linejoin="round">');
    const group = orderGroup(byTool[t]);
    group.forEach(function (st) {
      pathCount++;
      if (st.circle) { // stipple / dither dot, stored in image px as [cx, cy, r]
        const ccx = ox + st.circle[0] * sc, ccy = oy + st.circle[1] * sc, ccr = st.circle[2] * sc;
        totalMm += 2 * Math.PI * ccr;
        parts.push('<circle cx="' + ccx.toFixed(2) + '" cy="' + ccy.toFixed(2) + '" r="' + ccr.toFixed(2) + '" stroke-width="' + LINE_W + '"/>');
        return;
      }
      let d = "", mm = 0;
      st.pts.forEach(function (p, j) {
        const X = (ox + p[0] * sc), Y = (oy + p[1] * sc);
        d += (j === 0 ? "M" : "L") + X.toFixed(2) + " " + Y.toFixed(2);
        if (j > 0) mm += Math.hypot((p[0] - st.pts[j - 1][0]) * sc, (p[1] - st.pts[j - 1][1]) * sc);
      });
      totalMm += mm;
      parts.push('<path d="' + d + '" stroke-width="' + LINE_W + '"/>');
    });
    parts.push("</g>");
  });
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + BEDW + 'mm" height="' + BEDH + 'mm" viewBox="0 0 ' + BEDW + ' ' + BEDH + '" role="img" aria-label="Plotter sketch of your photo">'
    + '<rect width="' + BEDW + '" height="' + BEDH + '" fill="white"/>'
    + parts.join("") + "</svg>";
  // Preview only: swap each pen's opaque cap colour for its measured
  // single-layer colour, so the Multiply preview predicts the real plot.
  // The exported svg keeps the cap colours, so the colour-plotter
  // import still matches each stroke to the right pen.
  let displaySvg = svg;
  pens.forEach(function (p) {
    if (p.previewHex) displaySvg = displaySvg.split('stroke="' + p.hex + '"').join('stroke="' + p.previewHex + '"');
  });
  return {
    svg, displaySvg, pathCount, totalMm,
    toolsUsed: Object.keys(byTool).length,
    svgSizeKB: Math.max(1, Math.round(new TextEncoder().encode(svg).length / 1024)),
    isNight, R, G, B, W, H,
  };
}
