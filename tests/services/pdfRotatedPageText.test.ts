import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, PDFName, PDFNumber, StandardFonts, degrees } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { itemReadingTurn, positionedTextItemsToWordTargets, sortForReading, type PositionedPdfTextItem } from '../../services/pdfTextLineGrouping.ts';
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
 * positions them (services/pdfBrowser.ts, same sums): each PDF.js item through the page's viewport,
 * with its advance and rise, put in reading order by the shared sortForReading, then split into words.
 */
const screenWords = async (bytes: Uint8Array, pageNumber = 1) => {
  const task = pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 });
  try {
    const sheet = await (await task.promise).getPage(pageNumber);
    const scale = 0.95;
    const viewport = sheet.getViewport({ scale });
    const items = (await sheet.getTextContent()).items.flatMap((item: any): PositionedPdfTextItem[] => {
      const text = typeof item.str === 'string' ? item.str : '';
      if (!text.trim()) return [];
      const tx = pdfjs.Util.transform(viewport.transform, item.transform);
      const fontHeight = Math.max(1, Math.hypot(tx[2], tx[3]) || (item.height || 0) * scale || 12);
      const width = Math.max(1, (item.width || 0) * scale);
      const advance = Math.hypot(tx[0], tx[1]);
      const rise = Math.hypot(tx[2], tx[3]);
      const quad = {
        x: tx[4], y: tx[5],
        advanceX: advance > 0 ? tx[0] / advance * width : width,
        advanceY: advance > 0 ? tx[1] / advance * width : 0,
        riseX: rise > 0 ? tx[2] / rise * fontHeight : 0,
        riseY: rise > 0 ? tx[3] / rise * fontHeight : -fontHeight,
      };
      const xs = [quad.x, quad.x + quad.advanceX, quad.x + quad.riseX, quad.x + quad.advanceX + quad.riseX];
      const ys = [quad.y, quad.y + quad.advanceY, quad.y + quad.riseY, quad.y + quad.advanceY + quad.riseY];
      const top = Math.min(...ys);
      const bottom = Math.max(...ys);
      return [{ text, left: Math.min(...xs), top, right: Math.max(...xs), bottom, height: Math.max(1, bottom - top), centerY: (top + bottom) / 2, quad }];
    });
    return positionedTextItemsToWordTargets(sortForReading(items));
  } finally {
    await task.destroy();
  }
};

/** The page of [bytes] turned to [rotate] degrees, the rest unchanged. */
const turned = async (bytes: Uint8Array, rotate: number, pageIndex = 0) => {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  doc.getPage(pageIndex).node.set(PDFName.of('Rotate'), PDFNumber.of(rotate));
  return doc.save();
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

test('each item reads at its own quarter turn; a slant far from one is read as on screen', () => {
  // The rise (glyph up) is the advance turned a quarter back, as for real text drawn at that angle.
  const item = (advanceX: number, advanceY: number): PositionedPdfTextItem => {
    const length = Math.hypot(advanceX, advanceY);
    return { text: 'x', left: 0, top: 0, right: 1, bottom: 1, height: 1, centerY: 0.5, quad: { x: 0, y: 0, advanceX, advanceY, riseX: advanceY / length, riseY: -advanceX / length } };
  };
  assert.equal(itemReadingTurn(item(10, 0)), 0);
  assert.equal(itemReadingTurn(item(0.2, 10)), 90);
  assert.equal(itemReadingTurn(item(-10, 0.1)), 180);
  assert.equal(itemReadingTurn(item(0, -10)), 270);
  // A diagonal watermark or a slanted title (50 degrees) is not snapped to a quarter turn.
  const slant = (degrees: number) => item(Math.cos(degrees * Math.PI / 180), Math.sin(degrees * Math.PI / 180));
  assert.equal(itemReadingTurn(slant(50)), 0);
  assert.equal(itemReadingTurn(slant(-40)), 0);
  assert.equal(itemReadingTurn(slant(80)), 90);
  // Mirrored text (advance to the left, rise still up) is not upside down: read as on screen.
  assert.equal(itemReadingTurn({ ...item(-10, 0), quad: { x: 0, y: 0, advanceX: -10, advanceY: 0, riseX: 0, riseY: -1 } }), 0);
  assert.equal(itemReadingTurn({ ...item(-10, 0), quad: { x: 0, y: 0, advanceX: -10, advanceY: 0, riseX: 0, riseY: 1 } }), 180);
});

test('a form with mixed font sizes reads the same turned as upright (IRS W-9, every quarter turn)', async () => {
  // fresh-eyes FE-MB-1: on a turned page a tall word pulled the next lines' small words in, as
  // "Form (Rev. March W-9 2024)" and "Give requester. form to Do the not".
  const form = new Uint8Array(readFileSync(resolve(root, 'tests/fixtures/xfa/irs-fw9-static.pdf')));
  const upright = textFromSelectionTargets(await screenWords(form));
  assert.match(upright, /Form W-9/);
  for (const rotate of [90, 180, 270]) {
    assert.equal(textFromSelectionTargets(await screenWords(await turned(form, rotate))), upright, `/Rotate ${rotate}`);
  }
});

test('text that runs another way than most of the page is read in its own direction', async () => {
  // fresh-eyes FE-MB-2, case 1: PDF Chef's page numbers and header on a /Rotate 90 page are drawn
  // upright on screen; they read whole, not one word per line.
  const stamped = await page(90, (sheet, font) => {
    LINES.forEach((line, index) => sheet.drawText(line, { x: 50, y: 780 - index * 20, size: 12, font }));
    sheet.drawText('Page 3 of 10', { x: 30, y: 380, size: 10, font, rotate: degrees(90) });
    sheet.drawText('CONFIDENTIAL DRAFT', { x: 570, y: 350, size: 10, font, rotate: degrees(90) });
  });
  assert.equal(textFromSelectionTargets(await screenWords(stamped)), [...LINES, 'Page 3 of 10', 'CONFIDENTIAL DRAFT'].join('\n'));
  // Case 2: a portrait page filled by a sideways statement, with an upright title and footer. Each
  // row stays its own line (rows ran together, "UPI UPI UPI"), and the title and footer stay whole.
  const statement = await page(0, (sheet, font) => {
    sheet.drawText('Statement of Account', { x: 50, y: 800, size: 16, font });
    sheet.drawText('Page 1 of 3', { x: 270, y: 30, size: 9, font });
    for (let row = 0; row < 8; row += 1) sheet.drawText(`0${row + 1}/11/26 UPI payment ${630500000 + row} ${(row + 1) * 125}.00`, { x: 80 + row * 16, y: 60, size: 10, font, rotate: degrees(90) });
  });
  const lines = textFromSelectionTargets(await screenWords(statement)).split('\n');
  for (let row = 0; row < 8; row += 1) assert.ok(lines.includes(`0${row + 1}/11/26 UPI payment ${630500000 + row} ${(row + 1) * 125}.00`), `row ${row + 1} in ${JSON.stringify(lines)}`);
  assert.ok(lines.includes('Statement of Account'));
  assert.ok(lines.includes('Page 1 of 3'));
});

test('Extract Text gets its words from the shared builder that sets the reading turn', () => {
  const source = readFileSync(resolve(root, 'services/pdfBrowser.ts'), 'utf8');
  const builder = source.slice(source.indexOf('export const getPageSelectableTextLines'), source.indexOf('export const pdfSpaceRectToViewportRect'));
  assert.match(builder, /quad: \{\s*x: tx\[4\],\s*y: tx\[5\],\s*advanceX,\s*advanceY,/);
  assert.match(builder, /return positionedTextItemsToWordTargets\(sortForReading\(positionedItems\)\)\.map\(\(word\) => \{\s*const corners/);
  // The items are put in reading order once, by the shared sort, and nowhere else.
  assert.doesNotMatch(builder, /\.sort\(/);
  assert.match(builder, /return \{\s*\.\.\.word,/);
  // The export reads the builder's words, not the selection lines rebuilt from them (which keep only
  // the boxes and would drop the reading turn).
  const ocr = readFileSync(resolve(root, 'components/Tools/OCRPDF.tsx'), 'utf8');
  const textLayer = ocr.slice(ocr.indexOf('const extractTextLayer'), ocr.indexOf('const extractWithOCR'));
  assert.match(textLayer, /const \[preview, textLines\] = await Promise\.all\(\[[\s\S]*?getPageSelectableTextLines\(pdfDoc, pageIndex, PAGE_PREVIEW_CONFIG\.scale\),/);
  assert.match(textLayer, /const pageText = textFromSelectionTargets\(textLines\) \|\| NO_TEXT_LAYER_PLACEHOLDER;/);
  assert.doesNotMatch(textLayer, /textFromSelectionTargets\(selectionLines\)/);
});
