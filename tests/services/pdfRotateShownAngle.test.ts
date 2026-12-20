import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, PDFName, PDFNumber, degrees } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { shownPageRotation } from '../../services/pdfEditorGeometry.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

/** One page with /Rotate set to any number, as a damaged or careless writer leaves it. */
const pageWithRotate = async (rotate: number) => {
  const doc = await PDFDocument.create();
  doc.addPage([300, 400]).node.set(PDFName.of('Rotate'), PDFNumber.of(rotate));
  return doc.save();
};

const pdfJsRotation = async (bytes: Uint8Array) => {
  const task = pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 });
  try {
    return (await (await task.promise).getPage(1)).rotate;
  } finally {
    await task.destroy();
  }
};

// Fuzz corpus, Dec 2026: Rotate PDF on a page whose /Rotate is 45 stopped with pdf-lib's own
// "`degreesAngle` must be a multiple of 90, but was actually 135".
test('a page rotation that is not a quarter turn counts as none, as the preview shows it', async () => {
  for (const [rotate, shown] of [[45, 0], [-90, 270], [450, 90], [180, 180], [1, 0], [-45, 0], [720, 0]] as const) {
    assert.equal(await pdfJsRotation(await pageWithRotate(rotate)), shown, `PDF.js shows /Rotate ${rotate} as ${shown}`);
    assert.equal(shownPageRotation(rotate), shown, `/Rotate ${rotate}`);
  }
  const doc = await PDFDocument.load(await pageWithRotate(45));
  const page = doc.getPage(0);
  assert.throws(() => page.setRotation(degrees(page.getRotation().angle + 90)), /must be a multiple of 90/);
  page.setRotation(degrees((shownPageRotation(page.getRotation().angle) + 90) % 360));
  assert.equal(await pdfJsRotation(await doc.save()), 90);
});

test('Rotate PDF starts from the rotation the preview shows', () => {
  const source = read('services/pdfDocument.ts');
  const rotate = source.slice(source.indexOf('export const rotateSpecificPages'), source.indexOf('export const rotatePDF'));
  // One quarter-turn path since the unreachable free-angle redraw was removed (review N-18 / F-4).
  assert.equal((rotate.match(/getRotation\(\)\.angle/g) ?? []).length, 1);
  assert.equal((rotate.match(/shownPageRotation\([a-zA-Z]+\.getRotation\(\)\.angle\)/g) ?? []).length, 1);
  assert.match(rotate, /throw new Error\('Rotate accepts quarter turns only\.'\)/);
});
