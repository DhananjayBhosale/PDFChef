// Every PDF.js worker the app starts is ended again once no document needs it, and documents
// share one worker instead of starting one each. Counts the pdf.worker Web Workers made and
// terminated across open, abort, not-a-PDF, locked, wrong-password, editor and compare paths,
// all in one page load (client-side navigation only), then waits out the 30 s idle time.
// It also counts open PDF.js documents (each open asks the worker for a document, each close
// ends it), and checks that Header & Footer and Extract Text on a password PDF close theirs.
//
//   npm run build && npm run preview -- --port 4173 --strictPort --host 127.0.0.1
//   PDF_CHEF_URL=http://127.0.0.1:4173 npm run test:browser:worker-lease
//
// QA files only: the 48-page PDF is made here with pdf-lib; the locked file is tests/fixtures/ui/locked.pdf.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { root } from './lib/tool-ui.mjs';

const origin = process.env.PDF_CHEF_URL || 'http://127.0.0.1:4173';
const IDLE_WAIT_MS = 36_000;

const pdf = await PDFDocument.create();
const font = await pdf.embedFont(StandardFonts.Helvetica);
for (let n = 1; n <= 48; n += 1) pdf.addPage([300, 420]).drawText(`QA page ${n}`, { x: 24, y: 370, size: 16, font });
const pages48 = { name: 'pages-48.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) };
const notPdf = { name: 'not-a-pdf.pdf', mimeType: 'application/pdf', buffer: Buffer.from('This is plain text, not a PDF.\n'.repeat(40)) };
const locked = { name: 'locked.pdf', mimeType: 'application/pdf', buffer: readFileSync(resolve(root, 'tests/fixtures/ui/locked.pdf')) };
const qa = { name: 'qa-sample.pdf', mimeType: 'application/pdf', buffer: readFileSync(resolve(root, 'qa-sample.pdf')) };

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
await context.route('**/*', (route) => (route.request().url().startsWith(origin) ? route.continue() : route.abort()));
await context.addInitScript(() => {
  localStorage.setItem('pdfchef.locale.v1', 'en-US');
  localStorage.setItem('pdfchef.workspace.settings.v1', JSON.stringify({ onboardingComplete: true, keepLocalHistory: false, autoDownload: false, confirmLargeJobs: false }));
  sessionStorage.setItem('pdfchef.mobile-app-welcome.dismissed.v1', 'true');
  window.__pdfWorkers = { made: 0, ended: 0 };
  window.__pdfDocs = { opened: 0, closed: 0 };
  const Native = window.Worker;
  window.Worker = class extends Native {
    constructor(url, options) {
      super(url, options);
      this.__pdf = /pdf\.worker/i.test(String(url));
      if (this.__pdf) window.__pdfWorkers.made += 1;
    }
    terminate() {
      if (this.__pdf) window.__pdfWorkers.ended += 1;
      return super.terminate();
    }
    postMessage(message, transfer) {
      if (this.__pdf && message && typeof message === 'object') {
        if (message.action === 'GetDocRequest') window.__pdfDocs.opened += 1;
        if (message.action === 'Terminate') window.__pdfDocs.closed += 1;
      }
      return super.postMessage(message, transfer);
    }
  };
});

const page = await context.newPage();
page.setDefaultTimeout(30_000);
const pageErrors = [];
page.on('pageerror', (error) => pageErrors.push(String(error)));
const counts = () => page.evaluate(() => ({ ...window.__pdfWorkers, openDocs: window.__pdfDocs.opened - window.__pdfDocs.closed }));
const openDocs = () => page.evaluate(() => window.__pdfDocs.opened - window.__pdfDocs.closed);
const go = async (route) => {
  await page.evaluate((to) => { window.history.pushState({}, '', to); window.dispatchEvent(new PopStateEvent('popstate')); }, route);
  await page.waitForFunction((to) => location.pathname === to, route);
  await page.waitForTimeout(400);
};
const choose = async (file) => {
  const input = page.locator('input[type=file]').first();
  await input.waitFor({ state: 'attached' });
  await input.setInputFiles(file);
};

const failures = [];
// A screen that opens a PDF must close it again once it is left: the open-document count on
// Home after the screen equals the count on Home before it.
// The count is read once it has held for 1.5 s: a document from an earlier step that closes late
// must not cancel out one this screen leaves open.
const settledDocs = async () => {
  let last = await openDocs();
  let since = Date.now();
  for (const end = Date.now() + 15_000; Date.now() < end && Date.now() - since < 1500;) {
    await page.waitForTimeout(250);
    const now = await openDocs();
    if (now !== last) { last = now; since = Date.now(); }
  }
  return last;
};
const leavesNoDocumentOpen = async (name, visit) => {
  await go('/');
  const before = await settledDocs();
  await visit();
  await go('/');
  const after = await settledDocs();
  console.log(`${name}: open documents on Home before ${before}, after ${after}`);
  if (after > before) failures.push(`${name} left ${after - before} PDF document(s) open`);
};

const steps = {
  async rotateToTheEnd() {
    await go('/rotate'); await choose(pages48);
    await page.waitForFunction(() => document.querySelectorAll('main .tk-peekbox img').length >= 48, null, { timeout: 120_000 });
  },
  async splitLeftMidDraw() {
    await go('/split'); await choose(pages48);
    await page.waitForTimeout(250);
    await go('/delete-pages');
  },
  async deleteNotAPdf() {
    await go('/delete-pages'); await choose(notPdf);
    await page.waitForTimeout(2500);
  },
  async readLockedWrongThenRight() {
    await go('/view'); await choose(locked);
    const field = page.locator('input[type=password]').first();
    await field.waitFor();
    await field.fill('wrong-password');
    await field.press('Enter');
    await page.waitForTimeout(2500);
    await field.fill('pdfchef-qa');
    await field.press('Enter');
    await page.waitForTimeout(3500);
  },
  async unlockProbe() {
    await go('/unlock'); await choose(locked);
    await page.waitForTimeout(2500);
  },
  async editor() {
    await go('/edit'); await choose(qa);
    await page.waitForTimeout(5000);
  },
  async cropLocked() {
    await go('/crop'); await choose(locked);
    await page.waitForTimeout(2500);
  },
  async headerFooterReleases() {
    await leavesNoDocumentOpen('Header & Footer', async () => {
      await go('/header-footer'); await choose(pages48);
      await page.waitForTimeout(2500);
    });
  },
  async extractTextLockedReleases() {
    await leavesNoDocumentOpen('Extract Text on a password PDF', async () => {
      // Read keeps the locked PDF from the step above open, so its picker shows only when it does not.
      await go('/view');
      const picker = page.locator('input[type=file]');
      const tools = page.getByRole('button', { name: 'Tools', exact: true });
      const field = page.locator('input[type=password]').first();
      // Wait for the screen to show its picker, its password box or the open PDF before asking which.
      await picker.or(tools).or(field).first().waitFor({ state: 'attached' });
      if (await picker.count()) await picker.first().setInputFiles(locked);
      if (await field.waitFor({ timeout: 5000 }).then(() => true, () => false)) {
        await field.fill('pdfchef-qa');
        await field.press('Enter');
      }
      await page.getByRole('button', { name: 'Tools', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Extract text' }).click();
      await page.waitForFunction(() => location.pathname === '/ocr');
      await page.getByRole('button', { name: /Copy all/ }).first().waitFor({ timeout: 60_000 });
    });
  },
  async extractTextLeftWhilePicturesDraw() {
    // Extract Text draws its cards' pictures after the words are in: leaving then must not reopen
    // the PDF for the next picture.
    await leavesNoDocumentOpen('Extract Text left while its pictures draw', async () => {
      await go('/ocr'); await choose(pages48);
      // Only a leave while pictures are still to come checks anything, so the page itself leaves the
      // moment the words are in: a fast computer draws all pictures before a script could.
      const drawn = await (await page.waitForFunction(() => {
        const ready = [...document.querySelectorAll('main button')].some((button) => /Copy all/.test(`${button.textContent} ${button.ariaLabel ?? ''}`));
        if (!ready) return null;
        const count = document.querySelectorAll('main img[src^="blob:"]').length;
        window.history.pushState({}, '', '/');
        window.dispatchEvent(new PopStateEvent('popstate'));
        return { count };
      }, null, { timeout: 60_000 })).evaluate((left) => left.count);
      if (drawn >= 12) failures.push(`Extract Text left while its pictures draw: all ${drawn} pictures were drawn before leaving, so nothing was checked`);
    });
  },
  async compareTwo() {
    await go('/compare');
    const inputs = page.locator('input[type=file]');
    await inputs.first().waitFor({ state: 'attached' });
    await inputs.nth(0).setInputFiles(qa);
    if (await inputs.count() > 1) await inputs.nth(1).setInputFiles(pages48);
    await page.waitForTimeout(4000);
  },
};

try {
  await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(800);
  for (const [name, run] of Object.entries(steps)) {
    try {
      await run();
    } catch (error) {
      failures.push(`${name}: ${String(error).split('\n')[0]}`);
    }
    console.log(`${name}: ${JSON.stringify(await counts())}`);
  }
  await go('/');
  await page.waitForTimeout(IDLE_WAIT_MS);
  const end = await counts();
  console.log(`after ${IDLE_WAIT_MS / 1000} s on Home: ${JSON.stringify(end)}`);
  if (end.made < 1) failures.push('no PDF.js worker was started, so the check did not run');
  if (end.made > 2) failures.push(`${end.made} workers were started for 10 screens; documents should share one`);
  if (end.made !== end.ended) failures.push(`${end.made - end.ended} worker(s) still alive after the idle time`);
  if (pageErrors.length) failures.push(`page errors: ${pageErrors.slice(0, 3).join(' || ')}`);
} finally {
  await browser.close();
}

if (failures.length) {
  console.error(`FAIL\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log('PASS: documents share one PDF.js worker, and it ends after the idle time');
