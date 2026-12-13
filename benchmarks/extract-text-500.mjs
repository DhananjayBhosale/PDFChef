// Extract Text on a 500-page text PDF in the web build: time until "Showing 500 pages.", peak
// memory of the browser (all its processes, sampled every 100 ms) and how many page pictures were
// drawn. Runs the same file `PDF_CHEF_RUNS` times (default 3), each in a fresh browser.
//
//   npm run build && npm run preview -- --port 4173 --strictPort --host 127.0.0.1
//   PDF_CHEF_URL=http://127.0.0.1:4173 node benchmarks/extract-text-500.mjs
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const origin = process.env.PDF_CHEF_URL || 'http://127.0.0.1:4173';
const runs = Number(process.env.PDF_CHEF_RUNS || 3);
const PAGES = 500;

const pdf = await PDFDocument.create();
const font = await pdf.embedFont(StandardFonts.Helvetica);
for (let n = 1; n <= PAGES; n += 1) {
  const page = pdf.addPage([595, 842]);
  for (let line = 0; line < 40; line += 1) {
    page.drawText(`Page ${n}, line ${line + 1}. The committee reviewed the quarterly figures and agreed the accounts.`, { x: 40, y: 800 - line * 19, size: 10, font });
  }
}
const file = { name: 'text-500.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) };

/** Resident memory, in MB, of a process and everything it started. */
const treeRssMb = (pid) => {
  const table = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,rss='], { encoding: 'utf8' })
    .trim().split('\n').map((row) => row.trim().split(/\s+/).map(Number));
  const children = new Map();
  for (const [child, parent] of table) children.set(parent, [...(children.get(parent) ?? []), child]);
  const rss = new Map(table.map(([p, , r]) => [p, r]));
  let total = 0;
  const stack = [pid];
  while (stack.length) {
    const next = stack.pop();
    total += rss.get(next) ?? 0;
    stack.push(...(children.get(next) ?? []));
  }
  return total / 1024;
};

const results = [];
for (let run = 1; run <= runs; run += 1) {
  const browser = await chromium.launch();
  const pid = browser.process()?.pid;
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block', permissions: ['clipboard-read', 'clipboard-write'] });
  await context.addInitScript(() => {
    localStorage.setItem('pdfchef.locale.v1', 'en-US');
    localStorage.setItem('pdfchef.workspace.settings.v1', JSON.stringify({ onboardingComplete: true, keepLocalHistory: false, autoDownload: false, confirmLargeJobs: false }));
    sessionStorage.setItem('pdfchef.mobile-app-welcome.dismissed.v1', 'true');
    window.__pictures = 0;
    const make = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob) => { if (blob?.type === 'image/jpeg') window.__pictures += 1; return make(blob); };
  });
  const page = await context.newPage();
  page.setDefaultTimeout(600_000);
  await page.goto(`${origin}/ocr`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1000);
  const idleMb = treeRssMb(pid);
  let peakMb = idleMb;
  const sampler = setInterval(() => { peakMb = Math.max(peakMb, treeRssMb(pid)); }, 100);
  const started = performance.now();
  await page.locator('input[type=file]').first().setInputFiles(file);
  await page.getByText(`Showing ${PAGES} pages.`, { exact: true }).waitFor();
  const doneMs = Math.round(performance.now() - started);
  // Pictures drawn for the cards on screen arrive just after; let them land before counting.
  await page.waitForTimeout(1500);
  clearInterval(sampler);
  peakMb = Math.max(peakMb, treeRssMb(pid));
  const pictures = await page.evaluate(() => window.__pictures);
  const shownPictures = await page.locator('main img[src^="blob:"]').count();
  // Every page's words are copied, not only the pages whose cards are drawn.
  await page.getByRole('button', { name: /Copy all/ }).click();
  const copied = await page.waitForFunction(() => navigator.clipboard.readText().then((text) => (text.length > 0 ? text : null)), null, { timeout: 10_000 })
    .then((handle) => handle.jsonValue());
  const allText = copied.includes('Page 1, line 1.') && copied.includes(`Page ${PAGES}, line 40.`);
  // Scrolling down draws the next cards, with their pictures.
  for (let step = 0; step < 6; step += 1) {
    await page.locator('main article').last().scrollIntoViewIfNeeded();
    await page.waitForTimeout(700);
  }
  const picturesAfterScroll = await page.locator('main img[src^="blob:"]').count();
  const result = { run, doneMs, idleMb: Math.round(idleMb), peakMb: Math.round(peakMb), peakOverIdleMb: Math.round(peakMb - idleMb), pictures, shownPictures, picturesAfterScroll, copiedAllPages: allText };
  console.log(JSON.stringify(result));
  results.push(result);
  await browser.close();
}
const median = (key) => results.map((r) => r[key]).sort((a, b) => a - b)[Math.floor(results.length / 2)];
console.log(`median: done ${median('doneMs')} ms, peak ${median('peakMb')} MB (${median('peakOverIdleMb')} MB over idle), ${median('pictures')} page pictures drawn`);
