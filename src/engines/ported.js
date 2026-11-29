// Engines ported from Photo to Plot: TSP scribble, Colour TSP, Stipple
// dots, Spiral halftone, Dither dots. Each takes the converter context
// `ctx` (see convert.js) and appends strokes/circles via ctx.strokes.
// Logic verbatim from index.html.

import { PGW, PGH, PCELL } from '../constants.js';
import { rgbToOklab } from '../color.js';
import { nearestPen } from '../pens.js';
import { simplify, pathLen } from '../geometry.js';
import { darknessAt, darknessLinAt, gradAt, mmToPx } from '../grids.js';
import { samplePoints, relaxPoints } from '../samplers.js';
import { pNnTour, pTwoOpt, pOrOpt, pFixLongJumps, pChaikin, pDist } from '../tour.js';

// TSP scribble: one continuous tour through darkness-sampled,
// Lloyd-relaxed points, cleaned with 2-opt / Or-opt / uncrossing.
export function portTSP(ctx) {
  const g = ctx.ensureGrids();
  const s = ctx.s;
  let pts = samplePoints(g, ctx.rng, Math.round(parseFloat(s.tspPoints)), parseFloat(s.tspGamma), parseFloat(s.tspEdge), true);
  pts = relaxPoints(g, pts, Math.round(parseFloat(s.tspRelax)), g.pLinG);
  if (pts.length < 2) return;
  let tour = pNnTour(pts);
  tour = pTwoOpt(tour, 28, 900);
  tour = pOrOpt(tour, 400);
  tour = pFixLongJumps(tour, 14, 500);
  tour = pChaikin(tour, Math.round(parseFloat(s.tspSmooth)));
  ctx.addStroke(tour.map(function (p) { return mmToPx(g, p); }));
}

// Colour TSP: quantise to the eight pens in OKLab, then one TSP
// scribble per pen. Near-white stays paper; low-chroma greys can only
// use the black pen.
export function portColour(ctx) {
  const g = ctx.ensureGrids();
  const s = ctx.s;
  const pens = ctx.pens;
  const paperL = parseFloat(s.colPaper), satGate = parseFloat(s.colSat), total = Math.round(parseFloat(s.colPoints));
  const cand = pens.map(function () { return { pts: [], wsum: 0 }; });
  for (let i = 0; i < PGW * PGH; i++) {
    const lab = rgbToOklab(g.pRgbG[i * 3], g.pRgbG[i * 3 + 1], g.pRgbG[i * 3 + 2]);
    const L = lab[0];
    if (L > paperL) continue; // paper rule
    const C = Math.sqrt(lab[1] * lab[1] + lab[2] * lab[2]);
    let best = 0, bd = Infinity, to = pens.length;
    if (C < satGate) to = 1; // saturation gate: greys -> black only
    for (let p = 0; p < to; p++) {
      const dl = lab[0] - pens[p].lab[0], da = lab[1] - pens[p].lab[1], db = lab[2] - pens[p].lab[2];
      const d2 = dl * dl + da * da + db * db;
      if (d2 < bd) { bd = d2; best = p; }
    }
    const w = Math.pow(1 - L, 2) * (1 + (g.pGradG ? 1.3 * g.pGradG[i] : 0));
    const gx = (i % PGW) * PCELL + PCELL / 2, gy = Math.floor(i / PGW) * PCELL + PCELL / 2;
    cand[best].pts.push([gx, gy, w]);
    cand[best].wsum += w;
  }
  let wtotal = 0, p2;
  for (p2 = 0; p2 < pens.length; p2++) wtotal += cand[p2].wsum;
  if (wtotal <= 0) return;
  for (p2 = 0; p2 < pens.length; p2++) {
    const share = Math.round(total * cand[p2].wsum / wtotal);
    if (share < 4 || cand[p2].pts.length < 4) continue;
    const pool = cand[p2].pts, picked = [];
    let guard = share * 60 + 500;
    while (picked.length < share && guard-- > 0) {
      const c = pool[Math.floor(ctx.rng() * pool.length)];
      if (ctx.rng() < c[2]) picked.push([c[0] + (ctx.rng() - 0.5) * PCELL, c[1] + (ctx.rng() - 0.5) * PCELL]);
    }
    if (picked.length < 2) continue;
    let tour = pNnTour(picked);
    if (picked.length > 60) { tour = pTwoOpt(tour, 20, 350); tour = pFixLongJumps(tour, 14, 200); }
    if (s.colSmooth) tour = pChaikin(tour, 1);
    const ptsPx = tour.map(function (p) { return mmToPx(g, p); });
    if (pathLen(ptsPx) >= 3) ctx.strokes.push({ pts: simplify(ptsPx, 1.4), pen: pens[p2] });
  }
}

// Stipple dots: the TSP sampler, each point a small circle.
export function portStipple(ctx) {
  const g = ctx.ensureGrids();
  const s = ctx.s;
  let pts = samplePoints(g, ctx.rng, Math.round(parseFloat(s.stipPoints)), parseFloat(s.stipGamma), 0.8, true);
  pts = relaxPoints(g, pts, Math.round(parseFloat(s.stipRelax)), g.pLinG);
  const r0 = parseFloat(s.stipR), vary = s.stipVary;
  for (let i = 0; i < pts.length; i++) {
    const d = darknessLinAt(g, pts[i][0], pts[i][1]);
    const r = vary ? r0 * (0.45 + 0.9 * d) : r0;
    const px = (pts[i][0] - g.oxm) / ctx.mmPx, py = (pts[i][1] - g.oym) / ctx.mmPx;
    const xi = Math.min(ctx.W - 1, Math.max(0, Math.round(px))), yi = Math.min(ctx.H - 1, Math.max(0, Math.round(py)));
    const idx = yi * ctx.W + xi;
    ctx.strokes.push({ circle: [px, py, r / ctx.mmPx], pen: nearestPen(ctx.pens, ctx.R[idx], ctx.G[idx], ctx.B[idx], ctx.colour) });
  }
}

// Spiral halftone: one Archimedean spiral out from the centre,
// its radius modulated by the local darkness.
export function portSpiral(ctx) {
  const g = ctx.ensureGrids();
  const s = ctx.s;
  const pitch = parseFloat(s.spirPitch), mod = parseFloat(s.spirMod), paper = parseFloat(s.spirPaper);
  const cx = 118 / 2, cy = 140 / 2, RMAX = 96;
  const paths = [];
  let run = null;
  function closeRun() { if (run && pathLen(run) >= 2) paths.push(run); run = null; }
  let theta = 0;
  while (true) {
    const rBase = pitch * theta / (2 * Math.PI);
    if (rBase > RMAX) break;
    const bx = cx + rBase * Math.cos(theta), by = cy + rBase * Math.sin(theta);
    const d = (bx >= 0 && bx <= 118 && by >= 0 && by <= 140) ? darknessAt(g, bx, by) : 0;
    let r = rBase + (d - 0.45) * pitch * 0.9 * mod;
    if (r < 0.2) r = 0.2;
    const x = cx + r * Math.cos(theta), y = cy + r * Math.sin(theta);
    const inside = x >= 0 && x <= 118 && y >= 0 && y <= 140;
    if (inside && d >= paper) {
      if (run && pDist(run[run.length - 1], [x, y]) > 3.5) closeRun();
      if (!run) run = [[x, y]]; else run.push([x, y]);
    } else closeRun();
    theta += 0.9 / Math.max(rBase, 3);
  }
  closeRun();
  paths.forEach(function (p) { ctx.addStroke(p.map(function (q) { return mmToPx(g, q); })); });
}

// Dither dots: error diffusion (Floyd–Steinberg / Atkinson) or
// Bayer ordered dithering on a plottable cell grid.
export function portDither(ctx) {
  const g = ctx.ensureGrids();
  const s = ctx.s;
  const cell = parseFloat(s.dithCell), dotScale = parseFloat(s.dithDot), method = s.dithMethod;
  const nx = Math.floor(118 / cell), ny = Math.floor(140 / cell);
  const dox = (118 - nx * cell) / 2, doy = (140 - ny * cell) / 2;
  const vals = new Float32Array(nx * ny), ink = new Uint8Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    vals[j * nx + i] = darknessAt(g, dox + (i + 0.5) * cell, doy + (j + 0.5) * cell);
  }
  if (method === "bayer") {
    const BAYER = [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]];
    for (let j2 = 0; j2 < ny; j2++) for (let i2 = 0; i2 < nx; i2++) {
      ink[j2 * nx + i2] = vals[j2 * nx + i2] > (BAYER[j2 % 4][i2 % 4] + 0.5) / 16 ? 1 : 0;
    }
  } else if (method === "atkinson") {
    for (let j3 = 0; j3 < ny; j3++) for (let i3 = 0; i3 < nx; i3++) {
      const idx3 = j3 * nx + i3, v3 = vals[idx3];
      const out3 = v3 >= 0.5 ? 1 : 0;
      ink[idx3] = out3;
      const err3 = (v3 - out3) / 8;
      [[1, 0], [2, 0], [-1, 1], [0, 1], [1, 1], [0, 2]].forEach(function (o) {
        const xx = i3 + o[0], yy = j3 + o[1];
        if (xx >= 0 && xx < nx && yy < ny) vals[yy * nx + xx] += err3;
      });
    }
  } else {
    // Floyd–Steinberg, serpentine scan
    for (let j4 = 0; j4 < ny; j4++) {
      const dirS = j4 % 2 === 0 ? 1 : -1;
      for (let k4 = 0; k4 < nx; k4++) {
        const i4 = dirS > 0 ? k4 : nx - 1 - k4;
        const idx4 = j4 * nx + i4, v4 = vals[idx4];
        const out4 = v4 >= 0.5 ? 1 : 0;
        ink[idx4] = out4;
        const err4 = v4 - out4;
        const pushErr = function (ii, jj, f) {
          if (ii >= 0 && ii < nx && jj < ny) vals[jj * nx + ii] += err4 * f;
        };
        pushErr(i4 + dirS, j4, 7 / 16);
        pushErr(i4 - dirS, j4 + 1, 3 / 16);
        pushErr(i4, j4 + 1, 5 / 16);
        pushErr(i4 + dirS, j4 + 1, 1 / 16);
      }
    }
  }
  const r = Math.max(0.35, cell * 0.30 * dotScale);
  for (let j5 = 0; j5 < ny; j5++) for (let i5 = 0; i5 < nx; i5++) {
    if (!ink[j5 * nx + i5]) continue;
    const px = (dox + (i5 + 0.5) * cell - g.oxm) / ctx.mmPx, py = (doy + (j5 + 0.5) * cell - g.oym) / ctx.mmPx;
    const xi = Math.min(ctx.W - 1, Math.max(0, Math.round(px))), yi = Math.min(ctx.H - 1, Math.max(0, Math.round(py)));
    const idx = yi * ctx.W + xi;
    ctx.strokes.push({ circle: [px, py, r / ctx.mmPx], pen: nearestPen(ctx.pens, ctx.R[idx], ctx.G[idx], ctx.B[idx], ctx.colour) });
  }
}
