/**
 * ₹ typed into text set in a standard PDF font (Helvetica, Times, Courier), which has no code for
 * it, is drawn with the face's metric-compatible stand-in and saved as typed.
 * Run against a built preview: PDF_CHEF_URL=http://127.0.0.1:4173 node scripts/verify-edit-pdf-rupee.mjs
 */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

const baseUrl = process.env.PDF_CHEF_URL || 'http://127.0.0.1:4173';
const out = process.env.PDF_CHEF_OUT;
const document = await PDFDocument.create();
const page = document.addPage([595, 842]);
const lines = [
  [StandardFonts.Helvetica, 'Amount due Rs 45,000.00', 700],
  [StandardFonts.TimesRomanBold, 'Total payable Rs 1,250', 600],
  [StandardFonts.Courier, 'Ref 0042 Rs 99', 500],
];
for (const [name, text, y] of lines) page.drawText(text, { x: 72, y, size: 16, font: await document.embedFont(name) });
const fixture = Buffer.from(await document.save());

const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const editor = await context.newPage();
  const errors = [];
  editor.on('pageerror', error => errors.push(error.message));
  await editor.addInitScript(() => localStorage.setItem('pdfchef.workspace.settings.v1', JSON.stringify({
    autoDownload: false, keepLocalHistory: false, confirmLargeJobs: false,
    largeFileWarningMb: 80, onboardingComplete: true, interfaceFont: 'inter',
  })));
  await editor.goto(`${baseUrl}/edit`);
  await editor.locator('input[type=file][accept=".pdf"]').setInputFiles({
    name: 'rupee.pdf', mimeType: 'application/pdf', buffer: fixture,
  });
  const blocks = editor.getByTestId('pdf-text-block');
  await blocks.first().waitFor({ timeout: 60_000 });
  assert.equal(await blocks.count(), 3);
  for (let index = 0; index < 3; index += 1) {
    const text = (await blocks.nth(index).innerText()).trim();
    const start = text.indexOf('Rs ');
    await editor.evaluate(({ index, start }) => {
      const element = document.querySelectorAll('[data-testid="pdf-text-block"]')[index];
      element.focus();
      const node = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode();
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + 3);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    }, { index, start });
    await editor.keyboard.insertText('₹');
    await editor.waitForFunction(() => /goes straight into the document|will be redrawn|cannot be changed/i.test(
      document.querySelector('[data-testid="pdf-paragraph-provenance"]')?.textContent ?? ''), null, { timeout: 20_000 });
    const plan = await editor.getByTestId('pdf-paragraph-provenance').innerText();
    assert.doesNotMatch(plan, /cannot be changed/i, `line ${index + 1} refused ₹: ${plan}`);
    await blocks.nth(index).evaluate(element => element.blur());
  }
  let resolveOutput;
  const output = new Promise(resolve => { resolveOutput = resolve; });
  await editor.exposeFunction('captureRupeePdf', bytes => resolveOutput(Uint8Array.from(bytes)));
  await editor.evaluate(() => window.addEventListener('pdfchef:output-ready', event =>
    event.detail.blob.arrayBuffer().then(buffer => window.captureRupeePdf([...new Uint8Array(buffer)]))));
  await editor.getByRole('button', { name: /^Save/ }).first().click();
  let timeout;
  const bytes = await Promise.race([
    output,
    new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error(`Save timed out: ${errors.join('; ')}`)), 45_000); }),
  ]).finally(() => clearTimeout(timeout));
  if (out) writeFileSync(out, bytes);
  const task = pdfjs.getDocument({ data: bytes });
  const saved = await task.promise;
  const content = await (await saved.getPage(1)).getTextContent();
  const text = content.items.map(item => item.str).join(' ').replace(/\s+/g, ' ');
  for (const expected of ['Amount due ₹45,000.00', 'Total payable ₹1,250', 'Ref 0042 ₹99']) {
    assert.ok(text.includes(expected), `saved text lacks "${expected}": ${text}`);
  }
  assert.doesNotMatch(text, /Rs /, 'the old text is still in the saved page');
  await task.destroy();
  assert.deepEqual(errors, []);
  console.log('✓ ₹ typed into Helvetica, Times Bold and Courier lines saves as typed');
} finally {
  await browser.close();
}
