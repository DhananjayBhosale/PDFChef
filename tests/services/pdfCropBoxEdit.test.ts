import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument, PDFName, PDFNumber, StandardFonts } from 'pdf-lib';
import { getPdfPageVisualGeometry } from '../../services/pdfPageGeometry.ts';
import { asFile, engine, openWithPdfJs } from './pdfEngineNode.ts';

const itemsOf = (bytes: Uint8Array) => openWithPdfJs(bytes, async (pdf) => {
  const page = await pdf.getPage(1);
  const { items } = await page.getTextContent();
  return { view: page.view, items: items.flatMap((item) => ('str' in item && item.str.trim() ? [{ text: item.str, x: item.transform[4], y: item.transform[5] }] : [])) };
});

test('an edited paragraph stays where it was on a page whose CropBox is larger than its MediaBox', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  page.setCropBox(0, 0, 612, 1008);
  page.drawText('Old words', { x: 60, y: 740, size: 14, font: await doc.embedFont(StandardFonts.Helvetica) });
  const source = await doc.save();
  // As the editor sends it: fractions of the page PDF.js shows, which is the 595 x 842 sheet.
  const saved = await engine.savePDFWithAnnotations(asFile(source), [], {}, [{
    mode: 'reflow', pageIndex: 0, x: 60 / 595, y: (842 - 754) / 842, width: 0.5, height: 20 / 842,
    fontSize: 14, lineHeight: 17, lineOrigins: [{ x: 0, y: 14 }],
    runDeletions: [{ sourceText: 'Old words', sourcePdfRect: [60, 740, 125, 754] }],
    backgroundColor: '#ffffff', backgroundFlat: true, align: 'left', color: '#000000',
    lines: [[{ text: 'New words', face: { key: 'h', family: 'Helvetica', bold: false, italic: false } }]],
  }]);
  const { view, items } = await itemsOf(saved);
  assert.deepEqual(view, [0, 0, 595, 842]);
  assert.deepEqual(items.map((item) => item.text), ['New words']);
  assert.ok(Math.abs(items[0].x - 60) < 1 && Math.abs(items[0].y - 740) < 1, `drawn at ${items[0].x}, ${items[0].y}`);
});

// Audit, Dec 2026: a stamp or a crop was placed as for 90 degrees on a page shown unturned.
test('page geometry reads /Rotate as PDF.js shows it, also when it is not a quarter turn', async () => {
  for (const rotate of [0, 90, -90, 450, 100, 45, 200]) {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 400]);
    page.node.set(PDFName.of('Rotate'), PDFNumber.of(rotate));
    const shown = await openWithPdfJs(await doc.save(), async (pdf) => (await pdf.getPage(1)).rotate);
    assert.equal(getPdfPageVisualGeometry(page).rotation, shown, `/Rotate ${rotate}`);
  }
});

test('Crop trims the edge the reader sees on a page with an invalid /Rotate', async () => {
  const doc = await PDFDocument.create();
  doc.addPage([300, 400]).node.set(PDFName.of('Rotate'), PDFNumber.of(100));
  const saved = await PDFDocument.load(await engine.cropPDFMargins(asFile(await doc.save()), { top: 10, right: 0, bottom: 0, left: 0 }));
  assert.deepEqual(saved.getPage(0).getCropBox(), { x: 0, y: 0, width: 300, height: 360 });
});
