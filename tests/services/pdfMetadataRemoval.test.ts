import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDict, PDFDocument, PDFName, PDFString } from 'pdf-lib';

import { readFileSync } from 'node:fs';
import { clearPDFMetadataAndCatalogActions, readHiddenInfo, removeHiddenInfo, removeUnusedPdfObjects } from '../../services/pdfHiddenInfo.ts';

const INFO_KEYS = ['Title', 'Author', 'Subject', 'Keywords', 'Creator', 'Producer', 'CreationDate', 'ModDate'];

const fileWithEveryField = async () => {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  doc.setTitle('Secret title');
  doc.setAuthor('A. Person');
  doc.setSubject('Subject');
  doc.setKeywords(['one', 'two']);
  doc.setCreator('Word');
  doc.setProducer('Some PDF maker');
  doc.setCreationDate(new Date('2026-04-10T10:00:00Z'));
  doc.setModificationDate(new Date('2026-04-11T10:00:00Z'));
  const info = doc.context.lookup(doc.context.trailerInfo.Info, PDFDict);
  info.set(PDFName.of('Company'), PDFString.of('Acme'));
  const xmp = doc.context.stream('<x:xmpmeta/>', { Type: 'Metadata', Subtype: 'XML' });
  doc.catalog.set(PDFName.of('Metadata'), doc.context.register(xmp));
  const bytes = await doc.save();
  return bytes;
};

// What Clean up PDF does after it removes comments.
const cleanUp = async (bytes: Uint8Array) => {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  clearPDFMetadataAndCatalogActions(doc);
  removeUnusedPdfObjects(doc);
  return doc.save();
};

// h4 F1/F2: the output kept today's date and "pdf-lib" as the producer, and blank keys stayed.
for (const [name, run] of [['Remove hidden info', removeHiddenInfo], ['Clean up PDF', cleanUp]] as const) {
  test(`${name} leaves no information keys, dates, producer or XMP in the saved file`, async () => {
    const source = await fileWithEveryField();
    assert.ok((await readHiddenInfo(source)).length >= 9);
    const output = await run(source);
    assert.deepEqual(await readHiddenInfo(output), []);

    const saved = await PDFDocument.load(output, { updateMetadata: false });
    const infoRef = saved.context.trailerInfo.Info;
    const info = infoRef ? saved.context.lookup(infoRef) : undefined;
    for (const key of INFO_KEYS) {
      assert.equal(info instanceof PDFDict ? info.has(PDFName.of(key)) : false, false, `${key} is still in the file`);
    }
    assert.equal(info instanceof PDFDict ? info.keys().length : 0, 0, 'a custom key is still in the file');
    assert.equal(saved.catalog.has(PDFName.of('Metadata')), false);
    const text = Buffer.from(output).toString('latin1');
    assert.doesNotMatch(text, /pdf-lib|Producer|CreationDate|ModDate|Secret title|Acme|xmpmeta/);
  });
}

test('both tools load and save without pdf-lib adding its own Producer and dates', () => {
  const source = readFileSync(new URL('../../services/pdfDocument.ts', import.meta.url), 'utf8');
  assert.match(source, /export const removePDFMetadata = async \(file: File\): Promise<Uint8Array> =>\s+removeHiddenInfo\(/);
  assert.match(source, /export const sanitizePDF = [\s\S]{0,200}updateMetadata: false[\s\S]{0,500}clearPDFMetadataAndCatalogActions\(pdfDoc\)/);
});

// A locked file listed "no hidden info" before its run failed as locked.
test('readHiddenInfo rejects an encrypted file as locked instead of listing nothing', async () => {
  const { classifyPdfError } = await import('../../services/i18n/errors.ts');
  const locked = new Uint8Array(readFileSync(new URL('../fixtures/ui/locked.pdf', import.meta.url)));
  const error = await readHiddenInfo(locked).then(() => null, (reason: unknown) => reason);
  assert.equal(classifyPdfError(error), 'locked');
});

// Review N-14: Clean up kept document JavaScript, attached files and form-field actions.
test('Clean up removes document JavaScript, attachments, field actions and PieceInfo but keeps the field', async () => {
  const { PDFArray, PDFNumber } = await import('pdf-lib');
  const { removeActiveContent, removeCommentAnnotations } = await import('../../services/pdfHiddenInfo.ts');
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  const form = doc.getForm();
  const field = form.createTextField('name');
  field.addToPage(page, { x: 10, y: 10, width: 100, height: 20 });
  const js = doc.context.obj({ S: 'JavaScript', JS: PDFString.of('app.alert("hi")') });
  const widget = field.acroField.getWidgets()[0].dict;
  widget.set(PDFName.of('A'), js);
  field.acroField.dict.set(PDFName.of('AA'), doc.context.obj({ K: js }));
  const names = doc.context.obj({
    JavaScript: doc.context.obj({ Names: [PDFString.of('a'), js] }),
    EmbeddedFiles: doc.context.obj({ Names: [] }),
  });
  doc.catalog.set(PDFName.of('Names'), names);
  page.node.set(PDFName.of('PieceInfo'), doc.context.obj({ App: { Private: PDFString.of('secret') } }));
  // Review C-26: a null and a dangling /Annots entry stopped Remove comments and Clean up.
  const annots = page.node.lookup(PDFName.of('Annots'), PDFArray);
  annots.push(doc.context.obj(null));
  annots.push(doc.context.nextRef());
  annots.push(PDFNumber.of(5));
  const loaded = await PDFDocument.load(await doc.save(), { updateMetadata: false });
  removeCommentAnnotations(loaded);
  clearPDFMetadataAndCatalogActions(loaded);
  removeActiveContent(loaded);
  removeUnusedPdfObjects(loaded);
  const saved = await PDFDocument.load(await loaded.save(), { updateMetadata: false });
  assert.equal(saved.catalog.has(PDFName.of('Names')), false);
  const text = Buffer.from(await saved.save({ useObjectStreams: false })).toString('latin1');
  assert.doesNotMatch(text, /JavaScript|app\.alert|PieceInfo|secret|EmbeddedFiles/);
  assert.equal(saved.getForm().getTextField('name').acroField.getWidgets().length, 1, 'the field stays fillable');
  assert.equal(saved.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray).size(), 1, 'only the widget is left');
});

// Review C-25: Document Info could not open a PDF with /Title 5 or an ISO creation date.
test('a malformed Info entry reads as missing instead of failing', async () => {
  const { readSafely } = await import('../../services/pdfHiddenInfo.ts');
  const { PDFNumber } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  doc.addPage([100, 100]);
  doc.setAuthor('Kept');
  const info = doc.context.lookup(doc.context.trailerInfo.Info, PDFDict);
  info.set(PDFName.of('Title'), PDFNumber.of(5));
  info.set(PDFName.of('CreationDate'), PDFString.of('2026-12-17T10:00:00Z'));
  const loaded = await PDFDocument.load(await doc.save(), { updateMetadata: false });
  assert.throws(() => { loaded.getTitle(); });
  assert.equal(readSafely(() => loaded.getTitle()), undefined);
  assert.equal(readSafely(() => loaded.getAuthor()), 'Kept');
  const created = readSafely(() => loaded.getCreationDate());
  assert.ok(created === undefined || created instanceof Date);
  assert.match(readFileSync(new URL('../../services/pdfDocument.ts', import.meta.url), 'utf8'), /title: readSafely\(\(\) => pdfDoc\.getTitle\(\)\)/);
});
