import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { PDFDict, PDFDocument, PDFName, StandardFonts, rgb } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { LocalizedError } from '../../services/i18n/errors.ts';
import { loadDevanagariFonts, type DevanagariFontId } from '../../services/pdfDevanagari.ts';
import { createLineTextFont } from '../../services/pdfLineText.ts';

const fontNames: Partial<Record<DevanagariFontId, string>> = {
  MuktaRegular: 'Mukta-Regular.ttf',
  MuktaBold: 'Mukta-Bold.ttf',
  MartelRegular: 'Martel-Regular.ttf',
  MartelBold: 'Martel-Bold.ttf',
};
const fonts = loadDevanagariFonts(async (id) => new Uint8Array(readFileSync(
  new URL(`../../assets/fonts/pdf-edit/${fontNames[id]}`, import.meta.url),
)));

const at = (y: number) => ({ x: 40, y, size: 14, color: rgb(0.3, 0.3, 0.3), rotation: 0 });

/** The BaseFont of every font the saved PDF holds. */
const baseFonts = async (bytes: Uint8Array) => (await PDFDocument.load(bytes)).context.enumerateIndirectObjects()
  .map(([, value]) => value)
  .filter((value): value is PDFDict => value instanceof PDFDict && value.get(PDFName.of('Type'))?.toString() === '/Font')
  .map((font) => font.get(PDFName.of('BaseFont'))?.toString() ?? '');

const pageText = async (bytes: Uint8Array) => {
  const reopened = await pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: false }).promise;
  const content = await (await reopened.getPage(1)).getTextContent();
  return content.items.map((item: any) => item.str).filter(Boolean);
};

test('Marathi and Hindi header, footer and page-number text is written with the bundled face (16 Dec review)', async () => {
  await fonts;
  const lines = ['मराठी शीर्षक', 'पान 1 / 3', 'हिंदी पृष्ठ 2'];
  const document = await PDFDocument.create();
  const page = document.addPage([595, 842]);
  const textFont = await createLineTextFont(document, lines, StandardFonts.Helvetica, 'MuktaRegular',
    'pdf-advanced-tools.the.header.and.footer.could.not.be.90a336');
  for (const [index, line] of lines.entries()) {
    const width = textFont.measure(line, 14);
    assert.ok(width > 20 && width < 300, `${line} measured ${width}`);
    await textFont.draw(page, line, at(800 - index * 40));
  }
  textFont.finish();
  const bytes = await document.save();
  assert.deepEqual(await pageText(bytes), lines, 'the text reopens in reading order');
  const used = await baseFonts(bytes);
  assert.ok(used.some((name) => /Mukta-Regular/.test(name)), used.join(' '));
  assert.ok(!used.includes('/Helvetica'), 'no standard font is needed');
});

test('English lines keep the standard font, and a mix uses each face for its own lines', async () => {
  await fonts;
  const english = await PDFDocument.create();
  const englishPage = english.addPage([595, 842]);
  const englishFont = await createLineTextFont(english, ['Page 1 of 3'], StandardFonts.Helvetica, 'MuktaRegular',
    'page-numbers-pdf.failed.to.add.page.numbers.57d338');
  const helvetica = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica);
  assert.equal(englishFont.measure('Page 1 of 3', 14), helvetica.widthOfTextAtSize('Page 1 of 3', 14));
  await englishFont.draw(englishPage, 'Page 1 of 3', at(40));
  englishFont.finish();
  const englishBytes = await english.save();
  assert.deepEqual(await baseFonts(englishBytes), ['/Helvetica']);
  assert.ok(englishBytes.length < 5_000, 'no font program is embedded for English text');

  const mixed = await PDFDocument.create();
  const mixedPage = mixed.addPage([595, 842]);
  const mixedFont = await createLineTextFont(mixed, ['Quarterly report', 'पान 1'], StandardFonts.Helvetica, 'MuktaRegular',
    'pdf-advanced-tools.the.header.and.footer.could.not.be.90a336');
  await mixedFont.draw(mixedPage, 'Quarterly report', at(800));
  await mixedFont.draw(mixedPage, 'पान 1', at(40));
  mixedFont.finish();
  const mixedBytes = await mixed.save();
  const mixedFonts = await baseFonts(mixedBytes);
  assert.ok(mixedFonts.includes('/Helvetica') && mixedFonts.some((name) => /Mukta-Regular/.test(name)), mixedFonts.join(' '));
  assert.deepEqual(await pageText(mixedBytes), ['Quarterly report', 'पान 1']);
});

test('a line the bundled face cannot draw gives the tool its own message instead of a crash', async () => {
  await fonts;
  const document = await PDFDocument.create();
  await assert.rejects(
    createLineTextFont(document, ['मराठी 😀'], StandardFonts.Helvetica, 'MuktaRegular',
      'page-numbers-pdf.failed.to.add.page.numbers.57d338'),
    (error) => error instanceof LocalizedError && error.translationKey === 'page-numbers-pdf.failed.to.add.page.numbers.57d338',
  );
});

// 16 Dec 2026 review: "if you use any language other than English, the file is not saved". A ₹
// sign has no code in the standard fonts; the bundled face has it, so the line stays real text.
test('a rupee sign is written as text in the bundled face, not refused', async () => {
  await fonts;
  const document = await PDFDocument.create();
  const page = document.addPage([595, 842]);
  const textFont = await createLineTextFont(document, ['Total ₹ 1,250'], StandardFonts.Helvetica, 'MuktaRegular',
    'page-numbers-pdf.failed.to.add.page.numbers.57d338');
  await textFont.draw(page, 'Total ₹ 1,250', at(40));
  textFont.finish();
  const bytes = await document.save();
  assert.deepEqual(await pageText(bytes), ['Total ₹ 1,250']);
});
