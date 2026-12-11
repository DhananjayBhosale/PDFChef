import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { pageTextFromItems } from '../../services/pdfPageText.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** An invoice line whose amount is bold, a word whose second half is bold, and a plain line. */
const invoicePage = async () => {
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage([595, 842]);
  let x = 50;
  for (const [text, font] of [['Total due: ', regular], ['1,250', bold], ['.00 INR', regular]] as const) {
    page.drawText(text, { x, y: 780, size: 12, font });
    x += font.widthOfTextAtSize(text, 12);
  }
  page.drawText('Un', { x: 50, y: 760, size: 12, font: regular });
  page.drawText('believable', { x: 50 + regular.widthOfTextAtSize('Un', 12), y: 760, size: 12, font: bold });
  page.drawText('Second line', { x: 50, y: 740, size: 12, font: regular });
  return doc.save();
};

const itemsOf = async (bytes: Uint8Array) => {
  const task = pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 });
  try {
    return (await (await (await task.promise).getPage(1)).getTextContent()).items as Array<{ str?: string; hasEOL?: boolean }>;
  } finally {
    await task.destroy();
  }
};

test('Batch Extract text keeps a word or number drawn in two pieces whole, and keeps the lines', async () => {
  const items = await itemsOf(await invoicePage());
  // PDF.js gives the bold pieces as their own items, so joining with a space split them.
  assert.ok(items.some((item) => item.str === '1,250'));
  assert.equal(pageTextFromItems(items), 'Total due: 1,250.00 INR\nUnbelievable\nSecond line');
});

/** Words drawn where the pen has to go back or up: none of these may run together. */
const backwardsPage = async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  // An amount drawn before its description, on the same line.
  page.drawText('1,250.00', { x: 480, y: 780, size: 12, font });
  page.drawText('Consulting fee', { x: 50, y: 780, size: 12, font });
  // A table row drawn right cell first.
  page.drawText('Price', { x: 300, y: 740, size: 12, font });
  page.drawText('Item', { x: 50, y: 740, size: 12, font });
  // Words placed right to left, one by one, with no space glyph.
  page.drawText('third', { x: 50, y: 700, size: 12, font });
  page.drawText('second', { x: 90, y: 700, size: 12, font });
  // A superscript and a subscript running on from their word, and a word set apart a little higher.
  page.drawText('E=mc', { x: 50, y: 660, size: 12, font });
  page.drawText('2', { x: 50 + font.widthOfTextAtSize('E=mc', 12), y: 665, size: 7, font });
  page.drawText('H', { x: 200, y: 660, size: 12, font });
  page.drawText('2', { x: 200 + font.widthOfTextAtSize('H', 12), y: 657, size: 7, font });
  page.drawText('O', { x: 200 + font.widthOfTextAtSize('H', 12) + font.widthOfTextAtSize('2', 7), y: 660, size: 12, font });
  page.drawText('low', { x: 50, y: 620, size: 12, font });
  page.drawText('high', { x: 50 + font.widthOfTextAtSize('low', 12) + 4, y: 626, size: 12, font });
  return doc.save();
};

test('words drawn backwards or set apart on another baseline are kept apart; superscripts stay on their word', async () => {
  const text = pageTextFromItems(await itemsOf(await backwardsPage()));
  for (const words of ['1,250.00 Consulting fee', 'Price Item', 'third second', 'E=mc2', 'H2O', 'low high']) {
    assert.ok(text.replace(/\n/g, ' ').includes(words), `${JSON.stringify(words)} in ${JSON.stringify(text)}`);
  }
});

test('a right-to-left run next to a left-to-right one stays a separate word; Devanagari stays whole', async () => {
  const text = pageTextFromItems(await itemsOf(new Uint8Array(readFileSync(resolve(root, 'tests/fixtures/pdf-corpus/font-scripts-embedded.pdf')))));
  // "Mixed: מספר חשבונית": the Hebrew run ends where "Mixed" begins on the page.
  assert.doesNotMatch(text, /חשבוניתMixed/);
  assert.match(text, /חשבונית\s+Mixed/);
  for (const word of ['मराठी:', 'चाचणीसाठी', '₹४,२१८.७५', 'अनुबंध', 'हस्ताक्षर', '4,218.75']) assert.ok(text.includes(word), word);
  const run = (str: string, dir: string, x: number, width: number) => ({ str, dir, transform: [12, 0, 0, 12, x, 700], width, height: 12 });
  assert.equal(pageTextFromItems([run('שלום', 'rtl', 50, 30), run('World', 'ltr', 80, 30)]), 'שלום World');
  assert.equal(pageTextFromItems([run('Wor', 'ltr', 50, 20), run('ld', 'ltr', 70, 10)]), 'World');
});

test('page text skips non-text items and trims spaces at line ends', () => {
  assert.equal(pageTextFromItems([{ str: 'A ', hasEOL: true }, { type: 'beginMarkedContent' } as any, { str: 'B' }]), 'A\nB');
  assert.equal(pageTextFromItems([]), '');
});

test('Batch Extract text (extractTextFromPDF) builds each page with pageTextFromItems', () => {
  const source = readFileSync(resolve(root, 'services/pdfBrowser.ts'), 'utf8');
  const extractor = source.slice(source.indexOf('export const extractTextFromPDF'), source.indexOf('export const getFirstPageTextSignature'));
  assert.match(extractor, /const pageText = pageTextFromItems\(textContent\.items\);/);
  assert.doesNotMatch(extractor, /\.join\(' '\)/);
  assert.match(extractor, /fullText \+= `--- Page \$\{i\} ---\\n\$\{pageText\}\\n\\n`;/);
  assert.match(read('components/Tools/BatchPDF.tsx'), /extractTextFromPDF\(file\)/);
  // PDF to Word builds its pages the same way.
  assert.match(read('services/docxExport.ts'), /pages\.push\(pageTextFromItems\(textContent\.items\)\);/);
});

function read(path: string) { return readFileSync(resolve(root, path), 'utf8'); }
