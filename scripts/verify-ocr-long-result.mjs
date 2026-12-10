#!/usr/bin/env node
// Extract Text on a long text PDF: the result must not put every page card (its preview image and
// one positioned element per text line) on the screen at once. A 500-page file did that and froze a
// phone's WebView for minutes. The cards must still all be reachable by scrolling.
//   PDF_CHEF_URL=http://127.0.0.1:4173 node scripts/verify-ocr-long-result.mjs
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { chromium } from 'playwright';

const baseUrl = process.env.PDF_CHEF_URL || 'http://127.0.0.1:4173';
const PAGES = 300;
const LINES = 48;
const MAX_CARDS = 40;
const MAX_NODES = 60_000;

const makePdf = async () => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let p = 1; p <= PAGES; p += 1) {
    const page = pdf.addPage([612, 792]);
    for (let l = 0; l < LINES; l += 1) {
      page.drawText(`Page ${p} line ${l + 1}: the quick brown fox jumps over the lazy dog ${p * 100 + l}`, { x: 40, y: 760 - l * 15, size: 10, font });
    }
  }
  return Buffer.from(await pdf.save());
};

const failures = [];
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'en-US', serviceWorkers: 'block' });
await context.addInitScript(() => {
  localStorage.setItem('pdfchef.settings.v1', JSON.stringify({ onboardingComplete: true, keepLocalHistory: false, autoDownload: false, confirmLargeJobs: false }));
  sessionStorage.setItem('pdfchef.mobile-app-welcome.dismissed.v1', 'true');
});
const page = await context.newPage();
await page.goto(new URL('/ocr', baseUrl).toString());
const started = Date.now();
await page.locator('input[type=file]').first().setInputFiles({ name: 'long-text.pdf', mimeType: 'application/pdf', buffer: await makePdf() });
await page.locator('[data-peek-page="0"]').first().waitFor({ timeout: 300_000 });
await page.waitForTimeout(1500);
const seconds = ((Date.now() - started) / 1000).toFixed(1);
const cards = await page.locator('.tk-ocr [data-peek-page]').count();
const nodes = await page.evaluate(() => document.getElementsByTagName('*').length);
console.log(`${PAGES} pages read in ${seconds}s: ${cards} page cards and ${nodes} elements on screen`);
if (cards > MAX_CARDS) failures.push(`${cards} page cards drawn at once (at most ${MAX_CARDS})`);
if (nodes > MAX_NODES) failures.push(`${nodes} elements on screen (at most ${MAX_NODES})`);

// Every page is still there: scroll until the last card is drawn.
const last = page.locator(`.tk-ocr [data-peek-page="${PAGES - 1}"]`);
for (let i = 0; i < 200 && (await last.count()) === 0; i += 1) {
  await page.locator('.tk-ocr [data-peek-page]').last().scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
}
if ((await last.count()) === 0) failures.push(`page ${PAGES} never appeared after scrolling`);
else console.log(`page ${PAGES} reached by scrolling (${await page.locator('.tk-ocr [data-peek-page]').count()} cards drawn)`);

// Jump to page still shows the one page asked for.
await page.locator('.tk-ocr-jump select').selectOption(String(PAGES - 10));
await page.waitForTimeout(500);
const jumped = await page.locator('.tk-ocr [data-peek-page]').evaluateAll((els) => els.map((el) => el.getAttribute('data-peek-page')));
if (jumped.length !== 1 || jumped[0] !== String(PAGES - 11)) failures.push(`Jump to page ${PAGES - 10} showed ${jumped.join(',')}`);

await browser.close();
if (failures.length) {
  console.error(`\nOCR_LONG_RESULT: FAIL\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log('\nOCR_LONG_RESULT: PASS');
