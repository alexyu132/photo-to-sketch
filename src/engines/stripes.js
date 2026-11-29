// Wave stripes (internal id `cmykstripes`): vertical wave stripes, each
// driven by its own ink channel. Logic verbatim from index.html; the only
// change is that settings and the pen set arrive as arguments instead of
// DOM reads (AUDIT.md F3).

import { gaussBlur } from '../image.js';
import { thinSine } from '../geometry.js';
import { srgbToLin, linToSrgb, rgbHueSat } from '../color.js';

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

export function cmykStripePass(ctx) {
  const { W, H, N, mmPx, R, G, B, pens } = ctx;
  const s = ctx.s;
  let spacingPx = (parseFloat(s.stripeSpacing) || 0.4) / mmPx; // NOT
  // divided by Density: the Stripe spacing slider is the control here.
  // Density used to divide it, so a Density of 5 left from another
  // mode silently packed the stripes to 0.08 mm — far under the
  // 0.42 mm line — and the plot came out a solid mess.
  if (spacingPx < 1) spacingPx = 1;
  const ampPx = (parseFloat(s.stripeAmp) || 0.4) / mmPx;
  let lenPx = (parseFloat(s.stripeLen) || 1.5) / mmPx;
  if (lenPx < 4) lenPx = 4;
  const Rf = new Float32Array(N), Gf = new Float32Array(N), Bf = new Float32Array(N);
  let i;
  for (i = 0; i < N; i++) {
    let rr = R[i], gg = G[i], bb = B[i];
    const sc = stripeCompScale(rr, gg, bb, ctx.penSetName);
    if (sc !== 1) {
      const lr = srgbToLin(rr) * sc, lg = srgbToLin(gg) * sc, lb = srgbToLin(bb) * sc;
      rr = Math.min(255, Math.max(0, Math.round(linToSrgb(lr))));
      gg = Math.min(255, Math.max(0, Math.round(linToSrgb(lg))));
      bb = Math.min(255, Math.max(0, Math.round(linToSrgb(lb))));
    }
    Rf[i] = rr; Gf[i] = gg; Bf[i] = bb;
  }
  const Rb = gaussBlur(Rf, W, H, 1.8), Gb = gaussBlur(Gf, W, H, 1.8), Bb = gaussBlur(Bf, W, H, 1.8);
  // Per-channel ink darkness in linear light, plus black = the common ink.
  // Gray component replacement: the neutral part (K) is taken out of
  // C/M/Y, so a grey area is carried by the black stripe alone instead
  // of all four stripes at once — otherwise every muted area prints
  // full cyan + magenta + yellow + black and reads as muddy monochrome.
  // Magenta is strengthened where yellow is also present (red/orange
  // areas), so pink stays dense there. Each channel's pen is
  // hue-dependent (see the pen switch in the scanner below): the
  // stripe uses whichever pen basically matches the local colour
  // instead of always blending the CMYK pens — cyan stripes pick
  // sky, turquoise or blue; magenta stripes pick pink or violet;
  // yellow stripes pick red (warm areas) or lime. Pure yellows (no
  // magenta) and blues (no yellow) are untouched, and neutrals are
  // unchanged.
  const chanDark = [new Float32Array(N), new Float32Array(N), new Float32Array(N), new Float32Array(N)];
  const mono = s.stripeMono;
  for (i = 0; i < N; i++) {
    const cd = 1 - srgbToLin(Rb[i]), md = 1 - srgbToLin(Gb[i]), yd = 1 - srgbToLin(Bb[i]);
    if (mono) {
      // Monochrome: black only, full GCR — the K channel is the
      // luminance darkness, so a B&W drawing still plots in black.
      // Only the K stripes draw (every 4th stripe), which matches
      // the original full-GCR output exactly.
      const km = Math.min(cd, md, yd);
      chanDark[0][i] = 0; chanDark[1][i] = 0; chanDark[2][i] = 0; chanDark[3][i] = km;
      continue;
    }
    // Partial GCR (0.7): the colour pens carry more of the dark areas
    // instead of black alone, so dark colour photos read as colour
    // rather than a black smear. Full GCR left the black channel
    // dominating (mean K 0.80 on the Powell cable car photo, 90% of
    // pixels over 0.5) and the light areas disappeared under it.
    let k0 = Math.min(cd, md, yd) * 0.7;
    let c2 = cd - k0, m2 = md - k0, y2 = yd - k0;
    // Saturation-aware density: scale all four channel darknesses by
    // the pixel's saturation factor (STRIPE_SAT_BIC). The inks are
    // saturated and the paper is white, so the output saturation is
    // set by the ink coverage: pastels need sparse stripes (their
    // saturated ink would otherwise read far more colourful than
    // the source), saturated colours need dense stripes. Scaling the
    // channel darknesses directly — rather than preprocessing the
    // input saturation — keeps this independent of the luminance
    // compensation above, which already fitted the brightness.
    const sf = stripeSatScale(Rb[i], Gb[i], Bb[i]);
    if (sf !== 1) { c2 *= sf; m2 *= sf; y2 *= sf; k0 *= sf; }
    chanDark[0][i] = c2;
    chanDark[1][i] = Math.min(1, m2 * (1 + 0.8 * y2));
    chanDark[2][i] = y2;
    chanDark[3][i] = k0;
  }
  // Pen picks below are by HUE, not by slot: the two pen sets put
  // different colours in the same slots (EYEYE T5 is orange where
  // BIC T5 is turquoise), so a hardcoded PENS[5] draws cyan in
  // orange. This helper returns the chromatic pen in the active
  // set whose hue is closest to the target.
  function penByHue(target) {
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
  const stripePens = [pens[3], pens[2], pens[4], pens[0]]; // defaults: T3 sky=cyan, T2 pink=magenta, T4 lime=yellow, T0 black — C, M and Y are hue-dependent per sample (see below)
  // Ordered (Bayer) dither for the pen switches. A hard hue threshold
  // makes a visible band edge where one pen gives way to the next.
  // Adding a small spatially-varying offset to the threshold makes
  // the two pens interleave across a narrow zone instead, which the
  // eye reads as a smooth blend. The dither is two-dimensional but
  // coarse — the Bayer cell is 16 image px across — so a stripe
  // near a boundary flips pens every ~16 px instead of every 4 px:
  // a fine 4 px dither made the coral photo explode from 930 to
  // 4,626 paths, and a per-stripe dither (constant along a stripe)
  // did not visibly soften the bands at all. Deterministic (same
  // pixel always gets the same value), so the output is
  // reproducible, and it only matters near a threshold — flat colour
  // areas are unaffected.
  const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  // Selfie-squiggle rule: the wave never stops unless Gaps in near-white
  // is on — white areas get a low, slow baseline wave (15% amplitude,
  // 25% frequency) instead of a gap, so every stripe is one continuous
  // sine from top to bottom. The step adapts so every sine cycle gets
  // at least 8 samples, or the wave aliases into noise instead of a
  // clean sine.
  const ampFloor = 0.15, freqFloor = 0.25, freqMax = 8; // darkest areas run at 8x the base frequency, so the min wavelength is Wavelength/8
  const maxPhaseStep = Math.PI / 4;
  const mod = s.stripeMod || "both"; // both = AM+FM, am = amplitude only, fm = frequency only
  const gaps = s.stripeGaps; // lift where this stripe's channel is truly close to white
  const ws = { cur: null, segs: [] };
  function flushStripe() { if (ws.cur && ws.cur.pts.length > 2) ws.segs.push(ws.cur); ws.cur = null; }
  let stripeIdx = 0;
  for (let base = spacingPx * 0.5; base < W - 1; base += spacingPx, stripeIdx++) {
    let phase = 0;
    ws.cur = null; ws.segs = [];
    const ch = stripeIdx % 4;
    const pen = stripePens[ch];
    const cdark = chanDark[ch];
    let pos = 0;
    while (true) {
      const yi = Math.min(H - 1, Math.max(0, Math.round(pos)));
      const xi = Math.min(W - 1, Math.max(0, Math.round(base)));
      const idx = yi * W + xi;
      const d = Math.min(1, Math.max(0, cdark[idx]));
      // Each channel's pen is hue-dependent: the stripe uses whichever
      // pen basically matches the local colour instead of always
      // blending the CMYK pens. Cyan: whichever chromatic pen is
      // closest to the pixel's hue — yellow-greens draw in lime,
      // cyans in turquoise, blues in sky/blue — so a hue is not
      // forced into a cyan pen that does not belong there. Magenta:
      // whichever magenta-family pen (pink or violet) is closest to
      // the pixel's hue — blue skies get violet, reds get pink — so
      // a light blue does not draw in pink and turn purple. Yellow:
      // red in warm (reddish) areas (G clearly below R), otherwise
      // lime. The segment is flushed and restarted whenever the pen
      // changes, so a stripe can switch pens as it crosses from one
      // colour into another. Each threshold is dithered by the Bayer
      // value at this pixel (16 px cell), so near a boundary the two
      // pens interleave instead of switching all at once — the band
      // edge becomes a blend.
      let penHere = pen;
      const dt = (BAYER[((yi >> 2) & 3) * 4 + ((xi >> 2) & 3)] + 0.5) / 16; // coarse 2D dither, 0..1
      if (mono) penHere = pens[0];
      else if (ch === 0) {
        // Cyan pen by pixel hue: pick the chromatic pen closest to
        // the pixel's own hue, the same principle M and Y already
        // use. The old threshold logic forced a cyan pen (turquoise)
        // into yellow-greens, where no cyan pen belongs — the dark
        // turquoise overpowered the lime and the hue read cyan. A
        // yellow-green now draws in lime, a cyan in turquoise, a
        // blue in sky/blue. The Bayer dither offsets the hue by
        // +/-10 deg near a crossover so pens interleave.
        const hs0 = rgbHueSat(Rb[idx], Gb[idx], Bb[idx]);
        if (hs0.d > 1) {
          let ph0 = hs0.hue;
          ph0 += (dt - 0.5) * 20;
          // Cool pens only: hue 60..300 deg (lime, turquoise, sky,
          // blue, violet). Red and pink are warm and must never be
          // the C pen — they stack red on top of the Y channel's
          // red and the M channel's pink and the reds read heavy.
          penHere = null;
          let bestD = 1e9;
          for (let pi = 0; pi < pens.length; pi++) {
            const pp = pens[pi];
            if (pp.hue === undefined) continue;
            const hh = pp.hue;
            if (hh < 60 || hh > 300) continue;
            let dd = Math.abs(hh - ph0);
            dd = Math.min(dd, 360 - dd);
            if (dd < bestD) { bestD = dd; penHere = pp; }
          }
          if (!penHere) penHere = penByHue(ph0);
          // Hysteresis: do not switch pens for a marginal hue gain.
          // If the segment is already drawing in a pen, keep it
          // unless the new pen is at least 15 deg closer to the
          // pixel hue — otherwise hue gradients make the stripe
          // switch pens every few samples and the path count
          // explodes (Pyramid 2,565 -> 7,282 paths).
          if (ws.cur && ws.cur.pen && ws.cur.pen !== penHere && ws.cur.pen.hue !== undefined) {
            let dNew = Math.abs(penHere.hue - ph0);
            dNew = Math.min(dNew, 360 - dNew);
            let dCur = Math.abs(ws.cur.pen.hue - ph0);
            dCur = Math.min(dCur, 360 - dCur);
            if (dCur - dNew < 15) penHere = ws.cur.pen;
          }
        }
      } else if (ch === 1) {
        // Magenta pen by hue: pick whichever magenta-family pen
        // (pink T2 or violet T7) is closest to the pixel's hue, so
        // blue skies get violet (blue-leaning) and reds get pink
        // (red-leaning). The old fixed threshold (B >> G) left light
        // blues drawing in pink — pink is the most saturated pen in
        // the set, so even a small amount turned the sky purple. The
        // Bayer dither offsets the hue by +/-10 deg near the
        // crossover so the two pens interleave instead of switching
        // all at once.
        const hs2 = rgbHueSat(Rb[idx], Gb[idx], Bb[idx]);
        if (hs2.d > 1) {
          let ph = hs2.hue;
          ph += (dt - 0.5) * 20;
          const p2 = pens[2], p7 = pens[7];
          let d2 = Math.abs(p2.hue - ph);
          d2 = Math.min(d2, 360 - d2);
          let d7 = Math.abs(p7.hue - ph);
          d7 = Math.min(d7, 360 - d7);
          if (d7 < d2) penHere = p7;
        }
      } else if (ch === 2) {
        penHere = (Gb[idx] < Rb[idx] * (0.65 + (dt - 0.5) * 0.2)) ? penByHue(5) : penByHue(120);
      }
      let ampF, freqF;
      if (mod === "am") { ampF = ampFloor + (1 - ampFloor) * Math.pow(d, 0.75); freqF = freqMax; }
      else if (mod === "fm") { ampF = 1; freqF = freqFloor + (freqMax - freqFloor) * d; }
      else { ampF = ampFloor + (1 - ampFloor) * Math.pow(d, 0.75); freqF = freqFloor + (freqMax - freqFloor) * d; }
      const omega = 2 * Math.PI * freqF / lenPx; // rad per image px
      const off = ampPx * ampF * Math.sin(phase);
      const qx = base + off, qy = pos;
      const gapTh = (ch === 1) ? 0.20 : 0.07; // M lifts sooner: violet/pink are dark, so a small M density speckles a pastel area where a small C/Y density is invisible
      if (gaps && d < gapTh) { flushStripe(); }
      else if (qx < 1 || qy < 1 || qx > W - 2 || qy > H - 2) { flushStripe(); }
      else {
        if (!ws.cur) ws.cur = { pts: [], pen: penHere };
        else if (ws.cur.pen !== penHere) { flushStripe(); ws.cur = { pts: [], pen: penHere }; }
        ws.cur.pts.push([qx, qy]);
      }
      if (pos >= H - 1) break;
      const step = omega > 0 ? Math.min(3, Math.max(0.25, maxPhaseStep / omega)) : 3;
      pos = Math.min(pos + step, H - 1);
      phase += omega * step;
    }
    flushStripe();
    const segs = ws.segs;
    if (stripeIdx % 2 === 1) { segs.reverse(); segs.forEach(function (sg) { sg.pts.reverse(); }); }
    const emitStep = Math.max(1.2, Math.min(4, lenPx / 12)); // dense enough to keep the sine smooth
    segs.forEach(function (sg) { ctx.addStroke(thinSine(sg.pts, false, emitStep), sg.pen, 0.5); });
  }
}
