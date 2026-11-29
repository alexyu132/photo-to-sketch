// Path geometry: simplification, smoothing, length, ordering, merging.
// Pure — no DOM, importable in Node. Verbatim logic from index.html.

export function simplify(pts, minDist) {
  if (pts.length < 3) return pts;
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = out[out.length - 1], b = pts[i];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) >= minDist) out.push(b);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

// Ramer–Douglas–Peucker: drop points within eps of the chord, so collinear
// runs and pixel staircase collapse without moving the line.
export function rdp(pts, eps) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const seg = stack.pop(), a = pts[seg[0]], b = pts[seg[1]];
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1e-9;
    let dmax = 0, idx = -1;
    for (let i = seg[0] + 1; i < seg[1]; i++) {
      const d = Math.abs((pts[i][0] - a[0]) * dy - (pts[i][1] - a[1]) * dx) / len;
      if (d > dmax) { dmax = d; idx = i; }
    }
    if (dmax > eps && idx > 0) { keep[idx] = 1; stack.push([seg[0], idx]); stack.push([idx, seg[1]]); }
  }
  const out = [];
  for (let j = 0; j < pts.length; j++) if (keep[j]) out.push(pts[j]);
  return out.length >= 2 ? out : pts;
}

export function chaikinPass(pts) {
  if (pts.length < 3) return pts;
  const out = [pts[0]];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    out.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25]);
    out.push([a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

// One Chaikin pass, but split at turns sharper than ~1 rad so real corners
// stay hard corners; only the gentle stretches are smoothed.
export function smoothFlowLine(pts) {
  if (pts.length < 3) return pts;
  const out = [];
  let seg = [pts[0]];
  function flush() {
    const src = (seg.length >= 3) ? chaikinPass(seg) : seg;
    for (let k = (out.length ? 1 : 0); k < src.length; k++) out.push(src[k]);
  }
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1], b = pts[i], c = pts[i + 1];
    const v1x = b[0] - a[0], v1y = b[1] - a[1], v2x = c[0] - b[0], v2y = c[1] - b[1];
    const m1 = Math.hypot(v1x, v1y), m2 = Math.hypot(v2x, v2y);
    let ang = 0;
    if (m1 > 1e-6 && m2 > 1e-6) {
      let cs = (v1x * v2x + v1y * v2y) / (m1 * m2);
      if (cs > 1) cs = 1;
      if (cs < -1) cs = -1;
      ang = Math.acos(cs);
    }
    seg.push(b);
    if (ang > 1.0) { flush(); seg = [b]; }
  }
  seg.push(pts[pts.length - 1]);
  flush();
  return out.length >= 2 ? out : pts;
}

export function pathLen(pts) {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return L;
}

// Thin a densely sampled sine down to ~9 points per wave for plot speed:
// keep a point every minStep px and always keep each peak and trough, so
// the polyline still reads as a smooth sine but with far fewer, longer
// segments the plotter can run through at speed.
export function thinSine(pts, horiz, minStep) {
  if (pts.length < 4) return pts;
  const out = [pts[0]];
  let last = pts[0];
  for (let i = 1; i < pts.length - 1; i++) {
    const off = horiz ? 1 : 0;
    const d1 = pts[i][off] - pts[i - 1][off], d2 = pts[i + 1][off] - pts[i][off];
    const extremum = d1 * d2 < 0; // direction change in the offset = peak or trough
    if (extremum || Math.hypot(pts[i][0] - last[0], pts[i][1] - last[1]) >= minStep) { out.push(pts[i]); last = pts[i]; }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

// Order paths so each starts near where the previous ended, reversing a path
// when its far end is closer — cuts pen-up travel without changing the drawing.
export function orderNN(list) {
  if (list.length < 3) return list;
  const rest = list.slice(), out = [rest.shift()];
  let ex = out[0].pts[out[0].pts.length - 1][0], ey = out[0].pts[out[0].pts.length - 1][1];
  while (rest.length) {
    let bi = 0, bd = Infinity, brev = false;
    for (let i = 0; i < rest.length; i++) {
      const p = rest[i].pts, a = p[0], b = p[p.length - 1];
      const d1 = (a[0] - ex) * (a[0] - ex) + (a[1] - ey) * (a[1] - ey);
      const d2 = (b[0] - ex) * (b[0] - ex) + (b[1] - ey) * (b[1] - ey);
      if (d1 < bd) { bd = d1; bi = i; brev = false; }
      if (d2 < bd) { bd = d2; bi = i; brev = true; }
    }
    const nxt = rest.splice(bi, 1)[0];
    if (brev) nxt.pts.reverse();
    out.push(nxt);
    ex = nxt.pts[nxt.pts.length - 1][0]; ey = nxt.pts[nxt.pts.length - 1][1];
  }
  return out;
}

// Linemerge: join paths of one pen whose endpoints nearly touch (<= tol,
// in the caller's units) into single paths — each join removes a pen lift.
// Only same-flag paths merge (contours keep their own stroke class), and a
// join never draws more than tol of extra line.
export function mergeStrokes(list, tol) {
  const paths = list.filter(function (s) { return !!s.pts; });
  if (paths.length < 2 || tol <= 0) return paths;
  const tol2 = tol * tol, used = new Set(), out = [];
  const buckets = new Map();
  function bk(x, y) { return Math.floor(x / tol) + "," + Math.floor(y / tol); }
  paths.forEach(function (s, i) {
    [0, 1].forEach(function (e) {
      const p = e ? s.pts[s.pts.length - 1] : s.pts[0];
      const k = bk(p[0], p[1]);
      if (!buckets.has(k)) buckets.set(k, []);
      buckets.get(k).push({ i: i, e: e });
    });
  });
  function findMate(cur, atStart) {
    const p = atStart ? cur.pts[0] : cur.pts[cur.pts.length - 1];
    const bx = Math.floor(p[0] / tol), by = Math.floor(p[1] / tol);
    for (let yy = by - 1; yy <= by + 1; yy++) for (let xx = bx - 1; xx <= bx + 1; xx++) {
      const arr = buckets.get(xx + "," + yy);
      if (!arr) continue;
      for (let t = 0; t < arr.length; t++) {
        const cand = paths[arr[t].i];
        if (used.has(cand)) continue;
        if (!!cand.contour !== !!cur.contour) continue;
        const q = arr[t].e ? cand.pts[cand.pts.length - 1] : cand.pts[0];
        const dx = q[0] - p[0], dy = q[1] - p[1];
        if (dx * dx + dy * dy <= tol2) return { cand: cand, candEnd: arr[t].e };
      }
    }
    return null;
  }
  paths.forEach(function (s) {
    if (used.has(s)) return;
    used.add(s);
    const cur = { pts: s.pts.slice(), pen: s.pen };
    if (s.contour) cur.contour = true;
    let grew = true, guard = 0;
    while (grew && guard++ < 64) {
      grew = false;
      let m = findMate(cur, false);
      if (m) {
        used.add(m.cand);
        let cp = m.cand.pts;
        if (!m.candEnd) cp = cp.slice().reverse();
        cur.pts = cur.pts.concat(cp.slice(1));
        grew = true;
        continue;
      }
      m = findMate(cur, true);
      if (m) {
        used.add(m.cand);
        let cp2 = m.cand.pts;
        if (m.candEnd) cp2 = cp2.slice().reverse();
        cur.pts = cp2.concat(cur.pts.slice(1));
        grew = true;
      }
    }
    out.push(cur);
  });
  return out;
}
