import assert from 'node:assert/strict';
import test from 'node:test';
import pako from 'pako';
import { PDFDocument, PDFName, PDFRawStream, StandardFonts } from 'pdf-lib';
import {
  deflateUnfilteredStreams,
  imageSamples,
  mergeDuplicateStreams,
  undoPredictor,
  withoutExif,
} from '../../services/pdfCompressionPasses.ts';
import { removeUnusedPdfObjects } from '../../services/pdfHiddenInfo.ts';
import { jpegExifOrientation } from '../../services/jpegOrientation.ts';

// Review, Jul 2026: "10.6 MB pdf compress to 10.03 MB, high, medium, low all options tried". A Flate
// picture with PNG predictors was never re-encoded, so a scanned PDF came back the same size.
test('PNG predictors (None, Sub, Up, Average, Paeth) decode to the original samples', () => {
  const width = 3;
  const colors = 3;
  const rows = [
    [10, 20, 30, 40, 50, 60, 70, 80, 90],
    [11, 22, 33, 44, 55, 66, 77, 88, 99],
    [200, 10, 5, 7, 250, 3, 9, 9, 9],
    [1, 2, 3, 4, 5, 6, 7, 8, 9],
    [9, 8, 7, 6, 5, 4, 3, 2, 1],
  ];
  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  const encoded: number[] = [];
  rows.forEach((row, y) => {
    const type = y; // 0..4
    encoded.push(type);
    row.forEach((value, x) => {
      const left = x >= colors ? row[x - colors] : 0;
      const up = y > 0 ? rows[y - 1][x] : 0;
      const upLeft = y > 0 && x >= colors ? rows[y - 1][x - colors] : 0;
      const predicted = [0, left, up, (left + up) >> 1, paeth(left, up, upLeft)][type];
      encoded.push((value - predicted) & 0xff);
    });
  });
  const decoded = undoPredictor(Uint8Array.from(encoded), 15, width, colors, rows.length);
  assert.deepEqual([...decoded!], rows.flat());
  assert.equal(undoPredictor(Uint8Array.from(encoded).subarray(0, 10), 15, width, colors, rows.length), null);
});

test('TIFF predictor 2 adds each sample to the one to its left', () => {
  const decoded = undoPredictor(Uint8Array.from([5, 1, 1, 10, 255]), 2, 5, 1, 1);
  assert.deepEqual([...decoded!], [5, 6, 7, 17, 16]);
});

test('a Flate picture with DecodeParms gives its raw samples', async () => {
  const pdf = await PDFDocument.create();
  const samples = Uint8Array.from({ length: 4 * 2 * 3 }, (_, index) => index * 7 & 0xff);
  const rows: number[] = [];
  for (let y = 0; y < 2; y += 1) rows.push(0, ...samples.subarray(y * 12, y * 12 + 12));
  const data = pako.deflate(Uint8Array.from(rows));
  const dict = pdf.context.obj({
    Type: 'XObject', Subtype: 'Image', Width: 4, Height: 2, ColorSpace: 'DeviceRGB', BitsPerComponent: 8,
    Filter: 'FlateDecode', DecodeParms: { Predictor: 15, Colors: 3, Columns: 4, BitsPerComponent: 8 },
  });
  const stream = PDFRawStream.of(dict, data);
  assert.deepEqual([...imageSamples(stream, 4, 2, 3)!], [...samples]);
  // Unfiltered raw samples are read as they are.
  const raw = PDFRawStream.of(pdf.context.obj({ Subtype: 'Image', Width: 4, Height: 2 }), samples);
  assert.deepEqual([...imageSamples(raw, 4, 2, 3)!], [...samples]);
});

test('an EXIF block is removed, so the browser decodes the stored pixels', () => {
  const tiff = [0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0];
  const payload = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  const app1 = [0xff, 0xe1, (payload.length + 2) >> 8, (payload.length + 2) & 0xff, ...payload];
  const app0 = [0xff, 0xe0, 0, 4, 1, 2];
  const scan = [0xff, 0xda, 0, 2, 9, 9, 9, 0xff, 0xd9];
  const jpeg = Uint8Array.from([0xff, 0xd8, ...app0, ...app1, ...scan]);
  assert.equal(jpegExifOrientation(jpeg), 6);
  const stripped = withoutExif(jpeg);
  assert.equal(jpegExifOrientation(stripped), 1);
  assert.deepEqual([...stripped], [0xff, 0xd8, ...app0, ...scan]);
});

test('pictures of deleted pages are left out and nothing a page uses is lost', async () => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < 3; index += 1) pdf.addPage().drawText(`page ${index}`, { font, x: 20, y: 20 });
  const orphan = pdf.context.register(PDFRawStream.of(pdf.context.obj({ Subtype: 'Image' }), new Uint8Array(5000)));
  pdf.removePage(2);
  const removed = removeUnusedPdfObjects(pdf);
  assert.ok(removed >= 2, 'the deleted page and the orphaned picture are removed');
  assert.equal(pdf.context.lookup(orphan), undefined);
  const reloaded = await PDFDocument.load(await pdf.save());
  assert.equal(reloaded.getPageCount(), 2);
});

test('the same picture stored once per page is kept once, and unfiltered streams are compressed', async () => {
  const pdf = await PDFDocument.create();
  const bytes = Uint8Array.from({ length: 4000 }, (_, index) => index % 251);
  for (let index = 0; index < 4; index += 1) {
    const page = pdf.addPage();
    const image = pdf.context.register(PDFRawStream.of(pdf.context.obj({ Type: 'XObject', Subtype: 'Image', Width: 10, Height: 10 }), bytes.slice()));
    page.node.newXObject('Im', image);
    const text = `BT /F1 12 Tf 10 10 Td (page ${index} hello hello hello hello hello hello hello hello hello) Tj ET\n`.repeat(20);
    page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.stream(text)));
  }
  assert.equal(mergeDuplicateStreams(pdf), 3);
  const images = pdf.context.enumerateIndirectObjects().filter(([, object]) => object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype'))?.toString() === '/Image');
  assert.equal(images.length, 1);
  assert.ok(deflateUnfilteredStreams(pdf) > 0);
  const reloaded = await PDFDocument.load(await pdf.save());
  assert.equal(reloaded.getPageCount(), 4);
});
