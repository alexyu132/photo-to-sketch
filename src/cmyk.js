// Pseudo-CMYK colour decomposition, shared by Wave stripes and Flow Field.
// Pure — no DOM, importable in Node.
//
// Wave stripes decomposes each pixel into four ink channels C/M/Y/K in
// linear light, and each channel draws in its own (hue-dependent) pen, so
// a colour is reproduced by interleaving channel pens in proportion to
// their channel darkness. Flow Field samples one channel pen per stroke
// from the same decomposition (cmykChannelPen), so an in-between colour
// reads as a blend of its channel pens instead of banding to one pen.
//
// The compensation tables and the GCR/saturation math below are verbatim
// from stripes.js (moved here so both engines use the same math and it
// cannot drift into a second copy). See stripes.js for the fitting notes.

import { srgbToLin, linToSrgb, rgbHueSat } from './color.js';

// Colour compensation tables — one per pen set. The EYEYE pens are
// darker/more saturated than BIC, so the same hue needs more
// brightening (up to 2.5x vs 2x), and even the mid-tones are too dark
// for EYEYE while BIC mids match. Fitted from a hue x value rainbow
// measured with each pen set. One-sided: brightens light colours,
// leaves dark colours at 1.0 (the pens can't go darker than ink).
export const STRIPE_COMP_BIC = [
  // Re-fitted 2026-11-27 from the user's physical ASC overlap-strip
  // photo: the BIC preview colours are now the measured single-layer
  // ink colours (see pens.js previewHex), and this table was fitted
  // against the rainbow rendered with those colours. Scale =
  // clamp(1/raw-ratio, 1, 2) per hue/value cell, one-sided (never
  // darkens — darkening the input cannot darken the output past the
  // pens' ink floor).
  // Physical calibration 2026-11-27: the user's plotted coral photo
  // measured 0.82x the preview luminance (median across sky/wall/tan/
  // window — the Multiply preview is optimistic about brightness), so
  // every entry is boosted 1.22x on the excess over 1.0 (cap raised
  // to 2.5). The preview will now look brighter than before — it is
  // calibrated for the PHYSICAL output, which is the ground truth.
  // A re-fit against the preview alone (v11) made the audit worse
  // (lumR-1 0.34 -> 0.37, rainbow err 0.041 -> 0.044), so the
  // physical calibration stands. Re-fit per-hue from a plotted
  // rainbow when one is available.
  [1, 1.02, 1.57, 1.21, 1.21, 1.38, 1, 1, 1, 1, 1, 1],
  [1.40, 2.22, 2.22, 2.22, 2.22, 2.22, 1.90, 1, 1, 1, 1.27, 1],
  [2.16, 2.22, 2.22, 2.22, 2.22, 2.22, 2.22, 1.13, 1, 1.20, 1.87, 1.51],
  [2.22, 2.22, 2.22, 2.22, 2.22, 2.22, 2.22, 1.07, 1, 1, 1.72, 1.68]];
export const STRIPE_COMP_EYEYE = [
  [1, 1, 1.09, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  [1.42, 1.75, 1.81, 1.36, 1.34, 1.53, 1.36, 1.26, 1.12, 1.46, 1.28, 1.10],
  [2.02, 2.5, 2.5, 2.20, 2.11, 2.15, 1.71, 2.24, 1.85, 2.5, 1.80, 1.61],
  [2.18, 2.5, 2.5, 2.5, 2.5, 2.5, 1.83, 2.42, 2.12, 2.5, 1.90, 1.74]];
const STRIPE_COMP_VALS = [0.325, 0.5, 0.675, 0.85];

// Saturation compensation (BIC), fitted 2026-11-27 from a hue x
// saturation test grid rendered with the measured pen colours. The
// stripes mode compresses saturation: saturated sources come out too
// pale (the inks are translucent and pale), pastels come out too
// saturated (even sparse saturated ink dominates the paper). Rows are
// source saturation [0.1, 0.3, 0.5, 0.75, 0.95]; cols are hues
// 15..345 step 30. Scale < 1 desaturates the input (pastels), > 1
// saturates it (mid tones). The high-saturation rows are 1.0: boosting
// density there doubles the ink for almost no saturation gain, because
// the ink saturation itself is the limit, not the coverage. The
// mid-tone boost is capped at 1.3 for the same reason. EYEYE has no
// fitted table yet (no physical EYEYE saturation grid); it reuses the
// BIC table until one is measured.
export const STRIPE_SAT_BIC = [
  [0.38, 0.40, 0.51, 0.42, 0.47, 0.51, 0.44, 0.31, 0.27, 0.28, 0.33, 0.28],
  [0.63, 0.85, 1.30, 1.30, 1.30, 1.30, 1.30, 0.85, 0.94, 0.80, 0.71, 0.54],
  [0.88, 1.30, 1.30, 1.30, 1.30, 1.30, 1.30, 0.97, 1.08, 1.14, 0.93, 0.69],
  [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]];
const STRIPE_SAT_VALS = [0.1, 0.3, 0.5, 0.75, 0.95];

export function stripeSatScale(r, g, b) {
  const { hue, sat, mx, d } = rgbHueSat(r, g, b);
  if (d < 1 || mx < 1) return 1;
  const hi = hue / 30 - 0.5;
  let h0 = Math.floor(hi);
  const fh = hi - h0;
  h0 = ((h0 % 12) + 12) % 12;
  const h1 = (h0 + 1) % 12;
  let si = 0;
  if (sat <= STRIPE_SAT_VALS[0]) si = 0;
  else if (sat >= STRIPE_SAT_VALS[4]) si = 4;
  else {
    for (let k = 0; k < 4; k++) {
      if (sat >= STRIPE_SAT_VALS[k] && sat <= STRIPE_SAT_VALS[k + 1]) {
        si = k + (sat - STRIPE_SAT_VALS[k]) / (STRIPE_SAT_VALS[k + 1] - STRIPE_SAT_VALS[k]);
        break;
      }
    }
  }
  const s0 = Math.min(4, Math.floor(si)), s1 = Math.min(4, s0 + 1), fs = si - s0;
  const TAB = STRIPE_SAT_BIC;
  const f00 = TAB[s0][h0], f01 = TAB[s0][h1], f10 = TAB[s1][h0], f11 = TAB[s1][h1];
  return (f00 * (1 - fh) + f01 * fh) * (1 - fs) + (f10 * (1 - fh) + f11 * fh) * fs;
}

export function stripeCompScale(r, g, b, penSetName) {
  const { hue, sat, mx, d } = rgbHueSat(r, g, b);
  if (d < 1 || mx < 1) return 1;
  const hi = hue / 30 - 0.5;
  let h0 = Math.floor(hi);
  const fh = hi - h0;
  h0 = ((h0 % 12) + 12) % 12;
  const h1 = (h0 + 1) % 12;
  const v = mx / 255;
  let vi = 0;
  if (v <= STRIPE_COMP_VALS[0]) vi = 0;
  else if (v >= STRIPE_COMP_VALS[3]) vi = 3;
  else {
    for (let k = 0; k < 3; k++) {
      if (v >= STRIPE_COMP_VALS[k] && v <= STRIPE_COMP_VALS[k + 1]) {
        vi = k + (v - STRIPE_COMP_VALS[k]) / (STRIPE_COMP_VALS[k + 1] - STRIPE_COMP_VALS[k]);
        break;
      }
    }
  }
  const v0 = Math.min(3, Math.floor(vi)), v1 = Math.min(3, v0 + 1), fv = vi - v0;
  const TAB = (penSetName === "eyeye") ? STRIPE_COMP_EYEYE : STRIPE_COMP_BIC;
  const s00 = TAB[v0][h0], s01 = TAB[v0][h1], s10 = TAB[v1][h0], s11 = TAB[v1][h1];
  const s = (s00 * (1 - fh) + s01 * fh) * (1 - fv) + (s10 * (1 - fh) + s11 * fh) * fv;
  return 1 + (s - 1) * Math.min(1, sat * 2);
}

// Luminance compensation for one colour, as Wave stripes applies it to
// every pixel before blurring: brighten in linear light by
// stripeCompScale (one-sided, never darkens). Returns [r, g, b].
export function compensateColour(r, g, b, penSetName) {
  const sc = stripeCompScale(r, g, b, penSetName);
  if (sc === 1) return [r, g, b];
  return [
    Math.min(255, Math.max(0, Math.round(linToSrgb(srgbToLin(r) * sc)))),
    Math.min(255, Math.max(0, Math.round(linToSrgb(srgbToLin(g) * sc)))),
    Math.min(255, Math.max(0, Math.round(linToSrgb(srgbToLin(b) * sc)))),
  ];
}

// Per-channel ink darkness in linear light for an (already compensated)
// colour. Returns { c, m, y, k }.
// Gray component replacement: the neutral part (K) is taken out of
// C/M/Y, so a grey area is carried mostly by the black channel instead
// of all four channels at once — otherwise every muted area prints
// full cyan + magenta + yellow + black and reads as muddy monochrome.
// Partial GCR (0.7): the colour pens carry more of the dark areas
// instead of black alone, so dark colour photos read as colour
// rather than a black smear. Full GCR left the black channel
// dominating (mean K 0.80 on the Powell cable car photo, 90% of
// pixels over 0.5) and the light areas disappeared under it.
// Magenta is strengthened where yellow is also present (red/orange
// areas), so pink stays dense there. Saturation-aware density scales
// all four channel darknesses by stripeSatScale (pastels need sparse
// stripes, saturated colours need dense ones).
// mono=true is the Monochrome stripes mode: black only, full GCR.
export function channelDarkness(r, g, b, mono = false) {
  const cd = 1 - srgbToLin(r), md = 1 - srgbToLin(g), yd = 1 - srgbToLin(b);
  if (mono) {
    return { c: 0, m: 0, y: 0, k: Math.min(cd, md, yd) };
  }
  let k0 = Math.min(cd, md, yd) * 0.7;
  let c2 = cd - k0, m2 = md - k0, y2 = yd - k0;
  const sf = stripeSatScale(r, g, b);
  if (sf !== 1) { c2 *= sf; m2 *= sf; y2 *= sf; k0 *= sf; }
  return { c: c2, m: Math.min(1, m2 * (1 + 0.8 * y2)), y: y2, k: k0 };
}

// Channel darknesses for a colour, as Flow Field samples them. NOTE: no
// luminance compensation here, deliberately — stripeCompScale was fitted
// for Wave stripes' channel *density* (how dark each channel draws), and
// it shifts hues enough to flip pen picks: it moves a sky (hue 202 deg)
// to 181 deg, right onto turquoise, and brightens a salmon's green so
// its Y pen flips from red to lime. Flow Field encodes tone in line
// spacing, not channel density, so it only needs the channel
// *proportions* of the raw (already brightness/contrast-adjusted)
// colour. Stripes keeps its compensation (compensateColour above).
// Saturation guard (Flow Field only): a desaturated colour's CMY
// channels are mostly grey ink — sampling them would speckle a neutral
// area with sky/pink/lime lines (measured without it: grey 128 sampled
// 3 sky / 3 pink / 3 lime / 7 black over the 16 Bayer draws). Scale
// C/M/Y by f = clamp(sat*2, 0, 1) from the colour's HSV saturation, so
// grey (sat 0) draws black only, pastels keep a reduced colour share,
// and saturated colours are unaffected. channelDarkness itself stays
// unguarded — Wave stripes needs the unguarded values.
export function cmykWeights(r, g, b) {
  const w = channelDarkness(r, g, b, false);
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  const sat = mx > 0 ? (mx - mn) / mx : 0;
  const f = Math.min(1, sat * 2);
  if (f < 1) { w.c *= f; w.m *= f; w.y *= f; }
  return w;
}

// The chromatic pen in `pens` whose hue is closest to `target`.
// Never picks black (pens[0]). Shared by the channel-pen picks below.
export function penByHue(pens, target) {
  let best = null, bd = 1e9;
  for (let q = 0; q < pens.length; q++) {
    const p = pens[q];
    if (p === pens[0]) continue; // never pick black for a hue
    let dh = Math.abs(p.hue - target);
    dh = Math.min(dh, 360 - dh);
    if (dh < bd) { bd = dh; best = p; }
  }
  return best || pens[3];
}

// The pen for one CMYK channel at a colour, hue-dependent exactly as
// Wave stripes picks it per sample. `channel` is 0=C, 1=M, 2=Y, 3=K.
// `dither` in [0, 1) is the coarse Bayer value at the sample: it offsets
// the hue by +/-10 deg near a crossover (C, M) or the warm/cool
// threshold (Y), so pens interleave across a boundary instead of
// switching all at once.
//   C: whichever chromatic pen is closest to the pixel's hue, cool pens
//      only (hue 60..300: lime, turquoise, sky, blue, violet). Red and
//      pink are warm and must never be the C pen — they stack red on
//      top of the Y channel's red and the M channel's pink and the reds
//      read heavy. Achromatic pixels keep the default sky pen.
//   M: whichever magenta-family pen (pink T2 or violet T7) is closest
//      to the pixel's hue — blue skies get violet, reds get pink — so
//      a light blue does not draw in pink and turn purple.
//   Y: red in warm (reddish) areas (G clearly below R), otherwise lime
//      (penByHue(120)); the target hues, not slots, so EYEYE's orange
//      and green land in the right places.
//   K: black, always.
export function channelPen(channel, r, g, b, pens, dither = 0.5) {
  const dt = (dither === undefined || dither === null) ? 0.5 : dither;
  if (channel === 3) return pens[0];
  if (channel === 2) {
    return (g < r * (0.65 + (dt - 0.5) * 0.2)) ? penByHue(pens, 5) : penByHue(pens, 120);
  }
  const hs = rgbHueSat(r, g, b);
  if (channel === 0) {
    if (hs.d <= 1) return pens[3];
    const ph = hs.hue + (dt - 0.5) * 20;
    let penHere = null, bestD = 1e9;
    for (let pi = 0; pi < pens.length; pi++) {
      const pp = pens[pi];
      if (pp === pens[0]) continue; // never black: EYEYE black's cap
      // colour (#111012) has a meaningless hue of 270 deg from a 1-2
      // unit blue tint, and it ties with green for orange hues.
      if (pp.hue === undefined) continue;
      if (pp.hue < 60 || pp.hue > 300) continue;
      let dd = Math.abs(pp.hue - ph);
      dd = Math.min(dd, 360 - dd);
      if (dd < bestD) { bestD = dd; penHere = pp; }
    }
    return penHere || penByHue(pens, ph);
  }
  // channel 1 (M)
  if (hs.d <= 1) return pens[2];
  const ph = hs.hue + (dt - 0.5) * 20;
  const p2 = pens[2], p7 = pens[7];
  let d2 = Math.abs(p2.hue - ph);
  d2 = Math.min(d2, 360 - d2);
  let d7 = Math.abs(p7.hue - ph);
  d7 = Math.min(d7, 360 - d7);
  return d7 < d2 ? p7 : p2;
}

// Flow Field's pen for one stroke colour: sample one CMYK channel with
// probability proportional to its channel darkness, and draw the stroke
// in that channel's pen. `dither` in [0, 1) is the uniform draw — the
// caller passes the coarse 16 px Bayer value at the stroke's seed, so
// neighbouring strokes interleave in the channel proportions and
// re-converting reproduces the same SVG. The same dither also offsets
// the channel pens' hue picks (see channelPen), as in stripes.
// White (total darkness 0) has no channel to draw in and returns black;
// such strokes do not exist in Flow Field (paper is left blank).
export function cmykChannelPen(r, g, b, pens, dither = 0.5) {
  const w = cmykWeights(r, g, b);
  const total = w.c + w.m + w.y + w.k;
  if (total <= 0) return pens[0];
  const dt = (dither === undefined || dither === null) ? 0.5 : dither;
  const weights = [w.c, w.m, w.y, w.k];
  const channelPens = [
    channelPen(0, r, g, b, pens, dt),
    channelPen(1, r, g, b, pens, dt),
    channelPen(2, r, g, b, pens, dt),
    pens[0],
  ];
  let acc = 0;
  for (let i = 0; i < 4; i++) {
    acc += weights[i] / total;
    if (dt < acc) return channelPens[i];
  }
  return channelPens[3];
}
