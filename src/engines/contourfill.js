// Contour + fill: sharp outlines for logos, diagrams and flat artwork,
// with 3D-printer-style infill as a second step. Replaces Gradient hatch
// (2026-12-06): gradient hatch blurred edges and hatched by tone, which
// is the wrong tool for flat colour shapes.
//
// How it works:
//  1. Posterize — every pixel is labelled by its nearest pen in OKLab
//     (neutrals go black; near-white is paper), so a flat colour area
//     becomes one region with a hard boundary. No blur anywhere, so the
//     boundary sits within ~1 px of the true edge.
//  2. Denoise — one 3x3 majority pass over colour pixels only: a pixel
//     that sits in no 2x2 block of its own label is part of a 1 px-wide
//     structure, and if its colour is also far from its assigned pen
//     (an anti-aliased blend, not a solid thin line) it is flipped to
//     the majority label around it. This breaks the 1 px bridges that
//     anti-aliasing and JPEG noise draw across letter counters and thin
//     gaps — without it, a bridge draws as a diagonal line joining two
//     parts that were never joined, and a lone wrong-pen speck on an
//     edge splits the outline and inserts a fragment in another pen.
//     Paper pixels are never flipped (a 1 px white gap is a real gap).
//  3. Clean up — connected colour components smaller than the Detail
//     slider's minimum area are reassigned to their majority neighbour.
//     Paper components are NEVER reassigned: a paper hole is a letter
//     counter or a real gap, and merging it at low detail erases the
//     counter and lets the fill run straight across it. White specks
//     inside a colour stay paper — their contour is dropped by the
//     1 mm length filter and the gap they leave in a fill line is
//     invisible — so the Detail slider can only remove colour specks,
//     never create lines.
//  4. Contours — the region boundaries are traced with marching squares
//     on the label map (pixel edges, not a smoothed field), RDP-
//     simplified with a 1 px floor on the eps (the pixel staircase's
//     corners stick out ~0.7 px, so a smaller eps keeps the staircase
//     and the curve reads rasterized), then smoothed with one
//     corner-preserving Chaikin pass (the Flow-field smoother): gentle
//     stretches become smooth vectors, turns sharper than ~1 rad stay
//     hard corners, so a curve reads as a curve and a corner stays a
//     corner. The chain follows one label pair at a time, so at a junction where three
//     regions meet a boundary never turns onto another region's edge.
//     A boundary shared by two colours is drawn once, in the darker pen.
//  5. Fill — a second, separate step: slicer-style infill lines at the
//     Infill angle, clipped to each region and inset ~0.15 mm from its
//     outline, spaced by the region's darkness (dense in dark areas,
//     sparse in pale ones — the Flow-field spacing curve, so a pale fill
//     reads pale). Lines, or Grid (a second pass at +90 deg).
//  6. Blend — where a region's mean colour is far from any pen (OKLab
//     distance > 0.10), its infill lines split across the pseudo-CMYK
//     channel pens (cmykChannelPen, the Flow-field blend), so orange
//     fills pink/red/black in proportion instead of banding to red.
//     Colours close to a pen fill solid in that pen. The blend is
//     decided per infill line from the colour beneath that line, not
//     per label: two colours sharing a pen (a red circle touching an
//     orange triangle) must not average each other away. The Blend
//     in-between colours checkbox turns this off: with it off, every
//     fill line draws in the region's closest pen.

import { rdp, pathLen, smoothFlowLine } from '../geometry.js';
import { nearestPen, bayerDither } from '../pens.js';
import { rgbToOklab, srgbToLin } from '../color.js';
import { cmykChannelPen } from '../cmyk.js';

// Below this HSV saturation a pixel can only be black (neutrals). The
// gate is low on purpose — the 2026-11-27 stripes revert showed a 0.25
// gate sends pale blues to black; without any gate a mid grey's nearest
// pen is turquoise and a light grey's is sky.
const SAT_GATE = 0.10;
// OKLab distance from a region's mean colour to its pen: closer draws
// solid in that pen, farther blends across the CMYK channel pens.
// Measured 2026-12-06: near-pen colours sit at 0.00-0.08 (red circle
// 0.019, teal 0.061, green 0.076, violet 0.084), between-pen colours at
// 0.13+ (orange 0.130, dark blue 0.139, salmon 0.161).
const BLEND_DIST = 0.10;
const MIN_CONTOUR_MM = 1.0;

export function buildLabels(ctx) {
  const { W, H, N, R, G, B, pens, colour } = ctx;
  const labels = new Int16Array(N);
  if (!colour) {
    for (let i = 0; i < N; i++) labels[i] = ctx.isPaper(i) ? -1 : 0;
    return labels;
  }
  // Nearest-pen lookup, cached per 5-bit RGB bucket (32,768 buckets):
  // flat artwork reuses a handful of colours, so the cache makes the
  // per-pixel OKLab match cheap; bucketing shifts a boundary by at most
  // the 8-level quantisation, far below a pixel's worth of edge error.
  const cache = new Map();
  for (let i = 0; i < N; i++) {
    if (ctx.isPaper(i)) { labels[i] = -1; continue; }
    const r = R[i], g = G[i], b = B[i];
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    let v = cache.get(key);
    if (v === undefined) {
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      const sat = mx > 0 ? (mx - mn) / mx : 0;
      v = sat < SAT_GATE ? 0 : pens.indexOf(nearestPen(pens, r, g, b, true));
      cache.set(key, v);
    }
    labels[i] = v;
  }
  return labels;
}

// One 3x3 majority pass over colour pixels only (colour mode; in
// greyscale a 1 px line is the drawing, so this never runs there).
// A colour pixel is "thin" when no 2x2 block of its own label contains
// it: a 1 px line in any direction — axis-aligned or a 45 deg staircase
// — has none, while a 2 px line and a real corner do. If a thin pixel's
// colour is also far from its assigned pen (an anti-aliased blend, not
// a solid thin line) it is flipped to the majority label around it
// (paper included), so the bridge breaks instead of tracing as a
// diagonal across a counter. A solid 1 px line stays: its colour is
// close to its pen, so the Detail slider — not this pass — decides its
// fate. Paper pixels are never flipped: a 1 px white gap between
// strokes is a real gap. Flips are collected first and applied after
// the scan, so the pass sees the original map.
const DENOISE_DIST = 0.10;
export function denoiseLabels(ctx, labels) {
  const { W, H, R, G, B, pens } = ctx;
  const flip = new Int16Array(W * H).fill(-2); // -2 = keep
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    const lab = labels[i];
    if (lab < 0) continue;
    let thick = false;
    for (let by = -1; by <= 0 && !thick; by++) for (let bx = -1; bx <= 0 && !thick; bx++) {
      let all = true;
      for (let dy = 0; dy < 2 && all; dy++) for (let dx = 0; dx < 2 && all; dx++) {
        const nx = x + bx + dx, ny = y + by + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H || labels[ny * W + nx] !== lab) all = false;
      }
      if (all) thick = true;
    }
    if (thick) continue;
    const votes = new Map();
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const nl = labels[ny * W + nx];
      if (nl === lab) continue;
      // Only the surrounding labels vote: a 1 px line votes for
      // itself, so counting its own pixels would keep every bridge.
      votes.set(nl, (votes.get(nl) || 0) + 1);
    }
    const penLab = pens[lab].lab;
    const pl = rgbToOklab(R[i], G[i], B[i]);
    const d = Math.hypot(pl[0] - penLab[0], pl[1] - penLab[1], pl[2] - penLab[2]);
    if (d <= DENOISE_DIST) continue;
    let best = lab, bestN = -1;
    votes.forEach(function (n, l) { if (n > bestN) { bestN = n; best = l; } });
    if (best !== lab) flip[i] = best;
  }
  for (let i = 0; i < W * H; i++) if (flip[i] !== -2) labels[i] = flip[i];
}

// Reassign connected colour components smaller than minArea to their
// majority neighbouring label. Two passes: a small component's neighbour
// may itself be small and get reassigned in the same pass.
// 4-connectivity, so a diagonal touch does not merge two regions.
// Paper components are never reassigned: a paper hole is a letter
// counter or a real gap, and merging it at low detail erases the
// counter and lets the fill run straight across it. White specks inside
// a colour stay paper — their contour is dropped by the 1 mm length
// filter and the gap they leave in a fill line is invisible.
export function cleanupLabels(labels, W, H, minArea) {
  const N = W * H;
  const seen = new Uint8Array(N);
  const stack = [];
  for (let pass = 0; pass < 2; pass++) {
    seen.fill(0);
    for (let start = 0; start < N; start++) {
      if (seen[start]) continue;
      const lab = labels[start];
      stack.length = 0;
      stack.push(start);
      seen[start] = 1;
      const comp = [];
      while (stack.length) {
        const cur = stack.pop();
        comp.push(cur);
        const cx = cur % W, cy = (cur / W) | 0;
        if (cx > 0 && !seen[cur - 1] && labels[cur - 1] === lab) { seen[cur - 1] = 1; stack.push(cur - 1); }
        if (cx < W - 1 && !seen[cur + 1] && labels[cur + 1] === lab) { seen[cur + 1] = 1; stack.push(cur + 1); }
        if (cy > 0 && !seen[cur - W] && labels[cur - W] === lab) { seen[cur - W] = 1; stack.push(cur - W); }
        if (cy < H - 1 && !seen[cur + W] && labels[cur + W] === lab) { seen[cur + W] = 1; stack.push(cur + W); }
      }
      if (lab < 0 || comp.length >= minArea) continue;
      const votes = new Map();
      for (let k = 0; k < comp.length; k++) {
        const px = comp[k], pxX = px % W, pxY = (px / W) | 0;
        const nb = [];
        if (pxX > 0) nb.push(labels[px - 1]);
        if (pxX < W - 1) nb.push(labels[px + 1]);
        if (pxY > 0) nb.push(labels[px - W]);
        if (pxY < H - 1) nb.push(labels[px + W]);
        for (let n = 0; n < nb.length; n++) {
          if (nb[n] === lab) continue;
          votes.set(nb[n], (votes.get(nb[n]) || 0) + 1);
        }
      }
      let best = lab, bestN = 0;
      votes.forEach(function (n, l) { if (n > bestN) { bestN = n; best = l; } });
      if (best !== lab) for (let k = 0; k < comp.length; k++) labels[comp[k]] = best;
    }
  }
}

// Trace every boundary between different labels as polylines, one pen
// per run. `labels` is an Int16Array (W*H), -1 for paper, else a pen
// index. Returns [{ pts, pen }] in image-px coords, RDP-simplified.
// The boundary runs along pixel edges (half a pixel from either centre),
// so a straight logo edge comes out as two points and a sharp corner
// stays a corner. No border segments: a region that runs off the photo
// edge ends as an open polyline at the edge instead of drawing a frame
// around the bed.
export function traceLabelBoundaries(labels, W, H, pens, mmPx, rdpEps) {
  // The boundary follows pixel edges, so it is a 1 px staircase: its
  // corners stick out ~0.7 px from the true edge, and RDP with an eps
  // below that keeps the staircase (the "rasterized" look). Floor the
  // eps at 1 px so the staircase collapses and the curve comes out as
  // a smooth vector; sharp corners still survive (a real corner's
  // deviation from any chord is far larger than 1 px).
  const eps = Math.max(rdpEps, 1.0);
  const VW = W + 1;
  const segs = []; // { a, b, l1, l2 } — vertex ids and the labels each side
  function penForPair(l1, l2) {
    if (l1 < 0) return pens[l2];
    if (l2 < 0) return pens[l1];
    const a = pens[l1], b = pens[l2];
    const la = a.lab ? a.lab[0] : 0.5, lb = b.lab ? b.lab[0] : 0.5;
    return la <= lb ? a : b; // shared boundary: the darker pen defines it
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const l = labels[y * W + x];
    if (x + 1 < W) {
      const r = labels[y * W + x + 1];
      if (r !== l) segs.push({ a: y * VW + x + 1, b: (y + 1) * VW + x + 1, l1: l, l2: r });
    }
    if (y + 1 < H) {
      const d = labels[(y + 1) * W + x];
      if (d !== l) segs.push({ a: (y + 1) * VW + x, b: (y + 1) * VW + x + 1, l1: l, l2: d });
    }
  }
  const adj = new Map();
  segs.forEach(function (s, i) {
    if (!adj.has(s.a)) adj.set(s.a, []);
    if (!adj.has(s.b)) adj.set(s.b, []);
    adj.get(s.a).push(i);
    adj.get(s.b).push(i);
  });
  const vx = function (id) { return id % VW; };
  const vy = function (id) { return Math.floor(id / VW); };
  const used = new Uint8Array(segs.length);
  const out = [];
  const minLenPx = MIN_CONTOUR_MM / mmPx;
  for (let si = 0; si < segs.length; si++) {
    if (used[si]) continue;
    used[si] = 1;
    const s0 = segs[si];
    const pts = [[vx(s0.a), vy(s0.a)], [vx(s0.b), vy(s0.b)]];
    const segPens = [penForPair(s0.l1, s0.l2)];
    let cur = s0.b, prev = s0.a;
    let inL1 = s0.l1, inL2 = s0.l2;
    const start = s0.a;
    let closed = false;
    // Greedy chain: at each vertex take the unused segment that
    // continues straightest — but only among segments separating the
    // SAME pair of labels as the one we arrived on. A boundary is the
    // edge between two specific regions; at a junction where three
    // regions meet, turning onto another pair's edge would join two
    // parts of the drawing that were never joined. Only if no
    // same-pair segment is unused (a degenerate vertex) fall back to
    // the straightest segment of any pair.
    for (let guard = 0; guard <= segs.length; guard++) {
      const inDx = vx(cur) - vx(prev), inDy = vy(cur) - vy(prev);
      const cands = adj.get(cur) || [];
      let best = -1;
      for (let pass = 0; pass < 2 && best < 0; pass++) {
        let bestDot = -Infinity;
        for (let ci = 0; ci < cands.length; ci++) {
          if (used[cands[ci]]) continue;
          const c = segs[cands[ci]];
          if (pass === 0) {
            const samePair = (c.l1 === inL1 && c.l2 === inL2) || (c.l1 === inL2 && c.l2 === inL1);
            if (!samePair) continue;
          }
          const nxt = c.a === cur ? c.b : c.a;
          const dot = (vx(nxt) - vx(cur)) * inDx + (vy(nxt) - vy(cur)) * inDy;
          if (dot > bestDot) { bestDot = dot; best = cands[ci]; }
        }
      }
      if (best < 0) break;
      used[best] = 1;
      const bs = segs[best];
      const nxt = bs.a === cur ? bs.b : bs.a;
      pts.push([vx(nxt), vy(nxt)]);
      segPens.push(penForPair(bs.l1, bs.l2));
      inL1 = bs.l1; inL2 = bs.l2;
      prev = cur; cur = nxt;
      if (cur === start) { closed = true; break; }
    }
    // Split into single-pen runs (one boundary can separate different
    // label pairs along its length), RDP each, drop short ones.
    let runStart = 0;
    function flushRun(endSeg) {
      // Segments runStart..endSeg-1 share a pen; points runStart..endSeg.
      const runPts = pts.slice(runStart, endSeg + 1);
      const pen = segPens[runStart];
      let simp;
      const isWholeLoop = closed && runStart === 0 && endSeg === segPens.length;
      if (isWholeLoop && runPts.length > 3) {
        // Closed loop: RDP on a chain whose endpoints coincide is
        // degenerate (zero-length chord), so split at the point farthest
        // from the start and simplify the two halves.
        let k = 1, kd = -1;
        for (let i = 1; i < runPts.length - 1; i++) {
          const d = (runPts[i][0] - runPts[0][0]) * (runPts[i][0] - runPts[0][0])
            + (runPts[i][1] - runPts[0][1]) * (runPts[i][1] - runPts[0][1]);
          if (d > kd) { kd = d; k = i; }
        }
        simp = rdp(runPts.slice(0, k + 1), eps).concat(rdp(runPts.slice(k), eps).slice(1));
      } else {
        simp = rdp(runPts, eps);
      }
      // Smooth vectors, not staircase: one corner-preserving Chaikin
      // pass turns the pixel-edge staircase into a smooth curve while
      // keeping turns sharper than ~1 rad as hard corners. A closed
      // loop is rotated first so its seam sits at its sharpest turn (a
      // real corner), otherwise the seam keeps a kink.
      let sm = simp;
      if (simp.length >= 3) {
        if (isWholeLoop) {
          const n = simp.length - 1; // last point duplicates the first
          let k = 0, ka = -1;
          for (let i = 0; i < n; i++) {
            const a = simp[(i - 1 + n) % n], b = simp[i], c = simp[(i + 1) % n];
            const v1x = b[0] - a[0], v1y = b[1] - a[1], v2x = c[0] - b[0], v2y = c[1] - b[1];
            const m1 = Math.hypot(v1x, v1y), m2 = Math.hypot(v2x, v2y);
            let ang = 0;
            if (m1 > 1e-6 && m2 > 1e-6) {
              let cs = (v1x * v2x + v1y * v2y) / (m1 * m2);
              if (cs > 1) cs = 1;
              if (cs < -1) cs = -1;
              ang = Math.acos(cs);
            }
            if (ang > ka) { ka = ang; k = i; }
          }
          if (k > 0) sm = simp.slice(k).concat(simp.slice(1, k + 1));
        }
        sm = smoothFlowLine(sm);
      }
      if (sm.length >= 2 && pathLen(sm) >= minLenPx) out.push({ pts: sm, pen: pen });
    }
    for (let i = 1; i < segPens.length; i++) {
      if (segPens[i] !== segPens[i - 1]) { flushRun(i); runStart = i; }
    }
    flushRun(segPens.length);
  }
  return out;
}

// Slicer-style infill for one label: straight lines at `angleDeg`,
// spaced `spacingPx` apart, each run clipped to the label's pixels and
// inset from the outline so it never pokes outside the region. The pen
// for each run is decided from the colour beneath that run: close to
// the label pen it draws solid, far from any pen it blends across the
// CMYK channel pens (when `blend` is on).
function infillLabel(ctx, labels, labelIdx, spacingPx, angleDeg, blend) {
  const { W, H, pens } = ctx;
  const th = angleDeg * Math.PI / 180;
  const dx = Math.cos(th), dy = Math.sin(th), px = -dy, py = dx;
  const diag = Math.hypot(W, H);
  const inset = Math.max(1, Math.round(0.15 / ctx.mmPx)); // px: keep fill off the outline
  const pen0 = pens[labelIdx];
  const pen0Lab = pen0.lab;
  for (let o = -diag; o < diag; o += spacingPx) {
    let run = null;
    for (let s2 = -diag; s2 < diag; s2 += 1) {
      const cx = W / 2 + dx * s2 + px * o, cy = H / 2 + dy * s2 + py * o;
      const xi = Math.round(cx), yi = Math.round(cy);
      const inside = xi >= 0 && yi >= 0 && xi < W && yi < H && labels[yi * W + xi] === labelIdx;
      if (inside) { if (!run) run = [[cx, cy]]; else run.push([cx, cy]); }
      else {
        if (run) emitRun(run);
        run = null;
      }
    }
    if (run) emitRun(run);
  }
  function emitRun(run) {
    if (run.length <= inset * 2 + 2) return;
    const pts = run.slice(inset, run.length - inset);
    if (pathLen(pts) < 3) return;
    let pen = pen0;
    if (blend && pen0Lab) {
      // Mean colour along this run (sampled sparsely): a run through
      // the orange half of a red/orange shape blends, a run through
      // the red half stays solid.
      let sr = 0, sg = 0, sb = 0, sn = 0;
      const step = Math.max(1, Math.floor(pts.length / 12));
      for (let q = 0; q < pts.length; q += step) {
        const qxi = Math.min(W - 1, Math.max(0, Math.round(pts[q][0])));
        const qyi = Math.min(H - 1, Math.max(0, Math.round(pts[q][1])));
        const qi = qyi * W + qxi;
        sr += ctx.R[qi]; sg += ctx.G[qi]; sb += ctx.B[qi]; sn++;
      }
      const mr = sr / sn, mg = sg / sn, mb = sb / sn;
      const lab = rgbToOklab(mr, mg, mb);
      const d = Math.hypot(lab[0] - pen0Lab[0], lab[1] - pen0Lab[1], lab[2] - pen0Lab[2]);
      if (d > BLEND_DIST) {
        const mid = pts[Math.floor(pts.length / 2)];
        pen = cmykChannelPen(mr, mg, mb, pens, bayerDither(mid[0], mid[1]));
      }
    }
    ctx.addStroke(pts, pen, 3);
  }
}

export function contourFillPass(ctx) {
  const { W, H, N, mmPx, rdpEps, pens } = ctx;
  const s = ctx.s;
  const labels = buildLabels(ctx);
  // Break 1 px anti-aliased bridges before tracing (colour mode only;
  // in greyscale a 1 px line is the drawing).
  if (ctx.colour) denoiseLabels(ctx, labels);
  // Detail sets the smallest kept feature: detail 0 drops anything
  // under ~300 px (~8 mm^2), detail 1 keeps anything over ~4 px.
  const detail = ctx.detail; // 0..1
  const minArea = Math.round(4 + (1 - detail) * (1 - detail) * 300);
  cleanupLabels(labels, W, H, minArea);

  // Contours first — they are the drawing; fill is secondary.
  const contours = traceLabelBoundaries(labels, W, H, pens, mmPx, rdpEps);
  contours.forEach(function (c) {
    ctx.strokes.push({ pts: c.pts, pen: c.pen, contour: true });
  });

  if (!s.cfFill) return;

  // Per-label stats: mean colour sets the infill spacing (darkness
  // coverage); the blend decision is per infill line, in infillLabel.
  const stats = pens.map(function () { return { n: 0, sr: 0, sg: 0, sb: 0 }; });
  for (let i = 0; i < N; i++) {
    const l = labels[i];
    if (l < 0) continue;
    const st = stats[l];
    st.n++; st.sr += ctx.R[i]; st.sg += ctx.G[i]; st.sb += ctx.B[i];
  }
  const angles = s.cfPattern === "grid" ? [s.cfAngle, s.cfAngle + 90] : [s.cfAngle];
  for (let li = 0; li < pens.length; li++) {
    const st = stats[li];
    if (!st.n) continue;
    const mr = st.sr / st.n, mg = st.sg / st.n, mb = st.sb / st.n;
    const lum = 0.2126 * mr + 0.7152 * mg + 0.0722 * mb;
    const cov = 1 - srgbToLin(lum);
    // Flow-field spacing curve: 0.5 mm in shadow out to 2.9 mm in
    // light, scaled by the Fill spacing slider (same control shape as
    // Flow spacing) — a pale fill reads pale instead of solid.
    let spacingMm = (s.cfSpacing || 1) * (2.94 - 2.44 * Math.sqrt(Math.max(0, Math.min(1, cov))));
    if (spacingMm < 0.35) spacingMm = 0.35;
    if (spacingMm > 5) spacingMm = 5;
    const spacingPx = spacingMm / mmPx;
    for (let a = 0; a < angles.length; a++) {
      infillLabel(ctx, labels, li, spacingPx, angles[a], ctx.colour && s.cfBlend);
    }
  }
}
