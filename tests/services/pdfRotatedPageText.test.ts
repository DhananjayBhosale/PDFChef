import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, PDFName, PDFNumber, StandardFonts, degrees } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { dominantReadingTurn, positionedTextItemsToWordTargets, type PositionedPdfTextItem } from '../../services/pdfTextLineGrouping.ts';
import { textFromSelectionTargets } from '../../services/pdfToolResults.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const LINES = ['First line of the letter', 'Second line here', 'Third and last line'];

/** A page with three upright lines of PDF text, turned by /Rotate (PDF Chef's own Rotate writes it). */
const page = async (rotate: number, draw?: (page: any, font: any) => void) => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const sheet = doc.addPage([595, 842]);
  if (draw) draw(sheet, font);
  else LINES.forEach((line, index) => sheet.drawText(line, { x: 50, y: 780 - index * 20, size: 12, font }));
  if (rotate) sheet.node.set(PDFName.of('Rotate'), PDFNumber.of(rotate));
  return doc.save();
};

/**
 * The words Extract Text reads from a page, positioned on screen as getPageSelectableTextLines
 * positions them (services/pdfBrowser.ts): each PDF.js item through the page's viewport, with its
 * advance and rise, sorted top to bottom, then split into words.
 */
const screenWords = async (bytes: Uint8Array) => {
  const task = pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 });
  try {
    const sheet = await (await task.promise).getPage(1);
    const viewport = sheet.getViewport({ scale: 0.95 });
    const items: PositionedPdfTextItem[] = (await sheet.getTextContent()).items
      .filter((item: any) => item.str?.trim())
      .map((item: any) => {
        const tx = pdfjs.Util.transform(viewport.transform, item.transform);
        const fontHeight = Math.hypot(tx[2], tx[3]);
        const width = item.width * 0.95;
        const advance = Math.hypot(tx[0], tx[1]);
        const quad = { x: tx[4], y: tx[5], advanceX: tx[0] / advance * width, advanceY: tx[1] / advance * width, riseX: tx[2] / fontHeight * fontHeight, riseY: tx[3] / fontHeight * fontHeight };
        const xs = [quad.x, quad.x + quad.advanceX, quad.x + quad.riseX, quad.x + quad.advanceX + quad.riseX];
        const ys = [quad.y, quad.y + quad.advanceY, quad.y + quad.riseY, quad.y + quad.advanceY + quad.riseY];
        const top = Math.min(...ys);
        const bottom = Math.max(...ys);
        return { text: item.str, left: Math.min(...xs), top, right: Math.max(...xs), bottom, height: bottom - top, centerY: (top + bottom) / 2, quad };
      })
      .sort((a, b) => (Math.abs(a.top - b.top) <= Math.max(a.height, b.height) * 0.5 ? a.left - b.left : a.top - b.top));
    return positionedTextItemsToWordTargets(items);
  } finally {
    await task.destroy();
  }
};

test('Extract Text reads a page turned with /Rotate along its lines, at every quarter turn', async () => {
  for (const rotate of [0, 90, 180, 270]) {
    const words = await screenWords(await page(rotate));
    assert.equal(textFromSelectionTargets(words), LINES.join('\n'), `/Rotate ${rotate}`);
    assert.equal(words[0].readingTurn, rotate || undefined, `/Rotate ${rotate}`);
  }
});

test('a landscape page whose text is drawn upright, and an upright page with a sideways label, read as before', async () => {
  const landscape = await screenWords(await page(90, (sheet, font) => LINES.forEach((line, index) => sheet.drawText(line, { x: 100 + index * 20, y: 50, size: 12, font, rotate: degrees(90) }))));
  assert.equal(landscape[0].readingTurn, undefined);
  assert.equal(textFromSelectionTargets(landscape), LINES.join('\n'));
  const labelled = await screenWords(await page(0, (sheet, font) => {
    LINES.forEach((line, index) => sheet.drawText(line, { x: 50, y: 780 - index * 20, size: 12, font }));
    sheet.drawText('SIDE', { x: 560, y: 300, size: 10, font, rotate: degrees(90) });
  }));
  assert.equal(labelled[0].readingTurn, undefined);
  assert.equal(textFromSelectionTargets(labelled), [...LINES, 'SIDE'].join('\n'));
});

test('the reading turn is the direction most characters run, snapped to a quarter turn', () => {
  const item = (text: string, advanceX: number, advanceY: number): PositionedPdfTextItem => ({ text, left: 0, top: 0, right: 1, bottom: 1, height: 1, centerY: 0.5, quad: { x: 0, y: 0, advanceX, advanceY, riseX: 0, riseY: -1 } });
  assert.equal(dominantReadingTurn([]), 0);
  assert.equal(dominantReadingTurn([item('upright text', 10, 0), item('x', 0, 10)]), 0);
  // Mostly but not clearly sideways: read upright, as before.
  assert.equal(dominantReadingTurn([item('sideways sixty', 0, 10), item('upright40', 10, 0)]), 0);
  assert.equal(dominantReadingTurn([item('sideways text runs down', 0, 10), item('label', 10, 0)]), 90);
  assert.equal(dominantReadingTurn([item('runs down the page', 0.2, 10), item('x', 10, 0)]), 90);
  assert.equal(dominantReadingTurn([item('upside down', -10, 0.1)]), 180);
  assert.equal(dominantReadingTurn([item('runs up', 0, -10)]), 270);
});

test('Extract Text gets its words from the shared builder that sets the reading turn', () => {
  const source = readFileSync(resolve(root, 'services/pdfBrowser.ts'), 'utf8');
  const builder = source.slice(source.indexOf('export const getPageSelectableTextLines'), source.indexOf('export const pdfSpaceRectToViewportRect'));
  assert.match(builder, /quad: \{\s*x: tx\[4\],\s*y: tx\[5\],\s*advanceX,\s*advanceY,/);
  assert.match(builder, /return positionedTextItemsToWordTargets\(positionedItems\)\.map\(\(word\) => \{\s*const corners/);
  assert.match(builder, /return \{\s*\.\.\.word,/);
  // The export reads the builder's words, not the selection lines rebuilt from them (which keep only
  // the boxes and would drop the reading turn).
  const ocr = readFileSync(resolve(root, 'components/Tools/OCRPDF.tsx'), 'utf8');
  const textLayer = ocr.slice(ocr.indexOf('const extractTextLayer'), ocr.indexOf('const extractWithOCR'));
  assert.match(textLayer, /const \[preview, textLines\] = await Promise\.all\(\[[\s\S]*?getPageSelectableTextLines\(pdfDoc, pageIndex, PAGE_PREVIEW_CONFIG\.scale\),/);
  assert.match(textLayer, /const pageText = textFromSelectionTargets\(textLines\) \|\| NO_TEXT_LAYER_PLACEHOLDER;/);
  assert.doesNotMatch(textLayer, /textFromSelectionTargets\(selectionLines\)/);
});
