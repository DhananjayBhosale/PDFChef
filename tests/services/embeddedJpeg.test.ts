import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFArray, PDFDocument, PDFName, PDFNumber, PDFRawStream } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createOriginalJpegReader, originalJpegBytes } from '../../services/embeddedJpeg.ts';
import { DISPLAY_P3, SRGB, gamma, profile } from './iccProfileFixtures.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const wide = new Uint8Array(readFileSync(resolve(root, 'tests/fixtures/photos/wide.jpg')));
const tall = new Uint8Array(readFileSync(resolve(root, 'tests/fixtures/photos/tall.jpg')));

/** Page 1 shows wide.jpg; page 2 shows tall.jpg with its colours inverted by /Decode, and wide.jpg again. */
const photoPdf = async () => {
  const doc = await PDFDocument.create();
  const plain = await doc.embedJpg(wide);
  const inverted = await doc.embedJpg(tall);
  const first = doc.addPage([300, 300]);
  first.drawImage(plain, { x: 10, y: 10, width: 200, height: 100 });
  const second = doc.addPage([300, 300]);
  second.drawImage(inverted, { x: 10, y: 10, width: 100, height: 200 });
  second.drawImage(plain, { x: 150, y: 10, width: 100, height: 50 });
  const saved = await doc.save();
  // /Decode is set after embedding: pdf-lib writes the image object when the file is saved.
  const reopened = await PDFDocument.load(saved);
  const tallObject = reopened.context.lookup(inverted.ref) as PDFRawStream;
  tallObject.dict.set(PDFName.of('Decode'), reopened.context.obj([1, 0, 1, 0, 1, 0]));
  return { bytes: await reopened.save(), wideRef: plain.ref, tallRef: inverted.ref };
};

/** The image objects PDF.js hands the page, as Extract Images receives them, per page. */
const pdfJsImages = async (bytes: Uint8Array) => {
  const task = pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 });
  const doc = await task.promise;
  try {
    const pages: { ref: unknown; width: number; height: number }[][] = [];
    for (let number = 1; number <= doc.numPages; number += 1) {
      const page = await doc.getPage(number);
      const list = await page.getOperatorList();
      const images = [];
      for (let index = 0; index < list.fnArray.length; index += 1) {
        if (list.fnArray[index] !== pdfjs.OPS.paintImageXObject) continue;
        const id = String(list.argsArray[index][0]);
        const pool = id.startsWith('g_') ? page.commonObjs : page.objs;
        images.push(await new Promise<any>((done) => pool.get(id, done)));
      }
      pages.push(images.map((image) => ({ ref: image.ref, width: image.width, height: image.height })));
    }
    return pages;
  } finally {
    await task.destroy();
  }
};

test('a photo is kept as its original JPEG bytes, found by the ref PDF.js gives Extract Images', async () => {
  const { bytes, wideRef, tallRef } = await photoPdf();
  const pages = await pdfJsImages(bytes);
  assert.deepEqual(pages.map((images) => images.map((image) => image.ref)), [[wideRef.toString().replace(' 0 R', 'R')], [tallRef.toString().replace(' 0 R', 'R'), wideRef.toString().replace(' 0 R', 'R')]]);
  const doc = await PDFDocument.load(bytes);
  const reader = createOriginalJpegReader(async () => doc);
  // The photo comes out byte for byte as it went in, not decoded and encoded again.
  assert.deepEqual(await reader(String(pages[0][0].ref)), wide);
  assert.equal(pages[1][1].ref, pages[0][0].ref, 'the same photo on page 2 has the same reference');
  // pdf-lib's copy is let go once handed over; Extract Images keeps the photo by its reference.
  assert.equal(doc.context.lookup(wideRef), undefined);
  assert.equal(await reader(String(pages[1][1].ref)), null);
  // /Decode inverts the colours in the PDF: the JPEG alone would not look like the page.
  assert.equal(await reader(String(pages[1][0].ref)), null);
});

test('only a JPEG a viewer shows as the PDF does is kept as it is', async () => {
  const doc = await PDFDocument.create();
  const photo = await doc.embedJpg(wide);
  doc.addPage([100, 100]).drawImage(photo, { x: 0, y: 0, width: 50, height: 50 });
  await doc.save(); // Writes the image object.
  const image = doc.context.lookup(photo.ref) as PDFRawStream;
  const ref = photo.ref.toString().replace(' 0 R', 'R');
  assert.deepEqual(originalJpegBytes(doc, ref), wide);
  assert.deepEqual(originalJpegBytes(doc, ref.replace('R', 'R0')), wide, 'generation 0 written out');

  const refused = (change: () => void, undo: () => void, why: string) => {
    change();
    assert.equal(originalJpegBytes(doc, ref), null, why);
    undo();
    assert.deepEqual(originalJpegBytes(doc, ref), wide);
  };
  const set = (key: string, value: any) => () => image.dict.set(PDFName.of(key), value);
  const drop = (key: string) => () => image.dict.delete(PDFName.of(key));
  const colourSpace = image.dict.get(PDFName.of('ColorSpace'));
  refused(set('SMask', photo.ref), drop('SMask'), 'a soft mask is transparency the JPEG lacks');
  refused(set('Mask', doc.context.obj([0, 10, 0, 10, 0, 10])), drop('Mask'), 'a colour-key mask');
  refused(set('ColorSpace', PDFName.of('DeviceCMYK')), set('ColorSpace', colourSpace), 'CMYK');
  refused(set('ColorSpace', PDFName.of('DeviceGray')), set('ColorSpace', colourSpace), 'a colour JPEG called grey');
  refused(set('Filter', doc.context.obj([PDFName.of('FlateDecode'), PDFName.of('DCTDecode')])), set('Filter', PDFName.of('DCTDecode')), 'compressed again');
  refused(set('Width', PDFNumber.of(999)), set('Width', image.dict.get(PDFName.of('Width'))), 'a size that is not the JPEG\'s');
  refused(set('DecodeParms', doc.context.obj({ ColorTransform: 0 })), drop('DecodeParms'), 'colour transform changed');
  // Review, Dec 2026: a viewer shows a JPEG's pixels as sRGB, so an ICC profile is kept only when it is sRGB.
  const iccSpace = (bytes: Uint8Array) =>
    doc.context.obj([PDFName.of('ICCBased'), doc.context.register(doc.context.stream(bytes, { N: 3 }))]);
  refused(set('ColorSpace', iccSpace(profile(DISPLAY_P3, gamma(2.2)))), set('ColorSpace', colourSpace), 'a Display P3 profile');
  refused(set('ColorSpace', iccSpace(new Uint8Array(4))), set('ColorSpace', colourSpace), 'a profile that cannot be read');
  image.dict.set(PDFName.of('ColorSpace'), iccSpace(profile(SRGB, gamma(2.2))));
  assert.deepEqual(originalJpegBytes(doc, ref), wide, 'an sRGB profile');
  assert.ok(image.dict.lookup(PDFName.of('ColorSpace')) instanceof PDFArray);
  image.dict.set(PDFName.of('ColorSpace'), colourSpace!);

  // Review, Dec 2026: a viewer turns a JPEG by its EXIF orientation (6: a quarter turn), and most
  // viewers cannot open a 12-bit JPEG; the PDF shows the stored pixels.
  const withBytes = (bytes: Uint8Array) => () => doc.context.assign(photo.ref, PDFRawStream.of(image.dict, bytes));
  const exif = new Uint8Array([0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8,
    0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0]);
  const turned = new Uint8Array(wide.length + exif.length);
  turned.set(wide.subarray(0, 2));
  turned.set(exif, 2);
  turned.set(wide.subarray(2), 2 + exif.length);
  refused(withBytes(turned), withBytes(wide), 'a JPEG a viewer would turn');
  let frameAt = 2;
  while (wide[frameAt + 1] < 0xc0 || wide[frameAt + 1] > 0xc2) frameAt += 2 + ((wide[frameAt + 2] << 8) | wide[frameAt + 3]);
  const twelveBit = wide.slice();
  twelveBit[frameAt + 4] = 12;
  refused(withBytes(twelveBit), withBytes(wide), 'a 12-bit JPEG');
  assert.equal(originalJpegBytes(doc, 'not-a-ref'), null);
  assert.equal(originalJpegBytes(doc, '99999R'), null);
});

test('an encrypted or unreadable file gives no original bytes, so its pictures are drawn', async () => {
  const unreadable = createOriginalJpegReader(async () => { throw new Error('Failed to parse PDF document'); });
  assert.equal(await unreadable('1R'), null);
  const encrypted = createOriginalJpegReader(async () => ({ isEncrypted: true }) as unknown as PDFDocument);
  assert.equal(await encrypted('1R'), null);
  let loads = 0;
  const once = createOriginalJpegReader(async () => { loads += 1; return PDFDocument.create(); });
  await once('1R');
  await once('2R');
  assert.equal(loads, 1, 'the file is parsed once, not per picture');
});

test('Extract Images and PDF to JPG give the file, name each picture by its kind and free each page', () => {
  const browser = read('services/pdfBrowser.ts');
  const extractor = browser.slice(browser.indexOf('export const extractEmbeddedImagesFromPDF'), browser.indexOf('export const extractTextFromPDF'));
  assert.match(extractor, /const jpeg = originalJpeg && ref \? await originalJpeg\(ref\) : null;/);
  // A photo drawn on several pages is asked for once (the reader lets pdf-lib's copy go).
  assert.ok(extractor.indexOf('keptJpegs.get(ref)') < extractor.indexOf('await originalJpeg(ref)'));
  assert.match(extractor, /if \(jpeg && ref\) keptJpegs\.set\(ref, imageHash\);/);
  assert.match(extractor, /extension: jpeg \? 'jpg' : 'png'/);
  assert.match(extractor, /page\.cleanup\(\)/);
  const advanced = read('components/Tools/PdfAdvancedTools.tsx');
  assert.match(advanced, /extractEmbeddedImagesFromPDF\(pdfDoc, \{\n\s+file: selected\.file,/);
  assert.match(advanced, /pages-\$\{image\.pageNumbers\.join\('-'\)\}\.\$\{image\.extension\}`/);
  assert.match(advanced, /`image-\$\{index \+ 1\}\.\$\{image\.extension\}`, image\.blob\.type/);
  assert.doesNotMatch(advanced, /\.png`/);
  const toImage = read('components/Tools/PDFToImage.tsx');
  assert.match(toImage, /extractEmbeddedImagesFromPDF\(doc, \{ file: source \}\)/);
  assert.match(toImage, /pages-\$\{image\.pageNumbers\.join\('-'\)\}\.\$\{image\.extension\}`/);
  assert.match(toImage, /toolOutputName\('image', file\.name, images\[0\]\.extension\), images\[0\]\.blob\.type/);
  // Review, Dec 2026: each stored picture's card said "lossless PNG", also for a kept JPEG.
  assert.match(toImage, /image\.extension === 'jpg' \? t\("pdfto-image\.originalJpeg"\) : t\("pdfto-image\.lossless\.png\.daae34"\)/);
  assert.match(read('services/i18n/en-US.ts'), /"pdfto-image\.originalJpeg": "original JPEG",/);
  assert.match(read('services/i18n/pending.ts'), /'pdfto-image\.originalJpeg',/);
});
