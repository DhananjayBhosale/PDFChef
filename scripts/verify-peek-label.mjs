#!/usr/bin/env node
// The eye that opens a page large sits on the page's bottom corner of each grid tile. It must never
// cover the tile's label ("Page 1 ↻ 90°"), which grows with the text size and can wrap.
//   PDF_CHEF_URL=http://127.0.0.1:4173 node scripts/verify-peek-label.mjs
import path from 'node:path';
import { chromium } from 'playwright';

const baseUrl = process.env.PDF_CHEF_URL || 'http://127.0.0.1:4173';
const fixture = path.resolve('tests/fixtures/pdf-corpus/plain-6p.pdf');
const TOOLS = [
  { route: '/rotate', ready: /^Right 90°/, after: (page) => page.getByRole('button', { name: /^Right 90°/ }).first().click() },
  { route: '/delete-pages', ready: 'Mark page 1' },
  { route: '/extract', ready: 'Page 1' },
];
const SIZES = [
  { name: 'default 390', viewport: { width: 390, height: 844 } },
  { name: 'largest 390', viewport: { width: 390, height: 844 }, textScale: 'larger' },
  { name: 'largest 360', viewport: { width: 360, height: 780 }, textScale: 'larger' },
  { name: 'large 1280', viewport: { width: 1280, height: 800 }, textScale: 'large' },
];

const failures = [];
const browser = await chromium.launch();
for (const size of SIZES) {
  const context = await browser.newContext({ viewport: size.viewport, deviceScaleFactor: 2, locale: 'en-US', serviceWorkers: 'block' });
  await context.addInitScript((scale) => {
    localStorage.setItem('pdfchef.settings.v1', JSON.stringify({ onboardingComplete: true, keepLocalHistory: false, autoDownload: false, confirmLargeJobs: false }));
    sessionStorage.setItem('pdfchef.mobile-app-welcome.dismissed.v1', 'true');
    if (scale) localStorage.setItem('pdfchef.appearance.text-scale.v1', scale);
  }, size.textScale ?? null);
  for (const tool of TOOLS) {
    const page = await context.newPage();
    await page.goto(new URL(tool.route, baseUrl).toString());
    await page.locator('input[type=file]').first().setInputFiles(fixture);
    await page.getByRole('button', { name: tool.ready, exact: typeof tool.ready === 'string' }).first().waitFor({ timeout: 60_000 });
    if (tool.after) await tool.after(page);
    await page.waitForTimeout(800);
    // Each grid tile with an eye: the eye's box against the label, the tile's last line of text.
    const overlaps = await page.evaluate(() => [...document.querySelectorAll('.tk-pagegrid .tk-peekbox')].map((box) => {
      const eye = box.querySelector(':scope > .tk-peek');
      const tile = box.firstElementChild;
      const label = tile?.lastElementChild;
      if (!eye || !label || eye === tile) return null;
      const range = document.createRange();
      range.selectNodeContents(label);
      const text = [...range.getClientRects()].filter((r) => r.width > 0);
      const e = eye.getBoundingClientRect();
      const hit = text.some((r) => r.left < e.right - 1 && r.right > e.left + 1 && r.top < e.bottom - 1 && r.bottom > e.top + 1);
      return hit ? `${label.textContent.trim()} (eye ${Math.round(e.top)}-${Math.round(e.bottom)}, label from ${Math.round(Math.min(...text.map((r) => r.top)))})` : null;
    }).filter(Boolean));
    const checked = await page.locator('.tk-pagegrid .tk-peekbox > .tk-peek').count();
    const line = `${size.name.padEnd(12)} ${tool.route.padEnd(14)} ${checked} eyes, ${overlaps.length ? `COVERS ${overlaps.slice(0, 2).join('; ')}` : 'clear'}`;
    console.log(line);
    if (!checked) failures.push(`${size.name} ${tool.route}: no eye found`);
    if (overlaps.length) failures.push(line);
    await page.close();
  }
  await context.close();
}
await browser.close();
if (failures.length) {
  console.error(`\nPEEK_LABEL: FAIL (${failures.length})`);
  process.exit(1);
}
console.log('\nPEEK_LABEL: PASS');
