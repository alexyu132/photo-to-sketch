// Image maths: separable Gaussian blur, clamped bilinear sampling, and
// streamline tracing. Pure — no DOM, importable in Node.

export function gaussBlur(src, W, H, sigma) {
  const r = Math.max(1, Math.round(sigma * 1.5)), k = [];
  let sum = 0, i, x, y;
  for (i = -r; i <= r; i++) { const v = Math.exp(-(i * i) / (2 * sigma * sigma)); k.push(v); sum += v; }
  for (i = 0; i < k.length; i++) k[i] /= sum;
  const tmp = new Float32Array(W * H), out = new Float32Array(W * H);
  for (y = 0; y < H; y++) for (x = 0; x < W; x++) {
    let a = 0;
    for (i = -r; i <= r; i++) { const xx = Math.min(W - 1, Math.max(0, x + i)); a += src[y * W + xx] * k[i + r]; }
    tmp[y * W + x] = a;
  }
  for (y = 0; y < H; y++) for (x = 0; x < W; x++) {
    let b = 0;
    for (i = -r; i <= r; i++) { const yy = Math.min(H - 1, Math.max(0, y + i)); b += tmp[yy * W + x] * k[i + r]; }
    out[y * W + x] = b;
  }
  return out;
}

// Clamped bilinear sample of a W x H grid array. (The original had two
// copies of this — bilinArr for image grids and bilinG for port grids —
/// with identical logic.)
export function bilinear(arr, W, H, fx, fy) {
  let x0 = Math.floor(fx), y0 = Math.floor(fy);
  if (x0 < 0) x0 = 0;
  if (y0 < 0) y0 = 0;
  if (x0 > W - 2) x0 = W - 2;
  if (y0 > H - 2) y0 = H - 2;
  let tx = fx - x0, ty = fy - y0;
  if (tx < 0) tx = 0;
  if (tx > 1) tx = 1;
  if (ty < 0) ty = 0;
  if (ty > 1) ty = 1;
  const i00 = y0 * W + x0;
  return (arr[i00] * (1 - tx) + arr[i00 + 1] * tx) * (1 - ty) +
         (arr[i00 + W] * (1 - tx) + arr[i00 + W + 1] * tx) * ty;
}

// Trace a streamline through an angle field; returns [[x,y],...].
// Walks forward and backward from the seed, keeping direction consistent
// (no 180 flips), and stops at the image edge or where `dark` falls below
// `stopBelow` (when a darkness field is given).
export function traceLine(ang, W, H, x0, y0, step, maxSteps, dark, stopBelow) {
  function walk(sign) {
    const pts = [[x0, y0]];
    let x = x0, y = y0;
    for (let i = 0; i < maxSteps; i++) {
      const xi = Math.round(x), yi = Math.round(y);
      if (xi < 0 || yi < 0 || xi >= W || yi >= H) break;
      if (dark && dark[yi * W + xi] < stopBelow) break;
      const a = ang[yi * W + xi];
      let nx = x + Math.cos(a) * step * sign, ny = y + Math.sin(a) * step * sign;
      // keep direction consistent (no 180 flips)
      const px = pts[pts.length - 1];
      if (pts.length > 1) {
        const qx = pts[pts.length - 2];
        if ((nx - px[0]) * (px[0] - qx[0]) + (ny - px[1]) * (px[1] - qx[1]) < 0) {
          nx = x - Math.cos(a) * step * sign;
          ny = y - Math.sin(a) * step * sign;
        }
      }
      x = nx; y = ny;
      pts.push([x, y]);
    }
    return pts;
  }
  const fwd = walk(1);
  const back = walk(-1);
  back.reverse();
  back.pop();
  return back.concat(fwd);
}
