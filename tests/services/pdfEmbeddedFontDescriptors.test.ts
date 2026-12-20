import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import fontkit from '@pdf-lib/fontkit';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef } from 'pdf-lib';
import {
  loadDocumentEmbeddedFonts,
  matchingEditFont,
  matchingEmbeddedPdfFont,
  prepareEditFonts,
  releaseDocumentEmbeddedFonts,
  type EditFontSource,
} from '../../services/pdfEmbeddedFonts.ts';

const LIBERATION = 'node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf';
const readLookalike = (url: string) => readFile(new URL(url));

/** A PDF drawing text in an embedded TrueType (Type0 / CIDFontType2) font, open for rewriting. */
async function fontDocument() {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const font = await pdf.embedFont(readFileSync(LIBERATION));
  pdf.addPage([300, 100]).drawText('Policy wording', { font, size: 16, x: 10, y: 40 });
  await pdf.save();
  const type0 = pdf.context.lookup(font.ref) as PDFDict;
  const descendants = type0.lookup(PDFName.of('DescendantFonts'), PDFArray);
  const cidRef = descendants.get(0) as PDFRef;
  const cidFont = pdf.context.lookup(cidRef) as PDFDict;
  const descriptorRef = cidFont.get(PDFName.of('FontDescriptor')) as PDFRef;
  const descriptor = pdf.context.lookup(descriptorRef) as PDFDict;
  const psName = (descriptor.get(PDFName.of('FontName')) as PDFName).decodeText();
  return { pdf, type0, descendants, cidRef, cidFont, descriptorRef, descriptor, psName };
}

const sourceFor = (psName: string): EditFontSource => ({
  // `data` stands in for the program PDF.js hands the editor after reading the page.
  key: 'f1', psName, loadedName: 'g_d0_f1', data: new Uint8Array(readFileSync(LIBERATION)),
  isType3: false, vertical: false, bold: false, italic: false, klass: 'sans-serif', fontMatrix: [0.001, 0, 0, 0.001, 0, 0],
});

test('a font whose CIDFont and descriptor are written inline (Microsoft Print to PDF) is found and rebuilt', async () => {
  const { pdf, descendants, cidRef, cidFont, descriptorRef, descriptor, psName } = await fontDocument();
  cidFont.set(PDFName.of('FontDescriptor'), descriptor);
  descendants.set(0, cidFont);
  pdf.context.delete(descriptorRef);
  pdf.context.delete(cidRef);
  const file = new File([await pdf.save()], 'inline-descriptor.pdf');

  await loadDocumentEmbeddedFonts(file);
  assert.ok(matchingEmbeddedPdfFont(file, psName, 'Policy wording'), 'the original program is read from the inline descriptor');
  const source = sourceFor(psName);
  assert.equal(await prepareEditFonts(file, [source], readLookalike), true, 'the font counts as embedded, so it is rebuilt');
  assert.ok(matchingEditFont(file, source, 'Policy wording and more'));
  releaseDocumentEmbeddedFonts(file);
});

test('a Type 1 descriptor without /Type and with an indirect /FontName (TeX) counts as embedded', async () => {
  const { pdf, descriptor, psName } = await fontDocument();
  // Reshape the descriptor as dvips and pdfTeX often write it for a Type 1 program.
  descriptor.delete(PDFName.of('Type'));
  descriptor.set(PDFName.of('FontName'), pdf.context.register(PDFName.of(psName)));
  descriptor.set(PDFName.of('FontFile'), descriptor.get(PDFName.of('FontFile2'))!);
  descriptor.delete(PDFName.of('FontFile2'));
  const file = new File([await pdf.save()], 'type1-descriptor.pdf');

  await loadDocumentEmbeddedFonts(file);
  // fontkit cannot read Type 1, so only PDF.js's converted program can be rebuilt.
  assert.equal(matchingEmbeddedPdfFont(file, psName, 'Policy'), null);
  const source = sourceFor(psName);
  assert.equal(await prepareEditFonts(file, [source], readLookalike), true);
  assert.ok(matchingEditFont(file, source, 'Policy wording and more'));
  releaseDocumentEmbeddedFonts(file);
});

test('a font the PDF only names, with no program, is still not rebuilt', async () => {
  const { pdf, descriptor, psName } = await fontDocument();
  descriptor.delete(PDFName.of('FontFile2'));
  const file = new File([await pdf.save()], 'named-only.pdf');
  assert.equal(await prepareEditFonts(file, [sourceFor(psName)], readLookalike), false);
  releaseDocumentEmbeddedFonts(file);
});
