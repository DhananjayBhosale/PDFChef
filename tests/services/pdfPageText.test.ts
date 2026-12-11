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
  assert.match(read('components/Tools/BatchPDF.tsx'), /action === 'extract-text'\) return \{ blob: new Blob\(\[finish\(await extractTextFromPDF\(file\)\)\]/);
});

function read(path: string) { return readFileSync(resolve(root, path), 'utf8'); }
