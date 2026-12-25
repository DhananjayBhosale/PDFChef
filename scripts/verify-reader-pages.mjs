// Read PDF scrolls through the whole file. "Page by page", in the Go to card, shows one whole page at
// a time that turns like paper: with a finger, a tap at the side, the wheel, the keys and the buttons.
// Uses a file made here.
//
//   PDF_CHEF_URL=http://127.0.0.1:4173 node scripts/verify-reader-pages.mjs [--shots <folder>]
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { chromium } from 'playwright';
import { newContext, sizes } from './lib/tool-ui.mjs';

const origin = process.env.PDF_CHEF_URL || 'http://127.0.0.1:3000';
const shots = process.argv.includes('--shots') ? resolve(process.argv[process.argv.indexOf('--shots') + 1]) : null;
const out = resolve('output/web/reader-pages');
await mkdir(out, { recursive: true });
if (shots) await mkdir(shots, { recursive: true });

const PAGES = 9;
const doc = await PDFDocument.create();
const bold = await doc.embedFont(StandardFonts.HelveticaBold);
const font = await doc.embedFont(StandardFonts.Helvetica);
for (let index = 0; index < PAGES; index += 1) {
  const page = doc.addPage(index === 5 ? [842, 595] : [595, 842]);
  const { width, height } = page.getSize();
  page.drawRectangle({ x: 0, y: height - 120, width, height: 120, color: rgb(0.16 + index * 0.06, 0.32, 0.5 - index * 0.03) });
  page.drawText(`Page ${index + 1}`, { x: 48, y: height - 78, size: 40, font: bold, color: rgb(1, 1, 1) });
  for (let line = 0; line < Math.floor((height - 200) / 22); line += 1) page.drawText('The quick brown fox jumps over the lazy dog, and then once more for the reader.', { x: 48, y: height - 160 - line * 22, size: 12, font });
}
const sample = resolve(out, 'nine-pages.pdf');
await writeFile(sample, await doc.save());

const browser = await chromium.launch({ headless: true, args: ['--enable-gpu', '--ignore-gpu-blocklist'] });
const results = [];
const check = async (name, run) => {
  try { await run(); results.push([name, true]); console.log(`ok   ${name}`); } catch (error) {
    results.push([name, false]);
    console.log(`FAIL ${name}\n     ${String(error?.message ?? error).split('\n').slice(0, 6).join('\n     ')}`);
  }
};
const viewer = '[data-testid="pdf-zoom-viewport"]';
const line = (page) => page.locator('.tk-rtitle-page').innerText();
const onPage = (page, number) => page.waitForFunction((text) => document.querySelector('.tk-rtitle-page')?.textContent?.includes(text), `Page ${number} of`, { timeout: 5000 });
/** The page in the frame has its picture, and no sheet is in the air. */
const rests = (page) => page.waitForFunction(() => {
  const canvas = document.querySelector('[data-page-room] canvas:not([data-sharp-zoom])');
  return document.querySelector('[data-page-room] img') && (!canvas || canvas.style.visibility === 'hidden');
}, null, { timeout: 8000 });
const shot = (page, name) => (shots ? page.screenshot({ path: resolve(shots, `${name}.png`) }) : null);
const openCard = async (page) => { await page.locator('.tk-rgoto-open').click(); await page.locator('#viewer-go-to').waitFor(); };
const choose = async (page, value) => { await openCard(page); await page.locator(`#viewer-go-to [data-value="${value}"]`).click(); await page.locator('#viewer-go-to').waitFor({ state: 'detached' }); };

async function open(size, { rtl = false, calm = false, file = sample } = {}) {
  const context = await newContext(browser, size);
  if (rtl) await context.addInitScript(() => localStorage.setItem('pdfchef.locale.v1', 'ar-SA'));
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  if (calm) await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${origin}/view`);
  await page.locator('input[type=file]').first().setInputFiles(file);
  await page.locator('.tk-rgoto-open').waitFor();
  await page.waitForTimeout(400);
  return { context, page, errors };
}
/** A finger across the page, as a phone sends it. */
const swipe = async (page, from, to, { steps = 8, wait = 12, y = 420 } = {}) => {
  const cdp = await page.context().newCDPSession(page);
  const send = (type, x) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  await send('touchStart', from);
  for (let step = 1; step <= steps; step += 1) { await send('touchMove', from + ((to - from) * step) / steps); await page.waitForTimeout(wait); }
  await send('touchEnd');
  await cdp.detach();
};

{
  const { context, page, errors } = await open(sizes[0]);
  await check('phone: the file opens as one long scroll', async () => {
    assert.equal(await page.locator('[id^="viewer-page-"]').count(), PAGES);
    assert.equal(await page.locator('[data-page-room]').count(), 0);
    assert.ok(await page.locator(viewer).evaluate((node) => node.scrollHeight > node.clientHeight * 3));
  });
  await check('phone: Page by page shows the page being read, whole', async () => {
    await openCard(page);
    await page.locator('#viewer-go-to-page').fill('3');
    await page.locator('#viewer-go-to-page').press('Enter');
    await onPage(page, 3);
    await openCard(page);
    await shot(page, 'phone-card');
    await page.keyboard.press('Escape');
    await choose(page, 'pages');
    await rests(page);
    assert.match(await line(page), /Page 3 of 9/);
    assert.equal(await page.locator('[id^="viewer-page-"]').count(), 0);
    const [picture, room] = [await page.locator('[data-page-room] img').boundingBox(), await page.locator('[data-page-room]').boundingBox()];
    assert.ok(picture.x >= room.x && picture.x + picture.width <= room.x + room.width + 1, 'the whole width');
    assert.ok(picture.y >= room.y && picture.y + picture.height <= room.y + room.height + 1, 'the whole height');
    await shot(page, 'phone-pages');
  });
  await check('phone: a finger turns the page, forward and back', async () => {
    await swipe(page, 330, 60);
    await onPage(page, 4);
    await rests(page);
    await swipe(page, 60, 330);
    await onPage(page, 3);
    await rests(page);
  });
  await check('phone: a short, slow pull falls back', async () => {
    await swipe(page, 300, 250, { steps: 10, wait: 40 });
    await rests(page);
    assert.match(await line(page), /Page 3 of 9/);
  });
  await check('phone: a tap at the side turns the page, one in the middle shows and hides the buttons', async () => {
    const float = page.locator('[data-zoom-float]');
    await page.touchscreen.tap(375, 420);
    await onPage(page, 4);
    await rests(page);
    assert.equal(await float.getAttribute('data-hidden'), '', 'the buttons leave the page free');
    await page.touchscreen.tap(195, 420);
    await page.waitForFunction(() => !document.querySelector('[data-zoom-float]').hasAttribute('data-hidden'));
    await page.touchscreen.tap(12, 420);
    await onPage(page, 3);
    await rests(page);
  });
  await check('phone: the buttons turn, and stop at the ends', async () => {
    const next = page.getByRole('button', { name: 'Next page', exact: true });
    const previous = page.getByRole('button', { name: 'Previous page', exact: true });
    await page.touchscreen.tap(195, 420);
    await next.click();
    await onPage(page, 4);
    for (const number of [3, 2, 1]) { await previous.click(); await onPage(page, number); }
    assert.equal(await previous.isDisabled(), true);
    const pill = await page.locator('[data-zoom-float]').boundingBox();
    assert.ok(pill.x >= 11 && pill.x + pill.width <= 390 - 11, `the pill fits: ${pill.x} ${pill.width}`);
  });
  await check('phone: a page of another shape comes whole', async () => {
    await openCard(page);
    await page.locator('#viewer-go-to-page').fill('6');
    await page.locator('#viewer-go-to-page').press('Enter');
    await onPage(page, 6);
    await rests(page);
    await page.waitForFunction(() => { const image = document.querySelector('[data-page-room] section img, [data-page-room] img'); return image.naturalWidth > image.naturalHeight; });
  });
  await check('phone: Scroll comes back on the same page, and the choice is kept for the next file', async () => {
    await choose(page, 'scroll');
    await page.locator('#viewer-page-6').waitFor();
    await page.waitForTimeout(500);
    assert.match(await line(page), /Page 6 of 9/);
    const gap = await page.evaluate((selector) => document.getElementById('viewer-page-6').getBoundingClientRect().top - document.querySelector(selector).getBoundingClientRect().top, viewer);
    assert.ok(Math.abs(gap - 12) < 4, `page 6 is at the top: ${gap}`);
    await choose(page, 'pages');
    await page.reload();
    await page.goto(`${origin}/view`);
    await page.locator('input[type=file]').first().setInputFiles(sample);
    await page.locator('[data-page-room] img').waitFor();
  });
  assert.deepEqual(errors, []);
  await context.close();
}
{
  const { context, page, errors } = await open(sizes[3]);
  await choose(page, 'pages');
  await rests(page);
  await shot(page, 'desktop-pages');
  await check('desktop: the keys turn the page', async () => {
    // The card gave the focus back to the page line, where Space opens it again; a click on the page takes it.
    await page.mouse.click(720, 450);
    for (const [key, number] of [['ArrowRight', 2], ['PageDown', 3], [' ', 4], ['ArrowLeft', 3], ['PageUp', 2], ['End', 9], ['Home', 1]]) {
      await page.keyboard.press(key);
      await onPage(page, number);
      await rests(page);
    }
  });
  await check('desktop: the arrow keys do not turn the page while something is typed or chosen', async () => {
    await page.keyboard.press('ControlOrMeta+f');
    await page.locator('.tk-rsearch input').fill('fox');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('End');
    assert.match(await line(page), /Page 1 of 9/);
    await page.keyboard.press('Escape');
    await openCard(page);
    await page.keyboard.press('ArrowRight');
    assert.match(await line(page), /Page 1 of 9/);
    await page.keyboard.press('Escape');
  });
  await check('desktop: one push of the wheel turns one page, a new push the next', async () => {
    await page.mouse.move(720, 450);
    for (const delta of [30, 60, 40, 25, 12, 6, 3]) { await page.mouse.wheel(0, delta); await page.waitForTimeout(16); }
    await onPage(page, 2);
    await page.waitForTimeout(300);
    assert.match(await line(page), /Page 2 of 9/);
    await page.mouse.wheel(0, 100);
    await onPage(page, 3);
    await page.waitForTimeout(300);
    await page.mouse.wheel(0, -100);
    await onPage(page, 2);
    await rests(page);
  });
  await check('desktop: a zoomed page is moved by the wheel, not turned, and the next page starts whole', async () => {
    const zoomIn = page.getByRole('button', { name: 'Zoom in', exact: true });
    for (let press = 0; press < 4; press += 1) await zoomIn.click();
    await page.waitForTimeout(300);
    await page.mouse.move(720, 450);
    await page.mouse.wheel(0, 200);
    await page.waitForTimeout(250);
    assert.match(await line(page), /Page 2 of 9/);
    await page.keyboard.press('ArrowRight');
    await onPage(page, 3);
    await page.waitForFunction((selector) => document.querySelector(selector).dataset.pdfZoom === '1.000', viewer);
  });
  await check('desktop: a search goes to its page', async () => {
    await page.keyboard.press('ControlOrMeta+f');
    await page.locator('.tk-rsearch input').fill('Page 8');
    await page.keyboard.press('Enter');
    await onPage(page, 8);
    await rests(page);
  });
  assert.deepEqual(errors, []);
  await context.close();
}
{
  const { context, page } = await open(sizes[0], { rtl: true });
  await check('right to left: the pages run the other way', async () => {
    await choose(page, 'pages');
    await rests(page);
    const number = () => page.locator('.tk-rtitle-page').innerText();
    const first = await number();
    await swipe(page, 60, 300, { y: 380 });
    await page.waitForFunction((text) => document.querySelector('.tk-rtitle-page').textContent !== text, first);
    await rests(page);
    const second = await number();
    await page.keyboard.press('ArrowLeft');
    await page.waitForFunction((text) => document.querySelector('.tk-rtitle-page').textContent !== text, second);
    const third = await number();
    await rests(page);
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction((text) => document.querySelector('.tk-rtitle-page').textContent === text, second);
    assert.notEqual(third, first);
    await shot(page, 'rtl-pages');
  });
  await context.close();
}
{
  const { context, page } = await open(sizes[0], { calm: true });
  await check('Reduce Motion: the page changes without a sheet', async () => {
    await choose(page, 'pages');
    await page.locator('[data-page-room] img').waitFor();
    await swipe(page, 330, 60);
    await onPage(page, 2);
    assert.equal(await page.locator('[data-page-room] canvas:not([data-sharp-zoom])').count(), 0);
  });
  await context.close();
}
await browser.close();
const failed = results.filter(([, ok]) => !ok).length;
console.log(`${results.length - failed} of ${results.length} passed`);
process.exit(failed ? 1 : 0);
