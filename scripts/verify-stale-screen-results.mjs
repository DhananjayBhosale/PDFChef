// A job's result must not arrive on a newer file's screen in the same tool (12 Dec review, item 5).
//
// For each of the ten tools that keep running when a new file is handed to them (Delete Pages,
// Flatten, Metadata, Page Numbers, Reorder, Repair, Rotate, Protect, Unlock, Watermark): choose a
// large first file, start the job, hand a second file to the same tool while the job runs (a new
// screen on the same path, as a share does), choose the second file there, then wait. The first
// file's result must never be announced on the second file's screen.
//
//   npm run build && npm run preview -- --port 4173 --strictPort --host 127.0.0.1
//   PDF_CHEF_URL=http://127.0.0.1:4173 node scripts/verify-stale-screen-results.mjs
//
// QA files only: both PDFs are made here with pdf-lib (the locked one with qpdf).
import { chromium } from 'playwright';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { qpdf } from './pdf-corpus/qpdf-node.mjs';

const origin = process.env.PDF_CHEF_URL || 'http://127.0.0.1:4173';
const shots = process.env.PDF_CHEF_SHOTS || '';
// How long the first file's result is waited for after the second file is in.
const WAIT_MS = Number(process.env.PDF_CHEF_WAIT_MS || 12_000);
const PASSWORD = 'stale-check';

const makePdf = async (pages, label) => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let n = 1; n <= pages; n += 1) {
    const page = pdf.addPage([420, 595]);
    for (let line = 0; line < 30; line += 1) page.drawText(`${label} page ${n}, line ${line + 1}: QA text for the stale result check.`, { x: 24, y: 560 - line * 18, size: 9, font });
  }
  return Buffer.from(await pdf.save());
};
const bigBytes = await makePdf(1500, 'First');
const lockedBig = await qpdf(bigBytes, ['--encrypt', PASSWORD, PASSWORD, '256', '--']);
const pdfFile = (name, buffer) => ({ name, mimeType: 'application/pdf', buffer });
const first = pdfFile('first-file.pdf', bigBytes);
const firstLocked = pdfFile('first-file.pdf', lockedBig);
const second = pdfFile('second-file.pdf', await makePdf(3, 'Second'));

const tools = [
  { path: '/delete-pages', start: async (page) => { await page.getByRole('button', { name: 'Mark page 1', exact: true }).click(); return 'Save without those pages'; } },
  { path: '/reorder', start: async (page) => { await page.getByRole('button', { name: 'Move page 1 down', exact: true }).click(); return 'Save reordered PDF'; } },
  { path: '/rotate', start: async (page) => { await page.getByRole('button', { name: /^Right 90°/ }).click(); return 'Save turned PDF'; } },
  {
    path: '/protect',
    start: async (page) => {
      await page.getByLabel('Enter password').fill('a-new-password-1');
      await page.getByLabel('Confirm Password').fill('a-new-password-1');
      return 'Protect with password';
    },
  },
  { path: '/unlock', locked: true, start: async (page) => { await page.getByLabel('Current password').fill(PASSWORD); return 'Unlock PDF'; } },
  { path: '/flatten', start: async () => 'Lock the answers and save' },
  { path: '/metadata', start: async (page) => { await page.getByLabel('The name of the document').fill('Stale check'); return 'Save changes'; } },
  { path: '/page-numbers', start: async () => 'Save numbered PDF' },
  { path: '/repair', start: async () => 'Save repaired PDF' },
  { path: '/watermark', start: async () => 'Save stamped PDF' },
];

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
await context.route('**/*', (route) => (route.request().url().startsWith(origin) ? route.continue() : route.abort()));
await context.addInitScript(() => {
  localStorage.setItem('pdfchef.locale.v1', 'en-US');
  localStorage.setItem('pdfchef.workspace.settings.v1', JSON.stringify({ onboardingComplete: true, keepLocalHistory: false, autoDownload: false, confirmLargeJobs: false }));
  sessionStorage.setItem('pdfchef.mobile-app-welcome.dismissed.v1', 'true');
  window.__results = [];
  window.addEventListener('pdfchef:output-ready', (event) => {
    window.__results.push({ filename: event.detail?.filename ?? '', path: location.pathname, screen: `${location.pathname}#${history.state?.usr?.openedPdfId ?? ''}` });
  });
});

const failures = [];
const lines = [];
let handoffs = 0;
try {
  for (const tool of tools) {
    const page = await context.newPage();
    page.setDefaultTimeout(60_000);
    try {
      await page.goto(`${origin}${tool.path}`, { waitUntil: 'domcontentloaded' });
      await page.locator('input[type=file]').first().setInputFiles(tool.locked ? firstLocked : first);
      const action = await tool.start(page);
      const run = page.getByRole('button', { name: action, exact: true });
      await run.waitFor();
      await page.waitForFunction((name) => [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === name && !b.disabled), action);
      await run.click();
      const startedAt = Date.now();
      // A second file is handed to the same tool while the job runs: a new screen on the same path.
      handoffs += 1;
      await page.evaluate(({ path, id }) => {
        window.history.replaceState({ usr: { useOpenedPdf: true, openedPdfId: id }, key: id, idx: window.history.state?.idx ?? 0 }, '', path);
        window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
      }, { path: tool.path, id: `second-${handoffs}` });
      // Leaving a running job asks first; the share sheet's handoff replaces the screen without asking.
      const discard = page.getByRole('button', { name: 'Discard', exact: true });
      await discard.click({ timeout: 5000 }).catch(() => undefined);
      await page.locator('input[type=file]').first().setInputFiles(second);
      const swappedMs = Date.now() - startedAt;
      const arrived = await page.waitForFunction(() => window.__results.find((r) => r.filename.includes('first-file')), null, { timeout: WAIT_MS })
        .then((handle) => handle.jsonValue()).catch(() => null);
      const onScreen = arrived ? await page.locator('body').innerText() : '';
      if (arrived) {
        failures.push(`${tool.path}: the first file's result (${arrived.filename}) arrived on the second file's screen`);
        if (shots) await page.screenshot({ path: `${shots}/stale${tool.path.replace('/', '-')}.png` });
      }
      lines.push(`${tool.path}: second file in after ${swappedMs} ms; first file's result ${arrived ? `ARRIVED (${arrived.filename}${onScreen.includes(arrived.filename) ? ', shown on the strip' : ''})` : `not seen in ${WAIT_MS / 1000} s`}`);
    } catch (error) {
      failures.push(`${tool.path}: ${String(error).split('\n')[0]}`);
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
}

console.log(lines.join('\n'));
if (failures.length) {
  console.error(`FAIL\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log('PASS: no tool delivered the first file\'s result on the second file\'s screen');
