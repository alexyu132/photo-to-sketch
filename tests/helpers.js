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

// A synthetic colour ramp: hue across x, lightness 0.2–0.6 down y, at
// 0.9 saturation — every pen gets a region, so Colour TSP pen loss
// from a colour-grid error shows up as missing pen groups.
export function colourRamp(W = 120, H = 140) {
  return makeImage(W, H, (x, y) => {
    const h = (x / W) * 360, l = 0.2 + 0.4 * (y / H), s = 0.9;
    const c = (1 - Math.abs(2 * l - 1)) * s, hp = h / 60;
    const xx = c * (1 - Math.abs((hp % 2) - 1));
    let r = 0, g = 0, b = 0;
    if (hp < 1) { r = c; g = xx; } else if (hp < 2) { r = xx; g = c; }
    else if (hp < 3) { g = c; b = xx; } else if (hp < 4) { g = xx; b = c; }
    else if (hp < 5) { r = xx; b = c; } else { r = c; b = xx; }
    const m = l - c / 2;
    return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
  });
}
