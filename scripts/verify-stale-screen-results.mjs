// A job's result must not arrive on a newer file's screen in the same tool (12 Dec review, item 5).
//
// For each of the ten tools that keep running when a new file is handed to them (Delete Pages,
// Flatten, Metadata, Page Numbers, Reorder, Repair, Rotate, Protect, Unlock, Watermark; and PDF to
// JPG, see below): choose a large first file, start the job, hand a second file to the same tool
// while the job runs (a new screen on the same path, as a share does), choose the second file
// there, then wait. The first file's result must never be announced on the second file's screen,
// and the second file's own job must still deliver its result there.
//
// PDF to JPG stops its page loop when its screen goes, so its window is the ZIP packing after the
// last page: there the second file is handed over once the packing line shows (13 Dec review).
//
// The handoff is a history entry the router did not make (no index), as the share sheet's is: the
// router then replaces the screen without asking to leave the running job.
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
// How long the first file's result is waited for after the second file is in: longer than the
// first file's job takes.
const WAIT_MS = Number(process.env.PDF_CHEF_WAIT_MS || 90_000);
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
const secondBytes = await makePdf(3, 'Second');
const second = pdfFile('second-file.pdf', secondBytes);
const secondLocked = pdfFile('second-file.pdf', await qpdf(secondBytes, ['--encrypt', PASSWORD, PASSWORD, '256', '--']));

const convertPages = async (page) => {
  const button = page.getByRole('button', { name: /^Convert \d+ pages?$/ });
  await button.waitFor();
  return (await button.textContent()).trim();
};
const pagesForZip = { name: 'first-file.pdf', mimeType: 'application/pdf', buffer: await makePdf(Number(process.env.PDF_CHEF_JPG_PAGES || 200), 'First') };

const tools = [
  { path: '/delete-pages', start: async (page) => { await page.getByRole('button', { name: 'Mark page 1', exact: true }).click(); return 'Save without those pages'; } },
  { path: '/reorder', start: async (page) => { await page.getByRole('button', { name: 'Move page 1 down', exact: true }).click(); return 'Save reordered PDF'; } },
  { path: '/rotate', start: async (page) => { await page.getByRole('button', { name: /^Right 90°/ }).click(); return 'Save turned PDF'; } },
  {
    path: '/protect',
    start: async (page) => {
      await page.locator('#protect-password').fill('a-new-password-1');
      await page.locator('#protect-password-confirmation').fill('a-new-password-1');
      return 'Protect with password';
    },
  },
  { path: '/unlock', locked: true, start: async (page) => { await page.locator('#unlock-password').fill(PASSWORD); return 'Unlock PDF'; } },
  { path: '/flatten', start: async () => 'Lock the answers and save' },
  { path: '/metadata', start: async (page) => { await page.locator('#metadata-title').fill('Stale check'); return 'Save changes'; } },
  { path: '/page-numbers', start: async () => 'Save numbered PDF' },
  { path: '/repair', start: async () => 'Save repaired PDF' },
  { path: '/watermark', start: async () => 'Save stamped PDF' },
  { path: '/pdf-to-jpg', firstFile: pagesForZip, swapOn: 'Putting the pictures into one zip file', start: convertPages },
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
      // First the job alone, to the end: "not seen" below means something only if this job delivers,
      // and well inside the wait.
      const timing = await context.newPage();
      timing.setDefaultTimeout(60_000);
      try {
        await timing.goto(`${origin}${tool.path}`, { waitUntil: 'domcontentloaded' });
        await timing.locator('input[type=file]').first().setInputFiles(tool.firstFile ?? (tool.locked ? firstLocked : first));
        const alone = await tool.start(timing);
        await timing.waitForFunction((name) => [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === name && !b.disabled), alone);
        const aloneAt = Date.now();
        await timing.getByRole('button', { name: alone, exact: true }).click();
        const done = await timing.waitForFunction(() => window.__results.some((r) => r.filename.includes('first-file')), null, { timeout: WAIT_MS })
          .then(() => true, () => false);
        const jobMs = Date.now() - aloneAt;
        if (!done) throw new Error(`the first file's job alone did not deliver within ${WAIT_MS / 1000} s: nothing can be checked`);
        if (jobMs > WAIT_MS / 2) throw new Error(`the first file's job alone took ${jobMs} ms, too close to the ${WAIT_MS} ms wait: raise PDF_CHEF_WAIT_MS`);
        lines.push(`${tool.path}: the first file's job alone delivers in ${jobMs} ms`);
      } finally {
        await timing.close();
      }
      await page.goto(`${origin}${tool.path}`, { waitUntil: 'domcontentloaded' });
      await page.locator('input[type=file]').first().setInputFiles(tool.firstFile ?? (tool.locked ? firstLocked : first));
      const action = await tool.start(page);
      const run = page.getByRole('button', { name: action, exact: true });
      await run.waitFor();
      await page.waitForFunction((name) => [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === name && !b.disabled), action);
      await run.click();
      const startedAt = Date.now();
      if (tool.swapOn) {
        await page.waitForFunction((text) => document.body.innerText.includes(text), tool.swapOn, { timeout: WAIT_MS, polling: 'raf' });
      }
      // A second file is handed to the same tool while the job runs: a new screen on the same path.
      handoffs += 1;
      const swapAt = await page.evaluate(({ path, id }) => {
        window.history.replaceState({ usr: { useOpenedPdf: true, openedPdfId: id }, key: id }, '', path);
        window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
        return window.__results.length;
      }, { path: tool.path, id: `second-${handoffs}` });
      const finishedEarly = await page.evaluate((at) => window.__results.slice(0, at).some((r) => r.filename.includes('first-file')), swapAt);
      if (finishedEarly) throw new Error('the first file\'s job finished before the second file arrived: nothing was checked');
      await page.locator('input[type=file]').first().setInputFiles(tool.locked ? secondLocked : second);
      const swappedMs = Date.now() - startedAt;
      // Only results announced after the swap count: the second file's screen is showing.
      const arrived = await page.waitForFunction((at) => window.__results.slice(at).find((r) => r.filename.includes('first-file')), swapAt, { timeout: WAIT_MS })
        .then((handle) => handle.jsonValue()).catch(() => null);
      const onScreen = arrived ? await page.locator('body').innerText() : '';
      if (arrived) {
        failures.push(`${tool.path}: the first file's result (${arrived.filename}) arrived on the second file's screen`);
        if (shots) await page.screenshot({ path: `${shots}/stale${tool.path.replace('/', '-')}.png` });
      }
      // The second file's own job still delivers on its screen. A result sheet opened by a stale
      // result (before the fix) would cover the button: close it first.
      if (arrived) await page.keyboard.press('Escape');
      const secondAction = await tool.start(page);
      const secondRun = page.getByRole('button', { name: secondAction, exact: true });
      await page.waitForFunction((name) => [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === name && !b.disabled), secondAction);
      await secondRun.click();
      const own = await page.waitForFunction((at) => window.__results.slice(at).find((r) => r.filename.includes('second-file')), swapAt, { timeout: 60_000 })
        .then((handle) => handle.jsonValue()).catch(() => null);
      if (!own) failures.push(`${tool.path}: the second file's own result did not arrive`);
      lines.push(`${tool.path}: second file in after ${swappedMs} ms; first file's result ${arrived ? `ARRIVED (${arrived.filename}${onScreen.includes(arrived.filename) ? ', shown on the strip' : ''})` : `not seen in ${WAIT_MS / 1000} s`}; second file's result ${own ? 'arrived' : 'MISSING'}`);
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
