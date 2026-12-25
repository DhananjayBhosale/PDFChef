import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFStream, PDFString, decodePDFRawStream } from 'pdf-lib';
import type { PDFDropdown, PDFField, PDFOptionList, PDFWidgetAnnotation } from 'pdf-lib';
import { getPdfFormFields } from '../../services/pdfFormFields.ts';
import { PdfFormFieldError } from '../../services/pdfTextBoxLayout.ts';
import { asFile, engine, openWithPdfJs } from './pdfEngineNode.ts';

const COUNTRIES = [['US', 'United States'], ['IN', 'India'], ['FR', 'France']] as const;

/** Options stored as [value, label] pairs, as Acrobat writes them. pdf-lib only writes equal pairs. */
const setPairs = (field: PDFDropdown | PDFOptionList, pairs: ReadonlyArray<readonly [string, string]>) =>
  field.acroField.dict.set(PDFName.of('Opt'), field.doc.context.obj(
    pairs.map(([value, label]) => [PDFString.of(value), PDFHexString.fromText(label)])));

const formWith = async (build: (doc: PDFDocument) => void | Promise<void>) => {
  const doc = await PDFDocument.create();
  doc.addPage([400, 400]);
  await build(doc);
  return doc.save({ updateFieldAppearances: false });
};
const listForm = (pairs: ReadonlyArray<readonly [string, string]> = COUNTRIES, multi = false, fontSize = 12, height = 100) => formWith((doc) => {
  const list = doc.getForm().createOptionList('country');
  list.addOptions(pairs.map(([, label]) => label));
  if (multi) list.enableMultiselect();
  list.addToPage(doc.getPage(0), { x: 20, y: 250, width: 200, height });
  list.setFontSize(fontSize);
  setPairs(list, pairs);
});
const dropdownForm = () => formWith((doc) => {
  const list = doc.getForm().createDropdown('country');
  list.addOptions(COUNTRIES.map(([, label]) => label));
  list.addToPage(doc.getPage(0), { x: 20, y: 250, width: 200, height: 24 });
  setPairs(list, COUNTRIES);
});

const fill = (bytes: Uint8Array, values: Record<string, string | boolean | string[]>) =>
  engine.savePDFWithAnnotations(asFile(bytes), [], values);
const shownFields = (bytes: Uint8Array) => openWithPdfJs(bytes, getPdfFormFields);
/** The text a page shows: PDF.js draws a field from its appearance stream. */
const appearanceOf = (field: PDFField) => {
  const widget = field.acroField.getWidgets()[0] as PDFWidgetAnnotation;
  const normal = widget.dict.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'), PDFStream);
  const content = Buffer.from(normal instanceof PDFRawStream ? decodePDFRawStream(normal).decode() : normal.getContents()).toString('latin1');
  return content.replace(/<([0-9A-F]+)>/gi, (_, hex: string) => `(${Buffer.from(hex, 'hex').toString('latin1')})`);
};
const refusedFor = (fieldName: string) => (error: unknown) => error instanceof PdfFormFieldError && error.fieldName === fieldName;

test('a list box choice whose stored value differs from its label is saved', async () => {
  const saved = await fill(await listForm(), { country: 'IN' });
  const doc = await PDFDocument.load(saved);
  const field = doc.getForm().getOptionList('country');
  assert.deepEqual(field.getSelected(), ['IN'], 'the file holds the stored value');
  assert.match(appearanceOf(field), /\(India\)/);
  assert.match(appearanceOf(field), /0\.6 0\.756\d* 0\.854\d* rg/, 'the chosen row is highlighted');
  assert.equal((await shownFields(saved))[0].value, 'IN');
});

test('a drop-down keeps its options and shows the label of the chosen one', async () => {
  const saved = await fill(await dropdownForm(), { country: 'IN' });
  const doc = await PDFDocument.load(saved);
  const field = doc.getForm().getDropdown('country');
  assert.deepEqual(field.getSelected(), ['IN']);
  assert.equal(field.isEditable(), false, 'it did not turn into a free-text box');
  assert.match(appearanceOf(field), /\(India\) Tj/);
  assert.doesNotMatch(appearanceOf(field), /\(IN\)/);
  assert.equal((await shownFields(saved))[0].value, 'IN');

  const cleared = await PDFDocument.load(await fill(saved, { country: '' }));
  assert.deepEqual(cleared.getForm().getDropdown('country').getSelected(), []);
  assert.doesNotMatch(appearanceOf(cleared.getForm().getDropdown('country')), /India/);
});

test('a multi-select list box keeps every choice, also past the tenth row', async () => {
  const rows = Array.from({ length: 12 }, (_, index) => [`v${index}`, `Row ${index}`] as const);
  const saved = await fill(await listForm(rows, true, 6), { country: ['v2', 'v3', 'v10'] });
  const field = (await PDFDocument.load(saved)).getForm().getOptionList('country');
  assert.deepEqual(field.getSelected(), ['v2', 'v3', 'v10']);
  assert.equal(field.acroField.dict.lookup(PDFName.of('I'))?.toString(), '[ 2 3 10 ]', 'row numbers in ascending order');
  assert.equal(appearanceOf(field).match(/0\.6 0\.756\d* 0\.854\d* rg/g)?.length, 3);
  assert.deepEqual((await shownFields(saved))[0].value, ['v2', 'v3', 'v10']);
  const one = await shownFields(await fill(saved, { country: ['v3'] }));
  assert.deepEqual(one[0].value, ['v3']);
});

test('a long list box is scrolled to the choice, so the saved page shows it', async () => {
  const rows = Array.from({ length: 30 }, (_, index) => [`v${index}`, `Row ${index}`] as const);
  const saved = await fill(await listForm(rows), { country: 'v24' });
  const shown = appearanceOf((await PDFDocument.load(saved)).getForm().getOptionList('country'));
  assert.match(shown, /\(Row 24\)/);
  assert.match(shown, /0\.6 0\.756\d* 0\.854\d* rg/);
  assert.doesNotMatch(shown, /\(Row 0\)/);
});

test('text at the limit is saved, and longer text is refused by name instead of dropped', async () => {
  const bytes = await formWith((doc) => {
    const pin = doc.getForm().createTextField('pin');
    pin.setMaxLength(6);
    pin.setText('old');
    pin.addToPage(doc.getPage(0), { x: 20, y: 300, width: 100, height: 20 });
    doc.getForm().createTextField('free').addToPage(doc.getPage(0), { x: 20, y: 260, width: 100, height: 20 });
  });
  const fields = await shownFields(bytes);
  assert.equal(fields.find((field) => field.fieldName === 'pin')?.maxLength, 6, 'the input can stop at the limit');
  assert.equal(fields.find((field) => field.fieldName === 'free')?.maxLength, undefined);
  assert.equal((await shownFields(await fill(bytes, { pin: '411001' })))[0].value, '411001');
  await assert.rejects(fill(bytes, { pin: '4110011234' }), refusedFor('pin'));
});

test('a value no field of the file can take is refused, not reported as saved', async () => {
  await assert.rejects(fill(await dropdownForm(), { country: 'DE' }), refusedFor('country'));
  await assert.rejects(fill(await listForm(), { country: ['DE'] }), refusedFor('country'));
  await assert.rejects(fill(await listForm(), { elsewhere: 'x' }), refusedFor('elsewhere'));
});

test('radio buttons keep working, with and without a separate list of stored values', async () => {
  const bytes = await formWith((doc) => {
    const plan = doc.getForm().createRadioGroup('plan');
    ['Basic', 'Größer'].forEach((option, index) => plan.addOptionToPage(option, doc.getPage(0), { x: 20 + index * 40, y: 200, width: 16, height: 16 }));
  });
  for (const strip of [false, true]) {
    const doc = await PDFDocument.load(bytes);
    // Without /Opt the stored value is the name of the button's own drawing.
    if (strip) doc.getForm().getRadioGroup('plan').acroField.dict.delete(PDFName.of('Opt'));
    const source = await doc.save();
    const choice = (await shownFields(source))[1].radioValue!;
    assert.equal(choice, strip ? '1' : 'Größer');
    const saved = await fill(source, { plan: choice });
    assert.deepEqual((await shownFields(saved)).map((field) => field.value), [choice, choice]);
    assert.deepEqual((await shownFields(await fill(saved, { plan: '' }))).map((field) => field.value), ['', '']);
  }
});

test('boxes that share a name but stand for different answers are ticked one by one', async () => {
  // Acrobat's "Yes [ ] No [ ]": one check box field, two boxes, each with its own value.
  const bytes = await formWith((doc) => {
    const box = doc.getForm().createCheckBox('married');
    box.addToPage(doc.getPage(0), { x: 20, y: 200, width: 16, height: 16 });
    box.addToPage(doc.getPage(0), { x: 80, y: 200, width: 16, height: 16 });
    box.acroField.getWidgets().forEach((widget, index) => {
      const normal = widget.dict.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'), PDFDict);
      const drawing = normal.get(PDFName.of('Yes'))!;
      normal.delete(PDFName.of('Yes'));
      normal.set(PDFName.of(index ? 'NoBox' : 'YesBox'), drawing);
      widget.dict.lookup(PDFName.of('AP'), PDFDict).delete(PDFName.of('D'));
    });
  });
  const fields = await shownFields(bytes);
  assert.deepEqual(fields.map((field) => [field.kind, field.radioValue, field.value]), [['checkbox', 'YesBox', ''], ['checkbox', 'NoBox', '']]);
  const saved = await fill(bytes, { married: 'NoBox' });
  assert.deepEqual((await shownFields(saved)).map((field) => field.value), ['', 'NoBox']);
  const states = (await PDFDocument.load(saved)).getForm().getCheckBox('married').acroField.getWidgets().map((widget) => widget.getAppearanceState()?.asString());
  assert.deepEqual(states, ['/Off', '/NoBox']);
  assert.deepEqual((await shownFields(await fill(saved, { married: '' }))).map((field) => field.value), ['', '']);
});

test('one check box still saves as ticked and unticked', async () => {
  const bytes = await formWith((doc) => {
    doc.getForm().createCheckBox('agree').addToPage(doc.getPage(0), { x: 20, y: 200, width: 16, height: 16 });
  });
  const ticked = await fill(bytes, { agree: true });
  assert.equal((await shownFields(ticked))[0].value, true);
  assert.equal((await shownFields(await fill(ticked, { agree: false })))[0].value, false);
});

test('two radio fields under one name: the one with the answer takes it, the other is switched off', async () => {
  const bytes = await formWith((doc) => {
    ['a', 'b'].forEach((name, index) => {
      const group = doc.getForm().createRadioGroup(name);
      group.addOptionToPage(`Answer ${name}`, doc.getPage(0), { x: 20 + index * 40, y: 200, width: 16, height: 16 });
      group.acroField.setPartialName('answer');
    });
  });
  const saved = await fill(await fill(bytes, { answer: 'Answer a' }), { answer: 'Answer b' });
  assert.deepEqual((await shownFields(saved)).map((field) => field.value), ['', 'Answer b']);
  await assert.rejects(fill(bytes, { answer: 'Answer c' }), refusedFor('answer'));
});
