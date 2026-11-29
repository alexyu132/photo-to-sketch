# Photo to Sketch — code audit

Date: 2026-11-29. Scope: `index.html` at `43f3f0a` (2,535 lines, ~136 KB,
single self-contained file). No behaviour was changed for this audit; findings
are ordered by risk. The rework that follows (multi-file split + tests) keeps
all of these behaviours unless a finding is marked **fix**.

## What is in good shape

- No dead code: every named function is called at least once (sweep of all
  `function` definitions vs call sites).
- Comments are unusually good: fitted tables, reverts, and "why" notes carry
  dates and the physical evidence behind them (overlap-strip photo, coral
  plot). The git log is the design record — read it before touching stripes.
- Deterministic where it matters: the seeded LCG (`pSeed`, default 1234567)
  drives all samplers, and the Bayer dither is deterministic, so the same
  photo + settings reproduces the same SVG (except finding F6).
- The preview/export split is correct and load-bearing: preview swaps cap
  colours for measured `previewHex` (single-layer ink) with
  `mix-blend-mode:multiply`; the exported SVG keeps cap colours so the
  colour-plotter import matches pens. Do not "simplify" this into one colour.

## Findings

### F1 — The whole converter is one closure (biggest structural risk)
`runConvert()` is ~1,900 lines. Every engine is a nested function closing over
~30 shared variables (`W/H/N`, `R/G/B`, `dark/darkNC/darkLin`, `gx/gy/mag`,
`flow`, `flowXi/flowYi/etfAng/fdogImg`, the port grids, `cellPen`,
`density/densityCap/detail`, `strokes`, `isPaper/penAtPx/addStroke`, …).
Consequences: nothing is importable or unit-testable; a change to the tone
pipeline can silently move every engine; the file cannot be reasoned about
in parts. **Fix in this rework:** extract a `convertImage(imageData,
settings, pens)` entry point that builds one explicit context object and
passes it to engine modules. Pure leaf functions (colour, geometry, blur,
tour) become importable in Node with no DOM.

### F2 — Global mutable state
`state`, `shading`, `hatchAngle`, `strokeLen`, `pSeed`, and `PENS` (reassigned
by `setPenSet`) are module-level mutable globals; `setupPens()` mutates the
`PALETTES` entries in place (adds `rgb/lab/hue/lum/sat`). Two engines
reading `PENS` at different times can see different pen sets if a switch
lands mid-conversion (conversions are synchronous once started, so this is
latent, not live). **Fix in this rework:** pens are passed explicitly into
`convertImage`; `PALETTES` entries are still enriched once at load, but
`nearestPen` takes the pen list as a parameter.

### F3 — DOM reads inside the conversion math (untestable as-is)
`stripeCompScale()` calls `$("penSet")` **per pixel** (a `getElementById` on
every one of up to ~460k pixels — a real perf wart, and it makes the
function untestable without a DOM). `buildField()` reads `$("smooth")` /
`$("adaptiveSmooth")`; every ported engine reads its sliders directly;
`cmykStripePass()` reads six controls directly. **Fix in this rework:** all
controls are read once in `app.js` into a plain `settings` object that is
passed down. No engine touches the DOM.

### F4 — Double application of Brightness/Contrast in Colour TSP (confirmed bug, FIXED 2026-11-29)
`R/G/B` are already brightness/contrast-adjusted (`adjCh`) in the tone
pipeline, and `darkNC`/`darkLin` derive from those adjusted channels
(single application). But `buildPortGrids()` applied the same transform a
second time when building `pRgbG`:
`v = (v-0.5)*userContrast + 0.5 + brightOff` on the already-adjusted
channels. At defaults (0/0) it was a no-op, so it was invisible in normal use.

Correction to the original note: only Colour TSP reads `pRgbG` (for pen
assignment, paper cutoff, weighting). TSP, Stipple, Spiral and Dither read
only the darkness grids (`pDarkG`/`pLinG`/`pGradG`, single-adjusted via
`darkNC`) or `ctx.R/G/B` directly, so they were never affected.

Confirmed and fixed: `buildPortGrids()` now samples the already-adjusted
channels directly and no longer takes `userContrast`/`brightOff`. Measured
on a synthetic colour ramp (hue across, lightness 0.2–0.6, `tests/helpers.js`
`colourRamp`), Colour TSP, 5,000 points:

| setting | pre-fix | post-fix |
|---|---|---|
| defaults | 8 pens / 5,620 mm | 8 pens / 5,620 mm (unchanged) |
| Brightness +100 | 3 pens / 3,382 mm | 7 pens / 5,329 mm |
| Brightness +50, Contrast +50 | 7 pens, black lost | 8 pens / 5,357 mm, black kept |
| Brightness −50 | 7 pens, sky lost | 8 pens / 5,723 mm, sky kept |

Regression tests in `tests/convert.test.js` (grid-level: a flat 128 channel
stays 128 at Brightness +100 instead of coming back 217; end-to-end Colour
TSP pen counts above) fail on the pre-fix code and pass after. Full suite
66/66, and the equivalence harness vs the pre-fix code is byte-identical
on all 23 scenarios (defaults / other engines unchanged).

### F5 — Pen swatch row goes stale on pen-set switch (real UI bug)
The swatch row is built once at load from the default BIC set.
`setPenSet()` (interactive switch and `loadSettings()` restore) never
rebuilds it, so with EYEYE selected the row still shows BIC colours.
**Fix in this rework:** `renderPenRow()` runs from `setPenSet()`.

### F6 — TSP-family output is not reproducible byte-for-byte
`pTwoOpt` (900 ms), `pOrOpt` (400 ms), `pFixLongJumps` (500 ms), and the
per-pen TSP budgets (350/200 ms) are wall-clock budgets via
`performance.now()`. The same photo + settings can produce different tours
on different machines or under load. This is a property of the current
design, not a regression — but it means equivalence checks for TSP/Colour
TSP must compare structure/counts, not bytes. (Deterministic alternative:
fixed iteration budgets; not changed here.)

### F7 — Slider changes while busy are dropped, not coalesced
`convert()` returns early when `state.busy`; the `change` listeners do not
queue. Dragging a slider and releasing while a conversion is running can
leave the final value unconverted until the next change. Minor; unchanged.

### F8 — Silent caps and shortfalls
- `flowFieldPass` stops at 2,600 lines; `mergeStrokes` stops growing a path
  after 64 joins; `pSamplePoints` gives up after `count*160+4000` tries and
  silently returns fewer points (near-white photos).
- `pRelaxPoints` only searches bucket rings `r ≤ 3` (~18 mm); grid cells
  further from any point are skipped, not assigned.
- None of these is wrong, but none is reported. Unchanged.

### F9 — Two parallel direction fields
The Sobel angle field `flow` (used only by the Flow engine) and the
structure-tensor field `flowXi/flowYi` (used by Flow field + contours) are
built by different code and can disagree. Simplifying to one field is a
behaviour change; noted, not attempted.

### F10 — Duplicated logic worth one helper each (done in the rework)
- `stripeCompScale` / `stripeSatScale` duplicate the RGB→hue/saturation
  computation (extract `rgbHueSat`); `penHue` takes a `{rgb}` wrapper object.
- `traceLine` duplicates its forward/backward walk.
- `bilinArr` (image grid) and `bilinG` (port grid) are the same clamped
  bilinear sampler (one `bilinear()` helper now).

### F11 — Fragile string surgery in the preview
`displaySvg` swaps colours with `split('stroke="'+hex+'"').join(...)`. It
works only because all eight cap hexes are distinct within a set. If a pen
set ever repeats a hex, preview colours corrupt silently. Unchanged; the
tests pin the current hex sets.

### F12 — Magic numbers with (mostly) documented provenance
`STRIPE_COMP_BIC/EYEYE`, `STRIPE_SAT_BIC`, `sepAt` endpoints (2.94/0.5 mm),
`thrEdge = 0.92 − 0.74·detail`, GCR 0.7, hysteresis 15°, Bayer cell 16 px.
All are fitted from physical plots and carry comments saying so. They are
not "cleaned up" in the rework — a refactor that re-fits them is a different
job. The 2026-11-27 v11 preview-only re-fit made the audit worse and was
reverted; do not re-attempt without a new physical plot.

## Reverted work — do not resurrect
From `git log` (40 commits): the Wave squiggle mode (`wavePass`) was removed
in `16a1f15`; full GCR, spot-colour pens, Lightness/`HUE_COMP`, and the
per-hue 36-band compensation were all tried and reverted (`28925d5`,
`1671232`, `8bc01cd`). The current behaviour in each case is the reverted-to
state, and the commit messages say why. The teal threshold went
0.55 → 0.65 → back to 0.55 (`ea57672`, `8bc01cd`); the plotted-hue pen fix
(`d51f52d`) is what stays.

## What was hard to test as-is (drives the test suite)
Everything in F1/F3: OKLab, pen matching, stripe compensation, geometry,
tour ordering, and blur all lived inside a DOM-dependent page. After the
split, `node --test` covers: OKLab round-trip/known values, `hexRgb`,
pen hue + `nearestPen` for both sets, stripe compensation scale sanity,
`stripeSatScale` bounds, `simplify`/`rdp`/`chaikin`/`pathLen`,
`orderNN`/`mergeStrokes`, `gaussBlur` on a tiny known input, tour
`nnTour`/`twoOpt` on a small set, and a smoke test that each engine's pure
core produces non-empty paths from a synthetic image. End-to-end
verification is separate: the refactored page is served locally and driven
headless (puppeteer), and its SVG output is compared against the
pre-refactor page for the same image + settings.
