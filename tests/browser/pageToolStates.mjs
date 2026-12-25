// Page tools, forms, Compare, OCR and app pages: a message or a state of one file, one save or one
// visit does not stay for the next (audit, 25 Dec 2026). Every file is made here. Works on a preview.
//   PDF_CHEF_URL=http://127.0.0.1:4173 node tests/browser/pageToolStates.mjs [--only=blank,merge] [--shots=dir]
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { PDFDocument, PDFName, StandardFonts, TextRenderingMode, setTextRenderingMode } from 'pdf-lib';
import { fixtureFiles, newContext, openResultSheet, photo, qaPdf } from '../../scripts/lib/tool-ui.mjs';

const origin = process.env.PDF_CHEF_URL ?? 'http://127.0.0.1:4173';
const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const only = option('only')?.split(',');
const shots = option('shots');
const desktop = { width: 1280, height: 860, phone: false };
const phone = { width: 390, height: 844, phone: true };

const makePdf = async (pages) => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const draw of pages) await draw?.(doc.addPage([400, 500]), font, doc) ?? (draw ? null : doc.addPage([400, 500]));
  return Buffer.from(await doc.save());
};
const words = (text) => (page, font) => { page.drawText(text, { x: 40, y: 420, size: 18, font }); };
const pdf = (name, buffer) => ({ name, mimeType: 'application/pdf', buffer });
const good = async (name) => pdf(name, await makePdf([words('First page'), words('Second page'), words('Third page')]));
const broken = (name) => pdf(name, Buffer.from('%PDF-1.7\nnot a document at all\n%%EOF\n'));

const FAILURE = 'Injected failure';
const browser = await chromium.launch();
const open = async (route, { size = desktop, locale, settings, init } = {}) => {
  const context = await newContext(browser, size, settings);
  await context.addInitScript(({ locale, FAILURE }) => {
    if (locale) localStorage.setItem('pdfchef.locale.v1', locale);
    // One save can be made to fail, and reading a file called "slow…" takes a while.
    const RealBlob = window.Blob;
    window.Blob = new Proxy(RealBlob, { construct(target, args, self) {
      if (window.__failSave && args[1]?.type === 'application/pdf') { window.__failSave = false; throw new Error(FAILURE); }
      return Reflect.construct(target, args, self === window.Blob ? target : self);
    } });
    const read = RealBlob.prototype.arrayBuffer;
    RealBlob.prototype.arrayBuffer = async function arrayBuffer() {
      if (/^slow/.test(this.name ?? '')) await new Promise((done) => setTimeout(done, 1200));
      return read.call(this);
    };
    const readWith = FileReader.prototype.readAsArrayBuffer;
    FileReader.prototype.readAsArrayBuffer = function readAsArrayBuffer(file) {
      if (/^slow/.test(file.name ?? '')) setTimeout(() => readWith.call(this, file), 1200);
      else readWith.call(this, file);
    };
  }, { locale, FAILURE });
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  page.setDefaultTimeout(9000);
  await page.goto(new URL(route, origin).toString(), { waitUntil: 'domcontentloaded' });
  await page.locator('h1').first().waitFor();
  return page;
};
const choose = (page, files, index = 0) => page.locator('input[type=file]').nth(index).setInputFiles(files);
/** Drops files on the page, or on the element `target` names. */
const drop = (page, files, target = 'main') => page.evaluate(({ files, target }) => {
  const data = new DataTransfer();
  for (const file of files) data.items.add(new File([Uint8Array.from(atob(file.bytes), (c) => c.charCodeAt(0))], file.name, { type: file.type }));
  (document.querySelector(target) ?? document.body).dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
}, { files: files.map((file) => ({ name: file.name, type: file.mimeType, bytes: file.buffer.toString('base64') })), target });
const text = (page) => page.locator('body').innerText();
const shot = async (page, name) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png` }); };
const run = (page) => page.locator('.tk-primary:visible').last();

const checks = {
  async blank() {
    const page = await open('/remove-blank-pages');
    await choose(page, pdf('blanks.pdf', await makePdf([words('One'), null, words('Three'), null])));
    const tile = (number) => page.locator(`[data-peek-page="${number - 1}"] .tk-tile`);
    await page.locator('.tk-tile[data-marked]').nth(1).waitFor();
    await run(page).click();
    await page.locator('.tk-tile[data-removed]').nth(1).waitFor();
    await page.keyboard.press('Escape');
    await tile(2).click();
    await shot(page, 'blank-pages-after-keeping-one');
    assert.equal(await page.locator('.tk-tile[data-removed]').count(), 0, 'no page still says "Removed" once the choice changed');
    assert.equal(await tile(2).getAttribute('data-marked'), null, 'page 2 is kept');
    assert.equal(await tile(4).getAttribute('data-marked'), '', 'page 4 is still to be removed');
  },

  async fillable() {
    const page = await open('/make-fillable');
    await choose(page, await good('form.pdf'));
    const picture = page.locator('.tk-fill-img');
    await picture.waitFor();
    await page.waitForTimeout(400);
    const box = await picture.boundingBox();
    const draw = async (row) => {
      await page.mouse.move(box.x + 60, box.y + 60 + row * 70);
      await page.mouse.down();
      await page.mouse.move(box.x + 200, box.y + 90 + row * 70, { steps: 3 });
      await page.mouse.up();
    };
    await draw(0);
    await draw(1);
    await page.getByRole('button', { name: /^(Remove|Delete).*text_1/ }).first().click();
    await draw(2);
    await shot(page, 'make-fillable-names');
    assert.doesNotMatch(await text(page), /Field names must be unique/i, 'the automatic name is not one another field has');
    assert.equal(await run(page).isEnabled(), true, 'the PDF can be made');
  },

  async 'stale-rotate'() { await staleFailure('/rotate', (page) => page.locator('[data-turn="right"]').click()); },
  async 'stale-delete'() { await staleFailure('/delete-pages', (page) => page.locator('.tk-tile').first().click()); },
  async 'stale-reorder'() { await staleFailure('/reorder', (page) => page.locator('[data-move]:not(:disabled)').first().click()); },
  async 'stale-numbers'() { await staleFailure('/page-numbers', async () => {}); },

  async 'numbers-preview'() {
    const page = await open('/page-numbers');
    await choose(page, broken('broken.pdf'));
    const alert = page.locator('[role=alert]:visible').first();
    await alert.waitFor();
    const message = (await alert.innerText()).trim();
    // Everything drawn after the next file is on screen, however briefly.
    await page.evaluate((message) => {
      window.__stale = 0;
      new MutationObserver(() => { const all = document.body.innerText; if (all.includes('good.pdf') && all.includes(message)) window.__stale += 1; })
        .observe(document.body, { subtree: true, childList: true, characterData: true });
    }, message);
    await drop(page, [await good('slow-good.pdf')]);
    await page.locator('.tk-tool img[src^="blob:"]').first().waitFor();
    assert.equal(await page.evaluate(() => window.__stale), 0, `the good file never shows the broken file's "${message}"`);
  },

  async 'numbers-last-wins'() {
    const page = await open('/page-numbers');
    await choose(page, await good('slow-first.pdf'));
    await page.waitForTimeout(150);
    await choose(page, await good('second.pdf'));
    await page.waitForTimeout(3000);
    const all = await text(page);
    assert.match(all, /second\.pdf/, 'the last chosen file is open');
    assert.doesNotMatch(all, /slow-first\.pdf/);
  },

  async 'merge-error'() {
    const page = await open('/merge');
    await choose(page, [await good('a.pdf'), await good('b.pdf'), await good('c.pdf')]);
    await page.locator('.tk-queue > li').nth(2).waitFor();
    await page.waitForFunction(() => !document.querySelector('.tk-primary:last-of-type')?.disabled);
    await page.evaluate(() => { window.__failSave = true; });
    await run(page).click();
    await page.getByText(FAILURE).first().waitFor();
    await page.locator('.tk-queue').getByRole('button', { name: /Remove c\.pdf/ }).click();
    await page.waitForTimeout(300);
    assert.doesNotMatch(await text(page), new RegExp(FAILURE), 'the failure goes with the removed file');
  },

  async 'merge-drop'() {
    const page = await open('/merge');
    await choose(page, [await good('a.pdf'), await good('b.pdf')]);
    await page.locator('.tk-queue > li').nth(1).waitFor();
    await drop(page, [await good('slow-c.pdf')]);
    await page.waitForTimeout(300);
    await drop(page, [await good('d.pdf')]);
    await page.waitForTimeout(3500);
    const rows = await page.locator('.tk-queue > li').allInnerTexts();
    assert.equal(rows.length, 4, `a file dropped during the check is taken after it (${rows.length} files)`);
    assert.match(rows[3], /d\.pdf/, 'in the order they were dropped');
  },

  async 'edit-find'() {
    const page = await open('/edit');
    await choose(page, pdf('scan.pdf', await makePdf([async (sheet, font, doc) => {
      sheet.drawText('Invoice for March', { x: 40, y: 420, size: 18, font });
      // The scan: a picture, with the words it shows drawn invisibly on it.
      sheet.drawImage(await doc.embedJpg(await readFile(photo('wide.jpg'))), { x: 0, y: 0, width: 400, height: 300 });
      sheet.pushOperators(setTextRenderingMode(TextRenderingMode.Invisible));
      sheet.drawText('Invoice hidden under the scan', { x: 40, y: 200, size: 18, font });
      sheet.pushOperators(setTextRenderingMode(TextRenderingMode.Fill));
    }])));
    await page.locator('[data-block-id]').first().waitFor();
    await page.keyboard.press('ControlOrMeta+f');
    await page.getByLabel('Find in this PDF').fill('Invoice');
    await page.waitForTimeout(700);
    const find = page.getByRole('search').or(page.locator('[aria-label="Find and replace"]')).first();
    const count = await find.innerText();
    await shot(page, 'edit-find-hidden-text');
    assert.match(count, /1 of 1/, `Find counts the text a person sees (${JSON.stringify(count)})`);
    // Replace All changes the same one match, and says so.
    await find.getByRole('button', { name: 'Replace', exact: true }).first().click();
    await page.getByLabel('Replace with').fill('Receipt');
    await page.getByRole('button', { name: 'Replace all' }).click();
    await page.waitForTimeout(500);
    assert.match(await find.innerText(), /Replaced 1 /, 'Replace All reports the one match Find counted');
    await page.getByLabel('Find in this PDF').fill('Receipt');
    await page.waitForTimeout(700);
    assert.match(await find.innerText(), /1 of 1/, 'the hidden words were not changed');
  },

  async 'edit-field'() {
    // The first form shows a field its form does not list, so a save has to refuse it.
    const form = async (listed) => {
      const doc = await PDFDocument.create();
      const sheet = doc.addPage([400, 300]);
      doc.getForm().createTextField('qa.name').addToPage(sheet, { x: 40, y: 200, width: 220, height: 24 });
      doc.getForm().createTextField('qa.other').addToPage(sheet, { x: 40, y: 100, width: 220, height: 24 });
      const bytes = await doc.save();
      if (listed) return Buffer.from(bytes);
      const again = await PDFDocument.load(bytes);
      again.catalog.getOrCreateAcroForm().dict.set(PDFName.of('Fields'), again.context.obj([again.getForm().getTextField('qa.other').ref]));
      return Buffer.from(await again.save({ updateFieldAppearances: false }));
    };
    const page = await open('/edit');
    await choose(page, pdf('form.pdf', await form(false)));
    const field = page.locator('[data-field-name="qa.name"]').first();
    const red = page.locator('[data-field-name][style*="--status-danger-text"]').first();
    await field.waitFor();
    await field.fill('Typed');
    await page.getByRole('button', { name: /^Save/ }).first().click();
    await red.waitFor();
    await shot(page, 'edit-field-refused');
    await drop(page, [pdf('other-form.pdf', await form(true))]);
    await page.getByRole('dialog').getByRole('button', { name: /Discard|Don.t save|Leave/i }).first().click();
    await page.waitForFunction(() => document.body.innerText.includes('other-form') || document.title.includes('other-form'), null, { timeout: 8000 }).catch(() => {});
    await field.waitFor();
    await page.waitForTimeout(500);
    assert.equal(await field.inputValue(), '', 'the second form is open');
    assert.equal(await red.count(), 0, 'its field is not outlined red');
  },

  async compare() {
    const page = await open('/compare');
    await drop(page, [await good('one.pdf'), await good('two.pdf')], '[data-file-upload]');
    // The zones go once both are open; the status is spoken and drawn as the notice.
    await page.waitForFunction(() => !document.querySelector('[data-file-upload]'), null, { timeout: 8000 });
    await page.waitForTimeout(500);
    await shot(page, 'compare-both-ready');
    const all = await page.locator('main').evaluate((node) => node.textContent);
    assert.match(all, /Both PDFs are ready to compare/);
    assert.doesNotMatch(all, /Document B ready/);
  },

  async 'id-card'() {
    const page = await open('/id-card');
    const pick = async (side) => {
      await page.locator(`[data-id-card-input="${side}"]`).setInputFiles(photo('wide.jpg'));
      const sheet = page.getByRole('dialog');
      await sheet.waitFor();
      await page.keyboard.press('Escape');
      await sheet.waitFor({ state: 'hidden' });
    };
    await pick('front');
    await pick('back');
    const back = () => page.locator('.tk-idcard-card img').nth(1).getAttribute('src');
    const before = await back();
    await drop(page, [{ name: 'third.jpg', mimeType: 'image/jpeg', buffer: await readFile(photo('tall.jpg')) }]);
    await page.waitForTimeout(1200);
    await shot(page, 'id-card-both-filled');
    assert.equal(await back(), before, 'the photo of the back stays');
    assert.match(await text(page), /Both sides have a photo\. Press Replace to change one\./);
  },

  async 'ocr-language'() {
    const page = await open('/ocr', { init: () => {
      localStorage.setItem('pdfchef.tool-settings.v1', localStorage.getItem('pdfchef.tool-settings.v1') ?? '{}');
    } });
    await page.locator('[data-mode="ocr"], [role=radio]', { hasText: /Scanned/ }).first().click();
    await page.locator('[data-slot="language"]').click();
    await page.getByRole('radio', { name: 'Hindi' }).click();
    await page.keyboard.press('Escape');
    await choose(page, pdf('empty.pdf', await makePdf([null])));
    const said = page.getByText(/No (English )?text could be read from these pages/);
    await said.waitFor({ timeout: 40_000 });
    await shot(page, 'ocr-hindi-no-text');
    assert.equal((await said.innerText()).trim(), 'No text could be read from these pages. Try a clearer scan.');
  },

  async 'recent-rename'() {
    const page = await open('/merge', { settings: { keepLocalHistory: true } });
    await choose(page, [qaPdf, fixtureFiles.fillable]);
    await page.locator('.tk-queue > li').nth(1).waitFor();
    await page.waitForTimeout(500);
    await run(page).click();
    const sheet = await openResultSheet(page);
    await page.waitForTimeout(600);
    await sheet.locator('#output-name-before-save').fill('New name');
    // From here the store refuses every change.
    await page.evaluate(() => { IDBObjectStore.prototype.put = () => { throw new Error('store is read-only'); }; });
    await sheet.getByRole('button', { name: /^Download/ }).first().click();
    await page.waitForTimeout(1000);
    await shot(page, 'recent-rename-failed');
    assert.match(await text(page), /The copy in Recent kept its old name\./);
  },

  async 'settings-clear'() {
    const page = await open('/merge', { locale: 'de-DE', settings: { keepLocalHistory: true } });
    await choose(page, [qaPdf, fixtureFiles.fillable]);
    await page.locator('.tk-queue > li').nth(1).waitFor();
    await page.waitForTimeout(500);
    await run(page).click();
    await page.locator('[data-result-sheet]').first().waitFor();
    await page.waitForTimeout(500);
    await page.goto(new URL('/settings', origin).toString());
    const clear = page.getByRole('button', { name: 'Leeren', exact: true });
    await clear.and(page.locator(':enabled')).waitFor();
    await page.evaluate(() => { IDBObjectStore.prototype.clear = () => { throw new Error('The transaction was refused.'); }; });
    await clear.click();
    await page.getByRole('dialog').getByRole('button').last().click();
    await page.waitForTimeout(700);
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot(page, 'settings-clear-failed-german');
    const said = (await page.locator('[role=status]:visible').first().innerText()).trim();
    assert.doesNotMatch(said, /transaction was refused/, 'the message is not the browser\'s own English');
    assert.ok(said.length > 5, `a message is shown (${said})`);
  },

  async 'settings-signatures'() {
    const page = await open('/settings', { size: phone, init: () => {
      const real = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function transaction(...args) {
        if (this.name === 'pdfchef-signatures') throw new Error('unreadable');
        return real.apply(this, args);
      };
    } });
    const row = page.getByRole('button', { name: /Delete signatures/i });
    await page.waitForTimeout(900);
    assert.equal(await row.count(), 1, 'signatures that cannot be read can still be deleted');
    await row.evaluate((node) => node.scrollIntoView({ block: 'center' }));
    await shot(page, 'settings-signatures-unreadable');
  },
};

/** A failed save of one file is not shown on the empty screen, nor beside the next file. */
async function staleFailure(route, change) {
  const page = await open(route);
  await choose(page, await good('first.pdf'));
  await page.locator('.tk-tool img[src^="blob:"]').first().waitFor();
  await page.waitForTimeout(500);
  await change(page);
  await page.evaluate(() => { window.__failSave = true; });
  await run(page).click();
  await page.getByText(FAILURE).first().waitFor();
  await page.locator('[data-tk-change]').first().click();
  await page.locator('[data-file-upload]').waitFor();
  await page.waitForTimeout(200);
  assert.doesNotMatch(await text(page), new RegExp(FAILURE), 'the empty screen does not show the last failure');
  await choose(page, await good('next.pdf'));
  await page.locator('.tk-tool img[src^="blob:"]').first().waitFor();
  assert.doesNotMatch(await text(page), new RegExp(FAILURE), 'the next file does not show it either');
}

let failed = 0;
for (const [name, check] of Object.entries(checks)) {
  if (only && !only.includes(name)) continue;
  const started = Date.now();
  try {
    await check();
    console.log(`PASS ${name} (${Date.now() - started} ms)`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}: ${String(error?.message ?? error).split('\n').slice(0, 3).join(' | ')}`);
    if (shots) for (const context of browser.contexts()) for (const page of context.pages()) await page.screenshot({ path: `${shots}/FAIL-${name}.png` }).catch(() => {});
  }
  for (const context of browser.contexts()) await context.close();
}
await browser.close();
if (failed) console.log(`${failed} check(s) failed`);
process.exit(failed ? 1 : 0);
