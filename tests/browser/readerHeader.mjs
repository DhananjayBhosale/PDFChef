// Read PDF's header on a phone: the page line reads "Page 1 of 100" in full (iOS review I12-10), and
// a file name that fits is not cut (3 Dec 2026). A generated 100-page QA PDF; no user files.
//   PDF_CHEF_URL=http://127.0.0.1:4173 node tests/browser/readerHeader.mjs
import { chromium } from 'playwright';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newContext, loadFixture } from '../../scripts/lib/tool-ui.mjs';

const origin = process.env.PDF_CHEF_URL ?? 'http://127.0.0.1:4173';
const doc = await PDFDocument.create();
const font = await doc.embedFont(StandardFonts.Helvetica);
for (let i = 1; i <= 100; i += 1) doc.addPage([612, 792]).drawText(`PDF Chef QA page ${i} of 100`, { x: 60, y: 700, size: 20, font });
const file = join(await mkdtemp(join(tmpdir(), 'pdfchef-reader-')), 'qa-100-pages.pdf');
await writeFile(file, await doc.save());

const browser = await chromium.launch();
let failed = 0;
for (const [width, scale] of [[402, 'default'], [360, 'default'], [320, 'default'], [390, 'larger']]) {
  const context = await newContext(browser, { width, height: 874, phone: true });
  await context.addInitScript((value) => localStorage.setItem('pdfchef.appearance.text-scale.v1', value), scale);
  const page = await context.newPage();
  await loadFixture(page, '/view', [file], { origin, settleMs: 1500 });
  const result = await page.evaluate(() => {
    const line = document.querySelector('.tk-rtitle-page');
    const row = document.querySelector('.tk-rtop-row');
    const shown = document.querySelector('.tk-rtitle-name bdi > span.block:not(.invisible)');
    return {
      text: line?.textContent ?? '',
      cut: line ? line.scrollWidth > line.clientWidth + 1 : true,
      // On a line of its own the name has the whole width, so it is never cut.
      nameCut: Boolean(row?.hasAttribute('data-long') && shown),
      scroll: document.documentElement.scrollWidth > innerWidth + 1,
    };
  });
  const problems = [
    result.text !== 'Page 1 of 100' && `page line "${result.text}"`,
    result.cut && 'page line cut',
    result.nameCut && 'name cut on its own line',
    result.scroll && 'sideways scroll',
  ].filter(Boolean);
  if (problems.length) failed += 1;
  console.log(`${problems.length ? 'FAIL' : 'PASS'} ${width} px, ${scale} text${problems.length ? `: ${problems.join(', ')}` : ''}`);
  await context.close();
}
await browser.close();
process.exit(failed ? 1 : 0);
