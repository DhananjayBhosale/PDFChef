import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { boundsFitWithinCropBox } from '../../services/pdfTextEditSafety.ts';
import { namesEncryption } from '../../services/pdfPageTree.ts';
import { qpdf } from '../../scripts/pdf-corpus/qpdf-node.mjs';
import { asFile, engine } from './pdfEngineNode.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

test('text must fit every edge of an offset CropBox', () => {
  const cropBox = [20, 10, 592, 782];
  assert.equal(boundsFitWithinCropBox([20, 10, 592, 782], cropBox), true);
  for (const bounds of [
    [19, 50, 100, 100],
    [50, 9, 100, 100],
    [50, 50, 593, 100],
    [50, 50, 100, 783],
  ]) {
    assert.equal(boundsFitWithinCropBox(bounds, cropBox), false);
  }
});

test('only the configured rounding tolerance may cross a page edge', () => {
  const cropBox = [0, 0, 612, 792];
  assert.equal(boundsFitWithinCropBox([-0.25, -0.25, 612.25, 792.25], cropBox), true);
  assert.equal(boundsFitWithinCropBox([0, 0, 612.251, 792], cropBox), false);
  assert.equal(boundsFitWithinCropBox([-0.01, 0, 612, 792], cropBox, 0), false);
});

test('reversed rectangle coordinates normalize without losing offset bounds', () => {
  assert.equal(boundsFitWithinCropBox([100, 100, 50, 50], [592, 782, 20, 10]), true);
  assert.equal(boundsFitWithinCropBox([700, 100, 50, 50], [592, 782, 20, 10]), false);
});

test('invalid geometry and invalid tolerances fail closed', () => {
  const cropBox = [0, 0, 612, 792];
  for (const bounds of [[0, 0, 1], [0, 0, 1, 1, 2], [0, NaN, 1, 1], [0, 0, Infinity, 1]]) {
    assert.equal(boundsFitWithinCropBox(bounds, cropBox), false);
  }
  for (const invalidCropBox of [[0, 0, 0, 792], [0, 0, 612, 0], [0, 0, NaN, 792], [0, 0, 612]]) {
    assert.equal(boundsFitWithinCropBox([0, 0, 1, 1], invalidCropBox), false);
  }
  for (const tolerance of [-1, NaN, Infinity]) {
    assert.equal(boundsFitWithinCropBox([0, 0, 1, 1], cropBox, tolerance), false);
  }
});

// Round 03 #2: an in-place-only save returned PDFium's bytes before pdf-lib loaded the file, and
// that load was the save's only permission check, so a change-protected PDF was edited and saved.
test('a change-protected PDF is refused before any edit is written', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 200]);
  page.drawText('Protected words', { x: 20, y: 100, size: 14, font: await doc.embedFont(StandardFonts.Helvetica) });
  const plain = await doc.save({ useObjectStreams: false });
  const locked = new Uint8Array(await qpdf(plain, ['--encrypt', '', 'owner', '256', '--modify=none', '--']));
  assert.equal(namesEncryption(plain), false);
  assert.equal(namesEncryption(locked), true);
  // The editor reads the same answer when the file opens: changes are not permitted.
  const opened = await pdfjs.getDocument({ data: locked.slice() }).promise;
  const permissions = new Set<number>(await opened.getPermissions() ?? []);
  assert.equal(permissions.has(8), false, 'PDF.js reports that changes are forbidden');
  await opened.cleanup?.();
  // The guard sits at the top of the save, before the in-place rewrite and its early return.
  const source = readFileSync(resolve(root, 'services/pdfDocument.ts'), 'utf8');
  const saver = source.slice(source.indexOf('export const savePDFWithAnnotations'));
  const guard = saver.indexOf('if (namesEncryption(sourceBytes)) throw new LocalizedError("error.pdfEditPermission")');
  assert.ok(guard > 0, 'the save checks for encryption');
  assert.ok(guard < saver.indexOf('applyNativePdfTextEdits(sourceBytes'), 'before the in-place rewrite');
  assert.ok(guard < saver.indexOf('if (containsOnlyDirectText) return sourceBytes'), 'before the early return');
});

// A redraw paints over the old words. If they cannot be removed they stay in the file, searchable,
// so the save must fail and not claim they are gone. Here one text object is drawn twice on the page.
test('a save fails when the old words of a redrawn paragraph cannot be removed', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 300]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const form = doc.context.stream('BT /F1 12 Tf 0 0 Td (Shared 3 ..... 4) Tj ET', {
    Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 300, 30], Resources: { Font: { F1: font.ref } },
  });
  const name = page.node.newXObject('X1', doc.context.register(form)).asString().slice(1);
  page.node.addContentStream(doc.context.register(doc.context.stream(`q 1 0 0 1 60 150 cm /${name} Do Q q 1 0 0 1 60 60 cm /${name} Do Q`)));
  const right = 60 + font.widthOfTextAtSize('Shared 3', 12);
  const redraw = {
    mode: 'reflow' as const, pageIndex: 0, x: 0.15, y: 0.45, width: 0.2, height: 0.05,
    runDeletions: [{ sourceText: 'Shared 3', sourcePdfRect: [60, 150, right, 162] as [number, number, number, number] }],
    backgroundColor: '#ffffff', backgroundFlat: true, lines: [], fontSize: 12, lineHeight: 14, color: '#000000',
  };
  await assert.rejects(
    engine.savePDFWithAnnotations(asFile(await doc.save()), [], {}, [redraw as never]),
    { translationKey: 'pdf-document.direct.text.edit.failed.some.original.text.0b7352' },
  );
});
