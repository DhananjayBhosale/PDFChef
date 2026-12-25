// A PDF shared in or handed over while a job runs asks first (owner, 14 Dec 2026, item 4):
// "Stop the current job and open the new PDF?", only while a job runs.
//
// The share sheet and Open with hand a file to a tool with the router's own navigate
// (handOverOpenedPdf: a replace on the same tool, a push to another). This check calls that same
// navigate while a long job runs. It reaches the app's router through a stand-in for the React
// DevTools hook (test-only; the app is not changed for it).
//
//   1. Same tool, job running: the question shows. Cancel keeps the screen, and its job's result
//      still arrives there.
//   2. Same tool, job running: "Open PDF" opens the new file's screen, and the first file's result
//      does not arrive on it (item 5).
//   3. Another tool, job running: the question shows; Cancel stays on the first tool, job intact.
//   4. A loaded file with nothing running: no question, the new file's screen opens at once.
//   5. Flatten, whose own guard asks "Discard your unsaved edits?" for any loaded file: while its
//      job runs, a handoff asks this question instead.
//   6. A PDF opened in Read PDF from outside (Open with in the installed web app, a drop) while the
//      job runs: the question shows.
//   7. Flatten's job succeeds while the question is open: nothing is left to stop or lose, so the
//      new PDF opens, with no "Discard your unsaved edits?" for the work just saved.
//
//   npm run build && npm run preview -- --port 4173 --strictPort --host 127.0.0.1
//   PDF_CHEF_URL=http://127.0.0.1:4173 node scripts/verify-ask-before-replace.mjs
//
// QA files only: the PDF is made here with pdf-lib.
import { chromium } from 'playwright';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const origin = process.env.PDF_CHEF_URL || 'http://127.0.0.1:4173';
const shots = process.env.PDF_CHEF_SHOTS || '';
let PAGES = Number(process.env.PDF_CHEF_PAGES || 5000);
const QUESTION = 'Stop the current job and open the new PDF?';
const TOOL = '/watermark';
const ACTION = 'Add watermark';

const makePdf = async (pages, label) => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let n = 1; n <= pages; n += 1) {
    const page = pdf.addPage([420, 595]);
    for (let line = 0; line < 30; line += 1) page.drawText(`${label} page ${n}, line ${line + 1}: QA text for the handoff question check.`, { x: 24, y: 560 - line * 18, size: 9, font });
  }
  return Buffer.from(await pdf.save());
};
const first = { name: 'first-file.pdf', mimeType: 'application/pdf', buffer: await makePdf(PAGES, 'First') };

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
await context.route('**/*', (route) => (route.request().url().startsWith(origin) ? route.continue() : route.abort()));
await context.addInitScript(() => {
  localStorage.setItem('pdfchef.locale.v1', 'en-US');
  localStorage.setItem('pdfchef.workspace.settings.v1', JSON.stringify({ onboardingComplete: true, keepLocalHistory: false, autoDownload: false, confirmLargeJobs: false }));
  sessionStorage.setItem('pdfchef.mobile-app-welcome.dismissed.v1', 'true');
  window.__results = [];
  window.addEventListener('pdfchef:output-ready', (event) => {
    window.__results.push({ filename: event.detail?.filename ?? '', screen: `${location.pathname}#${history.state?.usr?.openedPdfId ?? ''}` });
  });
  // The React DevTools hook React calls on every commit: the router is a prop of RouterProvider.
  const roots = new Set();
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    renderers: new Map(), supportsFiber: true, isDisabled: false,
    inject() { return 1; }, checkDCE() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {},
    onCommitFiberRoot(_id, root) { roots.add(root); },
  };
  window.__handOver = (path, openedPdfId, replace, state = { useOpenedPdf: true, openedPdfId }) => {
    for (const root of roots) {
      const stack = [root.current];
      while (stack.length) {
        const fiber = stack.pop();
        const router = fiber?.memoizedProps?.router;
        if (router && typeof router.navigate === 'function') {
          // As handOverOpenedPdf (services/toolScreenKey.ts) hands a shared file over.
          void router.navigate(path, { replace, state });
          return true;
        }
        if (fiber?.child) stack.push(fiber.child);
        if (fiber?.sibling) stack.push(fiber.sibling);
      }
    }
    return false;
  };
});

const failures = [];
const lines = [];
const questionShown = (page) => page.getByRole('dialog').filter({ hasText: QUESTION });
const screenId = (page) => page.evaluate(() => `${location.pathname}#${history.state?.usr?.openedPdfId ?? ''}`);
const waitResult = (page, timeout) => page.waitForFunction(() => window.__results.find((r) => r.filename.includes('first-file')), null, { timeout })
  .then((handle) => handle.jsonValue()).catch(() => null);

/** A fresh page on the tool with the first file loaded and the job running. */
const startJob = async (run, tool = TOOL, action = ACTION) => {
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  await page.goto(`${origin}${tool}`, { waitUntil: 'domcontentloaded' });
  await page.locator('input[type=file]').first().setInputFiles(first);
  await page.waitForFunction((name) => [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === name && !b.disabled), action);
  if (run) {
    await page.getByRole('button', { name: action, exact: true }).click();
    await page.locator('.tk-progress-block, [role=progressbar]').first().waitFor();
  }
  return page;
};

const scenario = async (name, body) => {
  let page;
  try {
    page = await body((p) => { page = p; return p; });
  } catch (error) {
    failures.push(`${name}: ${String(error).split('\n')[0]}`);
    if (shots && page) await page.screenshot({ path: `${shots}/ask${name.replace(/\W+/g, '-')}.png` }).catch(() => undefined);
  } finally {
    await page?.close().catch(() => undefined);
  }
};

try {
  // How long the job alone takes: the checks below must happen while it runs.
  await scenario('timing', async (keep) => {
    const page = keep(await startJob(true));
    const at = Date.now();
    if (!(await waitResult(page, 120_000))) throw new Error('the job alone did not finish in 120 s');
    const ms = Date.now() - at;
    lines.push(`${TOOL} on ${PAGES} pages: the job alone takes ${ms} ms`);
    // A fast computer gets a longer file: the checks below hand a file over while the job runs.
    if (ms < 4000) {
      PAGES = Math.min(30_000, Math.ceil((PAGES * 5000) / ms / 1000) * 1000);
      first.buffer = await makePdf(PAGES, 'First');
      lines.push(`too short to hand a file over while it runs: ${PAGES} pages from here on`);
    }
    return page;
  });

  await scenario('1 same tool, Cancel', async (keep) => {
    const page = keep(await startJob(true));
    const before = await screenId(page);
    if (!(await page.evaluate((tool) => window.__handOver(tool, 'second-1', true), TOOL))) throw new Error('router not found');
    const asked = await questionShown(page).waitFor({ timeout: 5000 }).then(() => true, () => false);
    const after = await screenId(page);
    if (!asked) throw new Error(`no question; the screen went from ${before} to ${after} while the job ran`);
    if (shots) await page.screenshot({ path: `${shots}/ask-question.png` });
    await questionShown(page).getByRole('button', { name: 'Cancel', exact: true }).click();
    const result = await waitResult(page, 120_000);
    if (await screenId(page) !== before) throw new Error('Cancel did not keep the screen');
    if (!result) throw new Error('Cancel kept the screen, but its job\'s result never arrived');
    if (result.screen !== before) throw new Error(`the job's result arrived on ${result.screen}, not on ${before}`);
    lines.push('1 same tool: asked; Cancel kept the screen and its result arrived there');
    return page;
  });

  await scenario('2 same tool, Open PDF', async (keep) => {
    const page = keep(await startJob(true));
    await page.evaluate((tool) => window.__handOver(tool, 'second-2', true), TOOL);
    await questionShown(page).waitFor({ timeout: 5000 });
    await questionShown(page).getByRole('button', { name: 'Open PDF', exact: true }).click();
    await page.waitForFunction(() => history.state?.usr?.openedPdfId === 'second-2', null, { timeout: 5000 });
    const stale = await waitResult(page, 30_000);
    if (stale && stale.screen.endsWith('#second-2')) throw new Error(`the first file's result (${stale.filename}) arrived on the new file's screen`);
    lines.push(`2 same tool: asked; Open PDF opened the new file's screen; the first file's result ${stale ? `arrived on ${stale.screen}` : 'did not arrive there in 30 s'}`);
    return page;
  });

  await scenario('3 another tool, Cancel', async (keep) => {
    const page = keep(await startJob(true));
    const before = await screenId(page);
    await page.evaluate(() => window.__handOver('/rotate', 'second-3', false));
    const asked = await questionShown(page).waitFor({ timeout: 5000 }).then(() => true, () => false);
    if (!asked) throw new Error(`no question; the screen went from ${before} to ${await screenId(page)} while the job ran`);
    await questionShown(page).getByRole('button', { name: 'Cancel', exact: true }).click();
    const result = await waitResult(page, 120_000);
    if (await screenId(page) !== before) throw new Error('Cancel did not stay on the first tool');
    if (!result) throw new Error('Cancel stayed, but the job\'s result never arrived');
    lines.push('3 another tool: asked; Cancel stayed on the first tool and its result arrived');
    return page;
  });

  await scenario('4 nothing running', async (keep) => {
    const page = keep(await startJob(false));
    await page.evaluate((tool) => window.__handOver(tool, 'second-4', true), TOOL);
    await page.waitForFunction(() => history.state?.usr?.openedPdfId === 'second-4', null, { timeout: 5000 })
      .catch(() => { throw new Error('the new file\'s screen did not open'); });
    if (await questionShown(page).isVisible()) throw new Error('asked with nothing running');
    lines.push('4 nothing running: no question; the new file\'s screen opened at once');
    return page;
  });

  await scenario('5 Flatten (own guard), same tool', async (keep) => {
    const page = keep(await startJob(true, '/flatten', 'Flatten PDF'));
    const before = await screenId(page);
    await page.evaluate(() => window.__handOver('/flatten', 'second-5', true));
    const asked = await questionShown(page).waitFor({ timeout: 5000 }).then(() => true, () => false);
    if (!asked) {
      const other = await page.getByRole('dialog').first().innerText().catch(() => '');
      throw new Error(`no handoff question (${other ? `asked instead: ${other.split('\n')[0]}` : `screen ${before} → ${await screenId(page)}`})`);
    }
    await questionShown(page).getByRole('button', { name: 'Cancel', exact: true }).click();
    if (await screenId(page) !== before) throw new Error('Cancel did not keep the screen');
    lines.push('5 Flatten: the handoff question, not its own discard question; Cancel kept the screen');
    return page;
  });

  await scenario('6 opened in Read PDF', async (keep) => {
    const page = keep(await startJob(true));
    const before = await screenId(page);
    await page.evaluate(() => window.__handOver('/view', '', false, { handsOverPdf: true }));
    const asked = await questionShown(page).waitFor({ timeout: 5000 }).then(() => true, () => false);
    if (!asked) throw new Error(`no question; the screen went from ${before} to ${await page.evaluate(() => location.pathname)} while the job ran`);
    await questionShown(page).getByRole('button', { name: 'Cancel', exact: true }).click();
    if (await screenId(page) !== before) throw new Error('Cancel did not keep the screen');
    lines.push('6 Read PDF: asked; Cancel kept the screen');
    return page;
  });

  await scenario('7 Flatten job ends under the question', async (keep) => {
    const page = keep(await startJob(true, '/flatten', 'Flatten PDF'));
    await page.evaluate(() => window.__handOver('/flatten', 'second-7', true));
    await questionShown(page).waitFor({ timeout: 5000 });
    const opened = await page.waitForFunction(() => history.state?.usr?.openedPdfId === 'second-7', null, { timeout: 120_000 }).then(() => true, () => false);
    // The finished result's own sheet may open (automatic saving is off here, so it asks to be
    // saved, as item 5 keeps an earlier result); a question about leaving must not. The words are
    // English: the init script above sets the locale to en-US.
    if (await questionShown(page).count()) throw new Error('the handoff question was left open');
    const questions = (await page.getByRole('dialog').allInnerTexts()).filter((text) => /Discard|Stop the current job|Leave this tool/.test(text));
    if (!opened) throw new Error(`the new PDF did not open after the job ended${questions.length ? ` (open: ${questions[0].split('\n')[0]})` : ''}`);
    if (questions.length) throw new Error(`a question was left open: ${questions[0].split('\n')[0]}`);
    lines.push('7 Flatten: the job ended under the question; the new PDF opened with no leave or discard question');
    return page;
  });
} finally {
  await browser.close();
}

console.log(lines.join('\n'));
if (failures.length) {
  console.error(`FAIL\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log('PASS: a handed-over PDF asks first only while a job runs');
