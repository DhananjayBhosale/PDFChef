// Hold a page (or a file) to move it (owner, 24 Dec 2026): Reorder Pages, Merge and Batch, with real
// touches and a real mouse. A swipe scrolls, a tap taps, a hold lifts; what is saved is what is shown.
// Uses PDFs made here, each page a number of its own.
//
//   PDF_CHEF_URL=http://127.0.0.1:4173 node scripts/verify-hold-to-move.mjs [part of a check's name] [--webkit | --chrome]
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { fingers, given, heard, inWebkit, launch, listen, wanted as only } from './lib/touch.mjs';
import { newContext, photo, sizes } from './lib/tool-ui.mjs';

const origin = process.env.PDF_CHEF_URL || 'http://127.0.0.1:4173';
const phone = sizes.find((size) => size.key === '390x844');
const small = sizes.find((size) => size.key === '360x780');
const desktop = sizes.find((size) => size.key === '1440x900');
const tablet = { key: '820x1180', width: 820, height: 1180, phone: true };

const dir = join(tmpdir(), `pdfchef-hold-${process.pid}`);
await mkdir(dir, { recursive: true });
/** Page N is 200 + N points wide, so a saved file says its own order. */
const makePdf = async (name, pages) => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.HelveticaBold);
  for (let page = 1; page <= pages; page += 1) pdf.addPage([200 + page, 290]).drawText(String(page), { x: 70, y: 120, size: 60, font });
  const path = join(dir, name);
  await writeFile(path, await pdf.save());
  return path;
};
const nine = await makePdf('nine.pdf', 9);
const long = await makePdf('long.pdf', 120);
const queue = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((name, index) => makePdf(`${name}.pdf`, index + 1)));

const browser = await launch();
let failed = 0;
let passed = 0;

const pause = (page, ms) => page.waitForTimeout(ms);
const contexts = new Map();
const open = async (size, route, files, { ready, extra = {}, init } = {}) => {
  // One context per screen size, so the app comes from the browser's cache after the first time.
  const own = Boolean(init);
  const context = own ? await newContext(browser, size) : (contexts.get(size.key) ?? await newContext(browser, size));
  if (own) await context.addInitScript(init); else contexts.set(size.key, context);
  const page = await context.newPage();
  if (extra.reduce) await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${origin}${route}`);
  await page.locator('input[type=file]').first().setInputFiles(await given(files));
  await ready(page);
  await page.evaluate(() => {
    window.__menus = [];
    window.addEventListener('contextmenu', (event) => window.__menus.push(event.defaultPrevented));
  });
  return { page, context, errors, touch: await fingers(page), close: () => (own ? context.close() : page.close()) };
};
const reorderReady = (count) => async (page) => {
  await page.locator('[data-page-item]').nth(Math.min(count, 9) - 1).waitFor({ timeout: 30_000 });
  await page.waitForFunction((n) => document.querySelectorAll('[data-page-item]').length === n && !document.querySelector('[data-pdf-loading-progress]'), count, { timeout: 60_000 });
  await pause(page, 500);
};
const queueReady = (count) => async (page) => {
  await page.locator('.tk-qrow').nth(count - 1).waitFor({ timeout: 30_000 });
  await pause(page, 600);
};
const openReorder = (size, more = {}) => open(size, '/reorder', more.file ?? nine, { ready: reorderReady(more.count ?? 9), ...more });

const tile = (page, index) => page.locator('[data-page-item]').nth(index);
const row = (page, index) => page.locator('.tk-qrow').nth(index);
const box = async (locator) => locator.evaluate((node) => { const { left, top, width, height } = node.getBoundingClientRect(); return { left, top, width, height, x: left + width / 2, y: top + height / 2 }; });
/** A place on the item's picture, away from its buttons. */
const spot = async (page, index) => { const { left, top, width } = await box(tile(page, index)); return { x: left + width / 2, y: top + width * 0.55 }; };
/** On a row: its name, where no button is. */
const rowSpot = async (page, index) => box(row(page, index).locator('.tk-qrow-name'));
/** The order on the screen, by each tile's own page number. */
const order = (page) => page.locator('[data-page-item]').evaluateAll((tiles) => tiles.map((node) => Number(node.dataset.peekPage) + 1).join(' '));
const rowOrder = (page) => page.locator('.tk-qrow .tk-qrow-name').evaluateAll((names) => names.filter((node) => !node.closest('.tk-carry')).map((node) => node.textContent.trim()[0]).join(''));
const lifted = (page) => page.locator('.tk-carry').count();
const scrollTop = (page) => page.evaluate(() => document.querySelector('.tk-canvas').scrollTop);
const canUndo = (page) => page.getByRole('button', { name: 'Undo page reorder' }).isEnabled();
/** Held long enough to lift. The time itself is checked in "hold page 1", and in Chromium everywhere. */
const hold = async (page) => {
  await pause(page, 420);
  if (inWebkit) await page.locator('.tk-carry').waitFor({ state: 'attached', timeout: 2500 }).catch(() => undefined);
};
/** Nothing is left over from a move: no copy, no half-way tile, no mark on the page. */
const atRest = async (page) => {
  await pause(page, 420);
  // WebKit on Windows draws at 20 frames a second: it gets the time it needs, but it has to get there.
  if (inWebkit) await page.waitForFunction(() => !document.querySelector('.tk-carry, [data-ghost], [data-moving], [data-landing]'), null, { timeout: 2500 }).catch(() => undefined);
  assert.deepEqual(await page.evaluate(() => ({
    copies: document.querySelectorAll('.tk-carry, [data-ghost]').length,
    moving: [...document.querySelectorAll('[data-moving], [data-landing], [data-dragging]')].map((node) => `${node.dataset.moveKey ?? node.className} ${['moving', 'landing', 'dragging'].filter((name) => name in node.dataset)}: ${node.getAnimations().map((one) => `${one.playState} at ${one.currentTime}`)}`),
    root: 'chefDragging' in document.documentElement.dataset,
    off: [...document.querySelectorAll('[data-move-key]')].filter((node) => getComputedStyle(node).transform !== 'none').length,
    selection: String(getSelection()),
    dialogs: document.querySelectorAll('[role="dialog"]').length,
  })), { copies: 0, moving: [], root: false, off: 0, selection: '', dialogs: 0 });
};

const check = async (name, run) => {
  if (!name.includes(only)) return;
  // What the browser itself does with a finger or a second tab, WebKit does not do here.
  if (inWebkit && /a swipe that starts on a page scrolls|a swipe scrolls or does nothing|no menu, no selected text/.test(name)) { console.log(`skip  ${name} (not in WebKit)`); return; }
  const began = performance.now();
  let session = null;
  try {
    await run(async (...args) => { session = await args[0](...args.slice(1)); return session; });
    if (session) assert.deepEqual(session.errors, [], 'errors in the page');
    passed += 1;
    console.log(`ok    ${name} (${((performance.now() - began) / 1000).toFixed(1)} s)`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL  ${name}\n      ${String(error.message).split('\n').slice(0, 60).join('\n      ')}`);
    await session?.page.screenshot({ path: join(process.env.PDF_CHEF_OUTPUT || dir, `fail-${name.replace(/\W+/g, '-').slice(0, 60)}.png`) }).catch(() => undefined);
  } finally {
    await session?.close();
  }
};

// ------------------------------------------------------------------ Reorder, by finger

for (const size of [phone, small, tablet]) {
  await check(`Reorder ${size.key}: hold page 1, carry it to place 5`, async (use) => {
    const { page, touch } = await use(openReorder, size);
    const from = await spot(page, 0);
    const to = await spot(page, 4);
    const flat = await box(tile(page, 0));
    // A browser starts a CSS animation again when its tile is moved in the list: the pictures must not flash.
    await page.evaluate(() => { window.__faded = 0; document.addEventListener('animationstart', (event) => { if (event.target instanceof HTMLImageElement) window.__faded += 1; }); });
    await touch.down(from.x, from.y);
    await pause(page, 150);
    assert.equal(await lifted(page), 0, 'too early to lift');
    await pause(page, 260);
    assert.equal(await lifted(page), 1, 'the page is up');
    await touch.glide(from, to);
    // The copy is where the finger is, slightly larger than the page it was.
    const copy = await box(page.locator('.tk-lift'));
    assert.ok(Math.abs(copy.width / flat.width - 1.05) < 0.01, `copy ${copy.width}, tile ${flat.width}`);
    const under = await box(page.locator('.tk-carry'));
    assert.ok(Math.abs(under.left + (from.x - flat.left) - to.x) < 2, `the copy keeps to the finger: ${under.left} and ${to.x - from.x + flat.left}`);
    assert.equal(await order(page), '2 3 4 5 1 6 7 8 9', 'the others made room while it was in the air');
    assert.equal(await canUndo(page), false, 'not a step for Undo until it is let go');
    await touch.up();
    await atRest(page);
    assert.equal(await order(page), '2 3 4 5 1 6 7 8 9');
    await page.getByRole('button', { name: 'Undo page reorder' }).click();
    assert.equal(await order(page), '1 2 3 4 5 6 7 8 9', 'one Undo brings the whole move back');
    assert.equal(await canUndo(page), false);
    await page.getByRole('button', { name: 'Redo page reorder' }).click();
    assert.equal(await order(page), '2 3 4 5 1 6 7 8 9');
    await pause(page, 300);
    assert.equal(await page.evaluate(() => window.__faded), 0, 'no picture came in a second time');
  });
}

await check('Reorder phone: a swipe that starts on a page scrolls the list', async (use) => {
  const { page, touch } = await use(openReorder, phone, { file: long, count: 120 });
  const from = await spot(page, 7);
  await touch.down(from.x, from.y);
  await pause(page, 40);
  await touch.glide(from, { x: from.x, y: from.y - 260 }, 200);
  await touch.up();
  await pause(page, 400);
  assert.ok(await scrollTop(page) > 150, `scrolled by ${await scrollTop(page)}`);
  assert.equal(await canUndo(page), false);
  assert.equal(await lifted(page), 0, 'a quick swipe lifts nothing');
  // Slowly too: a finger that sets out after 0.2 s is still scrolling, and one that rests later lifts nothing.
  const before = await scrollTop(page);
  // On a page's picture: a fixed place on the screen could be a page's handle, which carries at once.
  const at = await spot(page, await page.locator('[data-page-item]').evaluateAll((tiles) => tiles.findIndex((node) => node.getBoundingClientRect().top > 330)));
  // Counted from the touch itself, not from when a page busy drawing 120 thumbnails has heard of it.
  // Chromium keeps moves of less than 15 px to itself: the finger has not set out yet.
  await listen(page);
  const landed = touch.down(at.x, at.y);
  await pause(page, 180);
  const setOut = touch.move(at.x, at.y - 24);
  await Promise.all([landed, setOut]);
  await touch.glide({ x: at.x, y: at.y - 24 }, { x: at.x, y: at.y - 120 }, 500);
  await pause(page, 700);
  assert.equal(await lifted(page), 0, `a slow swipe lifts nothing ${await heard(page)}`);
  await touch.up();
  await pause(page, 300);
  assert.ok(await scrollTop(page) > before + 60);
  assert.equal(await canUndo(page), false);
});

await check('Reorder phone: the list stands still while a page is carried', async (use) => {
  const { page, touch } = await use(openReorder, phone, { file: long, count: 120 });
  await page.evaluate(() => { document.querySelector('.tk-canvas').scrollTop = 900; });
  await pause(page, 300);
  const shown = await page.locator('[data-page-item]').evaluateAll((tiles) => tiles.findIndex((node) => node.getBoundingClientRect().top > 260));
  const from = await spot(page, shown + 1);
  await touch.down(from.x, from.y);
  await pause(page, 420);
  assert.equal(await lifted(page), 1);
  const top = await scrollTop(page);
  await touch.glide(from, { x: from.x, y: from.y + 60 }, 200);
  await touch.glide({ x: from.x, y: from.y + 60 }, { x: from.x, y: from.y - 40 }, 200);
  assert.equal(await scrollTop(page), top, 'the finger moves the page, not the list');
  await touch.up();
  await atRest(page);
});

await check('Reorder phone: carried to the edge, the list comes along, up and down', async (use) => {
  const { page, touch } = await use(openReorder, phone, { file: long, count: 120 });
  const canvas = await box(page.locator('.tk-canvas'));
  const from = await spot(page, 4);
  await touch.down(from.x, from.y);
  await pause(page, 400);
  const low = { x: from.x, y: canvas.top + canvas.height - 12 };
  await touch.glide(from, low);
  await pause(page, 1500);
  const reached = await scrollTop(page);
  assert.ok(reached > 600, `scrolled ${reached}`);
  const middle = { x: from.x, y: canvas.top + canvas.height / 2 };
  await touch.glide(low, middle, 150);
  await touch.up();
  await atRest(page);
  const now = (await order(page)).split(' ').map(Number);
  const place = now.indexOf(5);
  assert.ok(place > (inWebkit ? 12 : 20), `page 5 is now in place ${place + 1}`);
  assert.deepEqual(now.filter((n) => n !== 5), Array.from({ length: 119 }, (_, i) => (i < 4 ? i + 1 : i + 2)), 'the others kept their order');
  const landed = await box(tile(page, place));
  assert.ok(Math.abs(landed.y - middle.y) < landed.height, 'it is where it was let go');
  // And back up.
  const again = await spot(page, place);
  await touch.down(again.x, again.y);
  await pause(page, 400);
  const high = { x: again.x, y: canvas.top + 8 };
  await touch.glide(again, high);
  await page.waitForFunction(() => document.querySelector('.tk-canvas').scrollTop === 0, null, { timeout: 8000 });
  await touch.glide(high, { x: 60, y: canvas.top + 60 }, 120);
  await touch.up();
  await atRest(page);
  assert.equal((await order(page)).split(' ').indexOf('5'), 0, 'page 5 is first');
});

await check('Reorder phone: a page near the edge can be picked up without setting the list off', async (use) => {
  const { page, touch } = await use(openReorder, phone, { file: long, count: 120 });
  const canvas = await box(page.locator('.tk-canvas'));
  const x = (await spot(page, 1)).x;
  const y = canvas.top + canvas.height - 40;
  await touch.down(x, y);
  await pause(page, 900);
  assert.equal(await scrollTop(page), 0);
  await touch.up();
  await atRest(page);
});

await check('Reorder phone: a tap marks the page, a slow tap too, and a hold in place opens nothing', async (use) => {
  const { page, touch } = await use(openReorder, phone);
  const marked = () => page.locator('[data-page-item][data-selected]').evaluateAll((tiles) => tiles.map((node) => Number(node.dataset.peekPage) + 1).join());
  const at = await spot(page, 1);
  await touch.down(at.x, at.y); await pause(page, 60); await touch.up(); await pause(page, 200);
  assert.equal(await marked(), '2');
  const next = await spot(page, 2);
  await touch.down(next.x, next.y); await pause(page, 420); await touch.up(); await pause(page, 300);
  assert.equal(await marked(), '3', 'let go after 0.42 s without moving');
  await touch.down(next.x, next.y); await pause(page, 1100); await touch.up(); await pause(page, 300);
  assert.equal(await marked(), '3', 'held and put back: still the marked one');
  assert.equal(await order(page), '1 2 3 4 5 6 7 8 9');
  assert.equal(await canUndo(page), false, 'nothing moved, so nothing to undo');
  // The next tap is a tap again.
  await touch.down(at.x, at.y); await pause(page, 60); await touch.up(); await pause(page, 200);
  assert.equal(await marked(), '2');
  await atRest(page);
});

await check('Reorder phone: the long press belongs to the page: no menu, no selected text', async (use) => {
  const { page, touch } = await use(openReorder, phone);
  const at = await spot(page, 3);
  await touch.down(at.x, at.y);
  await pause(page, 1500);
  const menus = await page.evaluate(() => window.__menus);
  assert.ok(menus.every(Boolean), `menus ${JSON.stringify(menus)}`);
  assert.equal(await lifted(page), 1, 'the browser did not take the finger away');
  await touch.up();
  await atRest(page);
});

await check('Reorder phone: a second finger', async (use) => {
  const { page, touch } = await use(openReorder, phone);
  const [one, two, five] = [await spot(page, 0), await spot(page, 2), await spot(page, 4)];
  // Before the page lifts: a pinch, so nothing lifts.
  await touch.down(one.x, one.y);
  await pause(page, 100);
  await touch.down(two.x, two.y, 1);
  await pause(page, 700);
  assert.equal(await lifted(page), 0);
  await touch.up(1); await touch.up();
  await atRest(page);
  // While it is carried: the second finger does nothing, the first one goes on.
  await touch.down(one.x, one.y);
  await hold(page);
  await touch.down(two.x, two.y, 1);
  await touch.move(two.x + 60, two.y + 150, 1);
  await touch.up(1);
  assert.equal(await lifted(page), 1);
  await touch.glide(one, five);
  await touch.up();
  await atRest(page);
  assert.equal(await order(page), '2 3 4 5 1 6 7 8 9');
});

await check('Reorder phone: Escape (Android Back) puts the page back; the system taking the finger drops it', async (use) => {
  const { page, touch } = await use(openReorder, phone);
  const [one, five] = [await spot(page, 0), await spot(page, 4)];
  await touch.down(one.x, one.y);
  await hold(page);
  await touch.glide(one, five);
  await page.keyboard.press('Escape');
  assert.equal(await order(page), '1 2 3 4 5 6 7 8 9');
  await touch.up();
  await atRest(page);
  assert.equal(await canUndo(page), false);
  assert.match(page.url(), /\/reorder/);

  await touch.down(one.x, one.y);
  await hold(page);
  await touch.glide(one, five);
  await touch.cancel();
  await atRest(page);
  assert.equal(await order(page), '2 3 4 5 1 6 7 8 9', 'it stays where it was');
  assert.equal(await canUndo(page), true);
});

await check('Reorder phone: the buttons on a page still do their own work', async (use) => {
  const { page, touch } = await use(openReorder, phone);
  const down = await box(tile(page, 0).getByRole('button', { name: /down/ }));
  await touch.down(down.x, down.y);
  await pause(page, 700);
  assert.equal(await lifted(page), 0, 'a button held is not a page held');
  await touch.up();
  await pause(page, 400);
  assert.equal(await order(page), '2 1 3 4 5 6 7 8 9', 'and it moved the page one place');
  // The handle lifts at once, with no hold.
  const grip = await box(tile(page, 0).locator('[data-grip]'));
  await touch.down(grip.x, grip.y);
  await pause(page, 40);
  assert.equal(await lifted(page), 1);
  await touch.glide(grip, await box(tile(page, 2).locator('[data-grip]')));
  await touch.up();
  await atRest(page);
  assert.equal(await order(page), '1 3 2 4 5 6 7 8 9');
  // The eye opens the page.
  await tile(page, 0).getByRole('button', { name: /^Preview page/ }).tap();
  await page.getByRole('dialog').waitFor();
});

await check('Reorder phone: twenty moves in a row, then the saved file', async (use) => {
  const { page, touch } = await use(openReorder, phone);
  const model = Array.from({ length: 9 }, (_, index) => index + 1);
  let seed = 7;
  const random = (below) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * below); };
  for (let turn = 0; turn < 20; turn += 1) {
    const from = random(9);
    const to = random(9);
    const [a, b] = [await spot(page, from), await spot(page, to)];
    await touch.down(a.x, a.y);
    if (inWebkit) await hold(page); else await pause(page, 330);
    await touch.glide(a, b, 100);
    await touch.up();
    model.splice(to, 0, ...model.splice(from, 1));
    // The next one starts at once every other time, while the last is still landing.
    if (inWebkit) await atRest(page); else if (turn % 2) await pause(page, 300);
    assert.equal(await order(page), model.join(' '), `after move ${turn + 1} (${from + 1} to ${to + 1})`);
  }
  await atRest(page);
  await page.locator('.tk-primary').first().click();
  const more = page.getByRole('button', { name: /^More actions/ });
  await page.locator('.chef-result-card, [role="dialog"]').first().waitFor({ timeout: 20_000 });
  if (!(await page.getByRole('dialog').count())) await more.first().click();
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('dialog').getByRole('button', { name: /^Download/ }).first().click()]);
  const saved = await PDFDocument.load(await readFile(await file.path()));
  assert.equal(saved.getPages().map((one) => Math.round(one.getWidth()) - 200).join(' '), model.join(' '), 'the file has the order on the screen');
});

await check('Reorder phone: turned on its side in the middle of a move', async (use) => {
  const { page, touch } = await use(openReorder, phone);
  const [one, five] = [await spot(page, 0), await spot(page, 4)];
  await touch.down(one.x, one.y);
  await hold(page);
  await touch.glide(one, five);
  await page.setViewportSize({ width: 844, height: 390 });
  await pause(page, 400);
  await touch.up();
  await pause(page, 200);
  await atRest(page);
  const now = (await order(page)).split(' ');
  assert.equal(new Set(now).size, 9);
});

await check('Reorder phone: right to left', async (use) => {
  const { page, touch } = await use(openReorder, phone, { init: () => localStorage.setItem('pdfchef.locale.v1', 'ar-SA') });
  await page.evaluate(() => { document.documentElement.dir = 'rtl'; });
  await pause(page, 300);
  const [one, two] = [await spot(page, 0), await spot(page, 1)];
  assert.ok(two.x < one.x, 'page 2 is to the left of page 1');
  await touch.down(one.x, one.y);
  await hold(page);
  await touch.glide(one, two);
  await touch.up();
  await atRest(page);
  assert.equal(await order(page), '2 1 3 4 5 6 7 8 9');
});

await check('Reorder phone: with Reduce Motion the same moves, without the travel', async (use) => {
  const { page, touch } = await use(openReorder, phone, { extra: { reduce: true } });
  const [one, five] = [await spot(page, 0), await spot(page, 4)];
  await touch.down(one.x, one.y);
  await hold(page);
  await touch.glide(one, five);
  assert.equal(await page.locator('[data-moving]').count(), 0, 'the others change place at once');
  await touch.up();
  await pause(page, 60);
  await atRest(page);
  assert.equal(await order(page), '2 3 4 5 1 6 7 8 9');
});

// ------------------------------------------------------------------ Reorder, by mouse

await check('Reorder desktop: a mouse moves a page by its picture at once', async (use) => {
  const { page } = await use(openReorder, desktop);
  const [one, three] = [await spot(page, 0), await spot(page, 2)];
  await page.mouse.move(one.x, one.y);
  await page.mouse.down();
  await page.mouse.move(one.x + 3, one.y + 1);
  assert.equal(await lifted(page), 0, 'a small shake is not a drag');
  await page.mouse.move(three.x, three.y, { steps: 12 });
  assert.equal(await lifted(page), 1);
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('[data-page-item] button')).cursor), 'grabbing');
  await page.mouse.up();
  await atRest(page);
  assert.equal(await order(page), '2 3 1 4 5 6 7 8 9');
});

await check('Reorder desktop: a click still opens the page, a shaky one too, and the right button does nothing', async (use) => {
  const { page } = await use(openReorder, desktop);
  const at = await spot(page, 1);
  const dialog = page.getByRole('dialog');
  await page.mouse.click(at.x, at.y);
  await dialog.waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 3, at.y + 2);
  await page.mouse.up();
  await dialog.waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await page.mouse.move(at.x, at.y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(at.x + 80, at.y + 40, { steps: 5 });
  assert.equal(await lifted(page), 0);
  await page.mouse.up({ button: 'right' });
  assert.equal(await order(page), '1 2 3 4 5 6 7 8 9');
});

await check('Reorder desktop: the wheel scrolls while a page is in the hand', async (use) => {
  const { page } = await use(openReorder, desktop, { file: long, count: 120 });
  const at = await spot(page, 0);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 40, at.y + 40, { steps: 4 });
  await page.mouse.wheel(0, 700);
  await pause(page, 300);
  await page.mouse.move(at.x + 44, at.y + 40);
  await pause(page, 60);
  await page.mouse.up();
  await atRest(page);
  const now = (await order(page)).split(' ');
  assert.ok(now.indexOf('1') > 5, `page 1 went to place ${now.indexOf('1') + 1}`);
  assert.equal(new Set(now).size, 120);
});

await check('Reorder desktop: the keyboard is as it was', async (use) => {
  const { page } = await use(openReorder, desktop);
  await tile(page, 0).locator('[data-grip]').focus();
  await page.keyboard.press('ArrowRight');
  await pause(page, 60);
  await page.keyboard.press('ArrowRight');
  await atRest(page);
  assert.equal(await order(page), '2 3 1 4 5 6 7 8 9');
  assert.match(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), /page 1/);
});

// ------------------------------------------------------------------ Merge and Batch

for (const [name, route] of [['Merge', '/merge'], ['Batch', '/batch']]) {
  await check(`${name} phone: hold a file, carry it down two places`, async (use) => {
    const { page, touch } = await use(open, phone, route, queue, { ready: queueReady(5) });
    const from = await rowSpot(page, 0);
    const to = await box(row(page, 2));
    await touch.down(from.x, from.y);
    await pause(page, 420);
    assert.equal(await lifted(page), 1);
    await touch.glide(from, { x: from.x, y: to.y + 10 });
    assert.equal(await rowOrder(page), 'bcade');
    const copy = await box(page.locator('.tk-lift'));
    assert.ok(copy.left >= -8 && copy.left + copy.width <= phone.width + 8, 'the lifted row stays on the screen');
    await touch.up();
    await atRest(page);
    assert.equal(await rowOrder(page), 'bcade');
  });
  await check(`${name} phone: a swipe scrolls or does nothing, a tap does nothing, the row's buttons work`, async (use) => {
    const { page, touch } = await use(open, phone, route, queue, { ready: queueReady(5) });
    const from = await rowSpot(page, 1);
    await touch.down(from.x, from.y);
    await touch.glide(from, { x: from.x, y: from.y - 90 }, 150);
    await touch.up();
    await pause(page, 300);
    await touch.down(from.x, from.y); await pause(page, 60); await touch.up();
    assert.equal(await rowOrder(page), 'abcde');
    const remove = row(page, 1).getByRole('button', { name: /^Remove/ });
    await remove.scrollIntoViewIfNeeded();
    const at = await box(remove);
    await touch.down(at.x, at.y); await pause(page, 600);
    assert.equal(await lifted(page), 0);
    await touch.up();
    await pause(page, 400);
    assert.equal(await rowOrder(page), 'acde');
    await atRest(page);
  });
  await check(`${name} desktop: a mouse moves a file by its row`, async (use) => {
    const { page } = await use(open, desktop, route, queue, { ready: queueReady(5) });
    const from = await rowSpot(page, 4);
    const to = await box(row(page, 0));
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x, to.top + 4, { steps: 15 });
    await page.mouse.up();
    await atRest(page);
    assert.equal(await rowOrder(page), 'eabcd');
  });
}

await check('Merge phone: the job starts with a file in the hand', async (use) => {
  const { page, touch } = await use(open, phone, '/merge', queue, { ready: queueReady(5) });
  const from = await rowSpot(page, 0);
  const to = await box(row(page, 1));
  await touch.down(from.x, from.y);
  await hold(page);
  await touch.glide(from, { x: from.x, y: to.y + 6 });
  await page.locator('.tk-primary').first().evaluate((button) => button.click());
  await page.locator('.chef-result-card, [role="dialog"]').first().waitFor({ timeout: 20_000 });
  assert.equal(await lifted(page), 0, 'the file is down before the job reads the order');
  await touch.up();
  assert.equal(await rowOrder(page), 'bacde');
});

await check('Merge phone: a file is moved again while it still lands', async (use) => {
  const { page, touch } = await use(open, phone, '/merge', queue, { ready: queueReady(5) });
  const from = await rowSpot(page, 0);
  const to = await box(row(page, 1));
  await touch.down(from.x, from.y);
  await hold(page);
  await touch.glide(from, { x: from.x, y: to.y + 6 });
  await touch.up();
  await page.waitForFunction(() => document.querySelector('.tk-queue[data-landing]'), null, { polling: 5, timeout: 2000 });
  // A tap on its arrow, as fast as a page can make one: on the way down the file goes one place further.
  await row(page, 1).locator('.tk-qrow-btns button').nth(1).evaluate((button) => {
    for (const type of ['pointerdown', 'pointerup']) button.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 9, pointerType: 'touch', isPrimary: true, button: 0 }));
    button.click();
  });
  await atRest(page);
  assert.equal(await rowOrder(page), 'bcade');
});

await check('Merge phone: one file alone is held and let go without harm', async (use) => {
  const { page, touch } = await use(open, phone, '/merge', [queue[0]], { ready: queueReady(1) });
  const at = await rowSpot(page, 0);
  await touch.down(at.x, at.y);
  await hold(page);
  await touch.glide(at, { x: at.x + 30, y: at.y + 120 });
  await touch.up();
  await atRest(page);
  assert.equal(await rowOrder(page), 'a');
});

// ------------------------------------------------------------------ Image to PDF keeps its handle

await check('Image to PDF phone: a hold on a page moves nothing; its handle still drags', async (use) => {
  const { page, touch } = await use(open, phone, '/image-to-pdf', [photo('wide.jpg'), photo('tall.jpg')], {
    ready: async (p) => { await p.locator('.tk-i2p-pagebox img').nth(1).waitFor({ timeout: 30_000 }); await pause(p, 900); },
  });
  const pages = () => page.locator('.tk-i2p-pagebox').evaluateAll((all) => all.map((node) => node.querySelector('img').src));
  const before = await pages();
  const at = await box(page.locator('.tk-i2p-pagebox').first());
  await touch.down(at.x, at.top + at.height * 0.6);
  await pause(page, 900);
  assert.equal(await page.locator('.tk-carry, .tk-i2p-pagebox.opacity-0').count(), 0, 'nothing lifts');
  await touch.up();
  await pause(page, 400);
  assert.deepEqual(await pages(), before);
  // The handle: page 1 goes below page 2.
  const grip = await box(page.locator('.tk-i2p-grab').first());
  const second = await box(page.locator('.tk-i2p-pagebox').nth(1));
  await touch.down(grip.x, grip.y);
  await touch.glide(grip, { x: grip.x, y: Math.min(second.y + 40, 700) }, 500);
  await pause(page, 900);
  assert.equal(await page.locator('.tk-i2p-pagebox.opacity-0').count(), 1, 'the handle picks it up at once');
  await touch.up();
  await pause(page, 500);
  assert.deepEqual(await pages(), [before[1], before[0]]);
});

await browser.close();
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
