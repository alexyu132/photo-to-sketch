// Pen sets: BIC Cristal Xtra Bold (default) and EYEYE gel.
// Pure — no DOM. `hex` is the pen's opaque cap colour: it is what the SVG
// carries, so the colour-plotter import matches it to the right pen.
// `previewHex` is the colour a single translucent layer of that pen
// actually plots on paper, measured from the user's ASC overlap-strip
// photo (2026-11-27, white-balanced against the paper, coverage-corrected
// for the 0.42mm lines at 0.5mm spacing). EYEYE has no previewHex yet — it
// has not been physically plotted, so it still previews in its cap colours.

import { hexRgb, rgbToOklab, rgbHue, srgbToLin } from './color.js';

export const PALETTES = {
  bic: [
    { t: "T0", name: "Black", hex: "#2c2d30", previewHex: "#4d3c44" },
    { t: "T1", name: "Red", hex: "#e42e2a", previewHex: "#e56762" },
    { t: "T2", name: "Pink", hex: "#c65a93", previewHex: "#f04877" },
    { t: "T3", name: "Sky blue", hex: "#08b1dc", previewHex: "#7bbdf6" },
    { t: "T4", name: "Lime", hex: "#7bae44", previewHex: "#cfdb8a" },
    { t: "T5", name: "Turquoise", hex: "#0497bd", previewHex: "#7fb1b3" },
    { t: "T6", name: "Blue", hex: "#2d4e9e", previewHex: "#6158d2" },
    { t: "T7", name: "Violet", hex: "#533c94", previewHex: "#a371d6" },
  ],
  // EYEYE gel pens, sampled from the user's swatch photo
  // (workspace/user/media_library/image/image-b0b95676.png). More vivid
  // than the BIC set, and it has a real orange and a real green — the
  // two hues the BIC set cannot make. T-slots match the plotter order:
  // T0 black, T1 red, T2 pink, T3 light blue, T4 green, T5 orange,
  // T6 blue, T7 purple.
  eyeye: [
    { t: "T0", name: "Black", hex: "#111012" },
    { t: "T1", name: "Red", hex: "#ad1b1d" },
    { t: "T2", name: "Pink", hex: "#e33585" },
    { t: "T3", name: "Light blue", hex: "#1b90d2" },
    { t: "T4", name: "Green", hex: "#139248" },
    { t: "T5", name: "Orange", hex: "#f37f31" },
    { t: "T6", name: "Blue", hex: "#1147bc" },
    { t: "T7", name: "Purple", hex: "#361b75" },
  ],
};

// Plot order: lightest pens first, darkest last (black last). Ballpoint ink
// is translucent dye, not opaque paint: layering is subtractive, so a light
// colour over dark can only darken/tint it, never lighten it, and the dark
// end of the overlap dominates either way. Light-first is the Plotcaster /
// ballpoint-art rule, so small registration errors hide under the dark lines
// and black defines the shadows last. Lightness order (OKLab L): sky 0.71,
// lime 0.69, turquoise 0.63, pink 0.62, red 0.60, blue 0.45, violet 0.43,
// black 0.30. This order also sets the import order into the plotter, which
// sets the G-code tool order.
export const PLOT_ORDER = ["T3", "T4", "T5", "T2", "T1", "T6", "T7", "T0"];

// Enrich each pen with its derived colour data. Mutates the entries once,
// as the original setupPens() did at load.
export function setupPens(list) {
  list.forEach(function (p) {
    const c = hexRgb(p.hex);
    p.rgb = c;
    p.lab = rgbToOklab(c[0], c[1], c[2]);
    // Hue for pen selection is the colour the pen actually plots
    // (previewHex, measured from a physical plot) when we have one — the
    // cap hues of sky and turquoise are both ~192, so hue alone cannot
    // tell them apart and penByHue(190) kept returning sky, which is why
    // the turquoise pen was never used even where the teal test passed;
    // the plotted hues are 208 (sky) and 182 (turquoise), so the teal
    // target now picks turquoise. Without a measured colour (EYEYE),
    // fall back to the cap hue.
    const hc = p.previewHex ? hexRgb(p.previewHex) : c;
    p.hue = rgbHue(hc);
    p.lum = 0.2126 * srgbToLin(c[0]) + 0.7152 * srgbToLin(c[1]) + 0.0722 * srgbToLin(c[2]);
    const mx = Math.max(c[0], c[1], c[2]), mn = Math.min(c[0], c[1], c[2]);
    p.sat = mx > 0 ? (mx - mn) / mx : 0;
  });
}

setupPens(PALETTES.bic);
setupPens(PALETTES.eyeye);

export function getPenSet(name) {
  return PALETTES[name] || PALETTES.bic;
}

export function nearestPen(pens, r, g, b, colour) {
  if (!colour) return pens[0];
  const lab = rgbToOklab(r, g, b);
  let best = pens[0], bd = 1e9;
  for (let i = 0; i < pens.length; i++) {
    const L = pens[i].lab;
    const d = (lab[0] - L[0]) * (lab[0] - L[0]) + (lab[1] - L[1]) * (lab[1] - L[1]) + (lab[2] - L[2]) * (lab[2] - L[2]);
    if (d < bd) { bd = d; best = pens[i]; }
  }
  return best;
}

// Flow-field colour blending (2026-11-30): a colour between two pens
// interleaves them stroke by stroke, the way Wave stripes interleaves
// pens across a hue crossover — so an in-between hue reads as a blend
// instead of banding to one pen. Per STROKE, never per segment: splitting
// a stroke mid-way would explode the path count the way a fine dither
// did in stripes (930 -> 4,626 paths).
//
// The pick is a deterministic function of the sampled colour and a
// spatial dither value — never the session RNG — so re-converting the
// same image reproduces the same SVG byte-for-byte.
//   - Two nearest pens by OKLab distance (same metric as nearestPen).
//     The second pen is picked with probability p, which is 0.5 when the
//     colour is exactly equidistant and falls linearly to 0 at
//     BLEND_RATIO_MAX. `dither` in [0, 1) is the spatial Bayer value at
//     the stroke's seed (coarse 16 px cell, as in stripes), so
//     neighbouring strokes interleave instead of all flipping together.
//   - BLEND_RATIO_MAX = 1.35, measured: genuinely between-pens colours
//     sit at 1.03 (dark blue, violet/blue) to 1.34 (orange, red/pink),
//     while clearly-one-pen colours are 1.6+ (dusty rose 1.62, teal
//     1.78, magenta 2.0). 1.30 would also work; 1.35 additionally
//     catches dark violet (1.31, black/violet) at a ~6% flip rate.
//   - BLEND_CHROMA_MIN = 0.08 (OKLab chroma sqrt(a^2+b^2)): muted
//     colours must not blend. A tan wall (chroma 0.06) is "between"
//     lime and sky in OKLab only because its a/b are near zero —
//     interleaving lime and sky there would speckle a neutral area
//     with colour. Greys are chroma 0 and never blend; saturated
//     intermediates are 0.10+.
export const FLOW_BLEND_RATIO_MAX = 1.35;
export const FLOW_BLEND_CHROMA_MIN = 0.08;

// Coarse 4x4 Bayer matrix, flattened row-major — the same values Wave
// stripes uses, so the dither cell is 16 image px across.
export const BAYER16 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
export function bayerDither(x, y) {
  return (BAYER16[((Math.round(y) >> 2) & 3) * 4 + ((Math.round(x) >> 2) & 3)] + 0.5) / 16;
}

export function blendPenForLab(pens, lab, dither) {
  let best = pens[0], second = null, d1 = 1e9, d2 = 1e9;
  for (let i = 0; i < pens.length; i++) {
    const L = pens[i].lab;
    const d = Math.hypot(lab[0] - L[0], lab[1] - L[1], lab[2] - L[2]);
    if (d < d1) { d2 = d1; second = best; d1 = d; best = pens[i]; }
    else if (d < d2) { d2 = d; second = pens[i]; }
  }
  if (!second || d1 === 0) return best;
  // Achromatic / muted colours never blend (see note above).
  if (Math.hypot(lab[1], lab[2]) < FLOW_BLEND_CHROMA_MIN) return best;
  const ratio = d2 / d1;
  if (ratio >= FLOW_BLEND_RATIO_MAX) return best;
  const p = 0.5 * (FLOW_BLEND_RATIO_MAX - ratio) / (FLOW_BLEND_RATIO_MAX - 1);
  const dt = (dither === undefined || dither === null) ? 0.5 : dither;
  return dt < p ? second : best;
}

export function blendPen(pens, r, g, b, dither) {
  return blendPenForLab(pens, rgbToOklab(r, g, b), dither);
}
