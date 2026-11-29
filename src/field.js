// Direction field + coherent edges, built once per conversion on the
// 0.45 mm analysis grid, then upsampled to image resolution:
// - structure tensor of the darkness grid, smoothed coherence-adaptively
//   (small sigma where coherence is high, large where it is low; a single
//   uniform sigma at the Smoothing slider when Adaptive is off) -> the
//   flow direction field, flat areas blended to the 45 deg diagonal;
// - ETF: two Kang-style iterations over that field (spatial x magnitude x
//   direction weights, sign-flipped tangents) -> the edge-tangent field;
// - FDoG: a difference-of-Gaussians run across the flow (along the
//   gradient direction, following the field), accumulated along the flow,
//   twice -> the coherent edge response the contour pass traces.
// Returns { flowXi, flowYi, etfAng, fdogImg } (image-resolution arrays).

import { PGW, PGH, PCELL } from './constants.js';
import { gaussBlur, bilinear } from './image.js';

export function buildField(g, img, smoothMm, adaptive) {
  const { W, H, mmPx } = img;
  const N = W * H;
  const GN = PGW * PGH;
  const d45x = Math.cos(Math.PI / 4), d45y = Math.sin(Math.PI / 4);

  // Edge-extended darkness: outside the fitted photo the grid repeats the
  // nearest photo-edge value, so the fit border is not a fake cliff edge
  // for the tensor / FDoG windows that reach across it.
  const ex0 = Math.max(0, Math.ceil(g.oxm / PCELL - 0.5));
  const ex1 = Math.min(PGW - 1, Math.floor(((W - 1) * mmPx + g.oxm) / PCELL - 0.5));
  const ey0 = Math.max(0, Math.ceil(g.oym / PCELL - 0.5));
  const ey1 = Math.min(PGH - 1, Math.floor(((H - 1) * mmPx + g.oym) / PCELL - 0.5));
  const darkX = new Float32Array(GN);
  for (let y = 0; y < PGH; y++) {
    const syE = y < ey0 ? ey0 : (y > ey1 ? ey1 : y);
    for (let x = 0; x < PGW; x++) {
      const sxE = x < ex0 ? ex0 : (x > ex1 ? ex1 : x);
      darkX[y * PGW + x] = g.pDarkG[syE * PGW + sxE];
    }
  }
  const ggx = new Float32Array(GN), ggy = new Float32Array(GN);
  for (let y = 0; y < PGH; y++) for (let x = 0; x < PGW; x++) {
    const xm = x > 0 ? x - 1 : x, xp = x < PGW - 1 ? x + 1 : x;
    const ym = y > 0 ? y - 1 : y, yp = y < PGH - 1 ? y + 1 : y;
    ggx[y * PGW + x] = darkX[y * PGW + xp] - darkX[y * PGW + xm];
    ggy[y * PGW + x] = darkX[yp * PGW + x] - darkX[ym * PGW + x];
  }
  const txx = new Float32Array(GN), txy = new Float32Array(GN), tyy = new Float32Array(GN);
  for (let i = 0; i < GN; i++) { txx[i] = ggx[i] * ggx[i]; txy[i] = ggx[i] * ggy[i]; tyy[i] = ggy[i] * ggy[i]; }

  let Txx, Txy, Tyy, cohSrc;
  if (adaptive) {
    // Smoothness is the midpoint: small ~0.4x, large ~2x (in grid cells).
    const sLo = Math.max(0.5, 0.4 * smoothMm / PCELL), sHi = Math.max(1, 2 * smoothMm / PCELL);
    const hx = gaussBlur(txx, PGW, PGH, sHi), hy = gaussBlur(txy, PGW, PGH, sHi), hz = gaussBlur(tyy, PGW, PGH, sHi);
    const lx = gaussBlur(txx, PGW, PGH, sLo), ly = gaussBlur(txy, PGW, PGH, sLo), lz = gaussBlur(tyy, PGW, PGH, sLo);
    cohSrc = { xx: hx, xy: hy, yy: hz };
    Txx = new Float32Array(GN); Txy = new Float32Array(GN); Tyy = new Float32Array(GN);
    for (let i = 0; i < GN; i++) {
      const a = hx[i] - hz[i], b = 2 * hy[i], tr = hx[i] + hz[i];
      const coh = tr > 1e-9 ? Math.sqrt(a * a + b * b) / tr : 0;
      const wgt = Math.min(1, coh * 8); // high coherence -> small sigma, keeps detail
      Txx[i] = lx[i] * wgt + hx[i] * (1 - wgt);
      Txy[i] = ly[i] * wgt + hy[i] * (1 - wgt);
      Tyy[i] = lz[i] * wgt + hz[i] * (1 - wgt);
    }
  } else {
    const sU = Math.max(0.5, smoothMm / PCELL);
    Txx = gaussBlur(txx, PGW, PGH, sU);
    Txy = gaussBlur(txy, PGW, PGH, sU);
    Tyy = gaussBlur(tyy, PGW, PGH, sU);
    cohSrc = { xx: Txx, xy: Txy, yy: Tyy };
  }
  const coh = new Float32Array(GN), magN = new Float32Array(GN);
  for (let i = 0; i < GN; i++) {
    const a2 = cohSrc.xx[i] - cohSrc.yy[i], b2 = 2 * cohSrc.xy[i], tr2 = cohSrc.xx[i] + cohSrc.yy[i];
    coh[i] = tr2 > 1e-9 ? Math.min(1, Math.sqrt(a2 * a2 + b2 * b2) / tr2) : 0;
  }
  // Gradient strength on an ABSOLUTE scale (sqrt of tensor trace, in
  // darkness-per-cell units): percentile normalization would call a
  // uniform ramp "strong gradient everywhere" and a soft cone a
  // full-strength edge — both must stay near zero here.
  const mx1 = gaussBlur(txx, PGW, PGH, 1), mz1 = gaussBlur(tyy, PGW, PGH, 1);
  const magScale = 0.35;
  for (let i = 0; i < GN; i++) magN[i] = Math.min(1, Math.sqrt(Math.max(0, mx1[i] + mz1[i])) / magScale);

  // Flow direction per cell: minor axis of the tensor, flat areas blended
  // toward the 45 deg diagonal in doubled-angle space (never cancels).
  const dirX = new Float32Array(GN), dirY = new Float32Array(GN);
  const flat2 = Math.PI / 2; // 2 * 45 deg
  for (let i = 0; i < GN; i++) {
    const th0 = 0.5 * Math.atan2(2 * Txy[i], Txx[i] - Tyy[i]) + Math.PI / 2;
    const phi = 2 * th0;
    const delta = (flat2 - phi + Math.PI) % (2 * Math.PI) - Math.PI;
    const wgtF = Math.min(1, coh[i] * 8);
    const th = 0.5 * (phi + delta * (1 - wgtF));
    dirX[i] = Math.cos(th); dirY[i] = Math.sin(th);
  }

  // ETF: iterative tangent smoothing with spatial, magnitude (tanh) and
  // direction weights — aligns tangents along edges without averaging
  // across them.
  let etx = Float32Array.from(dirX), ety = Float32Array.from(dirY);
  const ER = 2, wsTab = [];
  for (let oy = -ER; oy <= ER; oy++) for (let ox = -ER; ox <= ER; ox++) wsTab.push(Math.exp(-(ox * ox + oy * oy) / (2 * 1.2 * 1.2)));
  for (let it = 0; it < 2; it++) {
    const nxA = new Float32Array(GN), nyA = new Float32Array(GN);
    for (let y = 0; y < PGH; y++) for (let x = 0; x < PGW; x++) {
      const ci = y * PGW + x, cx0 = etx[ci], cy0 = ety[ci];
      let ax = 0, ay = 0, ti = 0;
      for (let oy2 = -ER; oy2 <= ER; oy2++) for (let ox2 = -ER; ox2 <= ER; ox2++, ti++) {
        const xx = x + ox2, yy = y + oy2;
        if (xx < 0 || yy < 0 || xx >= PGW || yy >= PGH) continue;
        const ni = yy * PGW + xx;
        const dot = cx0 * etx[ni] + cy0 * ety[ni];
        const wm = 0.5 + 0.5 * Math.tanh((magN[ni] - magN[ci]) / 0.08);
        const w = wsTab[ti] * wm * Math.abs(dot), sgn = dot < 0 ? -1 : 1;
        ax += w * sgn * etx[ni]; ay += w * sgn * ety[ni];
      }
      const mm = Math.hypot(ax, ay);
      if (mm > 1e-9) { nxA[ci] = ax / mm; nyA[ci] = ay / mm; } else { nxA[ci] = cx0; nyA[ci] = cy0; }
    }
    etx = nxA; ety = nyA;
  }

  // FDoG: DoG across the flow. The sample path follows the gradient
  // direction field (perpendicular to the ETF), so the filter bends with
  // the edge instead of cutting across it.
  const sigC = 1.0, sigS = 1.6; // in grid cells: 1 cell ~ 0.45 mm ~ w
  const dogW = [], tapC = [], tapS = [];
  for (let k = -6; k <= 6; k++) {
    const t = k * 0.5;
    tapC.push(Math.exp(-t * t / (2 * sigC * sigC)) / sigC);
    tapS.push(Math.exp(-t * t / (2 * sigS * sigS)) / sigS);
  }
  // Renormalize the wider Gaussian's taps so both halves carry equal
  // total weight over the truncated window: the kernel is then exactly
  // zero-sum (a constant field gives exactly zero) without the response
  // loss a flat DC shift would cause on real edges.
  let sumC = 0, sumS = 0;
  for (let k2 = 0; k2 < 13; k2++) { sumC += tapC[k2]; sumS += tapS[k2]; }
  for (let k3 = 0; k3 < 13; k3++) dogW.push(tapC[k3] - tapS[k3] * (sumC / sumS));
  function fdogAt(cx, cy) {
    let sum = dogW[6] * bilinear(darkX, PGW, PGH, cx, cy);
    for (let sgnI = 0; sgnI < 2; sgnI++) {
      const sgn = sgnI === 0 ? 1 : -1;
      let px = cx, py = cy;
      for (let st = 1; st <= 6; st++) {
        const txv = bilinear(etx, PGW, PGH, px, py), tyv = bilinear(ety, PGW, PGH, px, py);
        px += (-tyv) * 0.5 * sgn; py += txv * 0.5 * sgn;
        sum += dogW[6 + st * sgn] * bilinear(darkX, PGW, PGH, px, py);
      }
    }
    return sum;
  }
  const dog = new Float32Array(GN);
  for (let y = 0; y < PGH; y++) for (let x = 0; x < PGW; x++) dog[y * PGW + x] = fdogAt(x, y);
  // A constant field must give a zero response: remove the median.
  const sD = Float32Array.from(dog);
  sD.sort();
  const medD = sD[Math.floor(GN / 2)];
  for (let i = 0; i < GN; i++) dog[i] -= medD;
  // Accumulate the DoG response along the flow (Gaussian window, sigma_m
  // 3 cells), twice — this is what joins broken edge fragments into long
  // coherent lines.
  function accumAlongFlow(src) {
    const out = new Float32Array(GN);
    for (let yy2 = 0; yy2 < PGH; yy2++) for (let xx2 = 0; xx2 < PGW; xx2++) {
      const ci2 = yy2 * PGW + xx2;
      let sum = bilinear(src, PGW, PGH, xx2, yy2), wsum = 1;
      for (let sgnI2 = 0; sgnI2 < 2; sgnI2++) {
        const sgn2 = sgnI2 === 0 ? 1 : -1;
        let px2 = xx2, py2 = yy2;
        for (let st2 = 1; st2 <= 6; st2++) {
          const tx2 = bilinear(etx, PGW, PGH, px2, py2), ty2 = bilinear(ety, PGW, PGH, px2, py2);
          const ddx = tx2 * sgn2, ddy = ty2 * sgn2;
          px2 += ddx * 0.5; py2 += ddy * 0.5;
          const wgt2 = Math.exp(-(st2 * 0.5) * (st2 * 0.5) / (2 * 3 * 3));
          sum += wgt2 * bilinear(src, PGW, PGH, px2, py2); wsum += wgt2;
        }
      }
      out[ci2] = sum / wsum;
    }
    return out;
  }
  const fResp = accumAlongFlow(accumAlongFlow(dog));
  // Absolute response scale: a full-contrast step edge measures ~0.35 in
  // these units, so 0.30 as the reference keeps gentle curvature (a soft
  // cone peaks ~0.12) below the contour threshold instead of normalizing
  // it up to full strength.
  const fdogG = new Float32Array(GN);
  for (let i = 0; i < GN; i++) {
    let v = fResp[i] / 0.30;
    if (v < 0) v = 0;
    if (v > 1) v = 1;
    v += 0.3 * magN[i]; // step edges register even where the DoG straddles them
    fdogG[i] = v > 1 ? 1 : v;
  }

  // Upsample field + edge response to image resolution.
  const flowXi = new Float32Array(N), flowYi = new Float32Array(N);
  const etfAng = new Float32Array(N), fdogImg = new Float32Array(N);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const fx = ((x * mmPx + g.oxm) / PCELL) - 0.5, fy = ((y * mmPx + g.oym) / PCELL) - 0.5;
    const idx = y * W + x;
    const vx = bilinear(dirX, PGW, PGH, fx, fy), vy = bilinear(dirY, PGW, PGH, fx, fy);
    const m1 = Math.hypot(vx, vy);
    if (m1 > 1e-9) { flowXi[idx] = vx / m1; flowYi[idx] = vy / m1; } else { flowXi[idx] = d45x; flowYi[idx] = d45y; }
    const ex2 = bilinear(etx, PGW, PGH, fx, fy), ey2 = bilinear(ety, PGW, PGH, fx, fy);
    etfAng[idx] = Math.atan2(ey2, ex2);
    fdogImg[idx] = bilinear(fdogG, PGW, PGH, fx, fy);
  }
  return { flowXi, flowYi, etfAng, fdogImg };
}
