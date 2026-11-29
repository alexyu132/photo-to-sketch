// The bed-sized analysis grid for the ported engines (TSP, Colour TSP,
// Stipple, Spiral, Dither) and the direction field: 262 x 311 cells of
// 0.45 mm, sampled from the photo through the same 118x140 fit as the SVG
// output, so geometry is produced in bed millimetres and converted back
// to image px for the shared SVG builder.
//
// Darkness comes from darkNC: the brightness / contrast / dramatic
// pipeline without the density cap, which these engines don't use.

import { PGW, PGH, PCELL } from './constants.js';
import { bilinear } from './image.js';
import { srgbToLin } from './color.js';

// Build the grids from the converter's image arrays. `img` carries the
// image-space arrays (R/G/B channels, darkNC) plus W/H/mmPx and the
// brightness/contrast settings.
//
// NOTE (AUDIT.md F4): the colour grid re-applies the brightness/contrast
// transform to channels that already carry it. That is the pre-refactor
// behaviour, preserved verbatim — it is invisible at defaults (0/0) and
// changing it would change output for non-default settings.
export function buildPortGrids(img) {
  const { W, H, mmPx, R, G, B, darkNC, userContrast, brightOff } = img;
  const oxm = (118 - W * mmPx) / 2, oym = (140 - H * mmPx) / 2;
  const pDarkG = new Float32Array(PGW * PGH);
  const pRgbG = new Uint8ClampedArray(PGW * PGH * 3);
  const chans = [R, G, B];
  for (let gy = 0; gy < PGH; gy++) for (let gx = 0; gx < PGW; gx++) {
    const gi = gy * PGW + gx;
    const fx = ((gx + 0.5) * PCELL - oxm) / mmPx, fy = ((gy + 0.5) * PCELL - oym) / mmPx;
    if (fx < 0 || fy < 0 || fx > W - 1 || fy > H - 1) {
      pRgbG[gi * 3] = 255; pRgbG[gi * 3 + 1] = 255; pRgbG[gi * 3 + 2] = 255;
      continue;
    }
    pDarkG[gi] = bilinear(darkNC, W, H, fx, fy);
    for (let ch = 0; ch < 3; ch++) {
      let v = bilinear(chans[ch], W, H, fx, fy) / 255;
      v = (v - 0.5) * userContrast + 0.5 + brightOff;
      if (v < 0) v = 0;
      if (v > 1) v = 1;
      pRgbG[gi * 3 + ch] = Math.round(v * 255);
    }
  }
  // Linear-light darkness on the same grid: the TSP / stipple samplers
  // weight points by physical coverage, not sRGB darkness.
  const pLinG = new Float32Array(PGW * PGH);
  for (let gi2 = 0; gi2 < PGW * PGH; gi2++) {
    const vv = 1 - pDarkG[gi2];
    pLinG[gi2] = 1 - srgbToLin(vv * 255);
  }
  // Gradient magnitude of the darkness grid — lets the samplers spend
  // points on edges / micro-texture instead of flat areas.
  const pGradG = new Float32Array(PGW * PGH);
  for (let y2 = 0; y2 < PGH; y2++) for (let x2 = 0; x2 < PGW; x2++) {
    const xm2 = x2 > 0 ? x2 - 1 : x2, xp2 = x2 < PGW - 1 ? x2 + 1 : x2;
    const ym2 = y2 > 0 ? y2 - 1 : y2, yp2 = y2 < PGH - 1 ? y2 + 1 : y2;
    const gxv = pDarkG[y2 * PGW + xp2] - pDarkG[y2 * PGW + xm2];
    const gyv = pDarkG[yp2 * PGW + x2] - pDarkG[ym2 * PGW + x2];
    let m = Math.sqrt(gxv * gxv + gyv * gyv) / 0.30;
    if (m > 1) m = 1;
    pGradG[y2 * PGW + x2] = Math.sqrt(m);
  }
  return { pDarkG, pRgbG, pLinG, pGradG, oxm, oym, mmPx };
}

// Bilinear sample of a PGW x PGH grid array, in bed-millimetre coords.
export function gridAt(g, arr, x, y) {
  if (!arr) return 0;
  if (x < 0) x = 0;
  if (y < 0) y = 0;
  if (x > 118) x = 118;
  if (y > 140) y = 140;
  const fx = x / 118 * (PGW - 1), fy = y / 140 * (PGH - 1);
  return bilinear(arr, PGW, PGH, fx, fy);
}

export function darknessAt(g, x, y) { return gridAt(g, g.pDarkG, x, y); }
export function darknessLinAt(g, x, y) { return gridAt(g, g.pLinG, x, y); }
export function gradAt(g, x, y) { return gridAt(g, g.pGradG, x, y); }

// Bed millimetres -> image px.
export function mmToPx(g, p) { return [(p[0] - g.oxm) / g.mmPx, (p[1] - g.oym) / g.mmPx]; }
