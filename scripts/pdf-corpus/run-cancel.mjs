#!/usr/bin/env node
// Progress and Cancel on the 500-page files (make-fuzz-corpus.mjs --big): each tool starts its job,
// the progress line is read for a few seconds, Cancel is pressed, and the screen must stop, say so,
// save nothing, and answer taps again.
//   PDF_CHEF_URL=http://127.0.0.1:4173 node scripts/pdf-corpus/run-cancel.mjs [--corpus output/fuzz-corpus] [--tools split,ocr]
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const corpus = opt('corpus', 'output/fuzz-corpus');
const baseUrl = process.env.PDF_CHEF_URL || 'http://127.0.0.1:4173';
const settingsKey = 'pdfchef.settings.v1';
const only = opt('tools', '').split(',').filter(Boolean);
const outDir = path.join('output', 'fuzz-tools', 'cancel');
const outFile = path.join(outDir, `results${only.length ? `-${only.join('-')}` : ''}.json`);

const JOBS = [
  { tool: 'compress', route: '/compress', file: 'big-image-500p' },
  { tool: 'split', route: '/split', file: 'big-text-500p', before: (page) => page.getByRole('radio', { name: 'One ZIP', exact: true }).check().catch(() => {}) },
  { tool: 'pdf-to-jpg', route: '/pdf-to-jpg', file: 'big-image-500p' },
  { tool: 'pdf-to-word', route: '/pdf-to-word', file: 'big-text-500p' },
  { tool: 'rotate', route: '/rotate', file: 'big-image-500p', before: (page) => page.getByRole('button', { name: /^Right 90°/ }).first().click({ timeout: 240_000 }) },
  // Extract Text reads a PDF's own words as soon as it is chosen: that read is the job.
  { tool: 'ocr', route: '/ocr', file: 'big-text-500p', autoStart: true },
];

const progressText = (page) => page.evaluate(() => {
  const bar = [...document.querySelectorAll('[role="progressbar"], progress')].find((el) => el.getBoundingClientRect().width > 0);
  const line = bar?.closest('[class*="tk-"]') ?? bar?.parentElement;
  return bar ? `${bar.getAttribute('aria-valuenow') ?? ''}% ${(line?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)}` : null;
});

const results = [];
const browser = await chromium.launch();
await fs.mkdir(outDir, { recursive: true });
for (const job of JOBS.filter((j) => !only.length || only.includes(j.tool))) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true, locale: 'en-US', serviceWorkers: 'block' });
  await context.addInitScript(() => {
    const stall = { max: 0, last: performance.now() };
    Object.defineProperty(window, '__stall', { value: stall });
    setInterval(() => { const now = performance.now(); stall.max = Math.max(stall.max, now - stall.last - 100); stall.last = now; }, 100);
  });
  await context.addInitScript((key) => {
    localStorage.setItem(key, JSON.stringify({ onboardingComplete: true, keepLocalHistory: false, autoDownload: true, confirmLargeJobs: false }));
    sessionStorage.setItem('pdfchef.mobile-app-welcome.dismissed.v1', 'true');
  }, settingsKey);
  const page = await context.newPage();
  const record = { tool: job.tool, file: job.file, progress: [], downloads: 0, errors: [] };
  page.on('download', () => { record.downloads += 1; });
  page.on('pageerror', (error) => record.errors.push(String(error.message).slice(0, 200)));
  let crashed = false;
  page.on('crash', () => { crashed = true; });
  try {
    await page.goto(new URL(job.route, baseUrl).toString(), { waitUntil: 'domcontentloaded' });
    await page.locator('input[type=file]').first().setInputFiles(path.join(corpus, 'big', `${job.file}.pdf`));
    if (job.before) await job.before(page);
    const run = page.locator('button[data-run]:visible').first();
    if (!job.autoStart) {
      await run.waitFor({ timeout: 240_000 });
      const readyBy = Date.now() + 240_000;
      while (Date.now() < readyBy && !(await run.isEnabled().catch(() => false))) await page.waitForTimeout(300);
      await page.evaluate(() => { window.__stall.max = 0; });
      await run.click({ timeout: 5000 });
    }
    const pressed = Date.now();
    for (let i = 0; i < 8; i += 1) {
      await page.waitForTimeout(500);
      const text = await progressText(page);
      if (text && record.progress.at(-1) !== text) record.progress.push(`${((Date.now() - pressed) / 1000).toFixed(1)}s ${text}`);
    }
    await page.screenshot({ path: path.join(outDir, `${job.tool}-running.png`) });
    const cancel = page.getByRole('button', { name: /^Cancel/ }).first();
    record.cancelShown = await cancel.isVisible().catch(() => false);
    record.cancelName = record.cancelShown ? (await cancel.getAttribute('aria-label')) || (await cancel.textContent()) : null;
    if (record.cancelShown) {
      const asked = Date.now();
      await cancel.click({ timeout: 5000 });
      // Stopped: no progress bar left.
      await page.waitForFunction(() => ![...document.querySelectorAll('[role="progressbar"], progress')].some((el) => el.getBoundingClientRect().width > 0), null, { timeout: 60_000 }).catch(() => {});
      record.stopMs = Date.now() - asked;
      await page.waitForTimeout(3000);
      record.after = (await page.locator('[role="status"], [role="alert"]').allTextContents()).map((t) => t.trim()).filter(Boolean).slice(0, 3);
      record.runAgainEnabled = await run.isEnabled().catch(() => false);
      await page.screenshot({ path: path.join(outDir, `${job.tool}-after-cancel.png`) });
    } else {
      record.after = [await progressText(page) ?? 'no progress line'];
    }
    record.stallMs = Math.round(await page.evaluate(() => window.__stall.max));
  } catch (error) {
    record.errors.push(`harness: ${String(error.message).split('\n')[0].slice(0, 200)}`);
    await page.screenshot({ path: path.join(outDir, `${job.tool}-harness-stop.png`) }).catch(() => {});
  }
  record.crashed = crashed;
  results.push(record);
  console.log(`${job.tool.padEnd(12)} ${job.file.padEnd(16)} cancel ${record.cancelShown ? `stopped in ${record.stopMs}ms` : 'NOT SHOWN'} stall ${record.stallMs}ms downloads ${record.downloads} | ${record.progress.join(' > ').slice(0, 160)} | after: ${(record.after ?? []).join(' / ').slice(0, 120)} ${record.errors.join(' ')}`);
  await context.close();
}
await browser.close();
await fs.writeFile(outFile, JSON.stringify(results, null, 2));
