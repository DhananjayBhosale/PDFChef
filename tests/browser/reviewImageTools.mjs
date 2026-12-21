// Play review fixes, lane B (20 Dec 2026): saved signatures, the photo editor, pictures that keep
// their shape, ID card and Convert image, checked the way a person uses them.
//
//   npm run dev -- --port 4322 --strictPort --host 127.0.0.1
//   PDF_CHEF_URL=http://127.0.0.1:4322 node tests/browser/reviewImageTools.mjs [section,...]
//
// Env: ENGINES=chromium,webkit  SIZES=390x844,360x800  PHOTOS=<dir of generated photos>
//      SHOTS=<dir for screenshots>. Sections: sign, makepdf, layout, imagetopdf, idcard, convert.
// Needs the dev server (it imports /services/*.ts). Uses qa-sample.pdf and generated pictures only.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, webkit } from 'playwright';
import { PDFDocument, PDFName, PDFRawStream, PDFDict } from 'pdf-lib';
import JSZip from 'jszip';
import pako from 'pako';
import { newContext, qaPdf, root } from '../../scripts/lib/tool-ui.mjs';

const base = process.env.PDF_CHEF_URL || 'http://127.0.0.1:4322';
const photos = resolve(root, process.env.PHOTOS || 'output/reviews-2026-12-20/lane-b/photos');
const shots = resolve(root, process.env.SHOTS || 'output/reviews-2026-12-20/lane-b/shots/browser');
mkdirSync(shots, { recursive: true });
const engines = (process.env.ENGINES || 'chromium,webkit').split(',');
const sizes = (process.env.SIZES || '390x844,360x800').split(',').map((key) => {
  const [width, height] = key.split('x').map(Number);
  return { key, width, height, phone: width < 768 };
});
const sections = new Set((process.argv[2] || 'sign,makepdf,layout,imagetopdf,idcard,convert').split(','));
const photo = (name) => {
  const path = resolve(photos, name);
  if (!existsSync(path)) throw new Error(`Missing ${path}: run output/reviews-2026-12-20/lane-b/tools/make-photos.mjs`);
  return path;
};

const results = [];
const check = async (label, run) => {
  try {
    await run();
    results.push({ label, ok: true });
    console.log(`ok   ${label}`);
  } catch (error) {
    results.push({ label, ok: false, error });
    console.log(`FAIL ${label}\n     ${String(error?.message).split('\n')[0]}\n     ${String(error?.stack).split('\n').filter((line) => line.includes('reviewImageTools')).slice(0, 2).join('\n     ')}`);
  }
};

/** Every image drawn on a page: its own pixel size and the size it is drawn at (from `cm`). */
const drawnImages = async (bytes) => {
  const pdf = await PDFDocument.load(bytes);
  return pdf.getPages().map((page) => {
    const resources = page.node.Resources();
    const xobjects = resources?.lookup(PDFName.of('XObject'));
    const images = new Map();
    if (xobjects instanceof PDFDict) {
      for (const [name, ref] of xobjects.entries()) {
        const object = pdf.context.lookup(ref);
        const dict = object.dict ?? object;
        if (dict.get(PDFName.of('Subtype'))?.toString() !== '/Image') continue;
        images.set(name.toString(), {
          width: dict.get(PDFName.of('Width')).asNumber(),
          height: dict.get(PDFName.of('Height')).asNumber(),
          smask: Boolean(dict.get(PDFName.of('SMask'))),
        });
      }
    }
    const contents = page.node.Contents();
    const streams = contents ? (contents.asArray ? contents.asArray().map((ref) => pdf.context.lookup(ref)) : [contents]) : [];
    let text = '';
    for (const stream of streams) {
      const raw = stream instanceof PDFRawStream ? stream : pdf.context.lookup(stream);
      const data = raw.contents ?? raw.getContents?.();
      const filter = raw.dict?.get(PDFName.of('Filter'))?.toString();
      text += Buffer.from(filter === '/FlateDecode' ? pako.inflate(data) : data).toString('latin1');
    }
    // The current matrix at each Do, from q, Q and every cm before it.
    const drawn = [];
    const multiply = ([a, b, c, d, e, f], [A, B, C, D, E, F]) => [a * A + b * C, a * B + b * D, c * A + d * C, c * B + d * D, e * A + f * C + E, e * B + f * D + F];
    let matrix = [1, 0, 0, 1, 0, 0];
    const stack = [];
    const operands = [];
    for (const token of text.split(/\s+/).filter(Boolean)) {
      if (token === 'q') stack.push(matrix);
      else if (token === 'Q') matrix = stack.pop() ?? [1, 0, 0, 1, 0, 0];
      else if (token === 'cm') matrix = multiply(operands.slice(-6).map(Number), matrix);
      else if (token === 'Do') {
        const name = operands[operands.length - 1];
        const [a, b, c, d] = matrix;
        drawn.push({ name, drawnWidth: Math.hypot(a, b), drawnHeight: Math.hypot(c, d), image: images.get(name) });
      }
      if (['q', 'Q', 'cm', 'Do'].includes(token) || /^[A-Za-z*'"]+$/.test(token)) operands.length = 0;
      else operands.push(token);
    }
    return { size: page.getSize(), images: [...images.values()], drawn };
  });
};

// Content streams are inflated where they are read (drawnImages).
const inflateNeeded = async (bytes) => bytes;

const download = async (page, run) => {
  const [file] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), run()]);
  return readFileSync(await file.path());
};

const draw = async (page, canvas) => {
  const box = await canvas.boundingBox();
  await page.mouse.move(box.x + 30, box.y + box.height * 0.6);
  await page.mouse.down();
  for (let step = 0; step <= 30; step += 1) {
    await page.mouse.move(box.x + 30 + step * (box.width - 60) / 30, box.y + box.height * (0.6 - 0.3 * Math.sin(step / 3)));
  }
  await page.mouse.up();
};

const shot = (page, name, engine, size) => page.screenshot({ path: resolve(shots, `${engine}-${size.key}-${name}.png`), fullPage: false });

for (const engineName of engines) {
  const engine = engineName === 'webkit' ? webkit : chromium;
  const browser = await engine.launch();
  for (const size of sizes) {
    const tag = `${engineName} ${size.key}`;
    const context = await newContext(browser, size, { autoDownload: true, keepLocalHistory: false });
    const page = await context.newPage();
    page.on('pageerror', (error) => console.log(`     page error (${tag}): ${error.message}`));

    if (sections.has('sign')) {
      await check(`${tag} sign: drawn, photographed and saved signatures`, async () => {
        await page.goto(`${base}/sign`);
        await page.locator('input[type=file]').first().setInputFiles(qaPdf);
        const add = page.getByRole('button', { name: 'Add signature' }).first();
        await add.click();
        const dialog = page.getByRole('dialog');
        await dialog.waitFor();
        // A first visit has nothing saved: the dialog opens on Draw.
        assert.equal(await dialog.getByRole('radio', { name: 'Saved' }).count(), 0);
        await draw(page, dialog.locator('canvas'));
        const save = dialog.getByRole('checkbox', { name: 'Save on this device for next time' });
        assert.ok(await save.isChecked(), 'save for later starts on');
        await dialog.getByRole('button', { name: 'Add stamp' }).click();
        await dialog.waitFor({ state: 'detached' });
        const stamp = page.locator('[data-stamp-id] img').first();
        await stamp.waitFor();
        // Trimmed to the ink: a drawn line across the pad is far wider than tall.
        const natural = await stamp.evaluate((img) => [img.naturalWidth, img.naturalHeight]);
        assert.ok(natural[0] / natural[1] > 2.2, `drawn stamp trimmed (${natural})`);

        // The photographed signature on grey, shaded paper.
        await add.click();
        await dialog.waitFor();
        assert.ok(await dialog.getByRole('radio', { name: 'Saved' }).isChecked(), 'opens on Saved');
        assert.equal(await dialog.locator('[data-saved-signature]').count(), 1);
        await shot(page, 'sign-saved-1', engineName, size);
        await dialog.getByRole('radio', { name: 'Upload' }).click();
        await dialog.locator('input[type=file]').setInputFiles(photo('signature-blue-paper.jpg'));
        const preview = dialog.getByRole('img', { name: 'Uploaded signature' });
        await preview.waitFor({ timeout: 20_000 });
        const clear = await preview.evaluate(async (img) => {
          await img.decode();
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          const context = canvas.getContext('2d');
          context.drawImage(img, 0, 0);
          const corner = context.getImageData(0, 0, 8, 8).data;
          let opaque = 0;
          for (let at = 3; at < corner.length; at += 4) opaque += corner[at] > 10 ? 1 : 0;
          return { opaque, png: img.src.startsWith('data:image/png') };
        });
        assert.equal(clear.opaque, 0, 'paper corner is transparent');
        assert.ok(clear.png);
        await dialog.getByRole('checkbox', { name: 'Darken ink' }).check();
        await page.waitForTimeout(400);
        await shot(page, 'sign-upload', engineName, size);
        await dialog.getByRole('button', { name: 'Add stamp' }).click();
        await dialog.waitFor({ state: 'detached' });
        await page.waitForFunction(() => document.querySelectorAll('[data-stamp-id]').length === 2);

        // Kept across a reload, on this device.
        await page.reload();
        await page.locator('input[type=file]').first().setInputFiles(qaPdf);
        await page.getByRole('button', { name: 'Add signature' }).first().click();
        await dialog.waitFor();
        assert.equal(await dialog.locator('[data-saved-signature]').count(), 2, 'two saved after reload');
        // Delete asks once, on the same button.
        const remove = dialog.locator('[data-saved-delete="1"]');
        await remove.click();
        assert.equal(await dialog.locator('[data-saved-signature]').count(), 2);
        await dialog.getByRole('button', { name: 'Confirm: delete saved signature 2' }).click();
        await page.waitForFunction(() => document.querySelectorAll('[data-saved-signature]').length === 1);
        await dialog.locator('[data-saved-signature="0"]').click();
        await dialog.waitFor({ state: 'detached' });
        await page.locator('[data-stamp-id]').first().waitFor();
        assert.equal(await page.locator('[data-stamp-id]').count(), 1);
        await shot(page, 'sign-placed', engineName, size);
        const pdf = await download(page, () => page.getByRole('button', { name: 'Export' }).first().click());
        const [first] = await drawnImages(await inflateNeeded(pdf));
        assert.ok(first.images.some((image) => image.smask), 'the stamp keeps its transparency in the PDF');
      });
    }

    if (sections.has('makepdf')) {
      await check(`${tag} create pdf: odd shapes and EXIF photos keep their shape; crop, turn and filter`, async () => {
        await page.goto(`${base}/make-pdf`);
        const gallery = page.locator('input[type=file][multiple]').first();
        await gallery.setInputFiles([photo('exif6-4000x3000.jpg'), photo('pano-6000x800.jpg'), photo('tall-700x5000.jpg')]);
        await page.locator('.tk-mtile').nth(2).waitFor({ timeout: 30_000 });
        await page.locator('[data-photo-edit="0"]').click();
        const dialog = page.getByRole('dialog', { name: 'Edit photo' });
        await dialog.waitFor();
        await dialog.locator('[data-crop-frame]').waitFor({ timeout: 20_000 });
        await dialog.getByRole('button', { name: 'Turn right' }).click();
        await dialog.getByRole('radio', { name: 'Black & white' }).click();
        // Pull the top edge down by a quarter with the keyboard (the slider).
        const top = dialog.getByRole('slider', { name: 'Top' });
        await top.focus();
        for (let index = 0; index < 5; index += 1) await page.keyboard.press('Shift+ArrowUp');
        await page.waitForTimeout(500);
        await shot(page, 'makepdf-editor', engineName, size);
        await dialog.getByRole('button', { name: 'Apply' }).click();
        await dialog.waitFor({ state: 'detached', timeout: 30_000 });
        await shot(page, 'makepdf-edited', engineName, size);
        const pdf = await download(page, () => page.getByRole('button', { name: /^Export/ }).last().click());
        const pages = await drawnImages(await inflateNeeded(pdf));
        assert.equal(pages.length, 3);
        // The EXIF-6 photo shows portrait (3000 x 4000); turned right it is landscape again,
        // then 25% of its height is cut: 4000 x 2250.
        const edited = pages[0].images[0];
        assert.deepEqual([edited.width, edited.height], [4000, 2250]);
        for (const { drawn } of pages) {
          for (const item of drawn) {
            const own = item.image.width / item.image.height;
            assert.ok(Math.abs(item.drawnWidth / item.drawnHeight - own) / own < 0.002, `drawn at its own shape: ${item.drawnWidth}x${item.drawnHeight} for ${item.image.width}x${item.image.height}`);
          }
        }
        assert.deepEqual([pages[1].images[0].width, pages[1].images[0].height], [6000, 800]);
        assert.deepEqual([pages[2].images[0].width, pages[2].images[0].height], [700, 5000]);
      });
    }

    if (sections.has('layout')) {
      await check(`${tag} image to pdf writer fits a picture in its box, never stretched`, async () => {
        await page.goto(`${base}/image-to-pdf`);
        const result = await page.evaluate(async () => {
          const { createPDFFromLayout } = await import('/services/pdfDocument.ts');
          const canvas = document.createElement('canvas');
          canvas.width = 750;
          canvas.height = 100;
          canvas.getContext('2d').fillRect(0, 0, 750, 100);
          const blob = await new Promise((done) => canvas.toBlob(done, 'image/jpeg'));
          const file = new File([blob], 'wide.jpg', { type: 'image/jpeg' });
          // A box of the wrong shape: half the page each way.
          const bytes = await createPDFFromLayout([{ width: 595.28, height: 841.89, elements: [{ file, x: 0.1, y: 0.1, width: 0.5, height: 0.5 }] }]);
          let text = '';
          for (let index = 0; index < bytes.length; index += 1) text += String.fromCharCode(bytes[index]);
          return Array.from(bytes);
        });
        const [{ drawn }] = await drawnImages(await inflateNeeded(Uint8Array.from(result)));
        assert.equal(drawn.length, 1);
        assert.ok(Math.abs(drawn[0].drawnWidth / drawn[0].drawnHeight - 7.5) < 0.01, `kept 7.5:1, got ${drawn[0].drawnWidth / drawn[0].drawnHeight}`);
        assert.ok(drawn[0].drawnWidth <= 0.5 * 595.28 + 0.01);
      });
    }

    if (sections.has('imagetopdf')) {
      await check(`${tag} image to pdf: edit a placed picture`, async () => {
        await page.goto(`${base}/image-to-pdf`);
        await page.locator('input[type=file]').first().setInputFiles([photo('exif8-4000x3000.jpg')]);
        const edit = page.locator('[data-photo-edit]').first();
        await edit.waitFor({ timeout: 30_000 });
        await edit.click();
        const dialog = page.getByRole('dialog', { name: 'Edit photo' });
        await dialog.locator('[data-crop-frame]').waitFor({ timeout: 20_000 });
        await dialog.getByRole('radio', { name: 'Document' }).click();
        await dialog.getByRole('button', { name: 'Turn left' }).click();
        await dialog.getByRole('button', { name: 'Apply' }).click();
        await dialog.waitFor({ state: 'detached', timeout: 30_000 });
        await shot(page, 'imagetopdf-edited', engineName, size);
        const pdf = await download(page, () => page.getByRole('button', { name: 'Save PDF' }).first().click());
        const [{ drawn }] = await drawnImages(await inflateNeeded(pdf));
        // EXIF 8 shows portrait 3000 x 4000; turned left it is 4000 x 3000.
        assert.deepEqual([drawn[0].image.width, drawn[0].image.height], [4000, 3000]);
        assert.ok(Math.abs(drawn[0].drawnWidth / drawn[0].drawnHeight - 4 / 3) < 0.01);
      });
    }

    if (sections.has('idcard')) {
      await check(`${tag} id card: front and back at 85.6 x 54 mm on Letter`, async () => {
        await page.goto(`${base}/id-card`);
        for (const [side, name] of [['front', 'stored-4000x3000.jpg'], ['back', 'exif6-4000x3000.jpg']]) {
          await page.locator(`[data-id-card-input="${side}"]`).setInputFiles(photo(name));
          const dialog = page.getByRole('dialog', { name: side === 'front' ? 'Crop the front' : 'Crop the back' });
          await dialog.locator('[data-crop-frame]').waitFor({ timeout: 20_000 });
          if (side === 'back') await dialog.getByRole('button', { name: 'Turn left' }).click();
          await dialog.getByRole('button', { name: 'Apply' }).click();
          await dialog.waitFor({ state: 'detached', timeout: 30_000 });
        }
        await page.getByRole('button', { name: /^Paper size/ }).click();
        await page.getByRole('button', { name: 'Letter', exact: true }).click();
        await page.keyboard.press('Escape');
        await page.locator('[data-id-card-page="letter"]').waitFor();
        await shot(page, 'idcard', engineName, size);
        const pdf = await download(page, () => page.getByRole('button', { name: 'Make PDF' }).last().click());
        const [first, ...rest] = await drawnImages(await inflateNeeded(pdf));
        assert.equal(rest.length, 0);
        assert.deepEqual([first.size.width, first.size.height], [612, 792]);
        assert.equal(first.drawn.length, 2);
        for (const item of first.drawn) {
          assert.ok(Math.abs(item.drawnWidth - 85.6 * 72 / 25.4) < 0.05 && Math.abs(item.drawnHeight - 54 * 72 / 25.4) < 0.05, `card size ${item.drawnWidth} x ${item.drawnHeight}`);
          assert.ok(Math.abs(item.image.width / item.image.height - 85.6 / 54) < 0.01);
        }
      });
    }

    if (sections.has('convert')) {
      await check(`${tag} convert image: WebP, PNG and EXIF JPG to small JPGs`, async () => {
        await page.goto(`${base}/convert-image`);
        await page.locator('input[type=file]').first().setInputFiles([photo('wide-4000x3000.webp'), photo('square-3000.png'), photo('exif6-4000x3000.jpg')]);
        await page.getByRole('button', { name: /^Format/ }).first().click();
        const webpOffered = await page.getByRole('button', { name: 'WebP', exact: true }).count();
        if (engineName === 'chromium') assert.equal(webpOffered, 1, 'Chromium writes WebP');
        await page.getByRole('button', { name: 'JPG', exact: true }).click();
        await page.keyboard.press('Escape');
        await page.getByRole('button', { name: /^Size/ }).first().click();
        await page.getByRole('button', { name: 'at most 1,600 px wide or tall' }).click();
        await page.keyboard.press('Escape');
        await shot(page, 'convert-ready', engineName, size);
        const zipBytes = await download(page, () => page.getByRole('button', { name: 'Convert 3 pictures' }).last().click());
        const zip = await JSZip.loadAsync(zipBytes);
        const names = Object.keys(zip.files).sort();
        assert.deepEqual(names, ['exif6-4000x3000.jpg', 'square-3000.jpg', 'wide-4000x3000.jpg']);
        const dims = await page.evaluate(async (entries) => Promise.all(entries.map(async (b64) => {
          const img = new Image();
          img.src = `data:image/jpeg;base64,${b64}`;
          await img.decode();
          return [img.naturalWidth, img.naturalHeight];
        })), await Promise.all(names.map((name) => zip.file(name).async('base64'))));
        assert.deepEqual(dims, [[1200, 1600], [1600, 1600], [1600, 1200]]);
        await page.getByText('→').first().waitFor();
        await shot(page, 'convert-done', engineName, size);
      });
    }

    await context.close();
  }
  await browser.close();
}

const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length} of ${results.length} passed`);
process.exit(failed.length ? 1 : 0);
