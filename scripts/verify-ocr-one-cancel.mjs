// U13: while Extract Text runs, exactly one Cancel is on screen (the progress line's), and it still
// cancels. The OCR engine's files are held back, so the job stays running while the screen is checked.
//
//   npm run build && npm run preview -- --port 4173 --strictPort --host 127.0.0.1
//   PDF_CHEF_URL=http://127.0.0.1:4173 npm run test:browser:ocr-one-cancel
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { closeEditor, newContext, openSlot, sizes } from './lib/tool-ui.mjs';

const origin = process.env.PDF_CHEF_URL || 'http://127.0.0.1:4173';
const output = process.env.PDF_CHEF_OCR_CANCEL_OUTPUT || 'output/ocr-one-cancel';
const checkedSizes = (process.env.PDF_CHEF_OCR_CANCEL_SIZES || '390x844,1440x900').split(',');
await mkdir(output, { recursive: true });

const pdf = await PDFDocument.create();
const font = await pdf.embedFont(StandardFonts.Helvetica);
pdf.addPage([300, 420]).drawText('Cancel check page', { x: 24, y: 370, size: 16, font });
const fixture = { name: 'cancel-check.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) };

const browser = await chromium.launch();
const checks = [];
try {
  for (const size of sizes.filter(({ key }) => checkedSizes.includes(key))) {
    const context = await newContext(browser, size);
    await context.route('**/*', (route) => (route.request().url().startsWith(origin) ? route.continue() : route.abort()));
    // Hold the OCR engine: the job starts and stays running until the check is done.
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    await context.route(/\/vendor\/tesseract\//, async (route) => { await held; await route.continue().catch(() => {}); });
    const page = await context.newPage();
    page.setDefaultTimeout(60_000);
    await page.goto(`${origin}/ocr`, { waitUntil: 'domcontentloaded' });

    // "Scanned pages", so the text PDF is read by OCR rather than from its text layer.
    const scanned = page.getByRole('radio', { name: 'Scanned pages', exact: true });
    const modeSlot = page.getByRole('button', { name: /^How should we read this PDF/ });
    await scanned.or(modeSlot).first().waitFor();
    if (!(await scanned.isVisible())) await openSlot(page, /^How should we read this PDF/);
    // The toggle's face sits over its radio input; a click on the input itself is what a tap on the face does.
    await scanned.evaluate((input) => input.click());
    await closeEditor(page);
    await page.locator('input[type=file]').first().setInputFiles(fixture);

    await page.getByRole('progressbar').first().waitFor();
    const cancels = page.getByRole('button', { name: /cancel/i });
    await page.screenshot({ path: `${output}/ocr-running-${size.key}.png` });
    const visible = [];
    for (const button of await cancels.all()) if (await button.isVisible()) visible.push((await button.getAttribute('aria-label')) || (await button.innerText()).trim());
    assert.deepEqual(visible, ['Cancel'], `${size.key}: one Cancel while extracting, saw ${JSON.stringify(visible)}`);
    // The header's file control waits for the job, as in the other tools.
    const change = page.locator('[data-tk-change]');
    assert.equal(await change.isDisabled(), true, `${size.key}: the header control is off while extracting`);
    checks.push(`${size.key}: exactly one Cancel while extracting; the header control is off`);

    await cancels.filter({ visible: true }).first().click();
    await page.getByText('Extraction canceled', { exact: false }).first().waitFor();
    assert.equal(await page.getByRole('progressbar').count(), 0, `${size.key}: the job stopped`);
    assert.equal(await change.isDisabled(), false, `${size.key}: the header control is back`);
    await page.screenshot({ path: `${output}/ocr-cancelled-${size.key}.png` });
    checks.push(`${size.key}: Cancel stops the extraction`);
    release();
    await context.close();
  }
  console.log(JSON.stringify({ status: 'PASS', checks }, null, 2));
} finally {
  await browser.close();
}
