// Wave stripes (internal id `cmykstripes`): vertical wave stripes, each
// driven by its own ink channel. Logic verbatim from index.html; the only
// change is that settings and the pen set arrive as arguments instead of
// DOM reads (AUDIT.md F3).

import { gaussBlur } from '../image.js';
import { thinSine } from '../geometry.js';
import { rgbHueSat } from '../color.js';

// Colour math (compensation tables, CMYK decomposition, channel pens)
// lives in src/cmyk.js, shared with Flow Field. Re-exported here so
// existing imports of the tables/scales from this module keep working.
import {
  STRIPE_COMP_BIC, STRIPE_COMP_EYEYE, STRIPE_SAT_BIC,
  stripeCompScale, stripeSatScale,
  compensateColour, channelDarkness, channelPen,
} from '../cmyk.js';
export {
  STRIPE_COMP_BIC, STRIPE_COMP_EYEYE, STRIPE_SAT_BIC,
  stripeCompScale, stripeSatScale,
};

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
    const cc = compensateColour(R[i], G[i], B[i], ctx.penSetName);
    Rf[i] = cc[0]; Gf[i] = cc[1]; Bf[i] = cc[2];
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
    const w = channelDarkness(Rb[i], Gb[i], Bb[i], mono);
    chanDark[0][i] = w.c;
    chanDark[1][i] = w.m;
    chanDark[2][i] = w.y;
    chanDark[3][i] = w.k;
  }
  // Each channel's pen is hue-dependent (cmyk.js channelPen): the stripe
  // uses whichever pen basically matches the local colour instead of
  // always blending the CMYK pens — cyan stripes pick sky, turquoise
  // or blue; magenta stripes pick pink or violet; yellow stripes pick
  // red (warm areas) or lime. Pure yellows (no magenta) and blues (no
  // yellow) are untouched, and neutrals are unchanged.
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
      // Each channel's pen is hue-dependent (cmyk.js channelPen). The
      // segment is flushed and restarted whenever the pen changes, so a
      // stripe can switch pens as it crosses from one colour into
      // another. Each threshold is dithered by the Bayer value at this
      // pixel (16 px cell), so near a boundary the two pens interleave
      // instead of switching all at once — the band edge becomes a blend.
      let penHere = pen;
      const dt = (BAYER[((yi >> 2) & 3) * 4 + ((xi >> 2) & 3)] + 0.5) / 16; // coarse 2D dither, 0..1
      if (mono) penHere = pens[0];
      else if (ch === 0) {
        penHere = channelPen(0, Rb[idx], Gb[idx], Bb[idx], pens, dt);
        // Hysteresis: do not switch pens for a marginal hue gain.
        // If the segment is already drawing in a pen, keep it
        // unless the new pen is at least 15 deg closer to the
        // pixel hue — otherwise hue gradients make the stripe
        // switch pens every few samples and the path count
        // explodes (Pyramid 2,565 -> 7,282 paths).
        const hs0 = rgbHueSat(Rb[idx], Gb[idx], Bb[idx]);
        if (hs0.d > 1 && ws.cur && ws.cur.pen && ws.cur.pen !== penHere && ws.cur.pen.hue !== undefined) {
          const ph0 = hs0.hue + (dt - 0.5) * 20;
          let dNew = Math.abs(penHere.hue - ph0);
          dNew = Math.min(dNew, 360 - dNew);
          let dCur = Math.abs(ws.cur.pen.hue - ph0);
          dCur = Math.min(dCur, 360 - dCur);
          if (dCur - dNew < 15) penHere = ws.cur.pen;
        }
      } else if (ch === 1) {
        penHere = channelPen(1, Rb[idx], Gb[idx], Bb[idx], pens, dt);
      } else if (ch === 2) {
        penHere = channelPen(2, Rb[idx], Gb[idx], Bb[idx], pens, dt);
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
