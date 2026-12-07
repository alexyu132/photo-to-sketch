// UI wiring for Photo to Sketch: upload, controls, settings persistence,
// preview, download/copy. The conversion itself lives in convert.js and
// receives a plain settings object — this file is the only place that
// touches the DOM.

import { convertImage, DEFAULT_SETTINGS, PORTED } from './convert.js';
import { PALETTES, getPenSet } from './pens.js';
import { MAXW } from './constants.js';
import { DEFAULT_SEED, createRng } from './rng.js';

/* ============ Pens ============ */
let pens = PALETTES.bic;
let penSetName = "bic";
function renderPenRow() {
  document.getElementById("penrow").innerHTML = pens.map(function (p) {
    return '<div class="pen"><i style="background:' + p.hex + '"></i><span>' + p.t + '</span></div>';
  }).join("");
}
function setPenSet(name) {
  penSetName = PALETTES[name] ? name : "bic";
  pens = getPenSet(penSetName);
  // AUDIT.md F5: the swatch row used to be built once at load from the
  // default BIC set and never rebuilt, so it showed BIC colours while
  // EYEYE was active. It is rebuilt here on every switch.
  renderPenRow();
}
renderPenRow();

/* ============ State / elements ============ */
const $ = function (id) { return document.getElementById(id); };
const state = { img: null, imgURL: null, fileName: "", svg: "", paths: 0, view: "sketch", busy: false, rotation: 0 };
let shading = "flowfield";
/* Seeded rng for the ported samplers — one instance for the session, so
   the sampler state advances across conversions exactly as the original
   global `pSeed` did; only "New variation" reseeds it. */
let pSeed = DEFAULT_SEED;
let rng = createRng(pSeed);
const SHADING_HINTS = {
  flowfield: "Smoothest lines. Fast plot.",
  flow: "Best for dark, textured backgrounds.",
  contourfill: "Sharp outlines for logos and diagrams, with printer-style infill.",
  cmykstripes: "Vertical wave stripes — each driven by its own ink channel.",
  off: "Edges only. Fastest plot.",
  tsp: "One continuous line through sampled points.",
  colour: "A TSP scribble per pen, colours matched in OKLab.",
  stipple: "Dots placed by darkness — every dot is a pen lift.",
  spiral: "One spiral, bunched where the photo is dark.",
  dither: "Error-diffusion halftone dots on a grid."
};
function bindSeg(id, fn) {
  $(id).addEventListener("click", function (e) {
    const b = e.target.closest("button");
    if (!b) return;
    Array.prototype.forEach.call($(id).querySelectorAll("button"), function (x) { x.setAttribute("aria-pressed", "false"); });
    b.setAttribute("aria-pressed", "true");
    fn(b.getAttribute("data-v"), b);
  });
}
bindSeg("shadingSeg", function (v) {
  shading = v;
  $("shadingOut").textContent = { flowfield: "Flow field", flow: "Flow", contourfill: "Contour + fill", cmykstripes: "Wave stripes", off: "Off", tsp: "TSP", colour: "Colour TSP", stipple: "Stipple", spiral: "Spiral", dither: "Dither" }[v];
  $("shadingHint").textContent = SHADING_HINTS[v];
  /* Contour detail means something different in Contour + fill (smallest
     kept flat area, not FDoG threshold), so its hint follows the mode */
  const detailHint = $("detailHint");
  if (detailHint) detailHint.textContent = (v === "contourfill")
    ? "Low = only large flat areas. High = keep small details and text."
    : "Low = strongest outlines only. High = fine texture.";
  /* each engine shows only its own bespoke controls */
  ["flowfield", "flow", "contourfill", "cmykstripes", "off", "tsp", "colour", "stipple", "spiral", "dither"].forEach(function (k) {
    $("panel-" + k).style.display = (k === v) ? "" : "none";
  });
  /* Density and the cap only feed Sketch's shading engines — the ported
     engines carry their own amount controls, CMYK stripes has its own
     Stripe spacing slider and reads the uncapped darkness, and Contour +
     fill has its own Fill spacing, so hide the group for them and for
     Contours only */
  const noShade = (v === "off" || v === "cmykstripes" || v === "contourfill" || !!PORTED[v]);
  $("densityField").style.display = noShade ? "none" : "";
  $("capField").style.display = noShade ? "none" : "";
  $("shadingAmountHead").style.display = noShade ? "none" : "";
  /* Dramatic feeds the luminance tone pipeline (dark/darkNC), which the
     ported engines do use — but Wave stripes reads the RGB channels
     directly and never touches that pipeline, so the slider is dead
     there (verified: the coral SVG is byte-identical at Dramatic 0 vs
     100). Hide it for Wave stripes and for Off, where there is no
     shading at all. Contour + fill likewise never reads the tone
     pipeline (its labels come from the RGB channels), so hide it there
     too. */
  const noDramatic = (v === "off" || v === "cmykstripes" || v === "contourfill");
  $("dramaticField").style.display = noDramatic ? "none" : "";
  /* Wave stripes is a complete drawing on its own, and so are the
     ported engines — contours would just clutter them. Contour + fill
     keeps the Contour detail slider: there it sets the smallest kept
     flat area instead of the FDoG threshold. */
  const noContour = (v === "cmykstripes" || !!PORTED[v]);
  $("contourHead").style.display = noContour ? "none" : "";
  $("contourField").style.display = noContour ? "none" : "";
});
function syncDensity() {
  const v = parseFloat($("density").value);
  $("densityOut").textContent = v.toFixed(2).replace(/0$/, "") + "×";
}
$("density").addEventListener("input", syncDensity);
$("detail").addEventListener("input", function () { $("detailOut").textContent = $("detail").value; });
$("dramatic").addEventListener("input", function () { $("dramaticOut").textContent = $("dramatic").value; });
$("densityCap").addEventListener("input", function () { $("densityCapOut").textContent = $("densityCap").value + "%"; });
function syncFlowSpacing() {
  const v = parseFloat($("flowSpacing").value);
  $("flowSpacingOut").textContent = v.toFixed(2) + "× · " + (0.5 * v).toFixed(1) + "–" + (2.9 * v).toFixed(1) + " mm";
}
$("flowSpacing").addEventListener("input", syncFlowSpacing);
$("smooth").addEventListener("input", function () { $("smoothOut").textContent = parseFloat($("smooth").value).toFixed(1) + " mm"; });
$("strokeLen").addEventListener("input", function () { $("strokeLenOut").textContent = parseFloat($("strokeLen").value).toFixed(2) + "×"; });
function syncCfSpacing() {
  const v = parseFloat($("cfSpacing").value);
  $("cfSpacingOut").textContent = v.toFixed(2) + "× · " + (0.5 * v).toFixed(1) + "–" + (2.9 * v).toFixed(1) + " mm";
}
$("cfSpacing").addEventListener("input", syncCfSpacing);
$("cfAngle").addEventListener("input", function () {
  $("cfAngleOut").textContent = this.value + "°";
});
$("stripeSpacing").addEventListener("input", function () { $("stripeSpacingOut").textContent = parseFloat($("stripeSpacing").value).toFixed(1) + " mm"; });
$("stripeAmp").addEventListener("input", function () { $("stripeAmpOut").textContent = parseFloat($("stripeAmp").value).toFixed(2) + " mm"; });
$("stripeLen").addEventListener("input", function () { $("stripeLenOut").textContent = parseFloat($("stripeLen").value).toFixed(1) + " mm"; });
/* ported-engine slider readouts */
function bindRange(id, out, fmt) {
  const el = $(id);
  const f = function () { $(out).textContent = fmt(parseFloat(el.value)); };
  el.addEventListener("input", f);
  f();
}
bindRange("tspPoints", "tspPointsOut", function (v) { return Math.round(v).toLocaleString("en-US"); });
bindRange("tspGamma", "tspGammaOut", function (v) { return v.toFixed(2).replace(/0$/, ""); });
bindRange("tspEdge", "tspEdgeOut", function (v) { return v.toFixed(1); });
bindRange("tspRelax", "tspRelaxOut", function (v) { return "" + Math.round(v); });
bindRange("tspSmooth", "tspSmoothOut", function (v) { return "" + Math.round(v); });
bindRange("colPoints", "colPointsOut", function (v) { return Math.round(v).toLocaleString("en-US"); });
bindRange("colPaper", "colPaperOut", function (v) { return v.toFixed(2); });
bindRange("colSat", "colSatOut", function (v) { return v.toFixed(3); });
bindRange("stipRelax", "stipRelaxOut", function (v) { return "" + Math.round(v); });
bindRange("stipPoints", "stipPointsOut", function (v) { return Math.round(v).toLocaleString("en-US"); });
bindRange("stipGamma", "stipGammaOut", function (v) { return v.toFixed(2).replace(/0$/, ""); });
bindRange("stipR", "stipROut", function (v) { return v.toFixed(1) + " mm"; });
bindRange("spirPitch", "spirPitchOut", function (v) { return v.toFixed(1) + " mm"; });
bindRange("spirMod", "spirModOut", function (v) { return v.toFixed(1); });
bindRange("spirPaper", "spirPaperOut", function (v) { return v.toFixed(2); });
bindRange("dithCell", "dithCellOut", function (v) { return v.toFixed(1) + " mm"; });
bindRange("dithDot", "dithDotOut", function (v) { return v.toFixed(1); });
$("tspReseed").addEventListener("click", function () { pSeed = (Math.random() * 1e9) >>> 0; rng = createRng(pSeed); if (state.img && !state.busy) convert(); });
$("dithMethod").addEventListener("change", function () { if (state.img && !state.busy) convert(); });
function signedOut(v) { return (v > 0 ? "+" : "") + v; }
$("brightness").addEventListener("input", function () { $("brightnessOut").textContent = signedOut($("brightness").value); });
$("contrast").addEventListener("input", function () { $("contrastOut").textContent = signedOut($("contrast").value); });
$("saturation").addEventListener("input", function () { $("saturationOut").textContent = signedOut($("saturation").value); });

/* ============ Upload ============ */
const drop = $("drop"), fileInput = $("file");
drop.addEventListener("click", function () { fileInput.click(); });
drop.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInput.click(); } });
drop.addEventListener("dragover", function (e) { e.preventDefault(); drop.classList.add("drag"); });
drop.addEventListener("dragleave", function () { drop.classList.remove("drag"); });
drop.addEventListener("drop", function (e) { e.preventDefault(); drop.classList.remove("drag"); if (e.dataTransfer.files && e.dataTransfer.files[0]) loadFile(e.dataTransfer.files[0]); });
fileInput.addEventListener("change", function () { if (fileInput.files[0]) loadFile(fileInput.files[0]); });
$("replaceBtn").addEventListener("click", function () { fileInput.click(); });
/* rotation: 90° steps, per-photo, applied when the image is read in —
   every engine and the Original tab see the rotated image */
function syncRotation() {
  const r = ((state.rotation || 0) % 360 + 360) % 360;
  state.rotation = r;
  $("rotOut").textContent = r + "°";
}
function rotateBy(deg) {
  state.rotation = ((state.rotation || 0) + deg) % 360;
  if (state.rotation < 0) state.rotation += 360;
  syncRotation();
  if (state.img && !state.busy) convert();
}
$("rotLeft").addEventListener("click", function () { rotateBy(-90); });
$("rotRight").addEventListener("click", function () { rotateBy(90); });
function loadFile(f) {
  if (!/^image\//.test(f.type)) { setStatus("That file isn't an image — pick a JPG, PNG or WebP."); return; }
  const url = URL.createObjectURL(f);
  const img = new Image();
  img.onload = function () {
    if (state.imgURL) URL.revokeObjectURL(state.imgURL);
    state.img = img; state.imgURL = url; state.fileName = f.name;
    $("thumb").src = url; $("origImg").src = url;
    $("fname").textContent = f.name;
    $("fname").title = f.name;
    $("fmeta").textContent = img.naturalWidth + " × " + img.naturalHeight + " · " + Math.max(1, Math.round(f.size / 1024)) + " KB";
    $("thumbrow").classList.add("show");
    state.rotation = 0; syncRotation(); /* rotation is per-photo: a new upload starts unrotated */
    $("rotrow").classList.add("show");
    setStatus("Photo loaded. Converting…");
    convert();
  };
  img.onerror = function () { setStatus("Couldn't read that image — try another file."); };
  img.src = url;
}
function setStatus(t) { $("status").textContent = t; }
function setProgress(p) {
  if (p == null) { $("prog").classList.remove("show"); return; }
  $("prog").classList.add("show");
  $("progBar").style.width = Math.round(p * 100) + "%";
}

/* view toggle */
function setView(v) {
  state.view = v;
  saveSettings(); /* remember which tab the user is on */
  $("viewSketch").setAttribute("aria-pressed", v === "sketch" ? "true" : "false");
  $("viewOrig").setAttribute("aria-pressed", v === "orig" ? "true" : "false");
  const has = !!state.svg;
  $("svgHost").style.display = (v === "sketch" && has) ? "block" : "none";
  $("origImg").style.display = (v === "orig" && state.img) ? "block" : "none";
  $("emptyState").style.display = (!has && v === "sketch") ? "block" : "none";
  if (v === "orig" && !state.img) $("emptyState").style.display = "block";
}
$("viewSketch").addEventListener("click", function () { setView("sketch"); });
$("viewOrig").addEventListener("click", function () { setView("orig"); });

/* ============ Settings -> plain object for the converter ============ */
function readSettings() {
  const num = function (id) { return parseFloat($(id).value); };
  const chk = function (id) { return $(id).checked; };
  return {
    shading,
    density: num("density"), detail: num("detail"), dramatic: num("dramatic"),
    densityCap: num("densityCap"),
    brightness: num("brightness"), contrast: num("contrast"), saturation: num("saturation"),
    flowSpacing: num("flowSpacing"), smooth: num("smooth"), adaptiveSmooth: chk("adaptiveSmooth"),
    strokeLen: num("strokeLen"),
    cfSpacing: num("cfSpacing"), cfPattern: $("cfPattern").value, cfAngle: num("cfAngle"),
    cfFill: chk("cfFill"), cfBlend: chk("cfBlend"),
    stripeSpacing: num("stripeSpacing"), stripeAmp: num("stripeAmp"), stripeLen: num("stripeLen"),
    stripeMod: $("stripeMod").value, stripeGaps: chk("stripeGaps"), stripeMono: chk("stripeMono"),
    tspPoints: num("tspPoints"), tspGamma: num("tspGamma"), tspEdge: num("tspEdge"),
    tspRelax: num("tspRelax"), tspSmooth: num("tspSmooth"),
    colPoints: num("colPoints"), colPaper: num("colPaper"), colSat: num("colSat"), colSmooth: chk("colSmooth"),
    stipRelax: num("stipRelax"), stipPoints: num("stipPoints"), stipGamma: num("stipGamma"),
    stipR: num("stipR"), stipVary: chk("stipVary"),
    spirPitch: num("spirPitch"), spirMod: num("spirMod"), spirPaper: num("spirPaper"),
    dithCell: num("dithCell"), dithDot: num("dithDot"), dithMethod: $("dithMethod").value,
    fillWhite: chk("fillWhite"), colour: chk("colour"),
    penSet: penSetName,
  };
}

/* ============ Convert (automatic: on upload and on any control change) ============ */
["shadingSeg"].forEach(function (id) { $(id).addEventListener("click", function () { if (state.img && !state.busy) setTimeout(convert, 30); }); });
["density", "detail", "dramatic", "densityCap", "brightness", "contrast", "saturation", "flowSpacing", "smooth", "strokeLen", "cfSpacing", "cfAngle", "cfPattern", "stripeSpacing", "stripeAmp", "stripeLen", "stripeMod", "stripeGaps", "stripeMono", "tspPoints", "tspGamma", "tspEdge", "tspRelax", "tspSmooth", "colPoints", "colPaper", "colSat", "stipRelax", "stipPoints", "stipGamma", "stipR", "spirPitch", "spirMod", "spirPaper", "dithCell", "dithDot"].forEach(function (id) { $(id).addEventListener("change", function () { if (state.img && !state.busy) convert(); }); });
["fillWhite", "colour", "stipVary", "colSmooth", "adaptiveSmooth", "cfFill", "cfBlend"].forEach(function (id) { $(id).addEventListener("change", function () { if (state.img && !state.busy) convert(); }); });
$("penSet").addEventListener("change", function () { setPenSet($("penSet").value); if (state.img && !state.busy) convert(); });

function convert() {
  if (!state.img || state.busy) return;
  state.busy = true;
  $("downloadBtn").disabled = true;
  $("copyBtn").disabled = true;
  setProgress(0.05);
  setStatus("Reading photo…");
  setTimeout(function () {
    try { runConvert(); } catch (err) {
      setStatus("Conversion hit a snag: " + err.message);
      setProgress(null);
      state.svg = ""; state.paths = 0;
      $("stPaths").textContent = "—"; $("stInk").textContent = "—"; $("stTools").textContent = "—"; $("stSize").textContent = "—";
      $("svgHost").innerHTML = "";
      setView("sketch");
    }
    state.busy = false;
  }, 30);
}

function runConvert() {
  const img = state.img;
  // Rotation: 90/270° swap the canvas, and the image is drawn rotated
  // into it, so every engine downstream reads the rotated pixels.
  const rot = ((state.rotation || 0) % 360 + 360) % 360;
  const swap = (rot === 90 || rot === 270);
  const natW = swap ? img.naturalHeight : img.naturalWidth;
  const natH = swap ? img.naturalWidth : img.naturalHeight;
  const scale = Math.min(1, MAXW / natW);
  const W = Math.max(80, Math.round(natW * scale)), H = Math.max(80, Math.round(natH * scale));
  const cv = $("work");
  cv.width = W; cv.height = H;
  const ctx = cv.getContext("2d", { willReadFrequently: true });
  const W0 = Math.round(img.naturalWidth * scale), H0 = Math.round(img.naturalHeight * scale);
  ctx.save();
  if (rot === 90) { ctx.translate(W, 0); ctx.rotate(Math.PI / 2); }
  else if (rot === 180) { ctx.translate(W, H); ctx.rotate(Math.PI); }
  else if (rot === 270) { ctx.translate(0, H); ctx.rotate(-Math.PI / 2); }
  ctx.drawImage(img, 0, 0, W0, H0);
  ctx.restore();
  const imageData = ctx.getImageData(0, 0, W, H);
  setProgress(0.2);

  const result = convertImage(imageData, readSettings(), pens, rng);

  // The Original tab shows the adjusted image — the same pixels the
  // engines see — so brightness/contrast/saturation (and any later
  // pre-processing) are visible there too, not just in the sketch.
  if (!window._adjCv) window._adjCv = document.createElement("canvas");
  window._adjCv.width = W; window._adjCv.height = H;
  const actx = window._adjCv.getContext("2d");
  const adjImg = actx.createImageData(W, H);
  for (let i = 0; i < W * H; i++) {
    adjImg.data[i * 4] = result.R[i];
    adjImg.data[i * 4 + 1] = result.G[i];
    adjImg.data[i * 4 + 2] = result.B[i];
    adjImg.data[i * 4 + 3] = 255;
  }
  actx.putImageData(adjImg, 0, 0);
  $("origImg").src = window._adjCv.toDataURL("image/png");

  $("nightTag").textContent = result.isNight ? "Night photo — dark sky left as paper." : "";
  setProgress(0.7);

  state.svg = result.svg;
  state.paths = result.pathCount;
  $("svgHost").innerHTML = result.displaySvg;
  const svgEl = $("svgHost").querySelector("svg");
  if (svgEl) { svgEl.removeAttribute("width"); svgEl.removeAttribute("height"); }
  $("stPaths").textContent = result.pathCount.toLocaleString();
  $("stInk").textContent = result.totalMm >= 1000 ? (result.totalMm / 1000).toFixed(1) + " m" : Math.round(result.totalMm) + " mm";
  $("stTools").textContent = result.toolsUsed + " / 8";
  $("stSize").textContent = result.svgSizeKB + " KB";
  $("downloadBtn").disabled = false;
  $("copyBtn").disabled = false;
  setView(state.view); /* keep the tab the user is on — a convert while
    looking at Original must not yank them back to the sketch */
  setProgress(null);
  setStatus("Done — " + result.pathCount.toLocaleString() + " paths, " + (result.totalMm / 1000).toFixed(1) + " m of ink.");
}

/* ============ Download / copy ============ */
$("downloadBtn").addEventListener("click", function () {
  if (!state.svg) return;
  const blob = new Blob([state.svg], { type: "image/svg+xml" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  const base = (state.fileName || "photo").replace(/\.[^.]+$/, "");
  a.download = base + "-sketch-" + shading + "-d" + $("density").value + ".svg";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
});
$("copyBtn").addEventListener("click", function () {
  if (!state.svg) return;
  function done() { $("copyMsg").textContent = "Copied."; }
  if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(state.svg).then(done, function () { $("copyMsg").textContent = "Copy blocked — use Download."; }); }
  else { $("copyMsg").textContent = "Copy unavailable — use Download."; }
});
syncDensity();
syncFlowSpacing();
syncCfSpacing();

/* ============ Persist settings ============ */
const SETTINGS_KEY = "photoToSketch.settings.v1";
function saveSettings() {
  try {
    const s = {};
    Array.prototype.forEach.call(document.querySelectorAll(".controls input, .controls select"), function (el) {
      if (!el.id || el.type === "file") return;
      if (el.type === "checkbox") s[el.id] = el.checked;
      else s[el.id] = el.value;
    });
    /* segmented controls: the selected button's value */
    [["shadingSeg", "shading"]].forEach(function (pair) {
      const b = document.querySelector("#" + pair[0] + " button[aria-pressed=\"true\"]");
      if (b) s[pair[1]] = b.getAttribute("data-v");
    });
    s.view = state.view;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch (e) { /* storage unavailable — settings just won't persist */ }
}
function loadSettings() {
  let s;
  try { s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null"); } catch (e) { s = null; }
  if (!s || typeof s !== "object") return;
  Array.prototype.forEach.call(document.querySelectorAll(".controls input, .controls select"), function (el) {
    if (!el.id || !(el.id in s)) return;
    if (el.type === "checkbox") el.checked = !!s[el.id];
    else el.value = s[el.id];
    /* input only: refreshes the readouts without firing the
       auto-convert change listeners (no image is loaded yet anyway) */
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  /* segmented controls: click the saved button so its callback runs */
  [["shadingSeg", "shading"]].forEach(function (pair) {
    if (!s[pair[1]]) return;
    const b = document.querySelector("#" + pair[0] + " button[data-v=\"" + s[pair[1]] + "\"]");
    if (b) b.click();
  });
  if (s.view === "sketch" || s.view === "orig") setView(s.view);
  if (s.penSet) setPenSet(s.penSet);
  syncDensity();
  syncFlowSpacing();
  syncCfSpacing();
}
/* save on any settings change, on segmented picks, and on view switches */
document.querySelector(".controls").addEventListener("change", saveSettings);
document.querySelector(".controls").addEventListener("click", function (e) { if (e.target.closest(".seg button")) saveSettings(); });
loadSettings();

// Test/debug hook (used by the headless equivalence checks in tools/):
// window.__photoToSketch.state.svg is the exported SVG (cap colours).
window.__photoToSketch = { state, convert, convertImage, readSettings };
