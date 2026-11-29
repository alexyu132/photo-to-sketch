// TSP tour machinery for the ported engines: greedy nearest-neighbour
// tour (bucket-accelerated), windowed 2-opt, Or-opt, and the full 2-opt
// aimed at long jumps. Pure — no DOM, importable in Node.
//
// NOTE: the optimisers are wall-clock budgeted (performance.now()), so
// their output is timing-dependent by design — see AUDIT.md F6. `now` is
// injectable so tests can freeze time.

export function pDist(a, b) {
  const dx = a[0] - b[0], dy = a[1] - b[1];
  return Math.sqrt(dx * dx + dy * dy);
}

export function pChaikin(pts, iters) {
  let p = pts;
  for (let k = 0; k < iters; k++) {
    if (p.length < 3) break;
    const out = [p[0]];
    for (let i = 0; i < p.length - 1; i++) {
      const a = p[i], b = p[i + 1];
      out.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25]);
      out.push([a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
    }
    out.push(p[p.length - 1]);
    p = out;
  }
  return p;
}

// Full 2-opt aimed only at segments longer than thresh — windowed 2-opt
// cannot reach the sheet-crossing jumps greedy NN leaves between clusters.
export function pFixLongJumps(tour, thresh, budgetMs, now = () => performance.now()) {
  const n = tour.length;
  if (n < 4) return tour;
  const t0 = now();
  let improved = true;
  while (improved && now() - t0 < budgetMs) {
    improved = false;
    for (let i = 0; i < n - 1; i++) {
      const a = tour[i], b = tour[i + 1], dab = pDist(a, b);
      if (dab < thresh) continue;
      let bestJ = -1, bestGain = 1e-9;
      for (let j = 0; j < n - 1; j++) {
        if (j === i || j === i - 1) continue;
        const c = tour[j], d = tour[j + 1];
        const gain = dab + pDist(c, d) - pDist(a, c) - pDist(b, d);
        if (gain > bestGain) { bestGain = gain; bestJ = j; }
      }
      if (bestJ >= 0) {
        const lo0 = bestJ > i ? i + 1 : bestJ + 1;
        const hi0 = bestJ > i ? bestJ : i;
        let lo = lo0, hi = hi0;
        while (lo < hi) { const tmp = tour[lo]; tour[lo] = tour[hi]; tour[hi] = tmp; lo++; hi--; }
        improved = true;
      }
      if (now() - t0 > budgetMs) break;
    }
  }
  return tour;
}

// Or-opt: relocate runs of 1–3 consecutive tour points to a better slot
// among nearby tour positions (windowed, budgeted).
export function pOrOpt(tour, budgetMs, now = () => performance.now()) {
  const n = tour.length;
  if (n < 8) return tour;
  const t0 = now(), WIN = 44;
  for (let segLen = 3; segLen >= 1; segLen--) {
    let improved = true, guard = 0;
    while (improved && guard++ < 6 && now() - t0 < budgetMs) {
      improved = false;
      for (let i = 1; i + segLen < n; i++) {
        const a = tour[i - 1], b = tour[i + segLen];
        const s0 = tour[i], s1 = tour[i + segLen - 1];
        const removeGain = pDist(a, s0) + pDist(s1, b) - pDist(a, b);
        if (removeGain <= 0) continue;
        let bestJ = -1, bestGain = 1e-9, bestRev = false;
        for (let off = -WIN; off <= WIN; off++) {
          const j = i + segLen + off;
          if (j < 0 || j >= n - 1) continue;
          if (j >= i - 1 && j <= i + segLen - 1) continue;
          const c = tour[j], d = tour[j + 1];
          const base = pDist(c, d);
          const g1 = removeGain + base - pDist(c, s0) - pDist(s1, d);
          const g2 = removeGain + base - pDist(c, s1) - pDist(s0, d);
          if (g1 > bestGain) { bestGain = g1; bestJ = j; bestRev = false; }
          if (g2 > bestGain) { bestGain = g2; bestJ = j; bestRev = true; }
        }
        if (bestJ >= 0) {
          const seg = tour.splice(i, segLen);
          if (bestRev) seg.reverse();
          let insertAt = bestJ >= i ? bestJ - segLen + 1 : bestJ + 1;
          if (insertAt < 0) insertAt = 0;
          if (insertAt > tour.length) insertAt = tour.length;
          tour.splice.apply(tour, [insertAt, 0].concat(seg));
          improved = true;
          if (now() - t0 > budgetMs) break;
        }
      }
    }
    if (now() - t0 > budgetMs) break;
  }
  return tour;
}

// Greedy nearest-neighbour tour, accelerated with spatial buckets on a
// 3 mm grid: each step searches expanding bucket rings around the
// current point, stopping once no unscanned bucket can hold a closer one.
export function pNnTour(pts) {
  const n = pts.length;
  if (n < 2) return pts.slice();
  const used = new Uint8Array(n), tour = new Array(n);
  const S = 3;
  const BW = Math.ceil(118 / S), BH = Math.ceil(140 / S);
  const buckets = new Array(BW * BH), counts = new Int32Array(BW * BH);
  let i;
  for (i = 0; i < BW * BH; i++) buckets[i] = [];
  function bIdx(x, y) {
    let bx = Math.floor(x / S);
    if (bx < 0) bx = 0;
    if (bx >= BW) bx = BW - 1;
    let by = Math.floor(y / S);
    if (by < 0) by = 0;
    if (by >= BH) by = BH - 1;
    return by * BW + bx;
  }
  for (i = 0; i < n; i++) { const bi = bIdx(pts[i][0], pts[i][1]); buckets[bi].push(i); counts[bi]++; }
  let cur = 0;
  used[0] = 1;
  counts[bIdx(pts[0][0], pts[0][1])]--;
  tour[0] = pts[0];
  const maxR = Math.max(BW, BH);
  for (let k = 1; k < n; k++) {
    const cx = pts[cur][0], cy = pts[cur][1];
    let cbx = Math.floor(cx / S);
    if (cbx < 0) cbx = 0;
    if (cbx >= BW) cbx = BW - 1;
    let cby = Math.floor(cy / S);
    if (cby < 0) cby = 0;
    if (cby >= BH) cby = BH - 1;
    let best = -1, bd = Infinity;
    for (let r = 0; r <= maxR; r++) {
      for (let byy = cby - r; byy <= cby + r; byy++) {
        if (byy < 0 || byy >= BH) continue;
        for (let bxx = cbx - r; bxx <= cbx + r; bxx++) {
          if (bxx < 0 || bxx >= BW) continue;
          if (Math.max(Math.abs(bxx - cbx), Math.abs(byy - cby)) !== r) continue;
          const b = byy * BW + bxx;
          if (!counts[b]) continue;
          let arr = buckets[b];
          if (arr.length > 64 && counts[b] * 2 < arr.length) {
            const live = [];
            for (let u = 0; u < arr.length; u++) if (!used[arr[u]]) live.push(arr[u]);
            arr = buckets[b] = live;
          }
          for (let t = 0; t < arr.length; t++) {
            const pi = arr[t];
            if (used[pi]) continue;
            const dx = pts[pi][0] - cx, dy = pts[pi][1] - cy, d = dx * dx + dy * dy;
            if (d < bd) { bd = d; best = pi; }
          }
        }
      }
      if (best >= 0 && r * S * r * S >= bd) break;
    }
    cur = best;
    used[cur] = 1;
    counts[bIdx(pts[cur][0], pts[cur][1])]--;
    tour[k] = pts[cur];
  }
  return tour;
}

export function pTwoOpt(tour, win, budgetMs, now = () => performance.now()) {
  const n = tour.length;
  if (n < 4) return tour;
  const t0 = now();
  let improved = true;
  while (improved && now() - t0 < budgetMs) {
    improved = false;
    for (let i = 0; i < n - 2; i++) {
      const a = tour[i];
      let b = tour[i + 1], dab = pDist(a, b);
      const jmax = Math.min(n - 2, i + win);
      for (let j = i + 2; j <= jmax; j++) {
        const c = tour[j], d = tour[j + 1];
        if (pDist(a, c) + pDist(b, d) < dab + pDist(c, d) - 1e-9) {
          let lo = i + 1, hi = j;
          while (lo < hi) { const tmp = tour[lo]; tour[lo] = tour[hi]; tour[hi] = tmp; lo++; hi--; }
          improved = true;
          b = tour[i + 1]; dab = pDist(a, b);
        }
      }
      if (now() - t0 > budgetMs) break;
    }
  }
  return tour;
}
