// Contours: FDoG edges traced along the edge-tangent flow, then a
// de-overlap pass where the longest lines win. Runs for the Sketch
// shading engines only — Wave stripes and the ported engines are complete
// drawings on their own, so they skip contours.

import { traceLine } from '../image.js';
import { pathLen, rdp } from '../geometry.js';
import { nearestPen } from '../pens.js';

export function contourPass(ctx) {
  const { W, H, N, detail, rdpEps, colour, pens, R, G, B } = ctx;
  const { fdogImg, etfAng } = ctx.field;
  const { gx, gy } = ctx;

  // Threshold with real bite across the whole slider: detail 0 keeps only
  // the strongest edges in the photo, detail 1 keeps faint texture too.
  const thrEdge = 0.92 - detail * 0.74; // FDoG response 0..1 -> detail 0: 0.92, detail 1: 0.18
  // No new contour may start within suppR px of an accepted one. Without
  // this, every wide edge spawned several near-parallel traces a pixel or
  // two apart, which read as one thick, dense stroke no slider could thin
  // out. Low detail spaces lines further apart; high detail lets them
  // pack closer.
  const suppR = Math.max(1, Math.round(4.6 - detail * 3.1)); // detail 0..1 -> 5..2 px (rounded)
  const minContourLen = 36 - detail * 26; // low detail also drops short fragments: 36..10 px
  const seen = new Uint8Array(N);
  const contourStrokes = []; // held back for the de-overlap pass below
  for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) {
    const a2 = y * W + x;
    if (fdogImg[a2] < thrEdge || seen[a2]) continue;
    // Local ridge check: stronger than neighbours across gradient.
    let gxm = gx[a2], gym = gy[a2];
    const gm = Math.hypot(gxm, gym) || 1;
    gxm /= gm; gym /= gm;
    const p1 = fdogImg[Math.round(y + gym) * W + Math.round(x + gxm)];
    const p2 = fdogImg[Math.round(y - gym) * W + Math.round(x - gxm)];
    if (fdogImg[a2] < p1 || fdogImg[a2] < p2) continue;
    const pts2 = traceLine(etfAng, W, H, x, y, 1.8, 220, fdogImg, thrEdge * 0.72);
    if (pathLen(pts2) < minContourLen) continue;
    // Stamp a disc of "seen" along the whole path, not just the traced
    // pixels: neighbouring ridge pixels off the exact trace line are
    // suppressed too.
    pts2.forEach(function (p) {
      const cx2 = Math.round(p[0]), cy2 = Math.round(p[1]);
      for (let yy = Math.max(0, cy2 - suppR); yy <= Math.min(H - 1, cy2 + suppR); yy++)
        for (let xx = Math.max(0, cx2 - suppR); xx <= Math.min(W - 1, cx2 + suppR); xx++)
          if ((xx - cx2) * (xx - cx2) + (yy - cy2) * (yy - cy2) <= suppR * suppR) seen[yy * W + xx] = 1;
    });
    // Contours default to black unless the local colour is strongly chromatic.
    const mid2 = pts2[Math.floor(pts2.length / 2)];
    const mi = Math.min(H - 1, Math.max(0, Math.round(mid2[1]))) * W + Math.min(W - 1, Math.max(0, Math.round(mid2[0])));
    const mxc = Math.max(R[mi], G[mi], B[mi]), mnc = Math.min(R[mi], G[mi], B[mi]);
    const penC = (colour && (mxc - mnc) > 70) ? nearestPen(pens, R[mi], G[mi], B[mi], true) : pens[0];
    contourStrokes.push({ pts: rdp(pts2, rdpEps), pen: penC, contour: true });
  }

  // Contour de-overlap: longest lines win.
  // Independent of the Detail slider: even when plenty of contours survive,
  // a line that mostly runs within one pen-width (~1.5 mm at plot scale) of
  // a longer, already-kept line is the same real edge traced twice — the
  // plotter would just ink over itself. Drop it. Lines are judged
  // longest-first, and each kept line stamps a pen-width corridor no later
  // line may mostly hug.
  const scFit = ctx.mmPx; // mm per image px, same fit as the SVG build
  const rPx = Math.max(2, 1.5 / scFit); // 1.5 mm in image px
  const corridor = new Uint8Array(N);
  const byLength = contourStrokes.map(function (s) { return { s: s, L: pathLen(s.pts), keep: false }; });
  byLength.sort(function (a, b) { return b.L - a.L; });
  byLength.forEach(function (e) {
    const pts = e.s.pts;
    let inside = 0, total = 0;
    // Judge and stamp along the SEGMENTS, sampled every ~rPx/2: contour
    // polylines are RDP-simplified, so a long straight run may hold only
    // its two endpoints — sampling the points alone would leave the middle
    // of the run outside the corridor and let a duplicate survive.
    function segSamples(fn) {
      for (let j = 0; j < pts.length; j++) {
        const pax = pts[j][0], pay = pts[j][1];
        const pbx = (j + 1 < pts.length) ? pts[j + 1][0] : pax, pby = (j + 1 < pts.length) ? pts[j + 1][1] : pay;
        const sl = Math.hypot(pbx - pax, pby - pay), steps = Math.max(1, Math.ceil(sl / (rPx * 0.5)));
        for (let stp = (j === 0 ? 0 : 1); stp <= steps; stp++) fn(pax + (pbx - pax) * stp / steps, pay + (pby - pay) * stp / steps);
      }
    }
    segSamples(function (sxp, syp) {
      const xi = Math.min(W - 1, Math.max(0, Math.round(sxp))), yi = Math.min(H - 1, Math.max(0, Math.round(syp)));
      total++;
      if (corridor[yi * W + xi]) inside++;
    });
    if (total && inside / total >= 0.7) return; // mostly retraces a kept line
    e.keep = true;
    e.s._keep = true;
    segSamples(function (sxp, syp) {
      const cx3 = Math.round(sxp), cy3 = Math.round(syp);
      for (let yy = Math.max(0, cy3 - Math.ceil(rPx)); yy <= Math.min(H - 1, cy3 + Math.ceil(rPx)); yy++)
        for (let xx = Math.max(0, cx3 - Math.ceil(rPx)); xx <= Math.min(W - 1, cx3 + Math.ceil(rPx)); xx++)
          if ((xx - cx3) * (xx - cx3) + (yy - cy3) * (yy - cy3) <= rPx * rPx) corridor[yy * W + xx] = 1;
    });
  });
  contourStrokes.forEach(function (s) {
    if (s._keep) { delete s._keep; ctx.strokes.push(s); }
  });
}
