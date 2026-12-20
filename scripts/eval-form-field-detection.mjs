// Scores Make Fillable's "Detect fields" on the December 2026 research corpus, through the app's own
// pipeline (services/formFieldDetection.ts): the detector and the heuristic, against gt.json.
// Usage: node --experimental-strip-types scripts/eval-form-field-detection.mjs [--threads 1] [--only id,id] [--heuristic-only] [--out file.json]
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { detectFields } from '../services/formFieldDetection.ts';
import { CORPUS, detectionPage, f1, localModelPath, matchPage, nodeDetector, openPdf } from '../tests/services/formFieldNode.ts';

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
if (!existsSync(resolve(CORPUS, 'gt.json'))) { console.error(`no corpus at ${CORPUS}`); process.exit(1); }
const gt = JSON.parse(readFileSync(resolve(CORPUS, 'gt.json'), 'utf8'));
const only = arg('only', '');
const entries = JSON.parse(readFileSync(resolve(CORPUS, 'entries.json'), 'utf8')).filter((e) => e.hasGt && (!only || only.split(',').includes(e.id)));
const modelPath = localModelPath();
const methods = { heuristic: null };
if (!process.argv.includes('--heuristic-only')) {
  if (!modelPath) { console.error('no model in output/models'); process.exit(1); }
  methods.detector = await nodeDetector(modelPath, Number(arg('threads', 1)));
}
const subset = (e) => (e.category === 'variant-rotated' ? 'rotated' : e.category === 'variant-scanned' ? 'scanned' : 'born-digital');
const totals = {};
const add = (method, key, counts) => {
  const t = ((totals[method] ||= {})[key] ||= { tp: 0, fp: 0, fn: 0, pages: 0 });
  t.tp += counts.tp; t.fp += counts.fp; t.fn += counts.fn; t.pages += 1;
};
for (const entry of entries) {
  const pdf = await openPdf(resolve(CORPUS, entry.flat));
  const pageCount = Math.min(pdf.numPages, 6);
  for (const [method, detector] of Object.entries(methods)) {
    const found = await detectFields({ pageCount, page: (index) => detectionPage(pdf, index), detector });
    for (let index = 0; index < pageCount; index += 1) {
      const truths = gt[entry.id]?.[index]?.boxes;
      if (!truths) continue;
      const counts = matchPage(found.filter((s) => s.pageIndex === index), truths);
      add(method, 'all', counts);
      add(method, subset(entry), counts);
    }
  }
  await pdf.loadingTask?.destroy?.();
  process.stdout.write('.');
}
console.log();
const pct = (v) => (v * 100).toFixed(1);
const summary = {};
for (const [method, groups] of Object.entries(totals)) {
  for (const [key, counts] of Object.entries(groups)) {
    const s = f1(counts);
    (summary[method] ||= {})[key] = { ...counts, p: s.p, r: s.r, f1: s.f1 };
    console.log(`${method.padEnd(10)} ${key.padEnd(13)} pages ${String(counts.pages).padStart(3)}  P ${pct(s.p)}  R ${pct(s.r)}  F1 ${pct(s.f1)}`);
  }
}
if (methods.detector) {
  const ms = [...methods.detector.ms].sort((a, b) => a - b);
  summary.detectorMsMedian = ms[Math.floor(ms.length / 2)];
  console.log(`detector per page (prepare + run, Node WASM, ${arg('threads', 1)} thread): median ${summary.detectorMsMedian.toFixed(0)} ms over ${ms.length} pages`);
}
const out = arg('out', '');
if (out) writeFileSync(out, JSON.stringify(summary, null, 1));
process.exit(0);
