// Play Store review fixes, 20 Dec 2026 (conversions, OCR, compress, non-English text, names),
// checked on a phone-sized screen. Usage, against a fresh build:
//   PDF_CHEF_URL=http://127.0.0.1:4173 node scripts/verify-play-review-fixes.mjs [--webkit] [--shots <dir>]
import { chromium, webkit } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import JSZip from 'jszip';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { newContext, settle, loadFiles, openSlot, openResultSheet, root } from './lib/tool-ui.mjs';

const base = process.env.PDF_CHEF_URL ?? 'http://127.0.0.1:4173';
const engine = process.argv.includes('--webkit') ? webkit : chromium;
const shotsArg = process.argv.indexOf('--shots');
const shots = shotsArg > 0 ? resolve(process.argv[shotsArg + 1]) : null;
const work = await mkdtemp(join(tmpdir(), 'pdfchef-review-'));
if (shots) await mkdir(shots, { recursive: true });
const phone = { key: '390x844', width: 390, height: 844, phone: true };
const shot = async (page, name) => { if (shots) await page.screenshot({ path: join(shots, `${engine.name()}-${name}.png`) }); };

// ---- fixtures
const sixtyPages = join(work, 'sixty-pages.pdf');
{
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.HelveticaBold);
  for (let index = 1; index <= 60; index += 1) pdf.addPage([300, 420]).drawText(String(index), { x: 110, y: 190, size: 60, font, color: rgb(0.2, 0.2, 0.5) });
  await writeFile(sixtyPages, await pdf.save());
}
const workbook = join(work, 'budget.xlsx');
{
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file('xl/workbook.xml', '<workbook xmlns:r="r"><sheets><sheet name="Budget" sheetId="1" r:id="rId1"/></sheets></workbook>');
  zip.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>');
  const rows = [['Item', 'Amount'], ['भाजी', 120], ['Rent', 9000], ['Petrol', 1500]];
  zip.file('xl/worksheets/sheet1.xml', `<worksheet><sheetData>${rows.map((row, r) => `<row r="${r + 1}">${row.map((value, c) => typeof value === 'number'
    ? `<c r="${'AB'[c]}${r + 1}"><v>${value}</v></c>` : `<c r="${'AB'[c]}${r + 1}" t="inlineStr"><is><t>${value}</t></is></c>`).join('')}</row>`).join('')}</sheetData></worksheet>`);
  await writeFile(workbook, await zip.generateAsync({ type: 'nodebuffer' }));
}
const ticket = join(work, 'ticket.pdf');
{
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595, 842]);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  page.drawRectangle({ x: 0, y: 772, width: 595, height: 70, color: rgb(0.13, 0.24, 0.55) });
  page.drawText('Electronic Reservation Slip', { x: 40, y: 800, size: 18, font: bold, color: rgb(1, 1, 1) });
  page.drawText('PNR: 4521 876 903', { x: 40, y: 735, size: 14, font: bold, color: rgb(0.75, 0.1, 0.1) });
  await writeFile(ticket, await pdf.save());
}
const textOnly = join(work, 'text-only.pdf');
{
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < 5; index += 1) pdf.addPage().drawText(`Page ${index + 1} has only words on it.`, { x: 50, y: 700, size: 14, font });
  await writeFile(textOnly, await pdf.save());
}

const browser = await engine.launch();
const results = [];
const check = async (name, run) => {
  const context = await newContext(browser, phone, { autoDownload: false, keepLocalHistory: false });
  const page = await context.newPage();
  page.on('pageerror', (error) => console.error(`[${name}] pageerror`, error.message));
  try {
    await run(page);
    results.push([name, 'pass']);
  } catch (error) {
    results.push([name, `FAIL ${error.message.split('\n')[0]}`]);
    await shot(page, `${name}-failure`);
  } finally {
    await context.close();
  }
};

// Review (Jul 2026, in Marathi): Reorder "takes only the first two pages and does not show the rest".
await check('reorder-60-pages', async (page) => {
  await page.goto(`${base}/reorder`);
  await loadFiles(page, [sixtyPages]);
  await settle(page, 2500);
  const items = page.locator('[role="list"] [role="listitem"]');
  await page.waitForFunction(() => document.querySelectorAll('[role="list"] [role="listitem"]').length >= 60, null, { timeout: 30_000 });
  assert.equal(await items.count(), 60);
  await shot(page, 'reorder-top');
  await items.nth(59).scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  assert.ok(await items.nth(59).isVisible(), 'page 60 can be scrolled to');
  // Page 60's thumbnail is drawn once it is on screen.
  await page.waitForFunction(() => {
    const last = [...document.querySelectorAll('[role="list"] [role="listitem"]')].at(-1);
    return Boolean(last?.querySelector('img[src], canvas'));
  }, null, { timeout: 20_000 });
  await shot(page, 'reorder-bottom');
});

// Reviews (Aug–Dec 2026): "add excel option", "word, ppt and excel reader too".
await check('excel-read-and-save', async (page) => {
  await page.goto(`${base}/excel-to-pdf`);
  await loadFiles(page, [workbook]);
  await settle(page);
  await page.getByRole('button', { name: /^Read$/ }).click();
  const preview = page.getByRole('dialog');
  await preview.waitFor({ timeout: 20_000 });
  await page.waitForTimeout(1200);
  await shot(page, 'excel-read');
  await page.keyboard.press('Escape');
  await preview.waitFor({ state: 'detached', timeout: 5_000 }).catch(() => {});
  await page.getByRole('button', { name: /Save PDF/ }).click();
  const sheet = await openResultSheet(page);
  assert.match(await sheet.textContent(), /budget\.pdf/);
  await shot(page, 'excel-result');
});

// Review (10 Nov 2026): a coloured ticket came back as black text only.
await check('pdf-to-word-keeps-look', async (page) => {
  await page.goto(`${base}/pdf-to-word`);
  await loadFiles(page, [ticket]);
  await settle(page);
  await page.getByText('that keeps the page’s look').filter({ visible: true }).first().waitFor();
  await shot(page, 'pdf-to-word');
  const download = page.waitForEvent('download', { timeout: 60_000 });
  await page.getByRole('button', { name: /Save as Word/ }).click();
  const sheet = await openResultSheet(page);
  const [file] = await Promise.all([download, sheet.getByRole('button', { name: /^Download/ }).first().click()]);
  const zip = await JSZip.loadAsync(await readFile(await file.path()));
  const documentXml = await zip.file('word/document.xml').async('string');
  assert.ok(zip.file('word/media/page1.jpg'), 'the page picture is in the file');
  assert.match(documentXml, /<w:color w:val="FFFFFF"\/>|<w:color w:val="F[0-9A-F]{5}"\/>/, 'white header text keeps its colour');
  assert.match(documentXml, /<w:color w:val="B[0-9A-F]{5}"\/>|<w:color w:val="C[0-9A-F]{5}"\/>/, 'the red PNR keeps its colour');
});

// Reviews (Jul, Dec 2026): ".Md file directly", "OCR option" for Marathi.
await check('ocr-markdown-and-language', async (page) => {
  await page.goto(`${base}/ocr`);
  await settle(page, 600);
  // The toggle's face sits over its radio input; clicking the input is what a tap on the face does.
  await page.getByRole('radio', { name: 'Scanned PDF', exact: true }).first().evaluate((input) => input.click());
  await page.getByText('a scanned PDF').filter({ visible: true }).first().waitFor();
  await openSlot(page, /^Language of the text/);
  await page.getByRole('radio', { name: 'Marathi' }).click();
  await page.keyboard.press('Escape');
  await page.getByText('Marathi', { exact: true }).filter({ visible: true }).first().waitFor();
  await shot(page, 'ocr-language');
  await loadFiles(page, [textOnly]);
  await page.getByRole('button', { name: 'Save as Markdown' }).waitFor({ timeout: 120_000 });
  await page.getByRole('button', { name: 'Save as Markdown' }).click();
  // Automatic download is off here, so the result sheet offers Download, with the name field above it.
  const sheet = await openResultSheet(page);
  await shot(page, 'ocr-result');
  const download = page.waitForEvent('download', { timeout: 30_000 });
  await sheet.getByRole('button', { name: /^Download/ }).first().click();
  const file = await download;
  assert.match(file.suggestedFilename(), /\.md$/);
  const markdown = await readFile(await file.path(), 'utf8');
  assert.match(markdown, /## Page 1/);
});

// Review (Aug 2026): compress straight from a result; Review (Nov 2026): name it before saving.
await check('result-sheet-compress-and-name', async (page) => {
  await page.goto(`${base}/merge`);
  await loadFiles(page, [ticket, textOnly]);
  await settle(page);
  await page.getByRole('button', { name: /^Merge/ }).last().click();
  const sheet = await openResultSheet(page);
  const nameField = sheet.getByLabel('File name');
  await nameField.fill('my ticket');
  await shot(page, 'result-name');
  const download = page.waitForEvent('download', { timeout: 30_000 });
  await sheet.getByRole('button', { name: /^Download/ }).first().click();
  assert.equal((await download).suggestedFilename(), 'my ticket.pdf');
  await openResultSheet(page);
  await page.getByRole('button', { name: /^Compress$/ }).click();
  await page.waitForURL(/\/compress/);
  await settle(page, 1500);
  assert.ok(await page.getByText('my ticket.pdf').first().isVisible(), 'Compress opened the result');
  await shot(page, 'result-compress');
});

// Review (Jul 2026): "10.6 MB to 10.03 MB": a file that cannot shrink says so plainly.
await check('compress-says-little-to-gain', async (page) => {
  await page.goto(`${base}/compress`);
  await loadFiles(page, [textOnly]);
  await settle(page, 1500);
  await page.getByRole('button', { name: /^Compress$/ }).last().click();
  await page.getByText(/Already as small as it gets|Only .* smaller/).first().waitFor({ timeout: 30_000 });
  await shot(page, 'compress-small');
});

await browser.close();
console.table(results);
if (results.some(([, outcome]) => outcome !== 'pass')) process.exitCode = 1;
void root;
