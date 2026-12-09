// Regression checks for the failures the real-world corpus run found (scripts/pdf-corpus/run-tools.mjs).
// Each check uses the corpus files in tests/fixtures/pdf-corpus/ and fails on the code before its fix.
//
//   npm run build && npm run preview -- --port 4173 --strictPort --host 127.0.0.1
//   PDF_CHEF_URL=http://127.0.0.1:4173 npm run test:browser:corpus-regressions [-- --only compare-open-errors]
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright';
import { root, newContext } from './lib/tool-ui.mjs';

const baseUrl = process.env.PDF_CHEF_URL || 'http://127.0.0.1:4173';
const corpus = (name) => path.join(root, 'tests/fixtures/pdf-corpus', `${name}.pdf`);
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

const checks = {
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
        const box = page.locator('input[type=password]:visible').first();
        await box.waitFor({ timeout: 15_000 });
        await box.fill('corpus-open');
        await page.locator('button[data-run]:visible').first().click();
        await page.getByRole('alert').filter({ hasText: words }).waitFor({ timeout: 15_000 });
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
