import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium, webkit, devices } from 'playwright';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { openSlot } from './lib/tool-ui.mjs';

const origin = process.env.PDF_CHEF_URL || 'http://127.0.0.1:4191';
const output = process.env.PDF_CHEF_PREVIEW_OUTPUT || 'output/pdf-preview-progress';
await mkdir(output, { recursive: true });
const pdf = await PDFDocument.create();
const font = await pdf.embedFont(StandardFonts.Helvetica);
for (let n = 1; n <= 48; n++) pdf.addPage([300, 420]).drawText(`Preview control page ${n}`, { x: 24, y: 370, size: 16, font });
const fixture = { name: 'previews-48.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) };
const results = [];
const phases = new Set((process.env.PDF_CHEF_PREVIEW_CASES || 'tools,drawing,failure,locales,api,iphone').split(','));
const browser = await chromium.launch();
const engines = [browser];
const contexts = [];
async function setup(options = {}, locale = 'en-US', engine = browser) {
  const context = await engine.newContext({ viewport: { width: 390, height: 844 }, ...options, serviceWorkers: 'block' });
  contexts.push(context);
  await context.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
  await context.addInitScript(locale => {
    localStorage.setItem('pdfchef.locale.v1', locale);
    localStorage.setItem('pdfchef.workspace.settings.v1', JSON.stringify({ onboardingComplete: true, keepLocalHistory: false, autoDownload: false, confirmLargeJobs: false }));
    sessionStorage.setItem('pdfchef.mobile-app-welcome.dismissed.v1', 'true');
  }, locale);
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  page.on('dialog', dialog => dialog.accept());
  return { context, page };
}
async function open(page, route, file = fixture) {
  await page.goto(origin + route, { waitUntil: 'domcontentloaded' });
  await page.locator('input[type=file]').first().setInputFiles(file);
}
async function holdWorker(context) {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await context.route(/pdf\.worker[^?]*(?:\?v=[^&]+)?$/i, async route => { await gate; await route.continue().catch(() => {}); });
  return release;
}
async function opening(page) {
  const progress = page.getByRole('progressbar');
  await progress.waitFor();
  assert.equal(await progress.getAttribute('value'), null, 'Opening must not invent a percentage');
  assert(await progress.getAttribute('aria-labelledby'), 'Progress is labeled');
}
async function completed(page, route, count = 48) {
  // The tool kit's header mark is an image inside <main> too; count page previews only.
  const selector = route === '/reorder' ? 'main [role=list] img' : 'main img:not(.tk-top-mark-img)';
  const previews = page.locator(selector);
  await page.waitForFunction(({ selector, count }) => document.querySelectorAll(selector).length === count, { selector, count }, { timeout: 120_000 });
  assert.equal(await previews.count(), count);
  assert.equal(await page.locator('[data-pdf-loading-progress]').count(), 0, 'Finished work hides the loading card');
}
async function layout(page) {
  const values = await page.locator('[data-pdf-loading-progress]').first().evaluate(element => ({
    width: document.documentElement.clientWidth,
    scroll: document.documentElement.scrollWidth,
    left: element.getBoundingClientRect().left,
    right: element.getBoundingClientRect().right,
  }));
  assert(values.scroll <= values.width + 1 && values.left >= -1 && values.right <= values.width + 1, 'Progress fits narrow screens');
}
function pass(message) { results.push(message); console.log(`PASS ${message}`); }

try {
  if (process.env.PDF_CHEF_HEAVY_PDF_PATH) {
    const { page } = await setup();
    const started = Date.now();
    await open(page, '/split', process.env.PDF_CHEF_HEAVY_PDF_PATH);
    await page.waitForFunction(() => {
      const bar = document.querySelector('[data-pdf-loading-progress] progress');
      return bar?.hasAttribute('value') && bar.value > 0 && bar.value < 100;
    });
    const snapshot = await page.getByRole('progressbar').evaluate(element => ({ value: element.value, text: element.getAttribute('aria-valuetext') }));
    const numbers = snapshot.text.match(/\d+/g).map(Number);
    assert.equal(numbers[1], 35);
    assert(Math.abs(snapshot.value - numbers[0] / numbers[1] * 100) < 0.001);
    await page.locator('[data-pdf-loading-progress]').scrollIntoViewIfNeeded();
    await layout(page);
    await page.screenshot({ path: `${output}/oneplus-mobile-progress.png` });
    await completed(page, '/split', 35);
    pass(`OnePlus 40 MB PDF: real ${snapshot.text}, accurate percentage, all 35 previews, ${Date.now() - started} ms`);
  }

  if (phases.has('tools')) for (const route of ['/split', '/delete-pages', '/rotate', '/reorder', '/make-fillable']) {
    const { context, page } = await setup();
    const release = await holdWorker(context);
    await open(page, route);
    await opening(page);
    await layout(page);
    release();
    if (route === '/make-fillable') {
      await page.locator('main img').first().waitFor();
      await page.waitForFunction(() => !document.querySelector('[data-pdf-loading-progress]'));
    } else await completed(page, route);
    pass(`${route}: honest opening state, complete previews, mobile layout`);
    await context.close();
  }

  // Rotate, Split and Delete Pages show a long file's pages as they are drawn. Mid-draw the progress
  // card stays in view above them, the drawn tiles cannot be pressed, and no tile looks selected
  // (that would read as a finished screen; Split selects every page by default). 120 pages on a 6x slower CPU keep it mid-draw.
  if (phases.has('drawing')) {
    const long = await PDFDocument.create();
    const longFont = await long.embedFont(StandardFonts.Helvetica);
    for (let n = 1; n <= 120; n++) {
      const sheet = long.addPage([595, 842]);
      sheet.drawText(`Drawing check page ${n}`, { x: 48, y: 760, size: 28, font: longFont });
      for (let line = 0; line < 30; line++) sheet.drawText(`Running text for the drawing check, line ${line}`, { x: 48, y: 700 - line * 20, size: 11, font: longFont });
    }
    const longFile = { name: 'pages-120.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await long.save()) };
    for (const viewport of [{ width: 360, height: 800 }, { width: 1280, height: 800 }]) for (const route of ['/rotate', '/split', '/delete-pages']) {
      const { context, page } = await setup({ viewport, deviceScaleFactor: 1 });
      const cdp = await context.newCDPSession(page);
      await page.goto(origin + route, { waitUntil: 'networkidle' });
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
      await page.locator('input[type=file]').first().setInputFiles(longFile);
      const tiles = 'main .tk-peekbox';
      await page.waitForFunction((tiles) => document.querySelector('[data-pdf-loading-progress]') && document.querySelectorAll(`${tiles} img`).length >= 8, tiles, { timeout: 120_000 });
      const mid = await page.evaluate((tiles) => {
        const card = document.querySelector('[data-pdf-loading-progress]').getBoundingClientRect();
        const boxes = [...document.querySelectorAll(tiles)];
        const control = (box) => box.querySelector('[role=button], button');
        return {
          cardTop: card.top, cardBottom: card.bottom, height: innerHeight,
          drawn: boxes.length,
          enabled: boxes.filter((box) => { const c = control(box); return c && !c.disabled && c.getAttribute('aria-disabled') !== 'true'; }).length,
          pressed: boxes.filter((box) => control(box)?.getAttribute('aria-pressed') === 'true').length,
        };
      }, tiles);
      await page.screenshot({ path: `${output}/drawing-${route.slice(1)}-${viewport.width}.png` });
      assert(mid.cardTop >= 0 && mid.cardBottom <= mid.height, `${route} ${viewport.width}: the progress card is in view mid-draw (${Math.round(mid.cardTop)}–${Math.round(mid.cardBottom)} of ${mid.height})`);
      assert(mid.drawn >= 8 && mid.drawn < 120, `${route} ${viewport.width}: tiles shown as they are drawn (${mid.drawn})`);
      assert.equal(mid.enabled, 0, `${route} ${viewport.width}: no tile can be pressed mid-draw`);
      assert.equal(mid.pressed, 0, `${route} ${viewport.width}: no tile looks selected while drawing`);
      const before = await page.locator(tiles).first().locator('[role=button], button').first().getAttribute('aria-pressed');
      await page.locator(tiles).first().click({ force: true });
      assert.equal(await page.locator(tiles).first().locator('[role=button], button').first().getAttribute('aria-pressed'), before, `${route}: a press mid-draw changes nothing`);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      await page.waitForFunction(() => !document.querySelector('[data-pdf-loading-progress]'), null, { timeout: 180_000 });
      assert.equal(await page.locator(`${tiles} img`).count(), 120);
      // Split's default selection (every page) shows once the pages are ready.
      if (route === '/split') assert.equal(await page.locator(`${tiles} [aria-pressed=true]`).count(), 120, 'Split: every page selected once ready');
      pass(`${route} at ${viewport.width}: ${mid.drawn} of 120 pages drawn with the progress card in view, tiles locked until ready`);
      await context.close();
    }

    // Reorder: the same, with its own tiles. Every control on a drawn tile (drag, preview, move up,
    // move down) is off, no tile is marked, and a press opens and moves nothing until all are ready.
    for (const viewport of [{ width: 360, height: 800 }, { width: 1280, height: 800 }]) {
      const route = '/reorder';
      const { context, page } = await setup({ viewport, deviceScaleFactor: 1 });
      const cdp = await context.newCDPSession(page);
      await page.goto(origin + route, { waitUntil: 'networkidle' });
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
      await page.locator('input[type=file]').first().setInputFiles(longFile);
      const tiles = 'main .tk-rtile';
      await page.waitForFunction((tiles) => document.querySelector('[data-pdf-loading-progress]') && document.querySelectorAll(`${tiles} img`).length >= 8, tiles, { timeout: 120_000 });
      const mid = await page.evaluate((tiles) => {
        const card = document.querySelector('[data-pdf-loading-progress]').getBoundingClientRect();
        const boxes = [...document.querySelectorAll(tiles)];
        return {
          cardTop: card.top, cardBottom: card.bottom, height: innerHeight,
          drawn: boxes.length,
          enabled: boxes.flatMap((box) => [...box.querySelectorAll('button')]).filter((button) => !button.disabled).length,
          marked: boxes.filter((box) => box.hasAttribute('data-selected')).length,
          dimmed: boxes.filter((box) => Number(getComputedStyle(box).opacity) < 1).length,
        };
      }, tiles);
      await page.screenshot({ path: `${output}/drawing-reorder-${viewport.width}.png` });
      assert(mid.cardTop >= 0 && mid.cardBottom <= mid.height, `${route} ${viewport.width}: the progress card is in view mid-draw (${Math.round(mid.cardTop)}–${Math.round(mid.cardBottom)} of ${mid.height})`);
      assert(mid.drawn >= 8 && mid.drawn < 120, `${route} ${viewport.width}: tiles shown as they are drawn (${mid.drawn})`);
      assert.equal(mid.enabled, 0, `${route} ${viewport.width}: no control on a drawn tile is on mid-draw`);
      assert.equal(mid.marked, 0, `${route} ${viewport.width}: no tile is marked mid-draw`);
      assert.equal(mid.dimmed, mid.drawn, `${route} ${viewport.width}: every drawn tile is dimmed`);
      await page.locator(`${tiles} img`).first().click({ force: true });
      assert.equal(await page.locator(`${tiles}[data-selected]`).count(), 0, `${route}: a press mid-draw marks nothing`);
      assert.equal(await page.locator('[role=dialog]').count(), 0, `${route}: a press mid-draw opens nothing`);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      await page.waitForFunction(() => !document.querySelector('[data-pdf-loading-progress]'), null, { timeout: 180_000 });
      assert.equal(await page.locator(`${tiles} img`).count(), 120);
      assert(await page.locator(`${tiles} [data-move="down"]:not([disabled])`).count() > 0, `${route}: the move buttons turn on once all pages are ready`);
      pass(`${route} at ${viewport.width}: ${mid.drawn} of 120 pages drawn with the progress card in view, tiles locked until ready`);
      await context.close();
    }
  }

  // A failed worker is a terminal error, not an endless progress animation.
  if (phases.has('failure')) {
    const { context, page } = await setup();
    await context.route(/pdf\.worker/i, route => new URL(route.request().url()).searchParams.has('url') ? route.continue() : route.abort());
    await open(page, '/split');
    await page.getByText('Page previews are unavailable', { exact: true }).waitFor();
    assert.equal(await page.getByRole('progressbar').count(), 0);
    // The page-range field lives in the sentence's "Pages to include" editor, which starts closed.
    await openSlot(page, /^Pages to include/);
    await page.locator('[data-page-range-selector] input').fill('1-3');
    await page.locator('[data-page-range-selector] button').click();
    assert.equal(await page.getByRole('button', { name: 'Extract 3 pages as one PDF' }).isEnabled(), true);
    pass('Preview failure stops progress and preserves page-range export');
    await context.close();
  }

  // The shared modal must stop loading on a document-opening failure, too.
  if (phases.has('failure')) {
    const { context, page } = await setup();
    await open(page, '/reorder');
    await completed(page, '/reorder');
    await context.route(/pdf\.worker/i, route => new URL(route.request().url()).searchParams.has('url') ? route.continue() : route.abort());
    // Documents share one PDF.js worker that is already running, so blocking its script no longer
    // fails the next open: make the running worker refuse the document request instead.
    await page.evaluate(() => {
      const send = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (message, ...rest) {
        if (message && message.action === 'GetDocRequest') throw new Error('Simulated worker failure');
        return send.call(this, message, ...rest);
      };
    });
    await page.getByRole('button', { name: /Preview page 1$/ }).click();
    await page.getByRole('dialog').getByText('Failed to load PDF.', { exact: true }).waitFor();
    assert.equal(await page.getByRole('dialog').getByRole('progressbar').count(), 0);
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('dialog').count(), 0);
    pass('Preview dialog opening failure displays the error and remains closable');
    await context.close();
  }

  if (phases.has('locales')) for (const locale of ['de-DE', 'hi-IN', 'ar-SA', 'ja-JP']) {
    const { context, page } = await setup({ viewport: { width: 320, height: 780 }, reducedMotion: 'reduce' }, locale);
    const release = await holdWorker(context);
    await open(page, '/split');
    await opening(page);
    await layout(page);
    const motion = await page.locator('.chef-preview-paper, .chef-preview-fill').evaluateAll(elements => elements.map(element => ({ animation: getComputedStyle(element).animationName, transition: getComputedStyle(element).transitionDuration })));
    assert(motion.every(style => style.animation === 'none' && style.transition === '0s'));
    await page.locator('[data-pdf-loading-progress]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${output}/${locale}-320px.png` });
    release();
    await completed(page, '/split');
    pass(`${locale}: 320px layout, reduced motion, localized loading`);
    await context.close();
  }

  // A real browser PDF.js render exercises completed counts and partial-URL cleanup.
  if (phases.has('api') && new URL(origin).hostname === '127.0.0.1' && process.env.PDF_CHEF_PREVIEW_API_TESTS !== 'false') {
    const { context, page } = await setup();
    await page.goto(origin + '/split', { waitUntil: 'domcontentloaded' });
    const outcome = await page.evaluate(async base64 => {
      const { getPdfPagePreviews } = await import('/services/pdfBrowser.ts');
      const file = new File([Uint8Array.from(atob(base64), char => char.charCodeAt(0))], 'contract.pdf', { type: 'application/pdf' });
      const created = [], revoked = [], progress = [];
      const originalCreate = URL.createObjectURL, originalRevoke = URL.revokeObjectURL;
      const originalToBlob = HTMLCanvasElement.prototype.toBlob, originalBitmap = window.createImageBitmap;
      URL.createObjectURL = blob => { const url = originalCreate(blob); created.push(url); return url; };
      URL.revokeObjectURL = url => { revoked.push(url); originalRevoke(url); };
      let aborted = false, failed = false;
      try {
        const controller = new AbortController();
        try {
          await getPdfPagePreviews(file, { limit: 6, signal: controller.signal, onProgress: value => { progress.push(value); if (value.completed === 4) controller.abort(); } });
        } catch (error) { aborted = error.name === 'AbortError'; }
        const abortCreated = [...created], abortRevoked = [...revoked];
        let encodedPages = 0;
        // No picture for the workers, so the canvas writes each page itself and the second one fails.
        window.createImageBitmap = async () => { throw new Error('no picture'); };
        HTMLCanvasElement.prototype.toBlob = function (...args) {
          if (++encodedPages === 2) throw new Error('controlled page failure');
          return originalToBlob.apply(this, args);
        };
        created.length = revoked.length = 0;
        try { await getPdfPagePreviews(file, { limit: 3 }); } catch (error) { failed = error.message === 'controlled page failure'; }
        return { aborted, failed, progress, abortCreated, abortRevoked, failureCreated: created, failureRevoked: revoked };
      } finally {
        URL.createObjectURL = originalCreate; URL.revokeObjectURL = originalRevoke;
        HTMLCanvasElement.prototype.toBlob = originalToBlob; window.createImageBitmap = originalBitmap;
      }
    }, fixture.buffer.toString('base64'));
    assert.equal(outcome.aborted, true);
    // Progress comes at the paints only (first page, then every fourth), not after every page.
    assert.deepEqual(outcome.progress, [0, 1, 4].map(completed => ({ completed, total: 6 })));
    assert.deepEqual(outcome.abortRevoked, outcome.abortCreated);
    assert.equal(outcome.abortCreated.length, 4);
    assert.equal(outcome.failed, true);
    assert.deepEqual(outcome.failureRevoked, outcome.failureCreated);
    assert.equal(outcome.failureCreated.length, 1);
    pass('Real preview API: bounded counts, cancellation and failure revoke every partial URL');
    await context.close();
  }

  if (phases.has('iphone')) {
    const iphone = await webkit.launch(); engines.push(iphone);
    const { context, page } = await setup(devices['iPhone 13'], 'en-US', iphone);
    const release = await holdWorker(context);
    await open(page, '/extract');
    await opening(page);
    await layout(page);
    await page.screenshot({ path: `${output}/iphone-opening.png` });
    release();
    // The header's tool mark is an image inside <main> too; wait for a page preview.
    await page.locator('main img:not(.tk-top-mark-img)').first().waitFor();
    await page.waitForFunction(() => document.querySelectorAll('main [aria-pressed]').length === 48);
    assert.equal(await page.locator('main [aria-pressed]').count(), 48);
    await openSlot(page, /^Page numbers or ranges/);
    await page.locator('[data-page-range-selector] input').fill('1-3');
    await page.locator('[data-page-range-selector] button').click();
    assert.equal(await page.getByRole('button', { name: /^(Extract|Export) 3 (selected )?pages$/ }).isEnabled(), true);
    pass('iPhone WebKit Extract: opening feedback, lazy previews, page selection remains usable');
    await context.close();
  }
  await writeFile(`${output}/results.json`, JSON.stringify({ status: 'PASS', results }, null, 2));
} finally {
  await Promise.allSettled(contexts.map(context => context.close()));
  await Promise.allSettled(engines.map(engine => engine.close()));
}
