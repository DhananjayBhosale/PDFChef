import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef, PDFString } from 'pdf-lib';
import { flattenFormFields } from '../../services/pdfFormFlatten.ts';

// Cycle-3 QA: flattened forms kept /Annots entries for deleted widgets, so pdfinfo printed
// "Invalid XRef entry" for every field.
test('a flattened form keeps no page annotation that points at a deleted widget', async () => {
  const source = await PDFDocument.create();
  const page = source.addPage();
  const form = source.getForm();
  form.createTextField('name').addToPage(page, { x: 50, y: 700 });
  form.createCheckBox('agree').addToPage(page, { x: 50, y: 650 });
  const link = source.context.register(source.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 10, 10] }));
  page.node.lookup(PDFName.of('Annots'), PDFArray).push(link);

  const doc = await PDFDocument.load(await source.save());
  flattenFormFields(doc);
  const annots = doc.getPage(0).node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  const refs = annots?.asArray() ?? [];
  assert.equal(refs.length, 1, 'only the link annotation stays');
  assert.ok(refs.every((ref) => ref instanceof PDFRef && doc.context.lookup(ref) !== undefined));
  assert.equal(doc.getForm().getFields().length, 0);
});

// Review pdfchef-correctness-1, finding 5: a signature widget with /AP but no /N still failed
// with "Unexpected N type"; one with no /AP at all was fixed in the corpus run.
test('signature fields with no appearance, or an /AP without /N, are flattened', async () => {
  for (const appearance of [undefined, {}]) {
    const source = await PDFDocument.create();
    const page = source.addPage();
    source.getForm().createTextField('name').addToPage(page, { x: 50, y: 700 });
    const widget = source.context.register(source.context.obj({
      Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: PDFString.of('signature'),
      Rect: [50, 600, 250, 640], F: 4, P: page.ref, ...(appearance ? { AP: appearance } : {}),
    }));
    page.node.addAnnot(widget);
    source.getForm().acroForm.addField(widget);

    const doc = await PDFDocument.load(await source.save());
    flattenFormFields(doc);
    const saved = await PDFDocument.load(await doc.save());
    assert.equal(saved.getForm().getFields().length, 0, `AP ${JSON.stringify(appearance)}`);
  }
});

// Corpus run, Dec 2026 (delobj-form-acroform-page): a field whose page object was removed made
// Flatten fail with "Could not find page for PDFRef".
test('a field on no page is left out, and the fields on pages are still flattened', async () => {
  const source = await PDFDocument.create();
  const page = source.addPage([600, 800]);
  const form = source.getForm();
  form.createTextField('kept').addToPage(page, { x: 50, y: 700 });
  const lost = form.createTextField('lost');
  lost.setText('nowhere');
  lost.addToPage(page, { x: 50, y: 600 });
  const lostWidget = source.context.getObjectRef(lost.acroField.getWidgets()[0].dict)!;
  const annots = page.node.lookup(PDFName.of('Annots'), PDFArray);
  annots.remove(annots.asArray().findIndex((entry) => entry === lostWidget));
  lost.acroField.getWidgets()[0].dict.delete(PDFName.of('P'));

  const doc = await PDFDocument.load(await source.save());
  flattenFormFields(doc);
  assert.equal(doc.getForm().getFields().length, 0);
  const saved = await PDFDocument.load(await doc.save());
  assert.equal(saved.getForm().getFields().length, 0);
  // The field on the page was baked in: the page now draws an XObject for it.
  const xobjects = saved.getPage(0).node.Resources()?.lookupMaybe(PDFName.of('XObject'), PDFDict);
  assert.equal(xobjects?.keys().length, 1);
});
