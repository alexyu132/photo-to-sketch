// Equivalence check: old single-file page vs new modular page.
// Serves both, uploads the same photo, runs the same scenarios on each,
// and compares the exported SVG byte-for-byte.
// Usage: node tools/verify-equivalence.mjs <old-dir> <image> <out-dir>
// The new site is the repo root (this script's parent dir).
// Exit 0 only if every scenario is identical.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const puppeteer = require('/home/hatch/workspace/tools/pptr/node_modules/puppeteer');
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [oldDir, imagePath, outDir] = process.argv.slice(2);
if (!oldDir || !imagePath || !outDir) {
  console.error('usage: node tools/verify-equivalence.mjs <old-dir> <image> <out-dir>');
  process.exit(2);
}
fs.mkdirSync(outDir, { recursive: true });
for (const [label, p] of [['old-dir', oldDir], ['image', imagePath], ['repo root', repoRoot]]) {
  if (!fs.existsSync(p)) {
    console.error(`missing ${label}: ${p}`);
    process.exit(2);
  }
}

const DEFAULTS = {
  density: 1, detail: 55, dramatic: 35, densityCap: 100,
  brightness: 0, contrast: 0, saturation: 0,
  flowSpacing: 1, smooth: 2.5, adaptiveSmooth: true,
  strokeLen: 1, hatchAngle: 0,
  stripeSpacing: 0.4, stripeAmp: 0.4, stripeLen: 1.5,
  stripeMod: 'both', stripeGaps: false, stripeMono: false,
  tspPoints: 6000, tspGamma: 3, tspEdge: 1.2, tspRelax: 3, tspSmooth: 1,
  colPoints: 5000, colPaper: 0.92, colSat: 0.025, colSmooth: true,
  stipRelax: 4, stipPoints: 4000, stipGamma: 2.5, stipR: 0.8, stipVary: true,
  spirPitch: 2.4, spirMod: 0.9, spirPaper: 0.05,
  dithCell: 2, dithDot: 1, dithMethod: 'floyd',
  fillWhite: true, colour: true, penSet: 'bic',
};

const SCENARIOS = [
  { name: 'flowfield-default', engine: 'flowfield' },
  { name: 'flowfield-dense', engine: 'flowfield', set: { density: 2, dramatic: 80, detail: 80 } },
  { name: 'flowfield-tone', engine: 'flowfield', set: { brightness: 20, contrast: 30, saturation: 40, densityCap: 60 } },
  { name: 'flowfield-bw', engine: 'flowfield', set: { colour: false } },
  { name: 'flowfield-eyeye', engine: 'flowfield', set: { penSet: 'eyeye' } },
  { name: 'flow', engine: 'flow' },
  { name: 'gradient', engine: 'gradient' },
  { name: 'gradient-angle', engine: 'gradient', set: { hatchAngle: 30 } },
  { name: 'stripes-bic', engine: 'cmykstripes' },
  { name: 'stripes-eyeye', engine: 'cmykstripes', set: { penSet: 'eyeye' } },
  { name: 'stripes-mono', engine: 'cmykstripes', set: { stripeMono: true } },
  { name: 'stripes-gaps', engine: 'cmykstripes', set: { stripeGaps: true } },
  { name: 'stripes-am', engine: 'cmykstripes', set: { stripeMod: 'am' } },
  { name: 'stripes-fm', engine: 'cmykstripes', set: { stripeMod: 'fm' } },
  { name: 'off', engine: 'off' },
  { name: 'tsp', engine: 'tsp', set: { tspPoints: 300, tspRelax: 1 } },
  { name: 'colour', engine: 'colour', set: { colPoints: 800 } },
  { name: 'stipple', engine: 'stipple', set: { stipPoints: 300, stipRelax: 1 } },
  { name: 'spiral', engine: 'spiral' },
  { name: 'dither-floyd', engine: 'dither' },
  { name: 'dither-atkinson', engine: 'dither', set: { dithMethod: 'atkinson' } },
  { name: 'dither-bayer', engine: 'dither', set: { dithMethod: 'bayer' } },
  { name: 'flowfield-rot90', engine: 'flowfield', rotate: 90 },
];

function serve(dir, port) {
  const proc = spawn('/usr/bin/python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], {
    cwd: dir, stdio: 'ignore',
  });
  return proc;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function runSite(browser, url, label) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  const errors = [];
  page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });
  await page.goto(url, { waitUntil: 'load', timeout: 30000 });
  await page.waitForFunction(
    () => (window.__photoToSketch && window.__photoToSketch.state) || window.state,
    { timeout: 10000 },
  );
  await page.evaluate(() => localStorage.clear());
  const input = await page.$('#file');
  await input.uploadFile(imagePath);
  await page.waitForFunction(
    () => {
      const s = (window.__photoToSketch && window.__photoToSketch.state) || window.state;
      return s.img && !s.busy && s.svg && s.svg.length > 100;
    },
    { timeout: 120000 },
  );
  const results = {};
  for (const sc of SCENARIOS) {
    // Reset every control to defaults, then apply the scenario overrides.
    await page.evaluate((defs, over) => {
      const all = { ...defs, ...over };
      for (const [id, v] of Object.entries(all)) {
        const el = document.getElementById(id);
        if (!el) continue;
        if (el.type === 'checkbox') el.checked = !!v;
        else el.value = String(v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      // Pen set needs its change handler (setPenSet + convert).
      const ps = document.getElementById('penSet');
      ps.dispatchEvent(new Event('change', { bubbles: true }));
    }, DEFAULTS, sc.set || {}).catch((e) => { throw new Error(`reset failed for ${sc.name}: ${e.message}`); });
    // Engine switch.
    await page.evaluate((engine) => {
      document.querySelector('#shadingSeg button[data-v="' + engine + '"]').click();
    }, sc.engine);
    // Rotation (per-photo; reset by rotating back after the scenario).
    if (sc.rotate) {
      await page.evaluate(() => document.getElementById('rotRight').click());
    }
    // Trigger one convert and wait for it to finish.
    await page.evaluate(() => {
      const s = (window.__photoToSketch && window.__photoToSketch.state) || window.state;
      if (!s.busy) {
        if (window.__photoToSketch) window.__photoToSketch.convert();
        else window.convert();
      }
    });
    await sleep(150);
    await page.waitForFunction(
      () => {
        const s = (window.__photoToSketch && window.__photoToSketch.state) || window.state;
        return !s.busy && s.svg && s.svg.length > 100;
      },
      { timeout: 120000 },
    );
    await sleep(200);
    const svg = await page.evaluate(() => {
      const s = (window.__photoToSketch && window.__photoToSketch.state) || window.state;
      return s.svg;
    });
    results[sc.name] = svg;
    fs.writeFileSync(path.join(outDir, `${label}-${sc.name}.svg`), svg);
    if (sc.rotate) {
      await page.evaluate(() => document.getElementById('rotLeft').click());
      await sleep(150);
      await page.waitForFunction(
        () => {
          const s = (window.__photoToSketch && window.__photoToSketch.state) || window.state;
          return !s.busy;
        },
        { timeout: 120000 },
      );
    }
    const stats = await page.evaluate(() => ({
      paths: document.getElementById('stPaths').textContent,
      ink: document.getElementById('stInk').textContent,
      tools: document.getElementById('stTools').textContent,
    }));
    console.log(`  ${label} ${sc.name}: ${stats.paths} paths, ${stats.ink}, ${stats.tools}`);
  }
  // Pen-row check (AUDIT.md F5): with EYEYE selected, swatches must show
  // EYEYE colours, not the stale BIC row.
  const penRow = await page.evaluate(() => {
    const ps = document.getElementById('penSet');
    ps.value = 'eyeye';
    ps.dispatchEvent(new Event('change', { bubbles: true }));
    return [...document.querySelectorAll('#penrow .pen i')].map((el) => el.style.background);
  });
  console.log(`  ${label} penrow with EYEYE: ${penRow.join(' ')}`);
  results.__penRowEyeye = penRow;
  if (errors.length) console.log(`  ${label} page errors:`, errors);
  results.__errors = errors;
  await page.close();
  return results;
}

const oldServer = serve(oldDir, 8123);
const newServer = serve(repoRoot, 8124);
await sleep(1200);
const browser = await puppeteer.launch({
  headless: true,
  args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
});
let failures = 0;
try {
  console.log('OLD (single-file):');
  const oldRes = await runSite(browser, 'http://127.0.0.1:8123/index.html', 'old');
  console.log('NEW (modular):');
  const newRes = await runSite(browser, 'http://127.0.0.1:8124/index.html', 'new');
  console.log('\nComparison:');
  for (const sc of SCENARIOS) {
    const same = oldRes[sc.name] === newRes[sc.name];
    const op = (oldRes[sc.name].match(/<path/g) || []).length + (oldRes[sc.name].match(/<circle/g) || []).length;
    const np = (newRes[sc.name].match(/<path/g) || []).length + (newRes[sc.name].match(/<circle/g) || []).length;
    console.log(`  ${same ? 'IDENTICAL' : 'DIFF'} ${sc.name} (old ${op} elements, new ${np})`);
    if (!same) failures++;
  }
  // Pen-row fix check (new must show EYEYE hexes; old is expected stale).
  const eyeHexes = ['#111012', '#ad1b1d', '#e33585', '#1b90d2', '#139248', '#f37f31', '#1147bc', '#361b75'];
  const norm = (arr) => arr.map((s) => s.replace(/\s/g, '').toLowerCase());
  const hexToRgb = (h) => {
    const n = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    return `rgb(${n[0]},${n[1]},${n[2]})`;
  };
  const newOk = norm(newRes.__penRowEyeye).every((v, i) => v === hexToRgb(eyeHexes[i]));
  console.log(`  pen-row fix: new shows EYEYE colours: ${newOk ? 'YES' : 'NO'} (old shows: ${oldRes.__penRowEyeye.join(' ')})`);
  if (!newOk) failures++;
  console.log(failures === 0 ? '\nALL SCENARIOS IDENTICAL' : `\n${failures} FAILURE(S)`);
} finally {
  await browser.close();
  oldServer.kill();
  newServer.kill();
}
process.exit(failures === 0 ? 0 : 1);
