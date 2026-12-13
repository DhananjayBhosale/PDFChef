// Extract Text in Normal PDF mode on a scan stamped with page numbers offers "Use OCR on this PDF"
// (12 Dec review, item 6). A text PDF does not get the offer.
//
//   npm run build && npm run preview -- --port 4173 --strictPort --host 127.0.0.1
//   PDF_CHEF_URL=http://127.0.0.1:4173 node scripts/verify-ocr-offer-stamped-scan.mjs
//
// QA files only: tests/fixtures/pdf-corpus/scanned-2p.pdf, stamped here with pdf-lib.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { root } from './lib/tool-ui.mjs';

const origin = process.env.PDF_CHEF_URL || 'http://127.0.0.1:4173';
const shots = process.env.PDF_CHEF_SHOTS || '';

const scan = await PDFDocument.load(readFileSync(resolve(root, 'tests/fixtures/pdf-corpus/scanned-2p.pdf')));
const stamped = await PDFDocument.create();
const font = await stamped.embedFont(StandardFonts.Helvetica);
for (let n = 1; n <= 6; n += 1) {
  const [page] = await stamped.copyPages(scan, [(n - 1) % scan.getPageCount()]);
  stamped.addPage(page);
  page.drawText(`Page ${n} of 6`, { x: 40, y: 20, size: 8, font });
}
const text = await PDFDocument.create();
// Its own font: a font belongs to the document it was embedded in.
const textFont = await text.embedFont(StandardFonts.Helvetica);
for (let n = 1; n <= 3; n += 1) {
  const page = text.addPage([595, 842]);
  for (let line = 0; line < 12; line += 1) page.drawText(`Page ${n}, line ${line + 1}: the committee reviewed the quarterly figures in full.`, { x: 40, y: 780 - line * 16, size: 11, font: textFont });
}
const files = {
  stamped: { name: 'stamped-scan.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await stamped.save()) },
  text: { name: 'text.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await text.save()) },
};

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
await context.route('**/*', (route) => (route.request().url().startsWith(origin) ? route.continue() : route.abort()));
await context.addInitScript(() => {
  localStorage.setItem('pdfchef.locale.v1', 'en-US');
  localStorage.setItem('pdfchef.workspace.settings.v1', JSON.stringify({ onboardingComplete: true, keepLocalHistory: false, autoDownload: false, confirmLargeJobs: false }));
  sessionStorage.setItem('pdfchef.mobile-app-welcome.dismissed.v1', 'true');
});

const failures = [];
const read = async (file) => {
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  try {
    await page.goto(`${origin}/ocr`, { waitUntil: 'domcontentloaded' });
    // Normal PDF, chosen here: a remembered "Scanned pages" would read with OCR and check nothing.
    await page.getByRole('radio', { name: 'Normal PDF', exact: true }).first().click();
    await page.locator('input[type=file]').first().setInputFiles(file);
    await page.getByText(/^Showing \d+ pages?\.$/).first().waitFor();
    const offer = await page.getByRole('button', { name: 'Use OCR on this PDF', exact: true }).isVisible();
    const words = await page.getByRole('button', { name: /Copy all/ }).isVisible();
    if (shots) await page.screenshot({ path: `${shots}/ocr-offer-${file.name.replace('.pdf', '')}.png` });
    return { offer, words };
  } finally {
    await page.close();
  }
};
try {
  const stampedResult = await read(files.stamped);
  console.log(`scan with page numbers: Use OCR offered ${stampedResult.offer}, its words kept (Copy all) ${stampedResult.words}`);
  if (!stampedResult.offer) failures.push('a scan with page numbers read as Normal PDF does not offer "Use OCR on this PDF"');
  const textResult = await read(files.text);
  console.log(`text PDF: Use OCR offered ${textResult.offer}`);
  if (textResult.offer) failures.push('a text PDF offers OCR');
} finally {
  await browser.close();
}
if (failures.length) {
  console.error(`FAIL\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log('PASS: a stamped scan offers OCR, a text PDF does not');
