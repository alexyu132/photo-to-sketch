// Shared helpers for the test suite: synthetic images in the
// { width, height, data } RGBA shape convertImage() takes.
export function makeImage(W, H, fn) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const [r, g, b] = fn(x, y, W, H);
    const i = (y * W + x) * 4;
    data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
  }
  return { width: W, height: H, data };
}

// A photo-like test image: sky gradient, sun, dark ground, a red circle
// and a green block — exercises colour pens, edges, and dark/light areas.
export function photoLike(W = 120, H = 140) {
  return makeImage(W, H, (x, y) => {
    if (y < H * 0.45) {
      // sky: light blue gradient, darker at top
      const t = y / (H * 0.45);
      return [Math.round(120 + 80 * t), Math.round(170 + 60 * t), 230];
    }
    if (y > H * 0.75) return [40, 35, 30]; // dark ground
    // mid band: warm wall with a red circle and a green block
    const dx = x - W * 0.3, dy = y - H * 0.6;
    if (dx * dx + dy * dy < (W * 0.14) ** 2) return [220, 40, 35];
    if (x > W * 0.62 && x < W * 0.9 && y > H * 0.52 && y < H * 0.72) return [60, 160, 70];
    return [205, 180, 140];
  });
}

export function greyGradient(W = 120, H = 140) {
  return makeImage(W, H, (x, y) => {
    const v = Math.round(255 * (x / W) * 0.7 + 255 * (y / H) * 0.3);
    return [v, v, v];
  });
}
