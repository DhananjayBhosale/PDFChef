// The app's animations (owner, 24 Dec 2026): each one ends where it should and leaves nothing behind,
// also when it is interrupted, right to left, without WebGL and with less motion.
//
//   PDF_CHEF_URL=http://127.0.0.1:4173 node scripts/verify-motion.mjs [part of a check's name] [--webkit | --chrome]
//
// The paper page turn needs a graphics chip. Where the browser has none, those checks say so and the
// flat turn is checked in their place.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { fingers, given, heard, inWebkit, launch, listen, wanted as only } from './lib/touch.mjs';
import { ensureFixtures, fixtureFiles, lockedPdfPassword, newContext, openResultSheet, qaPdf, sizes } from './lib/tool-ui.mjs';

const origin = process.env.PDF_CHEF_URL || 'http://127.0.0.1:4173';
const phone = sizes.find((size) => size.key === '390x844');
const desktop = sizes.find((size) => size.key === '1440x900');
await ensureFixtures(chromium);

const dir = join(tmpdir(), `pdfchef-motion-${process.pid}`);
await mkdir(dir, { recursive: true });
const makePdf = async (name, shapes) => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.HelveticaBold);
  shapes.forEach((shape, index) => pdf.addPage(shape).drawText(String(index + 1), { x: 70, y: 120, size: 90, font }));
  const path = join(dir, name);
  await writeFile(path, await pdf.save());
  return path;
};
const nine = await makePdf('nine.pdf', Array.from({ length: 9 }, () => [300, 420]));
const mixed = await makePdf('mixed.pdf', [[300, 420], [420, 300], [300, 420]]);

// The real graphics chip: with software drawing the app turns its pages flat.
const browser = await launch(['--enable-gpu', '--ignore-gpu-blocklist', ...(process.platform === 'win32' ? ['--use-angle=d3d11'] : [])]);
let passed = 0;
let failed = 0;
const chip = await (async () => {
  const page = await browser.newPage();
  const found = await page.evaluate(() => Boolean(document.createElement('canvas').getContext('webgl', { failIfMajorPerformanceCaveat: true })));
  await page.close();
  return found;
})();
// WebKit on Windows draws slowly, and the app then turns its pages flat: either is right there.
const paper = chip && !inWebkit;
console.log(chip ? 'paper page turn: drawn by the graphics chip' : 'NOTE  no graphics chip here: pages turn flat, the paper turn itself is not checked');

const pause = (page, ms) => page.waitForTimeout(ms);
const contexts = new Map();
const open = async (size, route, files, ready, { init, reduce = false } = {}) => {
  // One context per screen size, so the app comes from the browser's cache after the first time.
  const own = Boolean(init);
  const context = own ? await newContext(browser, size) : (contexts.get(size.key) ?? await newContext(browser, size));
  if (own) await context.addInitScript(init); else contexts.set(size.key, context);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  if (reduce) await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${origin}${route}`);
  if (files) await page.locator('input[type=file]').first().setInputFiles(await given(files));
  await ready(page);
  await pause(page, 500);
  return { page, context, errors, touch: await fingers(page), close: () => (own ? context.close() : page.close()) };
};
const drawn = (selector, count) => async (page) => {
  await page.locator(selector).nth(count - 1).waitFor();
  await page.waitForFunction(() => !document.querySelector('[data-pdf-loading-progress]'), null, { timeout: 60_000 });
};
const reorder = (size, more = {}) => open(size, '/reorder', more.file ?? nine, drawn('[data-page-item]', more.count ?? 9), more);
/** Nothing is left over: no copy, no running animation with an end, no picture that stayed hidden. */
const leftOver = () => ({
  copies: document.querySelectorAll('[data-ghost], .tk-carry').length,
  running: document.getAnimations().filter((one) => one.playState === 'running' && Number.isFinite(one.effect?.getComputedTiming().endTime)).map((one) => one.effect.target?.className ?? '?'),
  hidden: [...document.querySelectorAll('img')].filter((img) => img.style.visibility === 'hidden').length,
});
const nothingLeft = async (page, ms = 900) => {
  await pause(page, ms);
  let left = await page.evaluate(leftOver);
  // WebKit on Windows draws at about 20 frames a second and starts late: it gets up to 3 s more to finish.
  for (let more = 0; inWebkit && more < 20 && (left.copies || left.running.length || left.hidden); more += 1) {
    await pause(page, 150);
    left = await page.evaluate(leftOver);
  }
  assert.deepEqual(left, { copies: 0, running: [], hidden: 0 });
};
const check = async (name, run) => {
  if (!name.includes(only)) return;
  // What the browser itself does with a finger or a second tab, WebKit does not do here.
  if (inWebkit && /a pinch still zooms|opened in another tab/.test(name)) { console.log(`skip  ${name} (not in WebKit)`); return; }
  const began = performance.now();
  let session = null;
  try {
    await run(async (make, ...args) => { session = await make(...args); return session; });
    if (session) assert.deepEqual(session.errors, [], 'errors in the page');
    passed += 1;
    console.log(`ok    ${name} (${((performance.now() - began) / 1000).toFixed(1)} s)`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${name}\n      ${String(error.message).split('\n').slice(0, 40).join('\n      ')}`);
    await session?.page.screenshot({ path: join(process.env.PDF_CHEF_OUTPUT || dir, `fail-${name.replace(/\W+/g, '-').slice(0, 60)}.png`) }).catch(() => undefined);
  } finally {
    await session?.close();
  }
};

// ------------------------------------------------------------------ the large preview

const dialog = (page) => page.getByRole('dialog');
const button = (page, name) => dialog(page).getByRole('button', { name, exact: true });
const pageShown = async (page) => Number((await dialog(page).getByRole('heading').first().innerText()).match(/(\d+) of \d+/)[1]);
/** What stands in the frame at rest: one page, no sheet in the air. */
const frameAtRest = async (page) => {
  await nothingLeft(page);
  assert.deepEqual(await page.evaluate(() => {
    const room = document.querySelector('[data-page-room]');
    return {
      pages: [...room.querySelectorAll('img')].filter((img) => getComputedStyle(img).visibility !== 'hidden').length,
      sheets: [...room.querySelectorAll('canvas')].filter((canvas) => canvas.width > 1 && canvas.style.visibility === 'visible').length,
    };
  }), { pages: 1, sheets: 0 });
};
/** Whether a sheet of paper is in the air now. */
const paperInAir = (page) => page.evaluate(() => [...document.querySelectorAll('[data-page-room] > [aria-hidden] > canvas')].some((canvas) => canvas.style.visibility === 'visible'));
const preview = async (page, number = 1) => {
  await page.getByRole('button', { name: new RegExp(`^Preview page ${number}$`) }).first().click();
  await dialog(page).locator('[data-preview-zoom] img').waitFor();
  await pause(page, 1300);
};

for (const size of [phone, desktop]) {
  await check(`Preview ${size.key}: pages turn forward, back and fast`, async (use) => {
    const { page } = await use(reorder, size);
    await preview(page);
    await frameAtRest(page);
    await button(page, 'Next page').click();
    await pause(page, 160);
    if (paper) assert.equal(await paperInAir(page), true, 'a sheet of paper is in the air');
    await frameAtRest(page);
    assert.equal(await pageShown(page), 2);
    await button(page, 'Previous page').click();
    await pause(page, 160);
    if (paper) assert.equal(await paperInAir(page), true);
    await frameAtRest(page);
    assert.equal(await pageShown(page), 1);
    for (let step = 0; step < 6; step += 1) { await page.keyboard.press('ArrowRight'); await pause(page, 60); }
    await frameAtRest(page);
    assert.equal(await pageShown(page), 7);
    // There and back again before the first sheet is down.
    await page.keyboard.press('ArrowRight'); await pause(page, 120);
    await page.keyboard.press('ArrowLeft'); await pause(page, 90);
    await page.keyboard.press('ArrowRight');
    await frameAtRest(page);
    assert.equal(await pageShown(page), 8);
  });
}

await check('Preview phone: a finger pulls the page; let go early it falls back', async (use) => {
  const { page, touch } = await use(reorder, phone);
  await preview(page);
  const pull = async (from, to, ms, early = false) => {
    await touch.down(from, 470);
    await touch.glide({ x: from, y: 470 }, { x: to, y: 460 }, ms);
    // A hand that stops first does not throw the page.
    if (early) for (let hold = 0; hold < 12; hold += 1) { await touch.move(to + (hold % 2), 460); await pause(page, 16); }
    if (paper) assert.equal(await paperInAir(page), true, 'the page is in the hand');
    await touch.up();
  };
  await pull(330, 290, 260, true);
  await frameAtRest(page);
  assert.equal(await pageShown(page), 1, 'let go early');
  await pull(340, 60, 420);
  await frameAtRest(page);
  assert.equal(await pageShown(page), 2, 'pulled over');
  await listen(page);
  await touch.flick({ x: 330, y: 470 }, { x: 230, y: 460 }, 90);
  await frameAtRest(page);
  assert.equal(await pageShown(page), 3, `a quick flick is enough ${await heard(page)}`);
  await pull(50, 340, 420);
  await frameAtRest(page);
  assert.equal(await pageShown(page), 2, 'pulled back');
  // Up and down it does nothing.
  await touch.down(200, 600);
  await touch.glide({ x: 200, y: 600 }, { x: 206, y: 300 }, 240);
  await touch.up();
  await frameAtRest(page);
  assert.equal(await pageShown(page), 2);
});

await check('Preview phone: the first and the last page have nothing to pull', async (use) => {
  const { page, touch } = await use(reorder, phone);
  await preview(page);
  await touch.down(50, 470); await touch.glide({ x: 50, y: 470 }, { x: 330, y: 470 }, 300); await touch.up();
  await frameAtRest(page);
  assert.equal(await pageShown(page), 1);
  for (let step = 0; step < 8; step += 1) { await page.keyboard.press('ArrowRight'); await pause(page, 120); }
  await frameAtRest(page);
  assert.equal(await pageShown(page), 9);
  await touch.down(330, 470); await touch.glide({ x: 330, y: 470 }, { x: 50, y: 470 }, 300); await touch.up();
  await frameAtRest(page);
  assert.equal(await pageShown(page), 9);
});

await check('Preview phone: a second finger ends the pull, and a pinch still zooms', async (use) => {
  const { page, touch } = await use(reorder, phone);
  await preview(page);
  await touch.down(250, 470);
  await touch.glide({ x: 250, y: 470 }, { x: 170, y: 470 }, 160);
  await touch.down(300, 300, 1);
  await touch.glide({ x: 300, y: 300 }, { x: 340, y: 180 }, 200, 1);
  await touch.up(1);
  await touch.up();
  await pause(page, 900);
  assert.equal(await paperInAir(page), false);
  assert.ok([1, 2].includes(await pageShown(page)));
});

await check('Preview phone: a zoomed page moves under the finger and does not turn', async (use) => {
  const { page, touch } = await use(reorder, phone);
  await preview(page);
  await button(page, 'Zoom in').click(); await pause(page, 400);
  await button(page, 'Zoom in').click(); await pause(page, 500);
  await touch.down(300, 470); await touch.glide({ x: 300, y: 470 }, { x: 80, y: 470 }, 260);
  assert.equal(await paperInAir(page), false);
  await touch.up();
  await pause(page, 500);
  assert.equal(await pageShown(page), 1);
  // The next page starts whole again.
  await button(page, 'Next page').click();
  await frameAtRest(page);
  assert.equal(await page.locator('[data-preview-zoom]').getAttribute('data-preview-zoom'), '1');
});

await check('Preview phone: right to left, the page turns the other way', async (use) => {
  const { page, touch } = await use(reorder, phone);
  await page.evaluate(() => { document.documentElement.dir = 'rtl'; });
  await preview(page);
  await touch.down(60, 470); await touch.glide({ x: 60, y: 470 }, { x: 330, y: 470 }, 400);
  if (paper) assert.equal(await paperInAir(page), true);
  await touch.up();
  await frameAtRest(page);
  assert.equal(await pageShown(page), 2);
});

await check('Preview phone: pages of another shape change without a turn', async (use) => {
  const { page, touch } = await use(reorder, phone, { file: mixed, count: 3 });
  await preview(page);
  await button(page, 'Next page').click();
  await pause(page, 100);
  assert.equal(await paperInAir(page), false);
  await frameAtRest(page);
  await touch.down(330, 470); await touch.glide({ x: 330, y: 470 }, { x: 60, y: 470 }, 260); await touch.up();
  await frameAtRest(page);
  assert.equal(await pageShown(page), 3);
});

await check('Preview desktop: without WebGL the page turns flat', async (use) => {
  const { page } = await use(reorder, desktop, { init: () => {
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function context(kind, ...rest) { return /webgl/.test(kind) ? null : get.call(this, kind, ...rest); };
  } });
  await preview(page);
  await button(page, 'Next page').click();
  await pause(page, 90);
  assert.equal(await page.locator('[data-page-room] img').count(), 2, 'the page being left is on its way');
  await frameAtRest(page);
  for (let step = 0; step < 4; step += 1) { await page.keyboard.press('ArrowRight'); await pause(page, 50); }
  await frameAtRest(page);
  assert.equal(await pageShown(page), 6);
});

await check('Preview desktop: the graphics chip goes away, the pages still turn', async (use) => {
  const { page } = await use(reorder, desktop);
  await preview(page);
  await page.evaluate(() => document.querySelectorAll('[data-page-room] > [aria-hidden] > canvas').forEach((canvas) => canvas.getContext('webgl')?.getExtension('WEBGL_lose_context')?.loseContext()));
  await pause(page, 200);
  await button(page, 'Next page').click();
  await frameAtRest(page);
  assert.equal(await pageShown(page), 2);
});

await check('Preview desktop: less motion, no paper and no flight', async (use) => {
  const { page } = await use(reorder, desktop, { reduce: true });
  await page.getByRole('button', { name: /^Preview page 2$/ }).first().click();
  await dialog(page).waitFor();
  assert.equal(await page.locator('[data-ghost]').count(), 0);
  await dialog(page).locator('[data-preview-zoom] img').waitFor();
  await pause(page, 600);
  await button(page, 'Next page').click();
  await pause(page, 80);
  assert.equal(await paperInAir(page), false);
  await frameAtRest(page);
  assert.equal(await pageShown(page), 3);
});

await check('Preview desktop: the small page grows into it and the page in view goes back to its own place', async (use) => {
  const { page } = await use(reorder, desktop);
  const opener = page.getByRole('button', { name: /^Preview page 2$/ }).first();
  await opener.click();
  await pause(page, 60);
  assert.ok(await page.locator('body > [data-ghost]').count(), 'the small page is on its way');
  await pause(page, 1500);
  await frameAtRest(page);
  await page.keyboard.press('Escape');
  await nothingLeft(page, 700);
  assert.equal(await dialog(page).count(), 0);
  // Safari gives a clicked button no focus, so there is none to give back.
  if (!inWebkit) assert.equal(await opener.evaluate((node) => node === document.activeElement), true, 'focus is back on what opened it');
});

await check('Preview desktop: opened and closed in a hurry, twenty times', async (use) => {
  const { page } = await use(reorder, desktop);
  for (let round = 0; round < 20; round += 1) {
    await page.getByRole('button', { name: new RegExp(`^Preview page ${1 + (round % 9)}$`) }).first().evaluate((node) => node.click());
    await pause(page, [10, 60, 180, 330, 500][round % 5]);
    await page.keyboard.press('Escape');
    await pause(page, [0, 40, 150][round % 3]);
  }
  await nothingLeft(page);
  assert.equal(await dialog(page).count(), 0);
  assert.equal(await page.locator('[data-page-item] img').evaluateAll((all) => all.every((img) => getComputedStyle(img).visibility === 'visible')), true);
});

await check('Preview desktop: zoom glides to the asked size, and presses add up', async (use) => {
  const { page } = await use(reorder, desktop);
  await preview(page);
  const zoom = () => page.locator('[data-preview-zoom]').getAttribute('data-preview-zoom').then(Number);
  const width = () => page.locator('[data-preview-zoom] img').first().evaluate((img) => img.getBoundingClientRect().width);
  const whole = await width();
  for (let step = 0; step < 3; step += 1) { await button(page, 'Zoom in').click(); await pause(page, 40); }
  await pause(page, 600);
  assert.ok(Math.abs(await width() / whole - await zoom()) < 0.01, `${await width() / whole} and ${await zoom()}`);
  await dialog(page).getByRole('button', { name: /Reset zoom/ }).first().click();
  await pause(page, 500);
  assert.ok(Math.abs(await width() - whole) < 1);
});

// ------------------------------------------------------------------ sheets and cards

const split = (size, more) => open(size, '/split', nine, drawn('.tk-gapbox', 9), more);
const slot = (page) => page.getByRole('button', { name: /^Pages per file/ }).first();
const card = (page) => page.locator('.tk-pop:visible').first();
const cardOpen = (page) => page.locator('.tk-pop-close:visible').count();
for (const less of [false, true]) {
  await check(`Setting card phone${less ? ', less motion' : ''}: pulled down it closes, pulled a little it stays`, async (use) => {
    const { page, touch } = await use(split, phone, { reduce: less });
    await slot(page).click();
    await pause(page, 600);
    const head = await page.locator('.tk-pop-head:visible').first().boundingBox();
    const at = { x: head.x + head.width * 0.4, y: head.y + head.height / 2 };
    await touch.down(at.x, at.y);
    await touch.glide(at, { x: at.x, y: at.y + 40 }, 300);
    for (let hold = 0; hold < 10; hold += 1) { await touch.move(at.x, at.y + 40 - (hold % 2)); await pause(page, 16); }
    await touch.up();
    await pause(page, 500);
    assert.equal(await cardOpen(page), 1, 'it falls back');
    assert.ok(Math.abs((await page.locator('.tk-pop-head:visible').first().boundingBox()).y - head.y) < 1, 'to where it was');
    await touch.down(at.x, at.y);
    await touch.glide(at, { x: at.x, y: at.y + 240 }, 260);
    await touch.up();
    await nothingLeft(page);
    assert.equal(await cardOpen(page), 0);
    // It opens again as it was.
    await slot(page).click();
    await pause(page, 600);
    assert.ok(Math.abs((await page.locator('.tk-pop-head:visible').first().boundingBox()).y - head.y) < 1, 'opened again in its place');
    await page.keyboard.press('Escape');
    await nothingLeft(page);
  });
}

// Chrome 159 reads `align-items: flex-end` back as `flow-end`; Playwright's own browser is older.
await check('Setting card phone, `flow-end`: pulled down it closes', async (use) => {
  const { page, touch } = await use(split, phone, { init: () => {
    const own = window.getComputedStyle.bind(window);
    window.getComputedStyle = (...of) => new Proxy(own(...of), { get: (style, name) => {
      const value = style[name];
      if (name === 'alignItems') return value.replace('flex-end', 'flow-end');
      return typeof value === 'function' ? value.bind(style) : value;
    } });
  } });
  assert.equal(await page.evaluate(() => { const box = document.createElement('div'); box.style.setProperty('align-items', 'flex-end'); document.body.append(box); const read = getComputedStyle(box).alignItems; box.remove(); return read; }), 'flow-end');
  await slot(page).click();
  await pause(page, 600);
  const head = await page.locator('.tk-pop-head:visible').first().boundingBox();
  const at = { x: head.x + head.width * 0.4, y: head.y + head.height / 2 };
  await touch.down(at.x, at.y);
  await touch.glide(at, { x: at.x, y: at.y + 240 }, 260);
  await touch.up();
  await nothingLeft(page);
  assert.equal(await cardOpen(page), 0);
});

await check('Split desktop: gaps open where the next file starts', async (use) => {
  const { page } = await use(split, desktop);
  const joins = () => page.locator('.tk-gapbox').evaluateAll((tiles) => tiles.map((tile) => tile.dataset.joins ?? '-').join(' '));
  const set = async (value) => {
    if (!(await cardOpen(page)) && !(await page.getByLabel('Pages per output PDF', { exact: true }).isVisible().catch(() => false))) await slot(page).click();
    await page.getByLabel('Pages per output PDF', { exact: true }).fill(String(value));
    await page.keyboard.press('Enter');
    await pause(page, 700);
  };
  assert.equal(await joins(), Array(9).fill('-').join(' '), 'one page per file: every page stands alone');
  await set(3);
  assert.equal(await joins(), Array(3).fill('next prev next prev').join(' '), 'three files of three pages');
  // The pages of one file stand closer than the pages of two files, and none covers another.
  const gaps = await page.locator('.tk-gapbox').evaluateAll((tiles) => tiles.slice(1).map((tile, index) => {
    const [a, b] = [tiles[index].getBoundingClientRect(), tile.getBoundingClientRect()];
    return Math.abs(a.top - b.top) < 2 ? { gap: b.left - a.right, same: Math.floor(index / 3) === Math.floor((index + 1) / 3) } : null;
  }).filter(Boolean));
  assert.ok(gaps.every(({ gap }) => gap >= 0), JSON.stringify(gaps));
  const inside = Math.max(...gaps.filter((one) => one.same).map((one) => one.gap));
  const between = gaps.filter((one) => !one.same).map((one) => one.gap);
  assert.ok(between.every((gap) => gap > inside + 4), `inside ${inside}, between ${between}`);
  const grid = await page.evaluate(() => { const c = document.querySelector('.tk-canvas'); return c.scrollWidth - c.clientWidth; });
  assert.equal(grid, 0, 'nothing sticks out');
});

// ------------------------------------------------------------------ jobs

const result = (page) => page.locator('.chef-result-card').first().waitFor({ timeout: 90_000 });
for (const less of [false, true]) {
  for (const size of [phone, desktop]) {
    await check(`Merge ${size.key}${less ? ', less motion' : ''}: the files gather, the button becomes the result`, async (use) => {
      const { page } = await use(open, size, '/merge', [nine, mixed, qaPdf], drawn('.tk-qrow', 3), { reduce: less });
      await page.locator('.tk-primary').filter({ visible: true }).first().click();
      await result(page);
      await nothingLeft(page, 1300);
      assert.equal(await page.locator('.tk-qrow').count(), 3, 'the list is as it was');
    });
  }
}

await check('Protect and Unlock desktop: the lock closes, the lock opens', async (use) => {
  const { page } = await use(open, desktop, '/protect', qaPdf, async (p) => { await p.locator('input[type=password]').first().waitFor(); });
  await page.locator('input[type=password]').first().fill('motion-check');
  assert.equal(await page.locator('.chef-lock').count(), 0);
  await page.locator('.tk-primary').filter({ visible: true }).first().click();
  await result(page);
  await nothingLeft(page);
  assert.equal(await page.locator('.chef-lock').count(), 1);
  await page.close();
  const next = await use(open, desktop, '/unlock', fixtureFiles.locked, async (p) => { await p.locator('#unlock-password').waitFor(); });
  await next.page.locator('#unlock-password').fill(lockedPdfPassword);
  assert.equal(await next.page.locator('.chef-lock').count(), 1);
  await next.page.locator('.tk-primary').filter({ visible: true }).first().click();
  await result(next.page);
  await nothingLeft(next.page);
});

for (const less of [false, true]) {
  for (const size of [phone, desktop]) {
    await check(`Sign ${size.key}${less ? ', less motion' : ''}: the signature lands on the page`, async (use) => {
      const { page } = await use(open, size, '/sign', qaPdf, async (p) => { await p.getByRole('button', { name: 'Add signature' }).filter({ visible: true }).first().waitFor(); await pause(p, 1500); }, { reduce: less });
      for (let stamp = 1; stamp <= 2; stamp += 1) {
        await page.getByRole('button', { name: 'Add signature' }).filter({ visible: true }).first().click();
        await page.locator('[aria-labelledby="create-signature-title"]').getByText('Type', { exact: true }).first().click();
        await page.getByLabel('Signature text').fill(`QA ${stamp}`);
        await page.getByRole('button', { name: 'Add stamp', exact: true }).click();
        await nothingLeft(page, 1200);
        assert.equal(await dialog(page).count(), 0);
        const stamps = page.getByLabel(/^Signature stamp/);
        assert.equal(await stamps.count(), stamp);
        assert.equal(await stamps.last().evaluate((node) => { let seen = 1; for (let at = node.querySelector('img'); at; at = at.parentElement) { const style = getComputedStyle(at); seen *= style.visibility === 'hidden' ? 0 : Number(style.opacity); } return seen; }), 1, 'the stamp shows');
      }
    });
  }
}

for (const less of [false, true]) {
  await check(`Large sheet phone${less ? ', less motion' : ''}: pulled down it closes, pulled a little it stays, its cross sends it away`, async (use) => {
    const { page, touch } = await use(open, phone, '/merge', [nine, qaPdf], drawn('.tk-qrow', 2), { reduce: less });
    await page.locator('.tk-primary').filter({ visible: true }).first().click();
    await result(page);
    await nothingLeft(page, 1300);
    const head = async () => {
      const box = await (await openResultSheet(page)).getByRole('heading').first().boundingBox();
      await pause(page, 600);
      return { x: box.x + box.width / 2, y: (await dialog(page).getByRole('heading').first().boundingBox()).y + box.height / 2 };
    };
    const pull = async (from, far, ms, rest) => {
      await touch.down(from.x, from.y);
      await touch.glide(from, { x: from.x, y: from.y + far }, ms);
      for (let hold = 0; hold < rest; hold += 1) { await touch.move(from.x, from.y + far - (hold % 2)); await pause(page, 16); }
      await touch.up();
    };
    const at = await head();
    await pull(at, 40, 300, 10);
    await pause(page, 500);
    assert.equal(await dialog(page).count(), 1, 'it falls back');
    await pull(at, 220, 200, 0);
    await nothingLeft(page);
    assert.equal(await dialog(page).count(), 0, 'it is gone');
    await head();
    const way = await dialog(page).getByRole('button', { name: 'Close', exact: true }).first().evaluate(async (cross) => {
      cross.click();
      await new Promise(requestAnimationFrame);
      const sheet = document.querySelector('.chef-scrim[data-ghost]')?.firstElementChild;
      return sheet?.getAnimations().map((one) => one.effect.getKeyframes().at(-1)).find((last) => last.opacity !== undefined || last.transform !== undefined) ?? null;
    });
    if (less) assert.equal(way?.opacity, '0', JSON.stringify(way)); else assert.match(way?.transform ?? '', /105%/, `it goes back down: ${JSON.stringify(way)}`);
    await nothingLeft(page);
    assert.equal(await dialog(page).count(), 0);
  });
}

// ------------------------------------------------------------------ the app around the tools

for (const size of [phone, desktop]) {
  await check(`Home ${size.key}: a tool's mark goes to its head and back`, async (use) => {
    const { page } = await use(open, size, '/', null, async (p) => { await p.locator('main a[href="/merge"]').first().waitFor(); });
    const link = (path) => page.locator(`main a[href="${path}"]`).filter({ visible: true }).first();
    const home = () => page.locator('main a[href="/merge"]').first().waitFor();
    // The place it flies to is empty while it is on its way, also when the tool's own head replaces the waiting one.
    await page.evaluate(() => {
      window.__twice = 0;
      const look = () => {
        const [flying, there] = [document.querySelector('body > img[data-ghost], body > svg[data-ghost]'), document.querySelector('.tk-top-name img, .tk-top-name svg')];
        if (flying && there && Number(getComputedStyle(there).opacity) > 0.5) {
          const [a, b] = [flying.getBoundingClientRect(), there.getBoundingClientRect()];
          if (Math.hypot(a.left - b.left, a.top - b.top) > 30) window.__twice += 1;
        }
        requestAnimationFrame(look);
      };
      look();
    });
    for (const path of ['/merge', '/split', '/compress']) {
      await link(path).click();
      await page.locator('.tk-top-name').first().waitFor();
      await nothingLeft(page, 800);
      assert.equal(await page.evaluate(() => window.__twice), 0, `${path}: the mark is drawn once`);
      await page.goBack();
      await home();
      await nothingLeft(page, 700);
    }
    // Back before it has arrived, and on to another tool.
    await link('/merge').click(); await pause(page, 60); await page.goBack(); await home();
    await link('/split').click(); await pause(page, 30); await page.goBack(); await home();
    await nothingLeft(page, 1500);
    assert.equal(new URL(page.url()).pathname, '/');
  });
}

await check('Home desktop: opened in another tab, this one stays as it is', async (use) => {
  const { page, context } = await use(open, desktop, '/', null, async (p) => { await p.locator('main a[href="/merge"]').first().waitFor(); });
  const [other] = await Promise.all([context.waitForEvent('page'), page.locator('main a[href="/merge"]').first().click({ modifiers: ['ControlOrMeta'] })]);
  await other.close();
  await nothingLeft(page);
});

await check('Help phone: answers open and close, also in a hurry', async (use) => {
  const { page } = await use(open, phone, '/help', null, async (p) => { await p.getByRole('button', { name: /uploaded anywhere/ }).waitFor(); });
  const question = page.getByRole('button', { name: /uploaded anywhere/ });
  const answer = async () => { const id = await question.getAttribute('aria-controls'); return id ? page.locator(`[id="${id}"]`).filter({ visible: true }).count() : 0; };
  await question.click(); await pause(page, 500);
  assert.equal(await question.getAttribute('aria-expanded'), 'true');
  assert.equal(await answer(), 1);
  for (let press = 0; press < 7; press += 1) { await question.click(); await pause(page, 45); }
  await nothingLeft(page, 600);
  assert.equal(await question.getAttribute('aria-expanded'), 'false');
  assert.equal(await answer(), 0);
});

for (const less of [false, true]) {
  await check(`Settings desktop${less ? ', less motion' : ''}: light and dark, also in a hurry`, async (use) => {
    const { page } = await use(open, desktop, '/settings', null, async (p) => { await p.getByRole('radio', { name: 'Dark', exact: true }).first().waitFor(); }, { reduce: less });
    const dark = () => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme.includes('dark') || document.documentElement.classList.contains('dark') || document.documentElement.dataset.theme === 'dark');
    const pick = (name) => page.getByRole('radio', { name, exact: true }).first().evaluate((node) => node.click());
    await pick('Dark'); await pause(page, 600);
    assert.equal(await dark(), true);
    await pick('Light'); await pause(page, 600);
    assert.equal(await dark(), false);
    for (let round = 0; round < 6; round += 1) { await pick(round % 2 ? 'Light' : 'Dark'); await pause(page, 40); }
    await pause(page, 700);
    assert.equal(await dark(), false, 'the last press counts');
    await page.getByRole('radio', { name: 'Dark', exact: true }).first().click();
    await pause(page, 500);
    assert.equal(await dark(), true, 'and the page takes presses again');
  });
}

await browser.close();
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
