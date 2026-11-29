// Point samplers for the ported engines: darkness-weighted rejection
// sampling and Secord weighted-Voronoi (Lloyd) relaxation. Pure — the RNG
// and the grids are passed in.

import { PGW, PGH, PCELL } from './constants.js';
import { darknessAt, darknessLinAt, gradAt } from './grids.js';

// Rejection-sample points with probability ∝ darkness^gamma, plus an
// edge boost: steep-gradient locations accept extra points even where
// the tone itself is mid/light.
export function samplePoints(g, rng, count, gamma, edgeBoost, useLin) {
  const pts = [];
  let guard = count * 160 + 4000;
  while (pts.length < count && guard-- > 0) {
    const x = rng() * 118, y = rng() * 140;
    const d = useLin ? darknessLinAt(g, x, y) : darknessAt(g, x, y);
    let dd = d;
    if (useLin && dd < 0.12) dd = 0; // dots only where the linear-light tone is real
    let w = Math.pow(dd, gamma);
    if (edgeBoost && g.pGradG) {
      const gr = gradAt(g, x, y);
      w += edgeBoost * 0.55 * gr * (1 - w) * Math.min(1, dd * 3 + 0.2);
      if (w > 0.98) w = 0.98;
    }
    if ((dd > 0.01 || w > 0.25) && rng() < w) pts.push([x, y]);
  }
  return pts;
}

// Secord weighted-Voronoi stippling, discrete form (StippleGen-style):
// assign each sample cell of the darkness grid to its nearest point,
// then move every point to the darkness-weighted centroid of its cell.
// Assignment runs on a half-resolution grid via a bucket index.
export function relaxPoints(g, pts, iters, grid) {
  const DG = grid || g.pDarkG;
  const n = pts.length;
  if (!iters || n < 10 || !g.pDarkG) return pts;
  if (n > 30000) iters = Math.min(iters, 2);
  if (n > 60000) iters = Math.min(iters, 1);
  const S = 6, BW = Math.ceil(118 / S), BH = Math.ceil(140 / S);
  let out = pts.map(function (p) { return [p[0], p[1]]; });
  for (let it = 0; it < iters; it++) {
    const buckets = new Array(BW * BH);
    let bi;
    for (bi = 0; bi < BW * BH; bi++) buckets[bi] = [];
    function bIdx(x, y) {
      let bx = Math.floor(x / S);
      if (bx < 0) bx = 0;
      if (bx >= BW) bx = BW - 1;
      let by = Math.floor(y / S);
      if (by < 0) by = 0;
      if (by >= BH) by = BH - 1;
      return by * BW + bx;
    }
    for (let i = 0; i < n; i++) buckets[bIdx(out[i][0], out[i][1])].push(i);
    const sx = new Float64Array(n), sy = new Float64Array(n), sw = new Float64Array(n);
    for (let gy = 1; gy < PGH; gy += 2) for (let gx = 1; gx < PGW; gx += 2) {
      const cx = gx * PCELL, cy = gy * PCELL;
      const cbx = Math.floor(cx / S), cby = Math.floor(cy / S);
      let best = -1, bd = Infinity;
      for (let r = 0; r <= 3; r++) {
        for (let byy = cby - r; byy <= cby + r; byy++) {
          if (byy < 0 || byy >= BH) continue;
          for (let bxx = cbx - r; bxx <= cbx + r; bxx++) {
            if (bxx < 0 || bxx >= BW) continue;
            if (Math.max(Math.abs(bxx - cbx), Math.abs(byy - cby)) !== r) continue;
            const arr = buckets[byy * BW + bxx];
            for (let t = 0; t < arr.length; t++) {
              const pi = arr[t], dx = out[pi][0] - cx, dy = out[pi][1] - cy, dd = dx * dx + dy * dy;
              if (dd < bd) { bd = dd; best = pi; }
            }
          }
        }
        if (best >= 0 && r * S * r * S >= bd) break;
      }
      if (best < 0) continue;
      const wgt = 0.03 + DG[gy * PGW + gx];
      sx[best] += cx * wgt; sy[best] += cy * wgt; sw[best] += wgt;
    }
    for (let k = 0; k < n; k++) {
      if (sw[k] > 0) out[k] = [sx[k] / sw[k], sy[k] / sw[k]];
    }
  }
  return out;
}
