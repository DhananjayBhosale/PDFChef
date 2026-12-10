// Runs every PDF tool's service function on every file of the fuzz corpus (make-fuzz-corpus.mjs), in
// Chromium on the dev server (the services use PDF.js, qpdf and canvas, which need a browser), and
// checks each answer: no crash or hang, a specific message (not a raw parser error, not "password"
// for a file that has none, not "not a PDF" for a file that is one), and every saved PDF opens in
// PDF.js, reloads in pdf-lib, passes `qpdf --check`, and has the page count the tool should give.
//
//   npm run dev -- --port 4195 --strictPort
//   node scripts/pdf-corpus/make-fuzz-corpus.mjs
//   PDF_CHEF_URL=http://127.0.0.1:4195 node scripts/pdf-corpus/run-services.mjs [--label run]
//        [--files trunc-plain-6p-500,...] [--family trunc,flip] [--ops merge,split] [--workers 3] [--timeout 120000]
//
// Output: output/fuzz-services/<label>/results.json and summary.md.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { PDFDocument } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import JSZip from 'jszip';
import { qpdfCheck } from './qpdf-node.mjs';

// PDF.js in Node rejects some internal promises on damaged files that nothing awaits; they are not results.
process.on('unhandledRejection', () => {});

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const arg = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const baseUrl = process.env.PDF_CHEF_URL || 'http://127.0.0.1:4195';
const corpusDir = path.resolve(root, arg('corpus', 'output/fuzz-corpus'));
const label = arg('label', 'run');
const outDir = path.join(root, 'output/fuzz-services', label);
const workers = Number(arg('workers', '3'));
const TIMEOUT = Number(arg('timeout', '120000'));
const onlyFiles = arg('files', '').split(',').filter(Boolean);
const onlyFamilies = arg('family', '').split(',').filter(Boolean);
const onlyOps = arg('ops', '').split(',').filter(Boolean);
const PASSWORD = 'corpus-open';
const NEW_PASSWORD = 'fuzz-new-pw';
const control = path.join(root, 'tests/fixtures/pdf-corpus/plain-6p.pdf');

// What each op should give, from the input's page count n (as the tool sees it). null: not checked.
const OPS = {
  intake: { pages: null },
  view: { pages: null },
  compress: { pages: (n) => n },
  merge: { pages: (n) => n + 6 },
  split: { pages: 'split' },
  extract: { pages: () => 1 },
  'delete-pages': { pages: (n) => n - 1 },
  reorder: { pages: (n) => n },
  rotate: { pages: (n) => n },
  protect: { pages: (n) => n, encrypted: true },
  unlock: { pages: (n) => n },
  metadata: { pages: (n) => n },
  flatten: { pages: (n) => n },
  repair: { pages: (n) => n },
  'remove-metadata': { pages: (n) => n },
  'remove-annotations': { pages: (n) => n },
  sanitize: { pages: (n) => n },
  crop: { pages: (n) => n },
  'header-footer': { pages: (n) => n },
  'remove-blank-pages': { pages: null },
  watermark: { pages: (n) => n },
  'page-numbers': { pages: (n) => n },
  sign: { pages: (n) => n },
  edit: { pages: (n) => n },
  'pdf-to-jpg': { pages: null },
  'extract-images': { pages: null },
  'pdf-to-word': { pages: null },
  'extract-text': { pages: null },
};

const manifest = JSON.parse(await fs.readFile(path.join(corpusDir, 'manifest.json'), 'utf8'));
const files = manifest.filter((f) => !f.big && (!onlyFiles.length || onlyFiles.includes(f.name)) && (!onlyFamilies.length || onlyFamilies.includes(f.family)));
const ops = Object.keys(OPS).filter((op) => !onlyOps.length || onlyOps.includes(op));

// ------------------------------------------------------------------ facts about a PDF, in Node

const dist = `${root.replace(/\\/g, '/')}/node_modules/pdfjs-dist`;
const pdfFacts = async (bytes, password) => {
  const facts = { bytes: bytes.length };
  try {
    const lib = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
    facts.libEncrypted = lib.isEncrypted;
    try { facts.libPages = lib.getPageCount(); } catch (error) { facts.libPagesError = String(error.message).slice(0, 100); }
  } catch (error) { facts.libError = String(error.message).slice(0, 120); }
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0, password, cMapUrl: `${dist}/cmaps/`, cMapPacked: true, standardFontDataUrl: `${dist}/standard_fonts/`, stopAtErrors: false });
  try {
    const doc = await Promise.race([task.promise, new Promise((_, reject) => setTimeout(() => reject(new Error('pdf.js open timed out')), 60_000))]);
    facts.pages = doc.numPages;
    // Every page must open (a page whose object is missing throws here).
    const limit = Math.min(doc.numPages, 40);
    for (let i = 1; i <= limit; i += 1) {
      try { await doc.getPage(i); } catch (error) { facts.badPage = `${i}: ${String(error.message).slice(0, 80)}`; break; }
    }
  } catch (error) { facts.jsError = `${error.name}: ${String(error.message).slice(0, 100)}`; } finally { await task.destroy().catch(() => {}); }
  return facts;
};

// ------------------------------------------------------------------ the in-page runner

const pageRunner = async ({ op, fileB64, fileName, controlB64, password, newPassword, timeout }) => {
  const b64ToBytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const bytesToB64 = (bytes) => { let s = ''; const chunk = 0x8000; for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode(...bytes.subarray(i, i + chunk)); return btoa(s); };
  const file = new File([b64ToBytes(fileB64)], fileName, { type: 'application/pdf' });
  const svc = await import('/services/pdfService.ts');
  const errs = await import('/services/i18n/errors.ts');
  const blobOut = async (blob) => ({ name: 'out', b64: bytesToB64(new Uint8Array(await blob.arrayBuffer())) });
  const pdfOut = (bytes) => ({ name: 'out.pdf', b64: bytesToB64(bytes) });
  let pageCount = null;
  const count = async () => (pageCount ??= await svc.getPDFPageCount(file));
  const run = async () => {
    switch (op) {
      case 'intake': {
        const header = await errs.fileHasPdfHeader(file);
        const needs = await svc.needsOpenPassword(file).catch((e) => `error: ${e.message}`);
        return { info: { header, needsPassword: needs, pages: await count() } };
      }
      case 'view': {
        const doc = await svc.loadPDFDocument(file);
        const page = await doc.getPage(1);
        const image = await svc.renderPageAsImage(doc, 0, { format: 'image/jpeg', quality: 0.6, scale: 0.5 });
        URL.revokeObjectURL(image.objectUrl);
        return { info: { pages: doc.numPages, rotate: page.rotate, w: image.width, h: image.height } };
      }
      case 'compress': {
        const res = await svc.compressPDFAdaptive(file, 'medium', () => {});
        return { outputs: [pdfOut(res.data)], info: res.meta };
      }
      case 'merge': return { outputs: [pdfOut(await svc.mergePDFs([file, new File([b64ToBytes(controlB64)], 'plain-6p.pdf', { type: 'application/pdf' })]))] };
      case 'split': {
        const res = await svc.splitPDFByPagesPerFile(file, 1, [], undefined, undefined, true);
        const outs = (res.parts ?? []).length ? await Promise.all(res.parts.map(async (part) => ({ ...(await blobOut(part.blob)), name: part.name }))) : [{ ...(await blobOut(res.blob)), name: res.isArchive ? 'out.zip' : 'out.pdf' }];
        return { outputs: outs, info: { isArchive: res.isArchive, partCount: res.partCount } };
      }
      case 'extract': return { outputs: [pdfOut(await svc.extractPages(file, [0]))] };
      case 'delete-pages': return { outputs: [pdfOut(await svc.deletePagesFromPDF(file, [0]))] };
      case 'reorder': { const n = await count(); return { outputs: [pdfOut(await svc.reorderPDFPages(file, Array.from({ length: n }, (_, i) => n - 1 - i)))] }; }
      case 'rotate': return { outputs: [pdfOut(await svc.rotateSpecificPages(file, [{ pageIndex: 0, rotation: 90 }]))] };
      case 'protect': return { outputs: [pdfOut(await svc.protectPDF(file, newPassword))] };
      case 'unlock': return { outputs: [pdfOut(await svc.unlockPDF(file, password))] };
      case 'metadata': return { outputs: [pdfOut(await svc.setPDFMetadata(file, { title: 'Fuzz title' }))] };
      case 'flatten': return { outputs: [pdfOut(await svc.flattenPDF(file))] };
      case 'repair': return { outputs: [pdfOut(await svc.repairPDF(file))] };
      case 'remove-metadata': return { outputs: [pdfOut(await svc.removePDFMetadata(file))] };
      case 'remove-annotations': return { outputs: [pdfOut(await svc.removePDFAnnotations(file))] };
      case 'sanitize': return { outputs: [pdfOut(await svc.sanitizePDF(file))] };
      case 'crop': return { outputs: [pdfOut(await svc.cropPDFMargins(file, { top: 5, right: 5, bottom: 5, left: 5 }))] };
      case 'header-footer': return { outputs: [pdfOut(await svc.addHeaderFooterToPDF(file, { headerText: 'Fuzz header', footerText: '', fontSize: 10, includePageNumbers: true }))] };
      case 'remove-blank-pages': {
        const res = await svc.removeBlankPagesFromPDF(file, {});
        return { outputs: [pdfOut(res.bytes)], info: { removed: res.removedPages } };
      }
      case 'watermark': return { outputs: [pdfOut(await svc.addWatermarkToPDF(file, { text: 'FUZZ', size: 48, opacity: 0.3, rotation: 45, color: '#ff0000' }))] };
      case 'page-numbers': { const n = await count(); return { outputs: [pdfOut(await svc.addPageNumbersToPDF(file, { format: '{n} / {total}', fontSize: 12, xPercent: 0.5, yPercent: 0.04, startPage: 1, endPage: n }))] }; }
      case 'sign': {
        const c = document.createElement('canvas'); c.width = 200; c.height = 80;
        const g = c.getContext('2d'); g.fillStyle = '#123'; g.fillRect(10, 10, 180, 60);
        return { outputs: [pdfOut(await svc.applySignaturesToPDF(file, [{ pageIndex: 0, dataUrl: c.toDataURL('image/png'), x: 0.1, y: 0.1, width: 0.3, aspectRatio: 2.5 }]))] };
      }
      case 'edit': return { outputs: [pdfOut(await svc.savePDFWithAnnotations(file, [{ id: 'fz', type: 'text', pageIndex: 0, x: 40, y: 40, width: 200, height: 30, content: 'Fuzz edit', fontSize: 14, color: '#000000' }]))] };
      case 'pdf-to-jpg': {
        const doc = await svc.loadPDFDocument(file);
        const n = Math.min(doc.numPages, 3);
        const sizes = [];
        for (let i = 0; i < n; i += 1) { const img = await svc.renderPageAsImage(doc, i, { format: 'image/jpeg', quality: 0.8, scale: 1 }, { fullSize: true }); sizes.push(img.sizeBytes); URL.revokeObjectURL(img.objectUrl); }
        return { info: { pages: doc.numPages, sizes } };
      }
      case 'extract-images': {
        const doc = await svc.loadPDFDocument(file);
        const images = await svc.extractEmbeddedImagesFromPDF(doc);
        for (const im of images) if (im.objectUrl) URL.revokeObjectURL(im.objectUrl);
        return { info: { images: images.length } };
      }
      case 'pdf-to-word': {
        const { convertPDFToDocx } = await import('/services/docxExport.ts');
        return { outputs: [{ name: 'out.docx', ...(await blobOut(await convertPDFToDocx(file))) }] };
      }
      case 'extract-text': return { info: { chars: (await svc.extractTextFromPDF(file)).length } };
      default: throw new Error(`unknown op ${op}`);
    }
  };
  const started = performance.now();
  try {
    const result = await Promise.race([run(), new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('HARNESS_TIMEOUT'), { name: 'HarnessTimeout' })), timeout))]);
    return { ok: true, ms: Math.round(performance.now() - started), ...result };
  } catch (error) {
    let shown = null;
    try { shown = errs.pdfFailureMessage(error, '<<GENERIC FALLBACK>>'); } catch { /* ignore */ }
    return {
      ok: false, ms: Math.round(performance.now() - started),
      error: { name: error?.name, message: String(error?.message ?? error).slice(0, 300), key: error?.translationKey ?? null, problem: errs.classifyPdfError(error), shown, stack: String(error?.stack ?? '').split('\n').slice(0, 4).join(' | ').slice(0, 400) },
    };
  }
};

// ------------------------------------------------------------------ judging

const rawErrorText = /Expected instance|Failed to parse|Unknown block|Invalid (object|Root|PDF structure)|is not a function|Cannot read propert|undefined|null\b|NaN|offset=|line:\d|TypeError|RangeError|Maximum call stack|out of memory|<<GENERIC FALLBACK>>/i;

const judge = (file, op, res, facts) => {
  const problems = [];
  if (!res) return ['no answer from the page'];
  if (!res.ok) {
    const e = res.error;
    if (e.name === 'HarnessTimeout') return [`hang: no answer in ${TIMEOUT / 1000}s`];
    const shown = e.shown ?? e.message;
    const encrypted = file.expect === 'locked' || file.expect === 'owner' || facts.input.libEncrypted;
    if (rawErrorText.test(shown)) problems.push(`raw/generic message: ${shown.slice(0, 160)}`);
    if (/password/i.test(shown) && !encrypted && op !== 'protect') problems.push(`says password for a file that has none: ${shown.slice(0, 120)}`);
    if (/not a PDF/i.test(shown) && facts.input.pages > 0) problems.push(`says not a PDF, but PDF.js opens ${facts.input.pages} pages: ${shown.slice(0, 120)}`);
    if (file.expect === 'ok' && !/password|no pages|no words|no text|nothing|no pictures/i.test(shown)) problems.push(`refused a good file: ${shown.slice(0, 120)}`);
    return problems;
  }
  return problems;
};

const checkOutputs = async (file, op, res, facts) => {
  const problems = [];
  const outs = [];
  for (const out of res.outputs ?? []) {
    const bytes = Buffer.from(out.b64, 'base64');
    if (out.name.endsWith('.zip')) {
      const zip = await JSZip.loadAsync(bytes).catch(() => null);
      if (!zip) { problems.push('zip does not open'); continue; }
      for (const name of Object.keys(zip.files).filter((n) => n.endsWith('.pdf'))) outs.push({ name, bytes: await zip.file(name).async('nodebuffer') });
    } else if (out.name.endsWith('.docx')) {
      const zip = await JSZip.loadAsync(bytes).catch(() => null);
      if (!zip?.file('word/document.xml')) problems.push('docx is not valid');
    } else if (bytes.subarray(0, 5).toString('latin1') === '%PDF-') outs.push({ name: out.name, bytes });
    else if (out.name.endsWith('.pdf')) problems.push(`output is not a PDF (${bytes.length} bytes)`);
  }
  const results = [];
  for (const out of outs) {
    const f = await pdfFacts(out.bytes, op === 'protect' ? NEW_PASSWORD : undefined);
    f.qpdf = await qpdfCheck(out.bytes, op === 'protect' ? NEW_PASSWORD : undefined);
    results.push({ name: out.name, ...f });
    if (f.jsError) problems.push(`${out.name} does not open in PDF.js: ${f.jsError}`);
    if (f.libError) problems.push(`${out.name} does not reload in pdf-lib: ${f.libError}`);
    if (f.badPage) problems.push(`${out.name} page ${f.badPage}`);
    if (!f.qpdf.ok) problems.push(`${out.name} qpdf --check: ${f.qpdf.message}`);
    if (f.pages === 0) problems.push(`${out.name} has no pages`);
    if (OPS[op].encrypted && !f.libEncrypted) problems.push('protect saved a file without encryption');
    if (!OPS[op].encrypted && f.libEncrypted) problems.push(`${out.name} is still encrypted`);
  }
  // Page counts: what the tool should give from what the input really holds. "Really" = PDF.js's view
  // (what the person saw in the preview); a tool that loses pages PDF.js could show has dropped them.
  // The page count a tool should start from: pdf-lib's (what the page tools edit), or PDF.js's
  // (what the preview showed) when pdf-lib cannot count. An output that matches neither, or holds
  // fewer pages than both, has lost or invented pages.
  const counts = [facts.input.libPages, facts.input.pages].filter((c) => c != null);
  const expected = OPS[op].pages;
  if (typeof expected === 'function' && outs.length && counts.length && results[0]?.pages != null) {
    const wants = counts.map(expected);
    if (!wants.includes(results[0].pages)) problems.push(`page count ${results[0].pages}, expected ${[...new Set(wants)].join(' or ')} (input: PDF.js ${facts.input.pages ?? '-'}, pdf-lib ${facts.input.libPages ?? '-'})`);
  }
  if (expected === 'split' && counts.length) {
    const total = results.reduce((s, r) => s + (r.pages ?? 0), 0);
    if (!counts.includes(total)) problems.push(`split parts hold ${total} pages, expected ${[...new Set(counts)].join(' or ')} (${results.length} parts)`);
  }
  if (problems.length) {
    const dir = path.join(outDir, 'out', file.name);
    await fs.mkdir(dir, { recursive: true });
    for (const out of outs) await fs.writeFile(path.join(dir, `${op}--${path.basename(out.name)}`), out.bytes);
  }
  return { problems, outputs: results.map(({ name, bytes, pages, libPages, jsError, libError, qpdf, libEncrypted, badPage }) => ({ name, bytes, pages, libPages, jsError, libError, qpdf: qpdf.ok ? 'ok' : qpdf.message, libEncrypted, badPage })) };
};

// ------------------------------------------------------------------ main

await fs.mkdir(outDir, { recursive: true });
const controlB64 = (await fs.readFile(control)).toString('base64');
const browser = await chromium.launch({ args: ['--js-flags=--max-old-space-size=4096'] });
const results = [];
const started = Date.now();
let next = 0;
const worker = async (id) => {
  let context = null;
  let page = null;
  let used = 0;
  const fresh = async () => {
    await context?.close().catch(() => {});
    context = await browser.newContext({ serviceWorkers: 'block' });
    page = await context.newPage();
    page.on('pageerror', (error) => { page.lastPageError = String(error.message).slice(0, 200); });
    page.on('crash', () => { page.crashed = true; });
    await page.goto(new URL('/', baseUrl).toString(), { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => import('/services/pdfService.ts'));
    used = 0;
  };
  while (next < files.length) {
    const file = files[next++];
    const bytes = await fs.readFile(path.join(corpusDir, `${file.name}.pdf`));
    const input = await pdfFacts(bytes, file.password || undefined);
    const record = { file: file.name, family: file.family, expect: file.expect, what: file.what, input, ops: {} };
    for (const op of ops) {
      if (!page || used >= 12 || page.crashed) await fresh();
      used += 1;
      page.lastPageError = null;
      let res;
      try {
        res = await Promise.race([
          page.evaluate(pageRunner, { op, fileB64: bytes.toString('base64'), fileName: `${file.name}.pdf`, controlB64, password: file.password ?? '', newPassword: NEW_PASSWORD, timeout: TIMEOUT }),
          new Promise((resolve) => setTimeout(() => resolve({ ok: false, error: { name: 'HarnessTimeout', message: 'page did not answer' } }), TIMEOUT + 30_000)),
        ]);
      } catch (error) {
        res = { ok: false, error: { name: 'PageDied', message: String(error.message).slice(0, 200), shown: '' } };
      }
      if (res.error?.name === 'HarnessTimeout' || res.error?.name === 'PageDied') page = null; // start over after a hang or crash
      const entry = { ok: res.ok, ms: res.ms, info: res.info, error: res.error, pageError: page?.lastPageError ?? null };
      entry.problems = judge(file, op, res, { input });
      if (res.ok) {
        const checked = await checkOutputs(file, op, res, { input });
        entry.problems.push(...checked.problems);
        entry.outputs = checked.outputs;
      }
      if (res.error?.name === 'PageDied') entry.problems.push(`page crashed: ${res.error.message}`);
      record.ops[op] = entry;
    }
    results.push(record);
    const bad = Object.entries(record.ops).filter(([, e]) => e.problems.length);
    console.log(`${String(results.length).padStart(4)}/${files.length} w${id} ${file.name.padEnd(44)} ${bad.length ? `${bad.length} problems: ${bad.map(([o, e]) => `${o}: ${e.problems[0]}`).join(' || ').slice(0, 300)}` : 'ok'}`);
    if (results.length % 10 === 0) await fs.writeFile(path.join(outDir, 'results.json'), JSON.stringify(results));
  }
  await context?.close().catch(() => {});
};
try {
  await Promise.all(Array.from({ length: Math.min(workers, files.length) }, (_, i) => worker(i)));
} finally {
  await browser.close();
}
await fs.writeFile(path.join(outDir, 'results.json'), JSON.stringify(results));

// Summary: problems grouped by op and by kind.
const lines = [`# Fuzz service run "${label}" (${new Date().toISOString()}, ${files.length} files x ${ops.length} ops, ${Math.round((Date.now() - started) / 1000)} s)`, ''];
const kinds = new Map();
for (const r of results) for (const [op, e] of Object.entries(r.ops)) for (const p of e.problems) {
  const kind = `${op} :: ${p.replace(/\d+/g, '#').replace(/"[^"]*"/g, '"…"').slice(0, 140)}`;
  if (!kinds.has(kind)) kinds.set(kind, []);
  kinds.get(kind).push(r.file);
}
lines.push(`| count | op :: problem | files (first 4) |`, '|--:|---|---|');
for (const [kind, list] of [...kinds].sort((a, b) => b[1].length - a[1].length)) lines.push(`| ${list.length} | ${kind.replace(/\|/g, '/')} | ${list.slice(0, 4).join(', ')} |`);
const total = results.reduce((s, r) => s + Object.keys(r.ops).length, 0);
const bad = results.reduce((s, r) => s + Object.values(r.ops).filter((e) => e.problems.length).length, 0);
lines.push('', `${total - bad}/${total} op runs without a problem.`);
await fs.writeFile(path.join(outDir, 'summary.md'), `${lines.join('\n')}\n`);
console.log(`\n${total - bad}/${total} clean. Wrote ${path.relative(root, outDir)}/summary.md`);
