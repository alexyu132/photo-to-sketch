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
  pens.js           BIC + EYEYE palettes, pen setup, nearestPen, plot order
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
    flow.js         Gradient hatch, Flow squiggle, Flow field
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
pen-set switching, and night detection).

## Equivalence check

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
- `buildPortGrids` re-applies the brightness/contrast transform to
  channels that already carry it (AUDIT.md F4). Preserved verbatim —
  invisible at defaults, needs a product decision before changing.

## Debug hook

The page exposes `window.__photoToSketch = { state, convert,
convertImage, readSettings }`. `state.svg` is the exported SVG (cap
colours, as the plotter import expects).
