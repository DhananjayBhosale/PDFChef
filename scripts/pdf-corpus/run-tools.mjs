// Runs every PDF tool against every corpus file in a real browser and records one outcome per pair.
//
//   npm run build && npm run preview -- --port 4173 --strictPort --host 127.0.0.1
//   node scripts/pdf-corpus/make-corpus.mjs [--large]
//   PDF_CHEF_URL=http://127.0.0.1:4173 node scripts/pdf-corpus/run-tools.mjs --label before
//        [--tools rotate,split] [--files plain-6p,empty] [--workers 3] [--phone] [--resume]
//
// Outcomes: pass, crash (uncaught error or blank app), hang (no answer in time), wrong (a result
// that does not hold up: unreadable, wrong page count, lost text, lost or added encryption, or a
// result for a file that has no pages), unhelpful (a refusal that does not say what is wrong, or a
// dead end with no message), memory (JavaScript heap past 1.5 GB or the tab died).
// Output: output/corpus/<label>/results.json, matrix.md, shots/*.jpg, out/<tool>/<file>/*
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { chromium } from 'playwright';
import { PDFDocument } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { root, settingsKey } from '../lib/tool-ui.mjs';

const args = process.argv.slice(2);
const arg = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const baseUrl = process.env.PDF_CHEF_URL || 'http://127.0.0.1:4173';
const label = arg('label', 'run');
const workers = Number(arg('workers', '3'));
const phone = args.includes('--phone');
// --big: the 500-page files of make-fuzz-corpus.mjs --big (in <corpus>/big/), with long limits and a
// record of the longest stall of the page's event loop (a frozen screen).
const big = args.includes('--big');
const onlyTools = arg('tools', '').split(',').filter(Boolean);
const onlyFiles = arg('files', '').split(',').filter(Boolean);
// --retry-from <label>: run again only the pairs that did not pass in that run, and keep its passes.
const retryFrom = arg('retry-from', '');
const outDir = path.join(root, 'output/corpus', label);
const fixtureDir = path.join(root, 'tests/fixtures/pdf-corpus');
// --corpus <dir>: another corpus with a manifest.json (scripts/pdf-corpus/make-fuzz-corpus.mjs), whose
// `expect` per file sets what a tool should give.
const corpusDir = arg('corpus', '') ? path.resolve(root, arg('corpus', '')) : fixtureDir;
const largeFile = path.join(root, 'output/corpus/large-220p.pdf');
const PASSWORD = 'corpus-open';
const NEW_PASSWORD = 'corpus-new-pw';
const HEAP_LIMIT = 1.5 * 1024 ** 3;

// ------------------------------------------------------------------ what each file should give

const RESULT = 'result';
const REFUSE = 'refuse';
const EITHER = 'either';
const expectations = {
  'plain-6p': RESULT, 'scanned-2p': RESULT, 'form-acroform': RESULT, 'form-xfa-static': RESULT, 'form-xfa-dynamic': RESULT,
  'font-type3': RESULT, 'font-cjk-not-embedded': RESULT, 'font-scripts-embedded': RESULT, 'font-not-embedded': RESULT,
  'rotated-mixed-sizes': RESULT, 'rotated-inherited': RESULT, 'huge-page': RESULT, 'pdfa-1b': RESULT, 'annots-attach-js': RESULT,
  'corrupt-junk-prefix': RESULT, 'corrupt-bad-xref': RESULT, 'large-220p': RESULT,
  'locked-user-aes256': REFUSE, 'locked-user-rc4': REFUSE, 'locked-owner-only': EITHER,
  // A result is fine only if it still has pages (Merge with another file); checked on the output.
  'zero-pages': EITHER, 'corrupt-truncated': EITHER, 'corrupt-no-root': EITHER, 'corrupt-bad-stream': EITHER,
  'empty': REFUSE, 'html-named-pdf': REFUSE,
};

if (corpusDir !== fixtureDir) {
  const fromManifest = { ok: RESULT, locked: REFUSE, notPdf: REFUSE, damaged: EITHER, owner: EITHER, zero: EITHER };
  for (const f of JSON.parse(await fs.readFile(path.join(corpusDir, 'manifest.json'), 'utf8'))) expectations[f.name] = fromManifest[f.expect] ?? EITHER;
}

// A specific message that is the right answer for a file the tool has nothing to do with.
const fineNotes = [
  /no pictures stored in it/i, /No blank pages found/i, /already (as )?small/i, /could not be made smaller/i,
  /no (form )?fields/i, /no comments/i, /nothing to (remove|flatten)/i, /no hidden info/i, /isn.t password-protected|not password-protected|has no password/i,
  /has no pages/i, /no words stored/i, /needs visual comparison/i, /At least one page must remain/i, /is a scan.*Extract Text/i,
];
// Messages that leave a person with nothing to act on.
const unhelpfulText = [
  /did not work/i, /went wrong/i, /unknown error/i, /^[A-Z][a-z]+ failed\.?$/, /\b(TypeError|RangeError|ReferenceError|undefined|null|NaN)\b/,
  /Expected instance|Failed to parse|Unknown block|Invalid (PDF|object|Root)|is not a function|Cannot read propert|offset=|line:\d/i,
];
const lockedText = /password/i;
const unreadableText = /not a PDF|could not be read|is empty|damaged|corrupt|Repair PDF|cannot be opened|could not open|unable to open/i;

// ------------------------------------------------------------------ tools

/** Presses a button once it is there and enabled, waiting up to `wait` ms (pages may still be drawing). */
const click = async (page, name, options = {}, wait = 0) => {
  const target = page.getByRole('button', { name, ...options }).first();
  const until = Date.now() + wait;
  for (;;) {
    if ((await target.count()) && (await target.isEnabled().catch(() => false))) break;
    if (Date.now() >= until) return false;
    await page.waitForTimeout(300);
  }
  await target.click({ timeout: 5000 });
  return true;
};
const WAIT = 240_000;
const fill = async (page, name, value) => {
  const box = page.getByRole('textbox', { name, exact: true }).first();
  if (!(await box.count())) return false;
  await box.fill(value);
  return true;
};

/** Each tool: route, extra files, what to do before the main action, and what a good result is. */
const TOOLS = [
  { id: 'view', route: '/view', action: 'view' },
  { id: 'compress', route: '/compress', pages: 'same' },
  { id: 'merge', route: '/merge', also: 'plain-6p', pages: 'plus6' },
  // One ZIP: "Separate PDFs" asks for a folder first, which a headless browser cannot answer.
  { id: 'split', route: '/split', pages: 'split', before: (page) => page.getByRole('radio', { name: 'One ZIP', exact: true }).check().catch(() => {}) },
  { id: 'edit', route: '/edit', action: 'edit', pages: 'same' },
  { id: 'make-fillable', route: '/make-fillable', action: 'fillable', pages: 'same' },
  { id: 'sign', route: '/sign', action: 'sign', pages: 'same' },
  { id: 'watermark', route: '/watermark', pages: 'same', text: true },
  { id: 'protect', route: '/protect', pages: 'same', before: async (page) => { await fill(page, 'Set password', NEW_PASSWORD); await fill(page, 'Confirm Password', NEW_PASSWORD); }, encrypted: true },
  { id: 'unlock', route: '/unlock', pages: 'same', before: async (page) => { const box = page.locator('input[type=password]:visible').first(); if (await box.count()) await box.fill(PASSWORD); }, unlocks: true },
  { id: 'delete-pages', route: '/delete-pages', pages: 'minus1', ready: 'Mark page 1', before: (page) => click(page, 'Mark page 1', { exact: true }, WAIT) },
  { id: 'page-numbers', route: '/page-numbers', pages: 'same', text: true },
  { id: 'reorder', route: '/reorder', pages: 'same', ready: 'Move page 1 down', before: (page) => click(page, 'Move page 1 down', { exact: true }, WAIT) },
  { id: 'rotate', route: '/rotate', pages: 'same', rotates: true, ready: 'Page 1, selected', before: (page) => click(page, /^Right 90°/, {}, WAIT) },
  { id: 'flatten', route: '/flatten', pages: 'same' },
  { id: 'extract', route: '/extract', pages: 'one', ready: 'Page 1', before: (page) => click(page, 'Page 1', { exact: true }, WAIT) },
  { id: 'pdf-to-jpg', route: '/pdf-to-jpg', pages: 'images' },
  { id: 'pdf-to-word', route: '/pdf-to-word', pages: 'docx' },
  { id: 'ocr', route: '/ocr', action: 'ocr' },
  { id: 'metadata', route: '/metadata', pages: 'same', text: true, before: (page) => fill(page, 'Title', 'Corpus title') },
  { id: 'repair', route: '/repair', pages: 'same' },
  { id: 'compare', route: '/compare', also: 'plain-6p', perInput: true, action: 'compare' },
  { id: 'crop', route: '/crop', pages: 'same' },
  { id: 'header-footer', route: '/header-footer', pages: 'same', text: true },
  { id: 'extract-images', route: '/extract-images', pages: 'any' },
  { id: 'remove-metadata', route: '/remove-metadata', pages: 'same', text: true },
  { id: 'remove-annotations', route: '/remove-annotations', pages: 'same', text: true },
  { id: 'sanitize', route: '/sanitize', pages: 'same', text: true },
  { id: 'remove-blank-pages', route: '/remove-blank-pages', pages: 'fewer' },
  { id: 'batch', route: '/batch', pages: 'same' },
];

// ------------------------------------------------------------------ one tool on one file

const visibleTexts = (page) => page.evaluate(() => {
  const seen = new Set();
  const out = { alerts: [], statuses: [], busy: false, blank: false };
  const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  // Error lines: announced alerts, and the kit's error lines that are drawn without the alert role.
  out.unannounced = [];
  for (const el of document.querySelectorAll('[role="alert"], .tk-drop-error, .tk-grid-error, .tk-compare-error, [data-tone="error"], [class*="status-danger-text"]')) {
    const text = el.textContent.trim().replace(/\s+/g, ' ');
    if (!text || !visible(el) || el.closest('button') || el.querySelector('button') && el.textContent.trim() === el.querySelector('button').textContent.trim()) continue;
    if (seen.has(text) || [...seen].some((s) => s.includes(text))) continue;
    seen.add(text); out.alerts.push(text);
    if (!el.closest('[role="alert"], [role="status"], [aria-live]')) out.unannounced.push(text);
  }
  // A refusal drawn as ordinary page text (a heading or a line in the tool's area).
  for (const el of document.querySelectorAll('main h2, main h3, main p')) {
    const text = el.textContent.trim().replace(/\s+/g, ' ');
    if (!text || text.length > 240 || !visible(el) || seen.has(text) || [...seen].some((s) => s.includes(text))) continue;
    if (!/password-protected|not a PDF|could not be read|couldn.t open|has no pages|is empty \(0 bytes\)/i.test(text)) continue;
    seen.add(text); out.alerts.push(text);
    if (!el.closest('[role="alert"], [role="status"], [aria-live]')) out.unannounced.push(text);
  }
  for (const el of document.querySelectorAll('[role="status"]')) {
    const text = el.textContent.trim().replace(/\s+/g, ' ');
    if (!text || !visible(el) || seen.has(text)) continue;
    seen.add(text);
    // A failure toast is a status line with a Dismiss button beside it.
    const failure = [...(el.parentElement?.querySelectorAll('button') ?? [])].some((b) => /dismiss/i.test(b.getAttribute('aria-label') || b.textContent));
    (failure ? out.alerts : out.statuses).push(text);
  }
  out.busy = Boolean([...document.querySelectorAll('[role="progressbar"], [aria-busy="true"], [data-pdf-loading-progress], .animate-spin, progress')].some(visible));
  out.blank = !document.querySelector('#root')?.textContent.trim();
  const run = [...document.querySelectorAll('button[data-run]')].find(visible);
  out.run = run ? { text: run.textContent.trim(), disabled: run.disabled } : null;
  out.result = [...document.querySelectorAll('button')].some((b) => /^More actions for /.test(b.getAttribute('aria-label') || '') && visible(b));
  out.password = [...document.querySelectorAll('input[type="password"]')].some(visible);
  return out;
});

/** Waits until the screen stops working (no progress for `quiet` ms) or `limit` ms pass. */
async function waitQuiet(page, limit, { quiet = 1500, until, idle = 10_000, orQuiet = false } = {}) {
  const start = Date.now();
  let calmSince = null;
  let state = await visibleTexts(page);
  while (Date.now() - start < limit) {
    state = await visibleTexts(page);
    if (state.blank) return { state, timedOut: false };
    if (until && (await until(state))) return { state, timedOut: false };
    if (state.busy) calmSince = null; else calmSince ??= Date.now();
    if ((!until || orQuiet) && calmSince && Date.now() - calmSince >= quiet) return { state, timedOut: false };
    // Waiting for an answer, but nothing is working any more: the action did nothing visible.
    if (until && !orQuiet && calmSince && Date.now() - calmSince >= idle) return { state, timedOut: false, idle: true };
    await page.waitForTimeout(250);
  }
  return { state, timedOut: true };
}

async function runOne(browser, tool, file) {
  const large = file.name === 'large-220p' || big;
  const limits = { intake: big ? 600_000 : large ? 240_000 : 45_000, action: big ? 900_000 : large ? 420_000 : 90_000 };
  const context = await browser.newContext({
    viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 800 },
    deviceScaleFactor: phone ? 2 : 1, isMobile: phone, hasTouch: phone, acceptDownloads: true, locale: 'en-US', serviceWorkers: 'block',
  });
  await context.addInitScript(() => {
    // The longest gap between 100 ms ticks: how long the screen could not answer a tap.
    const stall = { max: 0, last: performance.now() };
    Object.defineProperty(window, '__stall', { value: stall });
    setInterval(() => { const now = performance.now(); stall.max = Math.max(stall.max, now - stall.last - 100); stall.last = now; }, 100);
  });
  await context.addInitScript((key) => {
    localStorage.setItem(key, JSON.stringify({ onboardingComplete: true, keepLocalHistory: false, autoDownload: true, confirmLargeJobs: false }));
    sessionStorage.setItem('pdfchef.mobile-app-welcome.dismissed.v1', 'true');
  }, settingsKey);
  const page = await context.newPage();
  const record = { tool: tool.id, file: file.name, steps: [], errors: [], console: [], downloads: [], messages: [], peakHeapMB: 0 };
  page.on('pageerror', (error) => record.errors.push(String(error.message || error).slice(0, 300)));
  page.on('console', (msg) => { if (msg.type() === 'error' && record.console.length < 8) record.console.push(msg.text().slice(0, 300)); });
  let crashed = false;
  page.on('crash', () => { crashed = true; });
  const dlDir = path.join(outDir, 'out', tool.id, file.name);
  const pendingDownloads = [];
  page.on('download', (download) => {
    pendingDownloads.push((async () => {
      await fs.mkdir(dlDir, { recursive: true });
      const target = path.join(dlDir, download.suggestedFilename());
      await download.saveAs(target).catch(() => {});
      record.downloads.push(target);
    })());
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  const sampler = setInterval(async () => {
    try {
      const { metrics } = await cdp.send('Performance.getMetrics');
      const heap = metrics.find((m) => m.name === 'JSHeapUsedSize')?.value ?? 0;
      record.peakHeapMB = Math.max(record.peakHeapMB, Math.round(heap / 1048576));
    } catch { /* page gone */ }
  }, 1000);
  const started = Date.now();
  const note = (step) => record.steps.push(`${((Date.now() - started) / 1000).toFixed(1)}s ${step}`);
  const remember = (state) => { for (const m of [...state.alerts, ...state.statuses]) if (!record.messages.includes(m)) record.messages.push(m); };
  try {
    await page.goto(new URL(tool.route, baseUrl).toString(), { waitUntil: 'domcontentloaded' });
    await page.locator('input[type=file]').first().waitFor({ state: 'attached', timeout: 20_000 });
    await page.waitForLoadState('networkidle').catch(() => {});
    const files = [file.path, ...(tool.also ? [path.join(fixtureDir, `${tool.also}.pdf`)] : [])];
    const inputs = page.locator('input[type=file]');
    if (tool.perInput) {
      await inputs.nth(0).setInputFiles(files[0]);
      await waitQuiet(page, limits.intake);
      if ((await inputs.count()) > 1) await inputs.nth(1).setInputFiles(files[1]);
    } else {
      const multiple = await inputs.first().evaluate((input) => input.multiple);
      await inputs.first().setInputFiles(multiple ? files : files.slice(0, 1));
    }
    note('files chosen');
    // Settled: quiet for 2 s, an error line, or the control the tool needs is ready (pages that draw
    // on demand keep a spinner on the tiles that are off screen).
    const readyControl = tool.ready ? page.getByRole('button', { name: tool.ready, exact: true }).first() : null;
    let { state, timedOut } = await waitQuiet(page, limits.intake, {
      quiet: 2000, orQuiet: true,
      until: async (s) => s.alerts.length > 0 || Boolean(readyControl && (await readyControl.isEnabled({ timeout: 200 }).catch(() => false))),
    });
    remember(state);
    record.intake = { ...state, timedOut };
    note(`intake ${timedOut ? 'TIMED OUT' : 'settled'}`);
    if (state.blank || crashed) throw new Error('app went blank');
    if (!timedOut) {
      // A refused file has no pages to mark, so the step that marks one is skipped.
      if (tool.before && !state.alerts?.length) { await tool.before(page); await page.waitForTimeout(400); }
      const acted = await act(page, tool, limits, note, file);
      record.action = acted;
      if (acted.state) remember(acted.state);
    }
    await page.waitForTimeout(1500);
    await Promise.race([Promise.all(pendingDownloads), page.waitForTimeout(90_000)]);
    const final = await visibleTexts(page).catch(() => ({ alerts: [], statuses: [], blank: true }));
    remember(final);
    record.final = final;
  } catch (error) {
    record.harnessError = String(error.message || error).split('\n')[0].slice(0, 300);
  } finally {
    clearInterval(sampler);
    record.crashed = crashed;
    record.maxStallMs = Math.round(await page.evaluate(() => window.__stall?.max ?? 0).catch(() => -1));
    record.ms = Date.now() - started;
    await fs.mkdir(path.join(outDir, 'shots'), { recursive: true });
    await page.screenshot({ path: path.join(outDir, 'shots', `${tool.id}__${file.name}.jpg`), type: 'jpeg', quality: 60 }).catch(() => {});
    await context.close().catch(() => {});
  }
  return record;
}

/** Presses the tool's main action (or walks its own flow) and waits for its answer. */
async function act(page, tool, limits, note, file) {
  const settled = (state) => state.result || state.alerts.length > 0;
  if (tool.action === 'view') {
    const now = await visibleTexts(page);
    if (now.alerts.length) return { kind: 'view', drawn: false, state: now };
    if (await page.locator('input[type=password]:visible').count()) {
      await page.locator('input[type=password]:visible').first().fill(PASSWORD);
      await page.keyboard.press('Enter');
      note('password entered');
    }
    const drawn = await page.waitForFunction(() => [...document.querySelectorAll('main canvas, main img')].some((el) => (el.width || el.naturalWidth) > 32 && el.getBoundingClientRect().width > 32), null, { timeout: limits.action }).then(() => true).catch(() => false);
    const { state } = await waitQuiet(page, 15_000);
    return { kind: 'view', drawn, state };
  }
  if (tool.action === 'edit') {
    const box = page.getByRole('textbox', { name: /^Paragraph on page 1/ }).first();
    if (!(await box.count())) {
      // No text to edit (a scan): add a text box instead.
      if (!(await click(page, 'Text', { exact: true }))) return { kind: 'edit', ran: false, state: await visibleTexts(page) };
      await page.locator('main canvas, main [data-page-number]').first().click({ position: { x: 120, y: 120 } }).catch(() => {});
      await page.keyboard.type('Corpus edit');
    } else {
      await box.click();
      await page.keyboard.press('End');
      await page.keyboard.type(' edited');
    }
    await page.waitForTimeout(600);
    note('edited');
    if (!(await click(page, 'Save', { exact: true }))) return { kind: 'edit', ran: false, state: await visibleTexts(page) };
    const { state, timedOut } = await waitQuiet(page, limits.action, { until: settled });
    return { kind: 'edit', ran: true, timedOut, state };
  }
  if (tool.action === 'fillable') {
    if (await click(page, 'Detect fields', { exact: true })) {
      note('detect fields');
      await waitQuiet(page, limits.action);
      // Suggested boxes count only once kept.
      for (let i = 0; i < 12; i += 1) if (!(await click(page, /^Keep/))) break;
    }
    if (!(await page.getByRole('button', { name: 'Create fillable PDF', exact: true }).isEnabled().catch(() => false))) {
      // Nothing detected: draw one text field on the page by hand.
      if (await click(page, 'Draw field on page', { exact: true })) {
        const box = await page.locator('main canvas, main img.tk-fill-img').first().boundingBox().catch(() => null);
        if (box) {
          await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.2);
          await page.mouse.down();
          await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.26, { steps: 8 });
          await page.mouse.up();
          note('field drawn');
        }
      }
    }
    if (!(await click(page, 'Create fillable PDF', { exact: true }))) return { kind: 'fillable', ran: false, state: await visibleTexts(page) };
    const { state, timedOut } = await waitQuiet(page, limits.action, { until: settled });
    return { kind: 'fillable', ran: true, timedOut, state };
  }
  if (tool.action === 'sign') {
    if (!(await click(page, 'Add signature', { exact: true }))) return { kind: 'sign', ran: false, state: await visibleTexts(page) };
    await page.getByRole('radio', { name: 'Type', exact: true }).check().catch(() => {});
    const dialog = page.getByRole('dialog', { name: 'Create signature stamp' });
    await dialog.getByRole('textbox', { name: 'Signature text' }).fill('Corpus Signer').catch(() => {});
    if (!(await click(page, 'Add stamp', { exact: true }))) return { kind: 'sign', ran: false, state: await visibleTexts(page) };
    await page.waitForTimeout(500);
    note('stamp added');
    if (!(await click(page, 'Export', { exact: true }))) return { kind: 'sign', ran: false, state: await visibleTexts(page) };
    const { state, timedOut } = await waitQuiet(page, limits.action, { until: settled });
    return { kind: 'sign', ran: true, timedOut, state };
  }
  if (tool.action === 'ocr') {
    if (await click(page, 'Use OCR on this PDF', { exact: true })) {
      note('OCR started');
      await waitQuiet(page, limits.action, { quiet: 3000 });
    }
    if (!(await click(page, 'Download .txt', { exact: true }))) return { kind: 'ocr', ran: false, state: await visibleTexts(page) };
    const { state } = await waitQuiet(page, 10_000);
    return { kind: 'ocr', ran: true, state };
  }
  if (tool.action === 'compare') {
    if (!(await click(page, 'Save the summary', { exact: true }))) return { kind: 'compare', ran: false, state: await visibleTexts(page) };
    // Done on the summary, or answered with an error line.
    const summary = page.getByRole('heading', { name: 'Comparison summary ready' });
    await summary.or(page.getByRole('alert')).first().waitFor({ timeout: limits.action }).catch(() => {});
    const done = await summary.isVisible();
    const state = await visibleTexts(page);
    return { kind: 'compare', ran: true, timedOut: !done && !state.alerts.length, done, state };
  }
  const run = page.locator('button[data-run]:visible').first();
  // The action may wait for the file to be read (Compress analyses it first); an error line ends the wait.
  const readyBy = Date.now() + limits.intake;
  while (Date.now() < readyBy && !((await run.count()) && (await run.isEnabled().catch(() => false)))) {
    if ((await visibleTexts(page)).alerts.length) break;
    await page.waitForTimeout(300);
  }
  if (!(await run.count()) || !(await run.isEnabled().catch(() => false))) {
    return { kind: 'run', ran: false, state: await visibleTexts(page) };
  }
  await run.click({ timeout: 5000 });
  note('run pressed');
  const { state, timedOut, idle } = await waitQuiet(page, limits.action, { until: settled });
  note(timedOut ? 'run TIMED OUT' : idle ? 'run did nothing visible' : 'run answered');
  return { kind: 'run', ran: true, timedOut, idle, state };
}

// ------------------------------------------------------------------ checking outputs

const pdfFacts = async (filePath, password) => {
  const bytes = new Uint8Array(await fs.readFile(filePath));
  const facts = { bytes: bytes.length };
  try {
    const lib = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    facts.encrypted = lib.isEncrypted;
  } catch (error) { facts.libError = String(error.message).slice(0, 120); }
  const dist = `${root.replace(/\\/g, '/')}/node_modules/pdfjs-dist`;
  const task = pdfjs.getDocument({ data: bytes, verbosity: 0, password, cMapUrl: `${dist}/cmaps/`, cMapPacked: true, standardFontDataUrl: `${dist}/standard_fonts/` });
  try {
    const doc = await task.promise;
    facts.pages = doc.numPages;
    facts.rotations = [];
    facts.text = '';
    for (let i = 1; i <= Math.min(doc.numPages, 3); i += 1) {
      const p = await doc.getPage(i);
      facts.rotations.push(p.rotate);
      if (i === 1) {
        try { facts.text = (await p.getTextContent()).items.map((item) => item.str).join(' ').replace(/\s+/g, ' ').trim(); } catch (error) { facts.textError = String(error.message).slice(0, 80); }
      }
    }
  } catch (error) { facts.jsError = `${error.name}: ${String(error.message).slice(0, 100)}`; } finally { await task.destroy(); }
  return facts;
};

const inputFacts = new Map();
async function checkOutputs(record, tool, file) {
  const problems = [];
  const input = inputFacts.get(file.name) ?? await pdfFacts(file.path, PASSWORD).catch(() => ({}));
  inputFacts.set(file.name, input);
  const outputs = [];
  for (const target of record.downloads) {
    const ext = path.extname(target).toLowerCase();
    if (ext === '.pdf') outputs.push({ target, kind: 'pdf', facts: await pdfFacts(target, tool.encrypted ? NEW_PASSWORD : undefined) });
    else if (ext === '.zip') {
      const zip = await JSZip.loadAsync(await fs.readFile(target)).catch(() => null);
      outputs.push({ target, kind: 'zip', entries: zip ? Object.keys(zip.files).length : -1 });
    } else if (ext === '.docx') {
      const zip = await JSZip.loadAsync(await fs.readFile(target)).catch(() => null);
      const xml = zip ? await zip.file('word/document.xml')?.async('string') : null;
      outputs.push({ target, kind: 'docx', ok: Boolean(xml), textLength: xml ? xml.replace(/<[^>]+>/g, '').length : 0 });
    } else {
      const { size } = await fs.stat(target);
      outputs.push({ target, kind: ext.slice(1), bytes: size, text: ext === '.txt' ? (await fs.readFile(target, 'utf8')).slice(0, 200) : undefined });
    }
  }
  record.outputs = outputs.map((o) => ({ ...o, target: path.basename(o.target) }));
  const pdfs = outputs.filter((o) => o.kind === 'pdf');
  for (const o of pdfs) {
    if (o.facts.jsError) problems.push(`output does not open: ${o.facts.jsError}`);
    if (o.facts.pages === 0) problems.push('output has no pages');
  }
  const main = pdfs[0]?.facts;
  if (main && !main.jsError && input.pages) {
    const want = { same: input.pages, plus6: input.pages + 6, minus1: input.pages - 1, one: 1 }[tool.pages];
    if (want !== undefined && main.pages !== want) problems.push(`page count ${main.pages}, expected ${want}`);
    if (tool.pages === 'split' && pdfs.length + outputs.filter((o) => o.kind === 'zip').length === 0) problems.push('split saved nothing');
    if (tool.rotates && input.rotations && main.rotations && main.rotations[0] !== (input.rotations[0] + 90) % 360) problems.push(`page 1 rotation ${main.rotations[0]}, expected ${(input.rotations[0] + 90) % 360}`);
    // Page 1's first words must still be on page 1, in any order (Edit PDF redraws an edited line last).
    const words = (input.text || '').split(/\s+/).filter((w) => w.length >= 3).slice(0, 4);
    // Crop cuts the page edge on purpose, so words there may go.
    const keepsText = ['same', 'plus6', 'one'].includes(tool.pages) && !['reorder', 'crop'].includes(tool.id);
    const missing = words.filter((w) => !(main.text || '').includes(w));
    if (keepsText && words.length >= 2 && missing.length) problems.push(`page 1 text lost ("${missing.join(' ')}" missing)`);
    if (main.textError && !input.textError) problems.push(`page 1 can no longer be read: ${main.textError}`);
    if (tool.encrypted && !main.encrypted) problems.push('protect saved a file without encryption');
    if (tool.unlocks && main.encrypted) problems.push('unlock saved a file that is still encrypted');
    if (!tool.encrypted && !tool.unlocks && input.encrypted === false && main.encrypted) problems.push('output became encrypted');
  }
  if (tool.action === 'ocr') {
    const txt = outputs.find((o) => o.kind === 'txt');
    if (txt && file.name === 'scanned-2p' && !/invoice/i.test(txt.text || '')) problems.push('OCR text does not contain the scanned words');
  }
  for (const o of outputs.filter((x) => x.kind === 'docx')) if (!o.ok) problems.push('Word file is not a valid .docx');
  return problems;
}

// ------------------------------------------------------------------ outcome

async function inputPages(file) {
  try { return (await PDFDocument.load(await fs.readFile(file.path), { ignoreEncryption: true, updateMetadata: false })).getPageCount(); } catch { return null; }
}

function classify(record, tool, file) {
  const expect = expectations[file.name] ?? RESULT;
  const messages = record.messages;
  const alerts = [...(record.intake?.alerts ?? []), ...(record.action?.state?.alerts ?? []), ...(record.final?.alerts ?? [])];
  const said = (re) => messages.some((m) => re.test(m));
  const produced = record.downloads.length > 0 || record.action?.done || (record.action?.kind === 'view' && record.action.drawn) || Boolean(record.final?.result);
  if (record.crashed) return ['memory', 'the tab crashed'];
  if (record.peakHeapMB * 1048576 > HEAP_LIMIT) return ['memory', `heap peaked at ${record.peakHeapMB} MB`];
  if (record.final?.blank || record.intake?.blank) return ['crash', 'the app went blank'];
  if (record.errors.length) return ['crash', `uncaught: ${record.errors[0]}`];
  if (record.intake?.timedOut) return ['hang', 'still working when the intake limit passed'];
  if (record.action?.timedOut) return ['hang', 'no answer after the main action'];
  if (record.harnessError) return ['harness', record.harnessError];
  // A generic title ("That did not work") followed by the real reason is not unhelpful.
  const helpful = (m) => unreadableText.test(m) || lockedText.test(m) || /has no pages/i.test(m) || fineNotes.some((re) => re.test(m));
  const unhelpful = alerts.find((m) => unhelpfulText.some((re) => re.test(m)) && !helpful(m));
  if (unhelpful) return ['unhelpful', unhelpful];
  if (produced) {
    // Protect and Unlock keep a PDF with no pages as it is, which is faithful.
    if (record.inputPages === 0 && ['protect', 'unlock'].includes(tool.id) && record.problems.every((p) => /has no pages/.test(p))) return ['pass', 'kept as it is (no pages)'];
    if (record.problems.length) return ['wrong', record.problems.join('; ')];
    if (expect === REFUSE && !/^(locked-user|enc-user)/.test(file.name)) return ['wrong', 'gave a result for a file it should refuse'];
    return ['pass', record.downloads.length ? `saved ${record.outputs.map((o) => o.target).join(', ').slice(0, 120)}` : 'shown'];
  }
  // No result: was the reason given?
  // Make Fillable asks for every suggestion to be reviewed, on every page; the runner keeps only those on page 1.
  if (tool.id === 'make-fillable' && record.steps.some((step) => /field drawn/.test(step)) && !alerts.length) return ['harness', 'a suggestion off page 1 was left unreviewed, so Create stayed off'];
  if (tool.id === 'reorder' && record.inputPages === 1 && !alerts.length) return ['pass', 'one page: nothing to reorder'];
  if (expect === RESULT) {
    if (messages.some((m) => fineNotes.some((re) => re.test(m)))) return ['pass', `nothing to do: ${messages.find((m) => fineNotes.some((re) => re.test(m)))}`];
    if (alerts.length) return ['wrong', `refused a good file: ${alerts[0]}`];
    return ['unhelpful', `no result and no message${record.action?.ran === false ? ' (action stayed off)' : ''}`];
  }
  if (/locked-user|enc-user/.test(file.name) && (said(lockedText) || record.final?.password)) return ['pass', 'asked for the password / said it is locked'];
  if (/locked-owner|enc-owner/.test(file.name) && said(lockedText)) return ['pass', `said: ${messages.find((m) => lockedText.test(m))}`];
  if (file.name !== 'zero-pages' && messages.some((m) => fineNotes.some((re) => re.test(m))) && !alerts.length) return ['pass', `nothing to do: ${messages.find((m) => fineNotes.some((re) => re.test(m)))}`];
  if (said(unreadableText) || said(/has no pages/i)) return ['pass', `said: ${messages.find((m) => unreadableText.test(m) || /has no pages/i.test(m))}`];
  if (alerts.length) return ['unhelpful', alerts[0]];
  return ['unhelpful', `no result and no message${record.action?.ran === false ? ' (action stayed off)' : ''}`];
}

// ------------------------------------------------------------------ main

const files = big
  ? JSON.parse(await fs.readFile(path.join(corpusDir, 'manifest.json'), 'utf8')).filter((f) => f.big).map((f) => ({ name: f.name, path: path.join(corpusDir, 'big', `${f.name}.pdf`) }))
  : (await fs.readdir(corpusDir)).filter((f) => f.endsWith('.pdf')).map((f) => ({ name: f.replace(/\.pdf$/, ''), path: path.join(corpusDir, f) }));
if (existsSync(largeFile)) files.push({ name: 'large-220p', path: largeFile });
const chosenFiles = files.filter((f) => !onlyFiles.length || onlyFiles.includes(f.name));
const chosenTools = TOOLS.filter((t) => !onlyTools.length || onlyTools.includes(t.id));
const jobs = [];
const kept = [];
let retrySet = null;
if (retryFrom) {
  const previous = JSON.parse(await fs.readFile(path.join(root, 'output/corpus', retryFrom, 'results.json'), 'utf8'));
  retrySet = new Set(previous.filter((r) => r.outcome !== 'pass').map((r) => `${r.tool}|${r.file}`));
  kept.push(...previous.filter((r) => r.outcome === 'pass'));
}
// --resume: keep every result this label already has and run only the pairs it lacks.
let doneSet = null;
if (args.includes('--resume')) {
  const previous = JSON.parse(await fs.readFile(path.join(outDir, 'results.json'), 'utf8').catch(() => '[]'));
  doneSet = new Set(previous.map((r) => `${r.tool}|${r.file}`));
  kept.push(...previous);
}
for (const tool of chosenTools) for (const file of chosenFiles) {
  const key = `${tool.id}|${file.name}`;
  if ((!retrySet || retrySet.has(key)) && !doneSet?.has(key)) jobs.push({ tool, file });
}
// Large-file jobs first, so the slow ones overlap with the rest.
jobs.sort((a, b) => (b.file.name === 'large-220p') - (a.file.name === 'large-220p'));

await fs.mkdir(outDir, { recursive: true });
const results = [...kept];
// --recheck: judge the saved results and outputs of this label again, without a browser.
const recheck = args.includes('--recheck');
if (recheck) {
  results.length = 0;
  for (const record of JSON.parse(await fs.readFile(path.join(outDir, 'results.json'), 'utf8'))) {
    const tool = TOOLS.find((t) => t.id === record.tool);
    const file = files.find((f) => f.name === record.file);
    if (!tool || !file) continue;
    record.problems = await checkOutputs(record, tool, file).catch((error) => [`check failed: ${error.message}`]);
    record.inputPages = await inputPages(file);
    [record.outcome, record.why] = classify(record, tool, file);
    results.push(record);
  }
  jobs.length = 0;
}
const browser = recheck ? null : await chromium.launch();
let next = 0;
const worker = async () => {
  while (next < jobs.length) {
    const { tool, file } = jobs[next++];
    const record = await runOne(browser, tool, file);
    record.problems = await checkOutputs(record, tool, file).catch((error) => [`check failed: ${error.message}`]);
    record.inputPages = await inputPages(file);
    [record.outcome, record.why] = classify(record, tool, file);
    results.push(record);
    console.log(`${String(results.length - kept.length).padStart(4)}/${jobs.length} ${record.outcome.padEnd(9)} ${tool.id.padEnd(18)} ${file.name.padEnd(24)} ${(record.ms / 1000).toFixed(1).padStart(6)}s ${record.peakHeapMB}MB stall ${record.maxStallMs}ms  ${record.why.slice(0, 110)}`);
    await fs.writeFile(path.join(outDir, 'results.json'), JSON.stringify(results, null, 2));
  }
};
try {
  await Promise.all(Array.from({ length: Math.min(workers, jobs.length) }, worker));
} finally {
  await browser?.close();
}

// Matrix: tools down, files across.
const order = chosenFiles.map((f) => f.name);
const mark = { pass: '·', crash: 'C', hang: 'H', wrong: 'W', unhelpful: 'U', memory: 'M', harness: '?' };
const byKey = new Map(results.map((r) => [`${r.tool}|${r.file}`, r]));
const lines = [`# Corpus run "${label}" (${new Date().toISOString()}, ${phone ? '390x844 phone' : '1280x800 desktop'})`, '',
  `· pass, C crash, H hang, W wrong output, U unhelpful or no message, M memory, ? harness could not drive it`, '',
  `| tool | ${order.map((_, i) => `f${i + 1}`).join(' | ')} | pass |`, `|---|${order.map(() => ':-:').join('|')}|---|`];
for (const tool of chosenTools) {
  const row = order.map((f) => mark[byKey.get(`${tool.id}|${f}`)?.outcome] ?? ' ');
  lines.push(`| ${tool.id} | ${row.join(' | ')} | ${row.filter((m) => m === '·').length}/${row.length} |`);
}
const passCount = results.filter((r) => r.outcome === 'pass').length;
lines.push('', `Total: ${passCount}/${results.length} pass.`, '', 'Files:', ...order.map((f, i) => `- f${i + 1} ${f}`), '', '## Not passing', '');
for (const r of results.filter((x) => x.outcome !== 'pass').sort((a, b) => a.tool.localeCompare(b.tool) || a.file.localeCompare(b.file))) {
  lines.push(`- ${r.outcome} · ${r.tool} · ${r.file}: ${r.why}`);
}
await fs.writeFile(path.join(outDir, 'matrix.md'), `${lines.join('\n')}\n`);
console.log(`\n${passCount}/${results.length} pass. Wrote ${path.relative(root, outDir)}/matrix.md`);
