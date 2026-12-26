#!/usr/bin/env node
// The apps' screen never zooms, so every place that shows a PDF page has its own way to open it large:
// the eye and two fingers on a grid tile, and the eye on a file row, photo or Compare pane. The eye
// sits on the tile's bottom corner and must never cover the label ("Page 1 ↻ 90°"), which grows with
// the text size and can wrap.
//   PDF_CHEF_URL=http://127.0.0.1:4173 node scripts/verify-peek-label.mjs
import path from 'node:path';
import { chromium } from 'playwright';

const baseUrl = process.env.PDF_CHEF_URL || 'http://127.0.0.1:4173';
const fixture = path.resolve('tests/fixtures/pdf-corpus/plain-6p.pdf');
const TOOLS = [
  { route: '/rotate', ready: /^Right 90°/, after: (page) => page.getByRole('button', { name: /^Right 90°/ }).first().click() },
  { route: '/delete-pages', ready: 'Mark page 1' },
  { route: '/extract', ready: 'Page 1' },
  { route: '/split', ready: /^Page 1\b/ },
  { route: '/remove-blank-pages', ready: /page 1$/i },
];
const photos = ['tests/fixtures/photos/tall.jpg', 'tests/fixtures/photos/wide.jpg'].map((file) => path.resolve(file));
const OTHERS = [
  { route: '/merge', files: [fixture, fixture], eye: 'Preview plain-6p.pdf' },
  { route: '/batch', files: [fixture, fixture], eye: 'Preview plain-6p.pdf' },
  { route: '/make-pdf', files: photos, eye: 'Preview page 1' },
  { route: '/compare', files: [fixture, fixture], eye: 'Preview plain-6p.pdf' },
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
// Opening: a tap on the eye, and on a grid two fingers on the page as well.
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: 'en-US', serviceWorkers: 'block' });
await context.addInitScript(() => {
  localStorage.setItem('pdfchef.workspace.settings.v1', JSON.stringify({ onboardingComplete: true, keepLocalHistory: false, autoDownload: false, confirmLargeJobs: false }));
  sessionStorage.setItem('pdfchef.mobile-app-welcome.dismissed.v1', 'true');
});
/** Whether the large view opens after `gesture`; it is closed again. */
const opens = async (page, gesture) => {
  await gesture();
  const dialog = page.getByRole('dialog');
  const shown = await dialog.first().waitFor({ timeout: 10_000 }).then(() => true, () => false);
  if (shown) {
    await page.keyboard.press('Escape');
    await dialog.first().waitFor({ state: 'detached' });
  }
  return shown;
};
const spread = async (page, target) => {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  const cdp = await context.newCDPSession(page);
  const at = (gap) => [-1, 1].map((side, id) => ({ x: box.x + box.width / 2 + side * gap, y: box.y + box.height / 2, id }));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(10) });
  for (const gap of [20, 35, 55]) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(gap) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
};
for (const tool of TOOLS) {
  const page = await context.newPage();
  await page.goto(new URL(tool.route, baseUrl).toString());
  await page.locator('input[type=file]').first().setInputFiles(fixture);
  const eye = page.locator('.tk-pagegrid .tk-peekbox > .tk-peek').first();
  await eye.waitFor({ timeout: 60_000 });
  await page.waitForTimeout(800);
  if (!await opens(page, () => eye.tap())) failures.push(`${tool.route}: the eye opens nothing`);
  if (!await opens(page, () => spread(page, page.locator('.tk-pagegrid [data-peek-page]').first()))) failures.push(`${tool.route}: two fingers on a page open nothing`);
  console.log(`opens large  ${tool.route}`);
  await page.close();
}
for (const tool of OTHERS) {
  const page = await context.newPage();
  await page.goto(new URL(tool.route, baseUrl).toString());
  const inputs = page.locator('input[type=file]');
  await inputs.first().waitFor({ state: 'attached', timeout: 60_000 });
  if (tool.route === '/compare') {
    for (const [index, file] of tool.files.entries()) await inputs.nth(index).setInputFiles(file);
  } else await page.locator('input[type=file][multiple]').first().setInputFiles(tool.files);
  const eye = page.getByRole('button', { name: tool.eye, exact: true }).first();
  const shown = await eye.waitFor({ timeout: 60_000 }).then(() => true, () => false);
  await page.waitForTimeout(800);
  if (!shown || !await opens(page, () => eye.tap())) failures.push(`${tool.route}: "${tool.eye}" opens nothing`);
  console.log(`opens large  ${tool.route}`);
  await page.close();
}
// Extract Text draws its page cards only after it has read the file.
{
  const page = await context.newPage();
  await page.goto(new URL('/ocr', baseUrl).toString());
  await page.locator('input[type=file]').first().setInputFiles(fixture);
  await page.locator('.tk-primary').filter({ visible: true }).first().click();
  const card = page.locator('.tk-ocr [data-peek-page]').first();
  await card.waitFor({ timeout: 120_000 });
  await page.waitForTimeout(800);
  if (!await opens(page, () => page.locator('.tk-ocr .tk-peek').first().tap())) failures.push('/ocr: the eye on a page card opens nothing');
  if (!await opens(page, () => spread(page, card))) failures.push('/ocr: two fingers on a page card open nothing');
  console.log('opens large  /ocr');
  await page.close();
}
await context.close();
await browser.close();
if (failures.length) {
  console.error(`\nPEEK_LABEL: FAIL (${failures.length})`);
  process.exit(1);
}
console.log('\nPEEK_LABEL: PASS');
