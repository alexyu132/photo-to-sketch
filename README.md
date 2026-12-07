# Photo to Sketch

Convert a photo into a pen-plotter sketch (SVG) for an 8-pen plotter,
118×140 mm bed. Live at https://alexyu132.github.io/photo-to-sketch/

## Layout

```
index.html          Thin shell: markup only, loads styles.css + src/app.js
styles.css          All styling (Bauhaus/Braun: Helvetica, flat, 2px rules)
src/
  app.js            UI wiring only: upload, controls, settings persistence,
                    preview, download/copy. No conversion math.
  convert.js        convertImage(imageData, settings, pens, seedOrRng):
                    tone pipeline, engine dispatch, contour pass, SVG build.
  color.js          sRGB <-> linear <-> OKLab, hue helpers
  pens.js           BIC + EYEYE palettes, pen setup, nearestPen, plot order,
                    Bayer dither (shared with the CMYK sampler)
  cmyk.js           Pseudo-CMYK decomposition shared by Wave stripes and
                    Flow Field: compensation tables, channel darkness
                    (partial GCR 0.7), hue-dependent channel pens,
                    per-stroke channel sampling
  geometry.js       simplify / RDP / Chaikin / pathLen / thinSine /
                    orderNN / mergeStrokes
  image.js          gaussBlur, bilinear sampling, streamline tracing
  grids.js          Bed-sized analysis grids for the ported engines
  field.js          Structure-tensor direction field + ETF + FDoG edges
  tour.js           TSP machinery: NN tour, 2-opt, Or-opt, long-jump fix
  samplers.js       Darkness-weighted point sampling + Lloyd relaxation
  rng.js            Seeded LCG (default seed 1234567)
  constants.js      Bed size, line width, grid dims
  engines/
    flow.js         Flow squiggle, Flow field (per-stroke pseudo-CMYK
                    pen sampling: cmykChannelPen, see below)
    contourfill.js  Contour + fill (2026-12-06, replaces Gradient hatch):
                    posterize to nearest pen, marching-squares sharp
                    contours, slicer-style infill in the closest pen
    stripes.js      Wave stripes (cmykstripes) + compensation tables
    ported.js       TSP, Colour TSP, Stipple, Spiral, Dither
    contours.js     FDoG contour tracing + de-overlap
tests/              node:test suite, no dependencies (`npm test`)
tools/
  verify-equivalence.mjs   Headless old-vs-new SVG comparison (see below)
  fixtures/test-photo.png  Synthetic photo used by the equivalence check
AUDIT.md            Code audit (2026-11-29) + known risks
```

## Development

No build step. The site is ES modules with relative imports, served
directly from GitHub Pages. ES modules do not load from `file://`, so
serve locally for development:

```sh
npm run serve   # python3 -m http.server 8123
```

Then open http://127.0.0.1:8123/.

## Tests

```sh
npm test   # node --test tests/*.test.js, no extra dependencies
```

Covers OKLab/colour helpers, pen matching for both pen sets, stripe
compensation tables, geometry, blur/tracing, tour machinery, the seeded
RNG, and a smoke test that every one of the 10 shading engines produces
a valid SVG from a synthetic photo (plus determinism, monochrome stripes,
pen-set switching, and night detection). `tests/contourfill.test.js`
covers the Contour + fill mode specifically: a square traces to exactly
4 corners + close, fill stays inside the outline, near-pen colours fill
solid and in-between colours band to their closest pen, neutrals fill
black only, specks are dropped, Grid inks ~2x Lines, a pale 1 px bridge
across a counter is denoised away while a solid thin line is kept, a
small counter survives detail 0, a long thin diagonal line survives
detail 0, a traced circle is a smooth vector (no staircase turns), and
two touching squares share one edge drawn once in the darker pen.

Contour + fill replaced Gradient hatch on 2026-12-06 (see
`src/engines/contourfill.js` for the design: posterize to nearest pen,
marching-squares contours at pixel edges, slicer-style infill in the
closest pen). The per-line CMYK blend was removed 2026-12-07 — it
doesn't work well for this type of infill. Fixed 2026-12-06 after a
PCBWay-logo report: a 1 px
anti-aliased bridge across a counter drew as a diagonal joining parts
that were never joined (now a denoise pass breaks pale 1 px bridges,
paper counters are never merged by the Detail cleanup, and the chain
follows one label pair at a time), and contours read rasterized because
the pixel staircase's corners stick out ~0.7 px (now the RDP eps is
floored at 1 px and a corner-preserving Chaikin pass smooths the rest).
Fixed 2026-12-07 after the same logo's underline vanished at low
Detail: cleanup is 8-connected and keeps any component 20 px long in
either direction, so a long thin line survives at any Detail.
The equivalence harness below predates the swap, so
its Gradient hatch scenarios no longer apply; every other engine is
unchanged by the swap.

## Equivalence check

Flow Field colour blending (2026-11-30, pseudo-CMYK): each flow-field
stroke samples one CMYK channel pen in proportion to its channel
darkness (cmyk.js cmykChannelPen — the Wave stripes decomposition:
linear-light C/M/Y/K with partial GCR 0.7, the M boost, and the
saturation scale; channel pens are hue-dependent, as in stripes). The
draw is the coarse 16 px Bayer dither at the stroke's seed, so
re-converting reproduces the same SVG and neighbouring strokes
interleave in the channel proportions. Two Flow-Field-only details:
the stripes luminance compensation is NOT applied here — it shifts
hues enough to flip pen picks (a sky at 202 deg moves to 181 deg,
onto turquoise) and Flow Field encodes tone in line spacing, not
channel density; and a saturation guard scales C/M/Y by
clamp(sat*2, 0, 1), so neutrals draw black only (without it grey
sampled 3 sky / 3 pink / 3 lime / 7 black). Orange was all red before,
now pink/red/black; the colour ramp's lime band splits across its
channel pens; the grey gradient is all black. This intentionally
changes Flow Field output; every other engine is byte-identical for
BIC. One measured exception: EYEYE Wave stripes changes in violet and
orange hues, because the shared C-pen pick used to let EYEYE black
win — its cap colour (#111012) has a meaningless hue of 270 deg from
a 1-2 unit blue tint, so C stripes in violet areas drew black. Black
is now excluded from the C pick (as penByHue already excluded it),
so those stripes draw violet/green instead. BIC stripes are
byte-identical; EYEYE has no physical calibration yet.

The refactor was verified by comparing the exported SVG byte-for-byte
against the pre-refactor single-file page, across 23 scenarios (all 10
engines, both pen sets, monochrome/gaps/AM/FM stripes, tone and density
variations, rotation, all three dither methods):

```sh
# <old-dir> holds the pre-refactor index.html, e.g. from:
#   git show 43f3f0a:index.html > /tmp/old-site/index.html
node tools/verify-equivalence.mjs <old-dir> tools/fixtures/test-photo.png <out-dir>
```

All 23 scenarios are byte-identical. Two caveats (see AUDIT.md):

- TSP, Colour TSP and Stipple use a session-persistent seeded RNG, so
  their output depends on the conversions already run in that page load.
  The check runs the same scenario sequence on both pages, so the streams
  match — but a re-run under heavy load can show a diff on those three
  engines, because their tour optimisers are wall-clock budgeted
  (`performance.now()`). Re-run to confirm; the structure (groups,
  element counts) still matches.
- `buildPortGrids` used to re-apply the brightness/contrast transform to
  channels that already carry it (AUDIT.md F4). Fixed in `474596c` — it
  now samples the adjusted channels directly, so Colour TSP keeps its
  pens at non-default brightness/contrast.

## Debug hook

The page exposes `window.__photoToSketch = { state, convert,
convertImage, readSettings }`. `state.svg` is the exported SVG (cap
colours, as the plotter import expects).
