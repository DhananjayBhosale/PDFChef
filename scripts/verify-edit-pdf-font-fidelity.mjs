// Node 24, from the repository root. No network access or user documents needed.
// node scripts/verify-edit-pdf-font-fidelity.mjs OUT [--all] [--browser] [DIR ...]
// No directories = fixtures. DIRs contain public QA PDFs. --browser runs the
// fixture edits via the built /edit page at PDF_CHEF_URL. Otherwise isolate the
// editor's font selection and export on one-line proof pages, without reflow.
// Optionally set PDF_CHEF_REFERENCE_FONTS to a directory of full TTF files.
// These are read only as references and never embedded in the output PDF.
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, rgb } from 'pdf-lib';
import * as js from 'pdfjs-dist/legacy/build/pdf.mjs';
import { chromium } from 'playwright';
import { buildFontDescriptor, classifyFont } from '../services/pdfFontResolution.ts';
import { createFontFace } from '../services/pdfFontFace.ts';
import { glyphHasInk, rebuildFont } from '../services/pdfFontRebuild.ts';
import { embeddedPdfFont, loadStandInFonts, matchingEditFont, matchingEmbeddedPdfFont, prepareEditFonts,
  releaseDocumentEmbeddedFonts, standInFont } from '../services/pdfEmbeddedFonts.ts';
import { readPageDrawing } from '../services/pdfTextBlocks.ts';
import { DevanagariPdfWriter, legacyFallbackBold, loadDevanagariFonts,
  measureDevanagariText, selectDevanagariFont } from '../services/pdfDevanagari.ts';
import { documentRecovery, glyphForCid, recoveryFontFor, recoverWord } from '../services/pdfDevanagariRecovery.ts';
import { convertLegacyDevanagariRun, legacyDevanagariFamily, legacyPageFonts,
  measureDevanagariStem } from '../services/pdfDevanagariLegacy.ts';

const [out, ...args] = process.argv.slice(2);
assert(out && !out.startsWith('--'), 'Specify an output directory');
const dirs = args.filter(arg => !arg.startsWith('--'));
const ui = args.includes('--browser');
assert(!ui || (!dirs.length && process.env.PDF_CHEF_URL), '--browser needs fixtures and PDF_CHEF_URL');
await mkdir(out, { recursive: true });
const bundled = 'assets/fonts/pdf-edit/lookalike';
const readAsset = url => readFile(new URL(url));
const rows = [], skips = [];
const size = 24;
const em = 128;
const px = 256;
const cp = letter => letter.codePointAt(0);
const round = value => Number(value.toFixed(5));
const relative = (a, b) => a > 0 ? round(Math.abs(b / a - 1)) : null;

// Both masks have a common baseline and origin. Never fit one ink box to
// another. Keep bearings, slant and the saved PDF's actual point size.
function paint(ctx, { glyph, units, scale = 1 }, x, y, pixels) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(pixels * scale / units, -pixels * scale / units);
  ctx.beginPath();
  for (const { command, args } of glyph.path.commands) ctx[command](...args);
  ctx.fill();
  ctx.restore();
}

const tile = createCanvas(px, px).getContext('2d');
function mask(entry) {
  tile.clearRect(0, 0, px, px);
  paint(tile, entry, 36, 176, em);
  const data = tile.getImageData(0, 0, px, px).data;
  const bits = new Uint8Array(px * px);
  let top = px, bottom = -1, left = px, right = -1;
  for (let i = 0; i < bits.length; i++) {
    if (data[4 * i + 3] < 128) continue;
    bits[i] = 1;
    const y = Math.floor(i / px), x = i % px;
    top = Math.min(top, y); bottom = Math.max(bottom, y);
    left = Math.min(left, x); right = Math.max(right, x);
  }
  assert(left > 0 && right < px - 1 && top > 0 && bottom < px - 1, 'clipped mask');
  // Median horizontal ink run through the middle half, a stroke proxy.
  const runs = [];
  for (let y = Math.ceil((3 * top + bottom) / 4); y <= (top + 3 * bottom) / 4; y++) {
    let run = 0;
    for (let x = left; x <= right + 1; x++) {
      if (bits[y * px + x]) run++;
      else if (run) { runs.push(run); run = 0; }
    }
  }
  runs.sort((a, b) => a - b);
  return { bits, width: Math.max(0, right - left + 1), height: Math.max(0, 176 - top),
    stem: runs[Math.floor(runs.length / 2)] ?? 0 };
}

function compare(letter, reference, actual) {
  const a = mask(reference), b = mask(actual);
  let union = 0, common = 0;
  for (let i = 0; i < a.bits.length; i++) {
    union += a.bits[i] | b.bits[i];
    common += a.bits[i] & b.bits[i];
  }
  assert(a.width > 0, 'empty reference');
  const height = relative(a.height, b.height);
  return { letter, iou: round(common / union), advance: relative(reference.advance, actual.advance),
    width: relative(a.width, b.width), height, stem: relative(a.stem, b.stem),
    xHeight: /[acemnorsuvwxz]/.test(letter) ? height : null, capHeight: /[A-Z]/.test(letter) ? height : null,
    size: round(actual.scale - 1), referenceAdvance: round(reference.advance), savedAdvance: round(actual.advance) };
}

async function readPage(data, callback, limit = 1) {
  const task = js.getDocument({ data: Uint8Array.from(data), fontExtraProperties: true, verbosity: 0,
    useSystemFonts: false, standardFontDataUrl: resolve('node_modules/pdfjs-dist/standard_fonts') + '/',
    cMapUrl: resolve('node_modules/pdfjs-dist/cmaps') + '/', cMapPacked: true });
  try {
    const doc = await task.promise;
    for (let n = 1; n <= Math.min(doc.numPages, limit); n++) {
      const page = await doc.getPage(n);
      const ops = await page.getOperatorList(), info = await page.getTextContent();
      const obj = key => page.commonObjs.get(key);
      const visible = readPageDrawing(ops, js.OPS, key => obj(key)?.fontMatrix).glyphs
        .filter(g => !g.invisible && !g.space);
      const fonts = new Map();
      const faceOf = key => {
        if (!fonts.has(key)) fonts.set(key, createFontFace(fontkit, obj(key).data));
        return fonts.get(key);
      };
      const entry = (g, scale = 1) => {
        const face = faceOf(g.font);
        const code = obj(g.font).toFontChar?.[g.code] ?? cp(g.unicode);
        if (!face?.unitsPerEm) throw Error('unreadable font');
        return { glyph: face.glyphForCodePoint(code), units: face.unitsPerEm, scale, advance: g.width * scale / 1000 };
      };
      const descriptor = key => {
        const d = buildFontDescriptor(page, key, info.styles);
        return { ...d, klass: classifyFont(d) };
      };
      const result = await callback({ doc, n, visible, obj, faceOf, entry, descriptor });
      if (result) return result;
    }
  } finally { await task.destroy(); }
}

async function proof(bytes, text, customName) {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(bytes, { subset: true, customName });
  doc.addPage([520, 100]).drawText(text, { font, size, x: 25, y: 40 });
  return doc.save();
}

async function redraw(input, descriptor, text) {
  const file = new File([input], 'proof.pdf');
  try {
    await prepareEditFonts(file, [descriptor], readAsset);
    const id = matchingEditFont(file, descriptor, text);
    const font = embeddedPdfFont(id);
    if (!font) throw Error('no editable embedded font');
    return await proof(font.bytes, text, font.rebuilt ? font.face.postscriptName : undefined);
  } finally { releaseDocumentEmbeddedFonts(file); }
}

async function edit(browser, input, before, after) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(12000);
  try {
    await page.addInitScript(() => {
      localStorage.setItem('pdfchef.workspace.settings.v1', JSON.stringify({
        autoDownload: false, keepLocalHistory: false, onboardingComplete: true,
      }));
      window.addEventListener('pdfchef:output-ready', async event => {
        window.proofBytes = [...new Uint8Array(await event.detail.blob.arrayBuffer())];
      });
    });
    await page.goto(process.env.PDF_CHEF_URL + '/edit');
    await page.locator('input[type=file][accept=".pdf"]').setInputFiles({
      name: 'proof.pdf', mimeType: 'application/pdf', buffer: Buffer.from(input),
    });
    await page.getByTestId('pdf-text-block').filter({ hasText: before }).evaluate(element => {
      element.focus();
      getSelection().selectAllChildren(element);
    });
    await page.keyboard.insertText(after);
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await page.getByTestId('pdf-block-preview').waitFor();
    await page.getByRole('button', { name: /^Save/ }).first().click();
    await page.waitForFunction(() => window.proofBytes || document.body.innerText.includes('cannot be changed.'));
    if (!await page.evaluate(() => Boolean(window.proofBytes))) throw Error('editor refused fixture');
    return Uint8Array.from(await page.evaluate(() => window.proofBytes));
  } finally { await page.close(); }
}

async function record(meta, saved, reference, category) {
  await readPage(saved, async ({ visible, entry, obj }) => {
    const letters = [...meta.text];
    assert.equal(visible.length, letters.length, 'saved glyph count');
    if (meta.mode !== 'devanagari') assert.equal(visible.map(g => g.unicode).join(''), meta.text);
    const actual = visible.map(g => entry(g, g.em / size));
    const metrics = letters.map((c, i) => ({ ...compare(c, reference[i], actual[i]), kind: category(c) }));
    const width = line => line.reduce((sum, g) => sum + g.advance, 0);
    const canvas = createCanvas(2 * (40 + Math.ceil(60 * Math.max(width(reference), width(actual)))), 96);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, 96);
    ctx.fillStyle = '#ccd1d9'; ctx.fillRect(canvas.width / 2, 0, 1, 96);
    ctx.fillStyle = '#111';
    for (const [i, line] of [reference, actual].entries()) {
      let x = 20 + i * canvas.width / 2;
      for (const glyph of line) {
        paint(ctx, glyph, x, 68, 60);
        x += 60 * glyph.advance;
      }
    }
    const image = String(rows.length).padStart(4, '0') + '.png';
    await writeFile(out + '/' + image, canvas.toBuffer('image/png'));
    rows.push({ ...meta, savedFont: obj(visible[0].font).name, image, metrics });
    return true;
  });
}

const full = (face, text) => [...text].map(c => {
  const glyph = face.glyphForCodePoint(cp(c));
  assert(glyphHasInk(glyph, cp(c)), 'missing reference');
  return { glyph, units: face.unitsPerEm, advance: glyph.advanceWidth / face.unitsPerEm };
});

async function fixtures() {
  const browser = ui ? await chromium.launch() : null;
  try {
    const names = args.includes('--all') ? (await readdir(bundled)).filter(n => n.endsWith('.ttf')).sort()
      : ['Montserrat-Bold.ttf', 'Inter-Thin.ttf', 'ChefFillOffice-Italic.ttf', 'NotoSans-Regular.ttf'];
    for (const name of names) {
      const bytes = await readFile(bundled + '/' + name);
      for (const [before, text] of [['1020.00', '1078.95'], ['Home index', 'HomeJazz']]) {
        const input = await proof(bytes, before);
        const d = await readPage(input, ({ visible, descriptor }) => descriptor(visible[0].font));
        console.log(name, before, '→', text);
        let saved;
        try {
          saved = browser ? await edit(browser, input, before, text) : await redraw(input, d, text);
        } catch (error) {
          skips.push({ name, before, text, reason: error.message });
          continue;
        }
        await record({ name, font: d.psName, mode: before.startsWith('1') ? 'amount' : 'words', text },
          saved, full(fontkit.create(bytes), text), c => before.includes(c) ? 'kept' : 'fill');
        if (browser) await writeFile(out + '/' + rows.at(-1).image.replace('.png', '.pdf'), saved);
      }
    }
  } finally { await browser?.close(); }
}

// Withhold a word the source really drew. Its outlines are the reference,
// even for a font unavailable on this machine. Only the remaining letters
// go into the input PDF. Keep the page's widths (Type 1 can report 1 em).
async function holdout(d, refs, text) {
  const kept = [...refs.keys()].filter(c => !text.includes(c));
  const source = {
    unitsPerEm: refs.values().next().value.units,
    characterSet: kept.map(cp),
    glyphForCodePoint(code) {
      const g = refs.get(String.fromCodePoint(code));
      return { id: g.glyph.id, path: g.glyph.path, advanceWidth: g.advance * g.units };
    },
  };
  const subset = rebuildFont(source, { name: d.psName, bold: d.bold, italic: d.italic });
  assert(subset, 'could not create holdout');
  const input = await proof(subset.bytes, kept.join(''), d.psName);
  const descriptor = await readPage(input, ({ visible, descriptor }) => descriptor(visible[0].font));
  return redraw(input, descriptor, text);
}

const latinWords = ['Next', 'West', 'Home', 'Wide', 'April', 'Text', 'New', 'Edit', 'Main', 'Note',
  'more', 'cost', 'sale', 'read', 'line', 'time', 'test', 'east', 'end', 'one', 'net', 'ten', 'in', 'to'];
const devanagariWords = ['कमल', 'नगर', 'समय', 'मदत', 'कल', 'जल', 'नमक', 'नव', 'मन', 'घर', 'कर', 'पर', 'नल'];
function word(refs, words) {
  return words.find(w => [...w].every(c => refs.has(c))) ?? [...refs.keys()].slice(0, 5).join('');
}

// A forced fallback, using only independently mapped, unjoined consonants.
// Don't count the writer's invisible Unicode copy as the printed word.
async function devanagari(d, text, legacy) {
  await loadDevanagariFonts((_, url) => readAsset(url));
  const fontId = selectDevanagariFont(undefined, d.psName, text, legacy ? 'sans-serif' : d.klass,
    legacy ? legacyFallbackBold(legacy, d.bold) : d.bold, false);
  const doc = await PDFDocument.create();
  const writer = new DevanagariPdfWriter(doc);
  const width = measureDevanagariText(text, fontId, size, legacy);
  await writer.drawLine(doc.addPage([520, 100]), [{ text, x: 25, y: 40, width, fontId, legacy }], size, rgb(0, 0, 0), 0);
  writer.finish();
  return doc.save();
}

// Match the exact PostScript name only. A similar family is not ground truth.
// Test a natural gap when neither the page nor the embedded writer has it.
const referenceDir = process.env.PDF_CHEF_REFERENCE_FONTS;
const references = new Map();
if (referenceDir && dirs.length) {
  for (const file of (await readdir(referenceDir)).sort()) {
    if (!/\.ttf$/i.test(file)) continue;
    const face = createFontFace(fontkit, await readFile(resolve(referenceDir, file)));
    if (face?.postscriptName) references.set(face.postscriptName, face);
  }
}

async function natural(input, d, pageFace, meta) {
  const original = references.get(d.psName.replace(/^[A-Z]{6}\+/, ''));
  if (!original) return;
  const file = new File([input], 'proof.pdf');
  try {
    await prepareEditFonts(file, [d], readAsset);
    const missing = c => !glyphHasInk(pageFace.glyphForCodePoint(cp(c)), cp(c))
      && !matchingEmbeddedPdfFont(file, d.psName, c);
    const text = ['Jazz', 'Quiz', 'Vex', 'Box', 'Year', 'Quick', 'Help', 'Zero'].find(w => [...w].some(missing));
    if (!text) return;
    const font = embeddedPdfFont(matchingEditFont(file, d, text));
    if (!font?.rebuilt) return;
    const saved = await proof(font.bytes, text, font.face.postscriptName);
    await record({ ...meta, text, mode: 'named' }, saved, full(original, text), c => missing(c) ? 'fill' : 'kept');
  } finally { releaseDocumentEmbeddedFonts(file); }
}

async function corpus(name, input) {
  return readPage(input, async ({ doc, visible, descriptor, entry, n, faceOf, obj }) => {
    const byFont = Map.groupBy(visible, g => g.font);
    const fonts = [...byFont].sort((a, b) => b[1].length - a[1].length);
    const legacy = legacyPageFonts(visible, obj);
    const sampled = new Set();
    for (const [key, glyphs] of fonts) {
      const d = descriptor(key);
      if (d.isType3 || d.vertical || !d.psName || !d.data || /symbol|dingbat|math/i.test(d.psName)) continue;
      const old = legacy.get(key);
      const indic = old || glyphs.some(g => /[क-ह]/.test(g.unicode));
      if (!indic && legacyDevanagariFamily(d.psName)) continue;
      const standard = /^(?:Helvetica|Times|Courier)(?:-(?:Roman|Bold|Italic|Oblique|BoldItalic|BoldOblique))?$/.test(d.psName);
      const mode = indic ? 'devanagari' : standard ? 'standard' : 'original';
      if (sampled.has(mode)) continue;
      // Some ToUnicode tables describe typing order instead of drawing
      // order. Require the original program to reproduce each consonant.
      const recovery = indic && !old && await documentRecovery(doc);
      const recovered = recovery && recoveryFontFor(recovery, d.psName, glyphs);
      if (indic && !old && !recovered) continue;
      const refs = new Map(), ambiguous = new Set();
      for (const g of glyphs) {
        let c = old ? convertLegacyDevanagariRun(g.unicode, old.name)?.text : g.unicode;
        if (recovered) {
          const names = recovered.faces.map(({ face, font }) => recoverWord(face, [glyphForCid(font, g.code)]));
          if (!names.every(name => name === names[0])) continue;
          c = names[0];
        }
        if (!c || !(indic ? /^[क-ह]$/ : /^[A-Za-z0-9]$/).test(c) || !(g.width > 0)) continue;
        const face = entry(g);
        if (!glyphHasInk(face.glyph, cp(c))) continue;
        if (refs.has(c) && refs.get(c).glyph.id !== face.glyph.id) ambiguous.add(c);
        refs.set(c, face);
      }
      for (const c of ambiguous) refs.delete(c);
      if (refs.size < (indic ? 3 : 8)) continue;
      const text = word(refs, indic ? devanagariWords : latinWords);
      const meta = { name, page: n, font: d.psName, mode, text };
      const reference = [...text].map(c => refs.get(c));
      try {
        if (indic) {
          let fallback;
          if (old) {
            const code = old.glyphs.get('k')?.code;
            const mapped = obj(key).toUnicode?._map?.[code] === 'k' && obj(key).toFontChar?.[code];
            // Simulate a word the legacy encoder cannot spell. Keep the measured stem.
            fallback = { ...old, glyphs: new Map(), words: new Map(), provenCodes: new Set(),
              stem: mapped ? measureDevanagariStem(faceOf(key), mapped) : undefined };
          }
          await record(meta, await devanagari(d, text, fallback), reference, () => old ? 'legacy' : 'unicode');
        } else if (standard) {
          await loadStandInFonts(readAsset);
          const family = d.klass === 'serif' ? 'TimesRoman' : d.klass === 'monospace' ? 'Courier' : 'Helvetica';
          const font = embeddedPdfFont(standInFont({ ...d, family }, text));
          await record(meta, await proof(font.bytes, text), reference, () => 'stand-in');
        } else {
          await record(meta, await redraw(input, d, text), reference, () => 'kept');
          sampled.add(mode);
          await record({ ...meta, mode: 'holdout' }, await holdout(d, refs, text), reference, () => 'fill');
          await natural(input, d, faceOf(key), meta);
        }
        sampled.add(mode);
      } catch (error) {
        skips.push({ ...meta, reason: error.message });
      }
    }
    return sampled.size > 0;
  }, 3);
}
function summary(metrics) {
  const result = { glyphs: metrics.length };
  for (const field of ['iou', 'advance', 'width', 'xHeight', 'capHeight', 'stem', 'height']) {
    const values = metrics.map(m => m[field]).filter(Number.isFinite).sort((a, b) => a - b);
    if (!values.length) continue;
    const q = p => values[Math.floor((values.length - 1) * p)];
    result[field] = { count: values.length, mean: round(values.reduce((a, b) => a + b, 0) / values.length),
      p10: q(.1), p50: q(.5), p90: q(.9) };
  }
  return result;
}

if (!dirs.length) await fixtures();
else for (const dir of dirs) {
  const files = (await readdir(dir)).filter(name => /\.pdf$/i.test(name)).sort();
  console.log(dir, files.length, 'inputs');
  for (const name of files) {
    const key = basename(dir) + '/' + name;
    const count = rows.length;
    try { await corpus(key, await readFile(dir + '/' + name)); }
    catch (e) { skips.push({ name: key, reason: e.message }); continue; }
    if (rows.length === count) skips.push({ name: key, reason: 'no eligible face on sampled pages' });
  }
}
const groups = {};
for (const row of rows) for (const m of row.metrics) (groups[row.mode + '-' + m.kind] ??= []).push(m);
const totals = Object.fromEntries(Object.entries(groups).map(([key, metrics]) => [key, summary(metrics)]));
await writeFile(out + '/results.json', JSON.stringify({ totals, rows, skips }, null, 1));
console.table(Object.entries(totals).map(([group, t]) => ({ group, glyphs: t.glyphs, iou: t.iou.mean, advance: t.advance.mean })));
console.log(rows.length, 'edits,', skips.length, 'skips');
assert(rows.length > 0);
if (!dirs.length) assert.deepEqual(skips, [], 'Fixture saves failed');
