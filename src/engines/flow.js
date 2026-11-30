// Shading engines: Gradient hatch, Flow squiggle, Flow field.
// Each takes the converter context `ctx` (see convert.js) and appends
// strokes via ctx.addStroke(). Logic verbatim from index.html.

import { traceLine } from '../image.js';
import { pathLen, rdp, smoothFlowLine } from '../geometry.js';
import { bayerDither } from '../pens.js';
import { cmykChannelPen } from '../cmyk.js';

const D45X = Math.cos(Math.PI / 4), D45Y = Math.sin(Math.PI / 4);

// Gradient (straight hatch, clipped runs).
export function gradientPass(ctx, spacingScale, levels) {
  const { W, H, dark, density } = ctx;
  const dirs = [Math.PI / 4, -Math.PI / 4, 0];
  for (let li = 0; li < levels; li++) {
    const thr = 0.10 + li * 0.20; // darkness threshold per level
    let spacing = (30 - li * 5.5) / density * spacingScale;
    if (spacing < 2.2) spacing = 2.2;
    const dir = dirs[li % dirs.length] + ctx.s.hatchAngle * Math.PI / 180; // Hatch angle slider rotates the whole set
    const dx = Math.cos(dir), dy = Math.sin(dir), px = -dy, py = dx;
    const diag = Math.hypot(W, H);
    for (let o = -diag; o < diag; o += spacing) {
      let run = null;
      for (let s = -diag; s < diag; s += 2) {
        const cx = W / 2 + dx * s + px * o, cy = H / 2 + dy * s + py * o;
        const xi = Math.round(cx), yi = Math.round(cy);
        const ok = xi >= 0 && yi >= 0 && xi < W && yi < H && dark[yi * W + xi] >= thr && !ctx.isPaper(yi * W + xi);
        if (ok) { if (!run) run = [[cx, cy]]; else run.push([cx, cy]); }
        else { if (run && run.length > 3) ctx.addStroke(run); run = null; }
      }
      if (run && run.length > 3) ctx.addStroke(run);
    }
  }
}

// Flow (streamlines per tone level).
export function flowPass(ctx, spacingScale) {
  const { W, H, N, dark, density, flow } = ctx;
  const levels = [0.03, 0.22, 0.42, 0.62, 0.80];
  const occupied = new Uint8Array(N);
  for (let li = 0; li < levels.length; li++) {
    const thr = levels[li];
    let spacing = (26 - li * 4.2) / density * spacingScale;
    if (spacing < 2.4) spacing = 2.4;
    const off = (li % 2) * spacing * 0.5;
    for (let sy = spacing * 0.5 + off; sy < H; sy += spacing) {
      for (let sx = spacing * 0.5 + ((Math.round(sy / spacing) % 2) * spacing * 0.35); sx < W; sx += spacing) {
        const jx = sx + (Math.sin(sy * 12.9898 + sx * 0.7) * 0.5) * spacing * 0.3;
        const xi = Math.min(W - 1, Math.max(0, Math.round(jx))), yi = Math.min(H - 1, Math.max(0, Math.round(sy)));
        const idx = yi * W + xi;
        if (dark[idx] < thr || ctx.isPaper(idx)) continue;
        if (occupied[idx]) continue;
        const maxSteps = Math.max(3, Math.round((li === 0 ? 7 : 26) * ctx.s.strokeLen)); // light level = short dashes; Stroke length slider scales both
        const pts = traceLine(flow, W, H, jx, sy, 2.2, maxSteps, dark, Math.max(0, thr - 0.14));
        if (pathLen(pts) < (li === 0 ? 5 : 9)) continue;
        pts.forEach(function (p) {
          const a = Math.min(H - 1, Math.max(0, Math.round(p[1]))) * W + Math.min(W - 1, Math.max(0, Math.round(p[0])));
          occupied[a] = 1;
        });
        ctx.addStroke(pts);
      }
    }
  }
}

// Flow field (evenly spaced streamlines, Plotcaster-style).
// Direction comes from the shared field (buildField): a structure tensor
// smoothed coherence-adaptively, so the angle is sign-invariant and never
// flips, and flat areas drift to the 45 deg diagonal. Streamlines are
// seeded darkest-first and kept evenly spaced, the spacing set by the
// 0.42 mm line over linear-light coverage: 0.5 mm in shadow out to
// 2.9 mm in light, paper left blank. Traced lines are RDP-simplified at
// 0.1 mm, then given one Chaikin pass split at sharp corners.
export function flowFieldPass(ctx) {
  const { W, H, N, darkLin, mmPx, density, densityCap, rdpEps } = ctx;
  const { flowXi, flowYi } = ctx.field;
  const dv = [0, 0];
  function tensorDir(x, y) { // bilinear sample of the shared direction field
    if (x < 0) x = 0;
    if (y < 0) y = 0;
    if (x > W - 2) x = W - 2;
    if (y > H - 2) y = H - 2;
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const i00 = y0 * W + x0;
    const dx = (flowXi[i00] * (1 - fx) + flowXi[i00 + 1] * fx) * (1 - fy) + (flowXi[i00 + W] * (1 - fx) + flowXi[i00 + W + 1] * fx) * fy;
    const dy = (flowYi[i00] * (1 - fx) + flowYi[i00 + 1] * fx) * (1 - fy) + (flowYi[i00 + W] * (1 - fx) + flowYi[i00 + W + 1] * fx) * fy;
    const m = Math.hypot(dx, dy);
    if (m > 1e-9) { dv[0] = dx / m; dv[1] = dy / m; } else { dv[0] = D45X; dv[1] = D45Y; }
  }
  const flowScale = parseFloat(ctx.s.flowSpacing) || 1;
  function sepAt(idx) { // required line spacing in px, from tone: linear
    // interpolation between the calibrated endpoints — shadow 1.2 w and
    // light 7 w at the 0.42 mm line — driven by linear-light coverage.
    // The coverage is square-rooted, so dark areas tighten faster than a
    // straight line would give: a window that reads as black gets close
    // to solid instead of a grey hatch, while the endpoints (and light
    // areas) are unchanged.
    let cov = darkLin[idx];
    if (cov > densityCap) cov = densityCap;
    const mm = (2.94 - (2.94 - 0.5) * Math.sqrt(cov)) * flowScale;
    return mm / mmPx / density;
  }
  const stamp = new Int32Array(N); // seed-blocking corridor, radius 0.72 x spacing
  const stampStop = new Int32Array(N); // trace-stopping corridor, radius 0.5 x spacing:
  // a running line keeps this much clearance from a finished one, so the
  // pixel-rounded stop test cannot clip a line that was seeded legally
  // just outside the wider seed corridor
  function traceHalf(x, y, sgn, ownMap, stepBase) {
    let h = 0.25 / mmPx;
    if (h < 1) h = 1;
    if (h > 2.5) h = 2.5; // ~0.25 mm RK2 steps
    const pts = [];
    let px = 0, py = 0, have = false;
    const own = ownMap || new Map(); // cells this line has visited, by step: a
    // streamline in a field with closed loops (rings around a smooth
    // extremum) would otherwise circle until the step cap, inking the
    // same ring over and over — stop when it comes back to a cell from
    // well earlier in the line (the other half shares the map, so a ring
    // is drawn once, not once per half)
    const sBase = stepBase || 0;
    for (let s = 0; s < 600; s++) {
      tensorDir(x, y);
      let dx = dv[0] * sgn, dy = dv[1] * sgn;
      if (have && dx * px + dy * py < 0) { dx = -dx; dy = -dy; }
      const mx = x + dx * h * 0.5, my = y + dy * h * 0.5; // RK2 midpoint
      if (mx < 1 || my < 1 || mx > W - 2 || my > H - 2) break;
      tensorDir(mx, my);
      let ex = dv[0], ey = dv[1];
      if (ex * dx + ey * dy < 0) { ex = -ex; ey = -ey; }
      const nx = x + ex * h, ny = y + ey * h;
      if (nx < 1 || ny < 1 || nx > W - 2 || ny > H - 2) break;
      const idx = Math.round(ny) * W + Math.round(nx);
      if (darkLin[idx] < 0.03 || ctx.isPaper(idx)) break;
      if (stampStop[idx] !== 0) break; // would hug a finished line — stop instead
      const okey = Math.floor(nx / 2) + ":" + Math.floor(ny / 2);
      const oPrev = own.get(okey);
      if (oPrev !== undefined && (s + sBase) - oPrev > 24 && s > 24) break; // closed loop
      if (oPrev === undefined) own.set(okey, s + sBase);
      pts.push([nx, ny]); x = nx; y = ny; px = ex; py = ey; have = true;
    }
    return pts;
  }
  // Candidate seeds on a fine grid, tried darkest-first.
  let minSep = 0.5 * flowScale / mmPx / density;
  if (minSep < 2) minSep = 2;
  const cell = minSep * 0.85, seeds = [];
  for (let sy = cell * 0.5; sy < H - 1; sy += cell) for (let sx = cell * 0.5; sx < W - 1; sx += cell) {
    let hs = Math.sin(sx * 127.1 + sy * 311.7) * 43758.5453;
    hs -= Math.floor(hs);
    const jx = sx + (hs - 0.5) * cell * 0.5, jy = sy + (hs - 0.5) * cell * 0.5;
    seeds.push({ x: jx, y: jy, d: darkLin[Math.round(jy) * W + Math.round(jx)] });
  }
  seeds.sort(function (a, b) { return b.d - a.d; });
  let lineId = 0, drawn = 0;
  for (let si = 0; si < seeds.length; si++) {
    const sd = seeds[si];
    if (sd.d < 0.02) break; // sorted darkest-first: the rest is paper
    const sidx = Math.round(sd.y) * W + Math.round(sd.x);
    if (stamp[sidx] !== 0 || ctx.isPaper(sidx)) continue;
    lineId++;
    const ownMap = new Map();
    const bwd = traceHalf(sd.x, sd.y, -1, ownMap, 0);
    bwd.reverse();
    const fwd = traceHalf(sd.x, sd.y, 1, ownMap, 100000);
    const pts0 = bwd.concat([[sd.x, sd.y]], fwd);
    if (pathLen(pts0) < Math.max(9, 2.5 / mmPx)) continue; // minimum line 2.5 mm: shorter stubs cost a lift each and read as dashes
    const rawPts = pts0; // the corridor below is stamped from the raw trace:
    // RDP would strip the intermediate points and leave the middle of a
    // long straight run unstamped, letting later lines overlap it
    const pts = smoothFlowLine(rdp(pts0, rdpEps)); // simplify first, then smooth
    // Stamp corridors along the finished line; their radii follow the local
    // spacing, so the next line stops about one spacing away, never on top.
    let lastX = 1e9, lastY = 1e9;
    for (let pi = 0; pi < rawPts.length; pi++) {
      const p = rawPts[pi];
      const pxi = Math.min(W - 1, Math.max(0, Math.round(p[0]))), pyi = Math.min(H - 1, Math.max(0, Math.round(p[1])));
      const rSep = sepAt(pyi * W + pxi);
      let rS = rSep * 0.72; // seed corridor: sets the achieved spacing
      if (rS < 1.2) rS = 1.2;
      if (rS > 30) rS = 30;
      let rT = rSep * 0.5; // stop corridor (Jobard-Lefer dtest = 0.5 dsep)
      if (rT < 1) rT = 1;
      if (rT > 30) rT = 30;
      if (pi !== rawPts.length - 1 && Math.hypot(p[0] - lastX, p[1] - lastY) < rT * 0.5) continue;
      lastX = p[0]; lastY = p[1];
      const ri = Math.ceil(rS);
      for (let yy = Math.max(0, pyi - ri); yy <= Math.min(H - 1, pyi + ri); yy++)
        for (let xx = Math.max(0, pxi - ri); xx <= Math.min(W - 1, pxi + ri); xx++) {
          const dd = (xx - pxi) * (xx - pxi) + (yy - pyi) * (yy - pyi);
          if (dd <= rS * rS) stamp[yy * W + xx] = lineId;
          if (dd <= rT * rT) stampStop[yy * W + xx] = lineId;
        }
    }
    // Pen per stroke, pseudo-CMYK (cmyk.js cmykChannelPen, the Wave
    // stripes decomposition): the stroke's average colour along its
    // length is decomposed into C/M/Y/K channel darknesses, and one
    // channel pen is sampled per stroke with probability proportional
    // to its channel darkness — so an orange stroke draws in pink/red
    // in proportion, a purple in pink/violet/blue, a grey mostly in
    // black, and solid colours stay solid. One pen per stroke, so the
    // path count cannot explode. The draw is the coarse 16 px Bayer
    // dither at the stroke's seed position, never the session RNG, so
    // re-converting reproduces the same SVG. Colour off keeps the old
    // behaviour (penAtPx -> black).
    let forcedPen = null;
    if (ctx.colour) {
      let sr = 0, sg = 0, sb = 0, sn = 0;
      const step = Math.max(1, Math.floor(pts.length / 8));
      for (let qi = 0; qi < pts.length; qi += step) {
        const qxi = Math.min(W - 1, Math.max(0, Math.round(pts[qi][0])));
        const qyi = Math.min(H - 1, Math.max(0, Math.round(pts[qi][1])));
        const qidx = qyi * W + qxi;
        sr += ctx.R[qidx]; sg += ctx.G[qidx]; sb += ctx.B[qidx]; sn++;
      }
      forcedPen = cmykChannelPen(sr / sn, sg / sn, sb / sn, ctx.pens, bayerDither(sd.x, sd.y));
    }
    ctx.addStroke(pts, forcedPen, 0.9);
    if (++drawn >= 2600) break;
  }
}
