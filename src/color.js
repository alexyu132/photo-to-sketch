// Colour maths: sRGB <-> linear <-> OKLab, and hue helpers.
// Pure — no DOM, importable in Node. Verbatim from the original index.html
// except that the duplicated RGB->hue/saturation computation shared by the
// stripe compensation tables is factored into rgbHueSat().

export function hexRgb(h) {
  return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
}

export function srgbToLin(c) {
  c /= 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function linToSrgb(l) {
  l = Math.min(1, Math.max(0, l));
  return (l <= 0.0031308 ? l * 12.92 : 1.055 * Math.pow(l, 1 / 2.4) - 0.055) * 255;
}

export function rgbToOklab(r, g, b) {
  const R = srgbToLin(r), G = srgbToLin(g), B = srgbToLin(b);
  let l = 0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B;
  let m = 0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B;
  let s = 0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B;
  l = Math.cbrt(l); m = Math.cbrt(m); s = Math.cbrt(s);
  return [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
          1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
          0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s];
}

// Hue of an [r,g,b] triplet in degrees (0-360), 0 when achromatic.
// Same arithmetic as the original penHue(), without the {rgb} wrapper.
export function rgbHue(rgb) {
  const c = rgb;
  const mx = Math.max(c[0], c[1], c[2]), mn = Math.min(c[0], c[1], c[2]), dl = mx - mn;
  if (dl === 0) return 0;
  let h;
  if (mx === c[0]) h = 60 * (((c[1] - c[2]) / dl) % 6);
  else if (mx === c[1]) h = 60 * ((c[2] - c[0]) / dl + 2);
  else h = 60 * ((c[0] - c[1]) / dl + 4);
  if (h < 0) h += 360;
  return h;
}

export function penHue(p) { return rgbHue(p.rgb); }

// Hue (deg) and HSV saturation (0-1) of an sRGB colour, plus max/min.
// Shared by stripeCompScale() and stripeSatScale(), which used to compute
// this independently with the same code.
export function rgbHueSat(r, g, b) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let hue = 0;
  if (d > 0) {
    if (mx === r) hue = ((g - b) / d) % 6;
    else if (mx === g) hue = (b - r) / d + 2;
    else hue = (r - g) / d + 4;
    hue *= 60;
    if (hue < 0) hue += 360;
  }
  return { hue, sat: mx > 0 ? d / mx : 0, mx, mn, d };
}
