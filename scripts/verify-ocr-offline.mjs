// After one visit, Extract Text reads a scan with no network: the offline copy holds the OCR engine
// this browser picks, and neither the two other engines nor the site-only files.
//
//   npm run build && npm run preview -- --port 4173 --strictPort --host 127.0.0.1
//   PDF_CHEF_URL=http://127.0.0.1:4173 npm run test:browser:ocr-offline
//
// QA file only: tests/fixtures/pdf-corpus/scanned-2p.pdf.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { closeEditor, openSlot, root } from './lib/tool-ui.mjs';

const origin = process.env.PDF_CHEF_URL || 'http://127.0.0.1:4173';
const browser = await chromium.launch();
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addInitScript(() => {
    localStorage.setItem('pdfchef.locale.v1', 'en-US');
    localStorage.setItem('pdfchef.workspace.settings.v1', JSON.stringify({ onboardingComplete: true, keepLocalHistory: false, autoDownload: false, confirmLargeJobs: false }));
    sessionStorage.setItem('pdfchef.mobile-app-welcome.dismissed.v1', 'true');
  });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  await page.goto(`${origin}/`);
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated', undefined, { timeout: 120_000 });
  const stored = await page.evaluate(async () => {
    const cache = await caches.open((await caches.keys()).find((name) => name.startsWith('pdf-chef-shell-')));
    const files = await Promise.all((await cache.keys()).map(async (request) => [new URL(request.url).pathname, (await (await cache.match(request)).arrayBuffer()).byteLength]));
    return { paths: files.map(([path]) => path), bytes: files.reduce((sum, [, bytes]) => sum + bytes, 0) };
  });
  console.log(`Offline copy: ${stored.paths.length} files, ${(stored.bytes / 1e6).toFixed(1)} MB`);

  await context.setOffline(true);
  await page.goto(`${origin}/ocr`, { waitUntil: 'domcontentloaded' });
  const scanned = page.getByRole('radio', { name: /^Scanned/ }).first();
  const modeSlot = page.getByRole('button', { name: /^How should we read this PDF/ });
  await scanned.or(modeSlot).first().waitFor();
  if (!(await scanned.isVisible())) await openSlot(page, /^How should we read this PDF/);
  await scanned.evaluate((input) => input.click());
  await closeEditor(page);
  await page.locator('input[type=file]').first().setInputFiles(resolve(root, 'tests/fixtures/pdf-corpus/scanned-2p.pdf'));
  await page.getByText(/^Showing \d+ pages?\.$/).first().waitFor();
  assert.ok(await page.getByRole('button', { name: /Copy all/ }).isVisible(), 'words were read from the scan');
  if (process.env.PDF_CHEF_SHOTS) await page.screenshot({ path: `${process.env.PDF_CHEF_SHOTS}/ocr-offline.png` });

  if (!process.env.PDF_CHEF_OCR_OFFLINE_ONLY_READ) {
    assert.equal(stored.paths.filter((path) => path.includes('/tesseract-core-')).length, 1, 'one OCR engine is kept');
    for (const path of ['/og-image.png', '/pdf-chef-logo-exact.png', '/robots.txt', '/sitemap.xml']) assert.ok(!stored.paths.includes(path), path);
  }
  console.log('PASS Extract Text reads a scan offline after one visit');
} finally {
  await browser.close();
}
