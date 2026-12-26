// What the one-file tools say about a file they cannot use: one message, said once, and the main
// action off when the tool already knows the run would fail. Also: Remove hidden info's locked
// message links Unlock PDF, and Header & footer keeps Add off until its character check is ready.
// Compress names each chosen file that is not a PDF. A tool that refuses a file when it is chosen
// keeps its drop area, says why there, and has no main action at all.
//
//   npm run build && npm run preview -- --port 4173 --strictPort --host 127.0.0.1
//   PDF_CHEF_URL=http://127.0.0.1:4173 npm run test:browser:intake-messages
//
// QA files only: a text file named .pdf, tests/fixtures/ui/locked.pdf and qa-sample.pdf.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { root } from './lib/tool-ui.mjs';

const origin = process.env.PDF_CHEF_URL || 'http://127.0.0.1:4173';
const notPdf = { name: 'not-a-pdf.pdf', mimeType: 'application/pdf', buffer: Buffer.from('This is plain text, not a PDF.\n'.repeat(40)) };
const locked = { name: 'locked.pdf', mimeType: 'application/pdf', buffer: readFileSync(resolve(root, 'tests/fixtures/ui/locked.pdf')) };
const qa = { name: 'qa-sample.pdf', mimeType: 'application/pdf', buffer: readFileSync(resolve(root, 'qa-sample.pdf')) };
const NOT_PDF = 'This file is not a PDF. Choose another file.';
const LOCKED = 'This PDF is password-protected. Unlock it with Unlock PDF first.';

const browser = await chromium.launch();
const failures = [];
let passed = 0;

async function screen(width, route, file, { run = false, holdScripts = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 800 }, serviceWorkers: 'block' });
  await context.route('**/*', (r) => (r.request().url().startsWith(origin) ? r.continue() : r.abort()));
  await context.addInitScript(() => {
    localStorage.setItem('pdfchef.locale.v1', 'en-US');
    localStorage.setItem('pdfchef.workspace.settings.v1', JSON.stringify({ onboardingComplete: true, keepLocalHistory: false, autoDownload: false, confirmLargeJobs: false }));
    sessionStorage.setItem('pdfchef.mobile-app-welcome.dismissed.v1', 'true');
  });
  const page = await context.newPage();
  await page.goto(origin + route, { waitUntil: 'networkidle' });
  let releaseScripts = () => {};
  if (holdScripts) {
    const gate = new Promise((resolve) => { releaseScripts = resolve; });
    await context.route(/\/assets\/.+\.js$/, async (r) => { await gate; await r.continue().catch(() => {}); });
  }
  await page.locator('input[type=file]').first().setInputFiles(file);
  await page.waitForTimeout(holdScripts ? 800 : 2500);
  const action = page.locator('button[data-run]').first();
  if (run && await isOn(action)) { await action.click(); await page.waitForTimeout(3000); }
  return { context, page, action, releaseScripts };
}

/** The main action is there and can be pressed. */
const isOn = async (action) => await action.count() > 0 && await action.isEnabled();

/** How many times a message is visible on screen, wherever it is drawn. */
const shown = (page, text) => page.evaluate((text) => {
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
  return [...document.querySelectorAll('body *')].filter((el) => visible(el) && el.textContent.trim() === text
    && ![...el.children].some((child) => child.textContent.trim() === text)).length;
}, text);

async function check(name, run) {
  try {
    await run();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (error) {
    failures.push(`${name}: ${error.message}`);
    console.log(`FAIL ${name}: ${error.message}`);
  }
}
const expect = (condition, message) => { if (!condition) throw new Error(message); };

for (const width of [360, 1280]) {
  for (const [route, file, message] of [
    ['/page-numbers', locked, LOCKED],
    ['/remove-metadata', locked, LOCKED],
    ['/crop', notPdf, NOT_PDF],
    ['/crop', locked, LOCKED],
    ['/remove-blank-pages', notPdf, NOT_PDF],
    ['/remove-annotations', notPdf, NOT_PDF],
    ['/sanitize', notPdf, NOT_PDF],
    ['/protect', notPdf, NOT_PDF],
    ['/compress', notPdf, NOT_PDF],
  ]) {
    await check(`${route} ${file.name} at ${width}: said once, action off`, async () => {
      const { context, page, action } = await screen(width, route, file);
      try {
        expect(await shown(page, message) === 1, `"${message}" shown ${await shown(page, message)} times`);
        expect(!(await isOn(action)), 'the main action is on');
        expect(await page.getByText('crop by numbers').count() === 0, 'still offers to crop by numbers');
        expect(await page.getByText('This file has no hidden info.').count() === 0, 'says the locked file has no hidden info');
        if (message === LOCKED) {
          const link = page.getByRole('link', { name: 'Unlock PDF' }).or(page.getByRole('button', { name: 'Unlock PDF' }));
          expect(await link.count() >= 1, 'Unlock PDF is not a link');
        }
      } finally { await context.close(); }
    });
  }

  // Every other tool names the file's own problem too, not a fixed "could not be opened".
  for (const route of ['/flatten', '/extract', '/metadata', '/repair', '/sign', '/ocr', '/pdf-to-jpg']) {
    for (const [file, message] of [[locked, LOCKED], [notPdf, NOT_PDF]]) {
      await check(`${route} ${file.name} at ${width}: the reason is said`, async () => {
        const { context, page } = await screen(width, route, file, { run: true });
        try {
          const said = await page.evaluate(() => document.body.innerText);
          expect(said.includes(message), `"${message}" is not on the screen`);
        } finally { await context.close(); }
      });
    }
  }

  // The message's own link hands the locked file on: Unlock PDF opens with it, not empty.
  await check(`/page-numbers locked.pdf at ${width}: the Unlock PDF link takes the file along`, async () => {
    const { context, page } = await screen(width, '/page-numbers', locked);
    try {
      await page.getByRole('link', { name: 'Unlock PDF' }).or(page.getByRole('button', { name: 'Unlock PDF' })).filter({ visible: true }).first().click();
      await page.waitForURL(`${origin}/unlock`);
      await page.getByText(locked.name).first().waitFor({ timeout: 15_000 });
    } finally { await context.close(); }
  });

  await check(`/header-footer ${notPdf.name} after a run at ${width}: said once`, async () => {
    const { context, page } = await screen(width, '/header-footer', notPdf, { run: true });
    try { expect(await shown(page, NOT_PDF) === 1, `shown ${await shown(page, NOT_PDF)} times`); } finally { await context.close(); }
  });

  await check(`/compress with a PDF and a non-PDF at ${width}: the non-PDF named, Compress off until it is removed`, async () => {
    const { context, page, action } = await screen(width, '/compress', [qa, notPdf]);
    try {
      const named = `${notPdf.name} is not a PDF. Remove it.`;
      expect(await shown(page, named) === 1, `"${named}" shown ${await shown(page, named)} times`);
      expect(!(await isOn(action)), 'Compress is on');
      await page.getByRole('button', { name: `Remove ${notPdf.name}` }).click();
      await page.waitForFunction(() => !document.querySelector('button[data-run]')?.disabled, null, { timeout: 30_000 });
      expect(await shown(page, named) === 0, 'the message stays after the file is removed');
    } finally { await context.close(); }
  });

  await check(`/pdf-to-word ${notPdf.name} at ${width}: refused on choose, no "That did not work" or Try again`, async () => {
    const { context, page, action } = await screen(width, '/pdf-to-word', notPdf);
    try {
      expect(await shown(page, NOT_PDF) === 1, `"${NOT_PDF}" shown ${await shown(page, NOT_PDF)} times`);
      expect(await page.getByText('That did not work').count() === 0, 'titled "That did not work"');
      expect(await page.getByRole('button', { name: 'Try again' }).count() === 0, 'offers to try the same file again');
      expect(!(await isOn(action)), 'the main action is on');
      await page.locator('input[type=file]').first().setInputFiles(qa);
      await page.waitForFunction(() => document.querySelector('button[data-run]')?.disabled === false, null, { timeout: 30_000 });
      expect(await shown(page, NOT_PDF) === 0, 'the message stays after choosing another file');
    } finally { await context.close(); }
  });

  await check(`/pdf-to-word with a real PDF at ${width}: no message, Convert on`, async () => {
    const { context, page, action } = await screen(width, '/pdf-to-word', qa);
    try {
      expect(await page.locator('[role=alert]').count() === 0, 'an alert is shown');
      expect(await isOn(action), 'the main action is off');
    } finally { await context.close(); }
  });

  await check(`/sanitize with a real PDF at ${width}: no message, action on`, async () => {
    const { context, page, action } = await screen(width, '/sanitize', qa);
    try {
      expect(await page.locator('[role=alert]').count() === 0, 'an alert is shown');
      expect(await isOn(action), 'the main action is off');
    } finally { await context.close(); }
  });
}

await check('/header-footer: Add waits for the character check, then turns on', async () => {
  const { context, page, action, releaseScripts } = await screen(1280, '/header-footer', qa, { holdScripts: true });
  try {
    expect(!(await isOn(action)), 'Add is on before the font that checks the characters has loaded');
    releaseScripts();
    await page.waitForFunction(() => !document.querySelector('button[data-run]')?.disabled, null, { timeout: 30_000 });
  } finally { await context.close(); }
});

await browser.close();
if (failures.length) {
  console.error(`FAIL ${failures.length} of ${failures.length + passed}\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log(`PASS: ${passed} checks`);
