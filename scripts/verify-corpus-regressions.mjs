// Regression checks for the failures the real-world corpus run found (scripts/pdf-corpus/run-tools.mjs).
// Each check uses the corpus files in tests/fixtures/pdf-corpus/ and fails on the code before its fix.
//
//   npm run build && npm run preview -- --port 4173 --strictPort --host 127.0.0.1
//   PDF_CHEF_URL=http://127.0.0.1:4173 npm run test:browser:corpus-regressions [-- --only compare-open-errors]
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { chromium } from 'playwright';
import { root, newContext } from './lib/tool-ui.mjs';

const baseUrl = process.env.PDF_CHEF_URL || 'http://127.0.0.1:4173';
const corpus = (name) => path.join(root, 'tests/fixtures/pdf-corpus', `${name}.pdf`);
const repair = (name) => path.join(root, 'tests/fixtures/pdf-repair', `${name}.pdf`);
const VARYING_RUNS = Number(process.env.VARYING_RUNS || 4);
const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1].split(',') : [];
const desktop = { width: 1280, height: 800, phone: false };

const open = async (browser, route, size = desktop) => {
  const context = await newContext(browser, size, { autoDownload: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(new URL(route, baseUrl).toString());
  await page.locator('input[type=file]').first().waitFor({ state: 'attached' });
  return { context, page, errors };
};

/** Runs a page tool on one corpus file (and its extra files) and returns the PDFs it saved, or the alert it showed. */
const runPageTool = async (browser, tool, file) => {
  const { context, page } = await open(browser, tool.route);
  try {
    const files = [corpus(file), ...(tool.also ?? []).map(corpus)];
    const input = page.locator('input[type=file]').first();
    await input.setInputFiles(await input.evaluate((element) => element.multiple) ? files : files.slice(0, 1));
    const refused = page.getByText(/uses XFA forms/);
    if (tool.before) await Promise.race([tool.before(page), refused.waitFor({ timeout: 30_000 })]);
    const run = page.locator('button[data-run]:visible').first();
    await Promise.race([run.and(page.locator(':enabled')).waitFor({ timeout: 30_000 }), refused.waitFor({ timeout: 30_000 })]);
    if (await refused.count()) return { alert: await refused.first().innerText(), pdfs: [] };
    const download = page.waitForEvent('download', { timeout: 30_000 }).catch(() => null);
    await run.click();
    const saved = await Promise.race([download, refused.waitFor({ timeout: 30_000 }).then(() => null)]);
    if (!saved) return { alert: await refused.first().innerText().catch(() => ''), pdfs: [] };
    const bytes = await fs.readFile(await saved.path());
    if (!saved.suggestedFilename().endsWith('.zip')) return { pdfs: [bytes] };
    const zip = await JSZip.loadAsync(bytes);
    const names = Object.keys(zip.files).filter((name) => name.endsWith('.pdf')).sort();
    return { pdfs: await Promise.all(names.map((name) => zip.file(name).async('nodebuffer'))) };
  } finally { await context.close(); }
};

const xfaTools = [
  { route: '/merge', also: ['plain-6p'] },
  // A one-page file has no "One ZIP" choice: Split saves its page as one PDF.
  { route: '/split', before: (page) => page.getByRole('radio', { name: 'One ZIP', exact: true }).check({ timeout: 3000 }).catch(() => {}) },
  { route: '/extract', before: (page) => page.getByRole('button', { name: 'Page 1', exact: true }).click({ timeout: 30_000 }) },
];

/** Each page as pdf.js draws it (form fields included) and its words, in a page with the pdf.js build. */
const drawPages = async (browser, pdfs) => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const build = path.join(root, 'node_modules/pdfjs-dist/build');
    await page.route('**/__pdfjs/*', (route) => {
      const file = path.basename(new URL(route.request().url()).pathname);
      return file.endsWith('.mjs')
        ? route.fulfill({ path: path.join(build, file), contentType: 'text/javascript' })
        : route.fulfill({ body: '<!doctype html><title>draw</title>', contentType: 'text/html' });
    });
    await page.goto(new URL('/__pdfjs/draw', baseUrl).toString());
    return await page.evaluate(async ({ files, fonts }) => {
      const pdfjs = await import('/__pdfjs/pdf.mjs');
      pdfjs.GlobalWorkerOptions.workerSrc = '/__pdfjs/pdf.worker.mjs';
      const hex = async (data) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data))).map((b) => b.toString(16).padStart(2, '0')).join('');
      const out = [];
      for (const b64 of files) {
        const data = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const task = pdfjs.getDocument({ data, standardFontDataUrl: fonts });
        const doc = await task.promise;
        const pages = [];
        for (let number = 1; number <= doc.numPages; number += 1) {
          const pdfPage = await doc.getPage(number);
          const viewport = pdfPage.getViewport({ scale: 1.5 });
          const canvas = document.createElement('canvas');
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          const context = canvas.getContext('2d', { willReadFrequently: true });
          await pdfPage.render({ canvasContext: context, viewport }).promise;
          const words = (await pdfPage.getTextContent()).items.map((item) => item.str).join(' ');
          pages.push({ pixels: await hex(context.getImageData(0, 0, canvas.width, canvas.height).data), words });
        }
        out.push(pages);
        await task.destroy();
      }
      return out;
    }, { files: pdfs.map((bytes) => Buffer.from(bytes).toString('base64')), fonts: new URL('/vendor/pdfjs/standard_fonts/', baseUrl).toString() });
  } finally { await context.close(); }
};

/**
 * Protect (new password "corpus-new") or Unlock (the given password, when the screen asks for one)
 * on one file: whether it saved, and the alert it showed.
 */
const runQpdfTool = async (browser, route, file, password = 'corpus-open') => {
  const { context, page } = await open(browser, route);
  try {
    await page.locator('input[type=file]').first().setInputFiles(file);
    if (route === '/protect') {
      await page.getByRole('textbox', { name: 'Set password', exact: true }).fill('corpus-new');
      await page.getByRole('textbox', { name: 'Confirm Password', exact: true }).fill('corpus-new');
    }
    const run = page.locator('button[data-run]:visible').first();
    const alert = page.getByRole('alert');
    await Promise.race([run.and(page.locator(':enabled')).waitFor({ timeout: 20_000 }), alert.first().waitFor({ timeout: 20_000 })]);
    if (route === '/unlock') {
      // The password box shows once the screen has checked the lock.
      const box = page.locator('input[type=password]:visible').first();
      await box.waitFor({ timeout: 3000 }).catch(() => {});
      if (await box.count()) await box.fill(password);
    }
    if (!(await run.isEnabled())) return { saved: false, alert: await alert.first().innerText().catch(() => '') };
    const download = page.waitForEvent('download', { timeout: 45_000 }).then(() => true).catch(() => false);
    await run.click();
    const saved = await Promise.race([download, alert.first().waitFor({ timeout: 45_000 }).then(() => false)]);
    return { saved, alert: saved ? '' : await alert.first().innerText().catch(() => '') };
  } finally { await context.close(); }
};

/** Two photos put into a PDF come back out of `route`'s ZIP as the same bytes. */
const keepsOriginalJpegs = async (browser, route, action, choose) => {
  const photos = await Promise.all(['wide', 'tall'].map((name) => fs.readFile(path.join(root, `tests/fixtures/photos/${name}.jpg`))));
  const doc = await PDFDocument.create();
  for (const photo of photos) {
    const image = await doc.embedJpg(photo);
    doc.addPage([300, 300]).drawImage(image, { x: 10, y: 10, width: image.width * 4, height: image.height * 4 });
  }
  const file = path.join(os.tmpdir(), `pdfchef-photos-${process.pid}.pdf`);
  await fs.writeFile(file, await doc.save());
  const { context, page } = await open(browser, route);
  try {
    await page.locator('input[type=file]').first().setInputFiles(file);
    if (choose) await choose(page);
    const run = page.locator('button[data-run]:visible', { hasText: action }).first();
    await run.and(page.locator(':enabled')).waitFor({ timeout: 30_000 });
    const download = page.waitForEvent('download', { timeout: 30_000 });
    await run.click();
    const zip = await JSZip.loadAsync(await fs.readFile(await (await download).path()), { checkCRC32: true });
    const names = Object.keys(zip.files).sort();
    assert.deepEqual(names.map((name) => name.slice(name.lastIndexOf('.'))), ['.jpg', '.jpg'], `saved ${names.join(', ')}`);
    if (route === '/extract-images') assert.deepEqual(names, ['image-01-pages-1.jpg', 'image-02-pages-2.jpg']);
    const saved = await Promise.all(names.map((name) => zip.file(name).async('nodebuffer')));
    saved.forEach((bytes, index) => assert.ok(bytes.equals(photos[index]), `${names[index]} is not the original JPEG (${bytes.length} bytes, original ${photos[index].length})`));
    const opened = await page.evaluate(async (files) => Promise.all(files.map(async (base64) => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: 'image/jpeg' }));
      return [bitmap.width, bitmap.height];
    })), saved.map((bytes) => bytes.toString('base64')));
    assert.deepEqual(opened, [[40, 20], [20, 40]]);
  } finally {
    await context.close();
    await fs.rm(file, { force: true });
  }
};

const checks = {
  /**
   * A file locked by a security handler other than the standard password one (enc-unknown-filter):
   * no password opens it, and Protect showed its generic line. It is now a file that could not be read.
   */
  async 'unknown-security-handler'(browser) {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    const text = Buffer.from(await doc.save({ useObjectStreams: false })).toString('latin1');
    const locked = text.replace(/trailer\s*<</, `trailer\n<< /Encrypt << /Filter /AcmeSecure /V 1 /R 2 /Length 40 /P -4 /O <${'00'.repeat(32)}> /U <${'00'.repeat(32)}> >> /ID [<${'00'.repeat(16)}> <${'00'.repeat(16)}>]`);
    const file = path.join(os.tmpdir(), `pdfchef-acme-lock-${process.pid}.pdf`);
    await fs.writeFile(file, Buffer.from(locked, 'latin1'));
    try {
      const { saved, alert } = await runQpdfTool(browser, '/protect', file);
      assert.equal(saved, false, 'saved');
      assert.match(alert, /could not be read/, `Protect said "${alert}"`);
    } finally {
      await fs.rm(file, { force: true });
    }
  },

  /**
   * PDF to Word called every file with no readable words a scan, in English in every language:
   * also damaged files whose pages PDF.js could not read (delobj-*-page). A damaged file now gets
   * the damaged-file message the other tools use; a scan keeps its refusal.
   */
  async 'pdf-to-word-damaged-not-scan'(browser) {
    const doc = await PDFDocument.load(await fs.readFile(corpus('plain-6p')), { updateMetadata: false });
    const text = Buffer.from(await doc.save({ useObjectStreams: false })).toString('latin1');
    const page = [...text.matchAll(/\n(\d+) 0 obj([\s\S]*?)endobj/g)].find((m) => /\/Type\s*\/Page\b(?!s)/.test(m[0]));
    const damaged = path.join(os.tmpdir(), `pdfchef-delobj-page-${process.pid}.pdf`);
    await fs.writeFile(damaged, Buffer.from(text.slice(0, page.index) + text.slice(page.index + page[0].length), 'latin1'));
    try {
      for (const [file, words] of [[damaged, /could not be read/], [corpus('scanned-2p'), /is a scan/]]) {
        const { context, page: tab } = await open(browser, '/pdf-to-word');
        try {
          await tab.locator('input[type=file]').first().setInputFiles(file);
          const run = tab.locator('button[data-run]:visible').first();
          await run.and(tab.locator(':enabled')).waitFor({ timeout: 30_000 });
          await run.click();
          const alert = tab.getByRole('alert').first();
          await alert.waitFor({ timeout: 30_000 });
          assert.match(await alert.innerText(), words, path.basename(file));
        } finally { await context.close(); }
      }
    } finally {
      await fs.rm(damaged, { force: true });
    }
  },

  /**
   * Extract Images decoded every photo and encoded it again as PNG, all held in memory before
   * zipping: a 279 MB photo PDF made a 1.78 GB ZIP. A plain JPEG is now saved as its original
   * bytes (.jpg), and the browser still opens it at its own size.
   */
  async 'extract-images-keeps-jpeg'(browser) {
    await keepsOriginalJpegs(browser, '/extract-images', 'Download all images');
  },

  /** PDF to Image's stored pictures are the same originals, not drawn and encoded again. */
  async 'pdf-to-jpg-keeps-jpeg'(browser) {
    await keepsOriginalJpegs(browser, '/pdf-to-jpg', 'Download selected', (page) => page.getByText('Images (2)', { exact: true }).first().click());
  },

  /** Compare: a file that does not open is named under its own box, and stays there when the other box is filled. */
  async 'compare-open-errors'(browser) {
    const { context, page } = await open(browser, '/compare');
    try {
      const inputs = page.locator('input[type=file]');
      const boxes = page.locator('.tk-compare-pickers > section');
      await inputs.nth(0).setInputFiles(corpus('locked-user-aes256'));
      const first = boxes.nth(0).locator('.tk-drop-error');
      await first.waitFor();
      assert.match(await first.innerText(), /password-protected/);
      assert.equal(await boxes.nth(1).locator('.tk-drop-error').count(), 0, 'the error is shown under Document B too');
      await inputs.nth(1).setInputFiles(corpus('plain-6p'));
      await page.getByText('Document B ready.', { exact: true }).waitFor();
      assert.equal(await first.count(), 1, 'choosing Document B removed the reason Document A was refused');
      assert.equal(await boxes.nth(1).locator('.tk-drop-error').count(), 0);
    } finally { await context.close(); }
  },

  /** Rotate, Reorder and Delete Pages announce why a file cannot be shown, as the other page grids do. */
  async 'grid-errors-announced'(browser) {
    for (const route of ['/rotate', '/reorder', '/delete-pages']) {
      for (const [file, words] of [['locked-user-aes256', /password-protected/], ['corrupt-truncated', /could not be read|not a PDF/]]) {
        const { context, page } = await open(browser, route);
        try {
          await page.locator('input[type=file]').first().setInputFiles(corpus(file));
          await page.getByText(words).first().waitFor();
          const alert = page.getByRole('alert').filter({ hasText: words });
          assert.equal(await alert.count(), 1, `${route} ${file}: the message is not announced`);
        } finally { await context.close(); }
      }
    }
  },

  /** Read PDF announces "Couldn't open PDF" for a damaged file, one that is not a PDF, and one with no pages. */
  async 'reader-error-announced'(browser) {
    for (const [file, words] of [['corrupt-truncated', /could not be read/], ['html-named-pdf', /not a PDF/], ['zero-pages', /has no pages/]]) {
      const { context, page } = await open(browser, '/view');
      try {
        await page.locator('input[type=file]').first().setInputFiles(corpus(file));
        await page.getByRole('heading', { name: /open PDF/ }).waitFor({ timeout: 15_000 });
        assert.equal(await page.getByRole('alert').filter({ hasText: words }).count(), 1, `${file}: the message is not announced`);
      } finally { await context.close(); }
    }
  },

  /** Edit PDF refuses a PDF with no pages instead of opening an empty editor that saves a blank page. */
  async 'edit-zero-pages'(browser) {
    const { context, page } = await open(browser, '/edit');
    try {
      await page.locator('input[type=file]').first().setInputFiles(corpus('zero-pages'));
      await page.getByText(/has no pages/).first().waitFor({ timeout: 15_000 });
      assert.equal(await page.getByRole('button', { name: 'Save', exact: true }).count(), 0, 'the editor opened anyway');
    } finally { await context.close(); }
  },

  /** Compress says a PDF with no pages has none, with Compress off, instead of "Already as small as it gets". */
  async 'compress-zero-pages'(browser) {
    const { context, page } = await open(browser, '/compress');
    try {
      await page.locator('input[type=file]').first().setInputFiles(corpus('zero-pages'));
      await page.getByRole('alert').filter({ hasText: /has no pages/ }).waitFor({ timeout: 15_000 });
      assert.ok(await page.locator('button[data-run]:visible').first().isDisabled(), 'Compress is still on');
    } finally { await context.close(); }
  },

  /** Sign PDF says a PDF with no pages has none, instead of "Unlock password-protected files first". */
  async 'sign-zero-pages'(browser) {
    const { context, page } = await open(browser, '/sign');
    try {
      await page.locator('input[type=file]').first().setInputFiles(corpus('zero-pages'));
      await page.getByText(/has no pages/).first().waitFor({ timeout: 15_000 });
      assert.equal(await page.getByText(/password-protected/).count(), 0, 'it still blames a password');
    } finally { await context.close(); }
  },

  /**
   * Protect and Unlock save a file with wrong xref offsets, which every reader opens, instead of
   * refusing it; a file with no /Root, which Read PDF cannot open either, is called damaged with
   * the way to Repair PDF, not a password problem.
   */
  async 'qpdf-damaged-files'(browser) {
    for (const route of ['/protect', '/unlock']) {
      for (const file of ['corrupt-bad-xref', 'corrupt-no-root']) {
        const { context, page } = await open(browser, route);
        try {
          await page.locator('input[type=file]').first().setInputFiles(corpus(file));
          if (route === '/protect') {
            await page.getByRole('textbox', { name: 'Set password', exact: true }).fill('corpus-new');
            await page.getByRole('textbox', { name: 'Confirm Password', exact: true }).fill('corpus-new');
          } else {
            await page.waitForTimeout(1500);
            const box = page.locator('input[type=password]:visible').first();
            if (await box.count()) await box.fill('corpus-open');
            // Unlock names a file it cannot read as soon as it is chosen (review C-20).
            if (file === 'corrupt-no-root') {
              await page.getByRole('alert').filter({ hasText: /could not be read.*Repair PDF/ }).waitFor({ timeout: 30_000 });
              continue;
            }
          }
          const run = page.locator('button[data-run]:visible').first();
          await run.and(page.locator(':enabled')).waitFor({ timeout: 15_000 });
          if (file === 'corrupt-bad-xref') {
            const download = page.waitForEvent('download', { timeout: 30_000 });
            await run.click();
            await download;
          } else {
            await run.click();
            await page.getByRole('alert').filter({ hasText: /could not be read.*Repair PDF/ }).waitFor({ timeout: 30_000 });
          }
        } catch (error) {
          throw new Error(`${route} ${file}: ${error.message.split('\n')[0]}`);
        } finally { await context.close(); }
      }
    }
  },

  /** Unlock says a damaged file or one that is not a PDF is that, instead of "Check password and try again". */
  async 'unlock-damaged-message'(browser) {
    for (const [file, words] of [['corrupt-truncated', /could not be read/], ['html-named-pdf', /not a PDF/]]) {
      const { context, page } = await open(browser, '/unlock');
      try {
        await page.locator('input[type=file]').first().setInputFiles(corpus(file));
        // Either the file is named unreadable as soon as it is chosen (review C-20), or after a try.
        const alert = page.getByRole('alert').filter({ hasText: words });
        const box = page.locator('input[type=password]:visible').first();
        await alert.or(box).first().waitFor({ timeout: 15_000 });
        if (!(await alert.count())) {
          await box.fill('corpus-open');
          await page.locator('button[data-run]:visible').first().click();
        }
        await alert.waitFor({ timeout: 15_000 });
      } catch (error) {
        throw new Error(`${file}: ${error.message.split('\n')[0]}`);
      } finally { await context.close(); }
    }
  },

  /** Flatten saves a form with an empty signature field instead of "answers could not be locked". */
  async 'flatten-empty-signature'(browser) {
    const { context, page } = await open(browser, '/flatten');
    try {
      await page.locator('input[type=file]').first().setInputFiles(corpus('form-acroform'));
      const run = page.locator('button[data-run]:visible').first();
      await run.and(page.locator(':enabled')).waitFor({ timeout: 15_000 });
      const download = page.waitForEvent('download', { timeout: 30_000 });
      await run.click();
      await download;
    } finally { await context.close(); }
  },

  /** The page-grid tools and PDF to Image say a PDF with no pages has none, instead of an empty grid. */
  async 'grids-zero-pages'(browser) {
    for (const route of ['/rotate', '/reorder', '/delete-pages', '/remove-blank-pages', '/pdf-to-jpg']) {
      const { context, page } = await open(browser, route);
      try {
        await page.locator('input[type=file]').first().setInputFiles(corpus('zero-pages'));
        await page.getByText(/has no pages/).first().waitFor({ timeout: 15_000 });
      } catch (error) {
        throw new Error(`${route}: ${error.message.split('\n')[0]}`);
      } finally { await context.close(); }
    }
  },

  /** Page Numbers says a PDF with no pages has none, not "you can still add page numbers". */
  async 'page-numbers-zero-pages'(browser) {
    const { context, page } = await open(browser, '/page-numbers');
    try {
      await page.locator('input[type=file]').first().setInputFiles(corpus('zero-pages'));
      await page.getByRole('alert').filter({ hasText: /has no pages/ }).waitFor({ timeout: 15_000 });
    } finally { await context.close(); }
  },

  /** PDF to Word names a page whose stream is damaged as a file that could not be read, not with the decoder's words. */
  async 'word-damaged-stream'(browser) {
    const { context, page } = await open(browser, '/pdf-to-word');
    try {
      await page.locator('input[type=file]').first().setInputFiles(corpus('corrupt-bad-stream'));
      const run = page.locator('button[data-run]:visible').first();
      await run.and(page.locator(':enabled')).waitFor({ timeout: 15_000 });
      await run.click();
      await page.getByText(/could not be read/).first().waitFor({ timeout: 30_000 });
      assert.equal(await page.getByText(/flate stream/).count(), 0, 'the decoder message is still shown');
    } finally { await context.close(); }
  },

  /** Compare says a PDF with no pages has none, and names the file whose page stream is damaged. */
  async 'compare-messages'(browser) {
    const { context, page } = await open(browser, '/compare');
    try {
      const inputs = page.locator('input[type=file]');
      await inputs.nth(0).setInputFiles(corpus('zero-pages'));
      await page.getByText(/has no pages/).first().waitFor({ timeout: 15_000 });
    } finally { await context.close(); }
    const second = await open(browser, '/compare');
    try {
      const inputs = second.page.locator('input[type=file]');
      await inputs.nth(0).setInputFiles(corpus('corrupt-bad-stream'));
      await inputs.nth(1).setInputFiles(corpus('plain-6p'));
      const run = second.page.getByRole('button', { name: 'Save the summary' });
      await run.and(second.page.locator(':enabled')).waitFor({ timeout: 15_000 });
      await run.click();
      await second.page.getByText(/corrupt-bad-stream\.pdf could not be read/).first().waitFor({ timeout: 30_000 });
    } finally { await second.context.close(); }
  },

  /** Extract Images says a PDF with no pages has none, not that it has no pictures. */
  async 'extract-images-zero-pages'(browser) {
    const { context, page } = await open(browser, '/extract-images');
    try {
      await page.locator('input[type=file]').first().setInputFiles(corpus('zero-pages'));
      const run = page.locator('button[data-run]:visible').first();
      await run.and(page.locator(':enabled')).waitFor({ timeout: 15_000 }).then(() => run.click()).catch(() => {});
      await page.getByText(/has no pages/).first().waitFor({ timeout: 20_000 });
    } finally { await context.close(); }
  },
  /**
   * Static XFA (Conductor decision, Dec 2026): Merge, Split and Extract keep the form's normal fields
   * and their values and leave the XFA layer out, and every page draws as it did. They refused it before.
   */
  async 'xfa-static-kept'(browser) {
    const source = await fs.readFile(corpus('form-xfa-static'));
    const [[original], [plain]] = await Promise.all([drawPages(browser, [source]), drawPages(browser, [await fs.readFile(corpus('plain-6p'))])]);
    for (const tool of xfaTools) {
      const { alert, pdfs } = await runPageTool(browser, tool, 'form-xfa-static');
      assert.equal(alert, undefined, `${tool.route}: refused with "${alert}"`);
      assert.ok(pdfs.length, `${tool.route}: nothing saved`);
      const drawn = (await drawPages(browser, pdfs)).flat();
      const expected = tool.route === '/merge' ? [...original, ...plain] : original;
      assert.equal(drawn.length, expected.length, `${tool.route}: ${drawn.length} pages saved`);
      drawn.forEach((page, index) => {
        assert.equal(page.words, expected[index].words, `${tool.route}: page ${index + 1} words changed: ${JSON.stringify(page.words)} vs ${JSON.stringify(expected[index].words)}`);
        assert.equal(page.pixels, expected[index].pixels, `${tool.route}: page ${index + 1} draws differently`);
      });
      const saved = await PDFDocument.load(pdfs[0]);
      const form = saved.catalog.lookup(PDFName.of('AcroForm'), PDFDict);
      assert.equal(form.has(PDFName.of('XFA')), false, `${tool.route}: the XFA layer is still there`);
      assert.equal(saved.catalog.has(PDFName.of('NeedsRendering')), false);
      assert.equal(saved.getForm().getTextField('form1[0].Page1[0].Name[0]').getText(), 'Ravi Kulkarni', `${tool.route}: the field value changed`);
    }
  },

  /** Dynamic XFA, whose pages only say "Please wait..." without it, is still refused with the same message. */
  async 'xfa-dynamic-refused'(browser) {
    for (const tool of xfaTools) {
      const { alert, pdfs } = await runPageTool(browser, tool, 'form-xfa-dynamic');
      assert.equal(pdfs.length, 0, `${tool.route}: saved a dynamic XFA form`);
      assert.match(alert ?? '', /uses XFA forms\. Export a standard PDF copy/, `${tool.route}: no XFA message`);
    }
  },
  /**
   * The Protect and Unlock repair saves pdf-lib's clean copy of a file qpdf stops on only when it
   * shows the same pages. Each "stale-" file hides an old copy of one object that pdf-lib reads:
   * other words, the same words with another drawing, an old form-field value, a faint grey box,
   * a scanned page with one character changed. All are refused; the honest files with the same
   * damage still save, including one whose drawing varies between drawings, run several times
   * (reviews pdfchef-correctness-1 finding 1, pdfchef-followups-1 must-fix 1, pdfchef-followups-3
   * must-fix 1). Fixtures: tests/fixtures/pdf-repair/README.md.
   */
  async 'qpdf-repair-guard'(browser) {
    const problems = [];
    for (const route of ['/protect', '/unlock']) {
      for (const name of ['honest-plain', 'honest-form']) {
        const { saved, alert } = await runQpdfTool(browser, route, repair(name));
        if (!saved) problems.push(`${route} ${name}: not saved ("${alert}")`);
      }
      // pdf.js draws this honest page a few pixels differently from one time to the next, so it
      // runs several times: an exact comparison refused it in some runs (review pdfchef-followups-2).
      for (let run = 1; run <= VARYING_RUNS; run += 1) {
        const { saved, alert } = await runQpdfTool(browser, route, repair('honest-varying'));
        if (!saved) problems.push(`${route} honest-varying run ${run}: not saved ("${alert}")`);
      }
      // The last four differ from the live page by a few pixels a few levels apart: a drawing
      // tolerance of 16 levels saved them (review pdfchef-followups-3).
      for (const name of [
        'stale-words', 'stale-drawing', 'stale-field',
        'stale-faint-box', 'stale-scan-comma-dot', 'stale-scan-digit-10pt', 'stale-scan-digit-9pt',
      ]) {
        const { saved, alert } = await runQpdfTool(browser, route, repair(name));
        if (saved) problems.push(`${route} ${name}: saved the stale copy`);
        else if (!/could not be read/.test(alert)) problems.push(`${route} ${name}: "${alert}"`);
      }
    }
    assert.ok(!problems.length, problems.join('; '));
  },

  /**
   * A damaged locked file: the right password gives "could not be read", a wrong one "Check
   * password". A damaged owner-only file is "could not be read" in Unlock and Protect, not a
   * password problem that sends the reader in a circle (review pdfchef-correctness-1, finding 3).
   */
  async 'qpdf-damaged-locked-messages'(browser) {
    for (const [route, name, password, words] of [
      ['/unlock', 'locked-bad-xref', 'corpus-open', /could not be read/],
      ['/unlock', 'locked-bad-xref', 'not-the-password', /Check password/],
      ['/unlock', 'owner-only-bad-xref', 'corpus-open', /could not be read/],
      ['/protect', 'owner-only-bad-xref', '', /could not be read/],
    ]) {
      const { saved, alert } = await runQpdfTool(browser, route, repair(name), password);
      assert.equal(saved, false, `${route} ${name}: saved`);
      assert.match(alert, words, `${route} ${name} ${password}`);
    }
  },
};

const browser = await chromium.launch();
const failed = [];
try {
  for (const [name, check] of Object.entries(checks)) {
    if (only.length && !only.includes(name)) continue;
    try {
      await check(browser);
      console.log(`PASS ${name}`);
    } catch (error) {
      failed.push(name);
      console.log(`FAIL ${name}: ${error.message.split('\n')[0]}`);
    }
  }
} finally {
  await browser.close();
}
if (failed.length) {
  console.log(`${failed.length} failed: ${failed.join(', ')}`);
  process.exit(1);
}
console.log('All corpus regression checks pass.');
