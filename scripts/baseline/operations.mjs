// Times the main PDF operations on the three baseline fixtures in headless Chromium.
//
//   node scripts/baseline/fixtures.mjs                  (once; makes output/baseline/fixtures/)
//   npm run dev -- --port 4195 --strictPort             (second shell; this imports TS sources)
//   BASELINE_DEV_URL=http://127.0.0.1:4195 node scripts/baseline/operations.mjs --label before [--runs 3] [--ops a,b] [--fixtures small,large]
//
// Every operation runs --runs times on a fresh File (so no document cache is reused) after one
// untimed warm-up that loads the modules. Recorded per run: wall time, main-thread time spent in
// long tasks (how long the page could not respond), the longest single task, peak JS heap of the
// page (workers excluded) and the output size. The JSON keeps every run and the medians.
//
// Output: output/baseline/ops-<label>.json
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const devUrl = process.env.BASELINE_DEV_URL || 'http://127.0.0.1:4195';
const label = arg('label', 'baseline');
const runs = Number(arg('runs', '3'));
const fixtureDir = path.resolve(root, arg('fixture-dir', 'output/baseline/fixtures'));
const fixtures = arg('fixtures', 'small,large,scanned').split(',');
const onlyOps = arg('ops', '').split(',').filter(Boolean);

const ALL_OPS = [
  'open.pdfjs', 'open.pdflib', 'thumbnails.all', 'render.page1.2x', 'merge.two', 'split.everyPage',
  'rotate.all90', 'compress.recommended', 'watermark.text', 'pageNumbers', 'protect.aes128',
  'extractText', 'pdfToWord', 'pdfToImages.zip', 'ocr.allPages',
];
// OCR only means something on a scan; the others run on every fixture.
const applies = (op, fixture) => (op === 'ocr.allPages' ? fixture === 'scanned' : true);
// The slowest combinations run fewer times so a full pass stays under ~15 minutes.
const runsFor = (op, fixture) => (fixture === 'large' && ['pdfToImages.zip', 'compress.recommended', 'thumbnails.all'].includes(op)) || op === 'ocr.allPages'
  ? Math.min(runs, 2)
  : runs;

const median = (values) => {
  const v = values.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : Math.round((v[mid - 1] + v[mid]) / 2);
};

// Precise memory info: without it performance.memory is bucketed and barely moves.
const browser = await chromium.launch({ args: ['--enable-precise-memory-info'] });
const result = {
  label,
  devUrl,
  createdAt: new Date().toISOString(),
  machine: `${process.platform}-${process.arch}`,
  chromium: browser.version(),
  fixtures: {},
  operations: {},
};
try {
  for (const fixture of fixtures) {
    const bytes = await fs.readFile(path.join(fixtureDir, `${fixture}.pdf`));
    result.fixtures[fixture] = { bytes: bytes.length };
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.addInitScript(() => {
      localStorage.setItem('pdfchef.workspace.settings.v1', JSON.stringify({ onboardingComplete: true }));
    });
    const page = await context.newPage();
    page.on('pageerror', (error) => console.error(`[page error] ${error.message}`));
    // A blank document on the dev origin: no app running beside the measured work.
    await page.goto(`${devUrl}/scripts/baseline/blank.html`);
    await page.evaluate(async () => {
      window.__bench = await import('/scripts/baseline/bench-entry.ts');
    });
    // The fixture is handed in once as base64 and kept as an ArrayBuffer in the page.
    await page.evaluate(async (b64) => {
      const response = await fetch(`data:application/pdf;base64,${b64}`);
      window.__fixture = await response.arrayBuffer();
    }, bytes.toString('base64'));

    for (const op of (onlyOps.length ? onlyOps : ALL_OPS)) {
      if (!applies(op, fixture)) continue;
      const key = `${op} | ${fixture}`;
      const call = () => page.evaluate(([name, fileName]) => window.__bench.runOperation(name, window.__fixture, fileName), [op, `${fixture}.pdf`]);
      await call(); // warm-up: module loading and JIT, not timed
      const samples = [];
      for (let i = 0; i < runsFor(op, fixture); i += 1) samples.push(await call());
      const summary = {
        fixture,
        op,
        runs: samples.length,
        durationMs: median(samples.map((s) => s.durationMs)),
        blockedMs: median(samples.map((s) => s.blockedMs)),
        longestTaskMs: median(samples.map((s) => s.longestTaskMs)),
        peakHeapMB: median(samples.map((s) => s.peakHeapMB)),
        outputBytes: samples[0].outputBytes ?? null,
        detail: samples[0].detail ?? null,
        error: samples.find((s) => s.error)?.error ?? null,
        samples,
      };
      result.operations[key] = summary;
      console.log(
        `${op.padEnd(22)} ${fixture.padEnd(8)} ${String(summary.durationMs).padStart(7)} ms` +
          `  blocked ${String(summary.blockedMs).padStart(6)} ms  longest ${String(summary.longestTaskMs).padStart(5)} ms` +
          `  heap ${String(summary.peakHeapMB).padStart(6)} MB  out ${summary.outputBytes ?? '-'}${summary.error ? `  ERROR ${summary.error}` : ''}`,
      );
    }
    await context.close();
  }
} finally {
  await browser.close();
}

const outDir = path.join(root, 'output/baseline');
await fs.mkdir(outDir, { recursive: true });
const outFile = path.join(outDir, `ops-${label}.json`);
await fs.writeFile(outFile, JSON.stringify(result, null, 2));
console.log(`wrote ${path.relative(root, outFile)}`);
