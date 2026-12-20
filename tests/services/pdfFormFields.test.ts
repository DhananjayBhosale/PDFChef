import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument, PDFName } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { getPdfFormFields } from '../../services/pdfFormFields.ts';

// Found on a phone: no radio button could be selected, because each option's value was read from
// the checkbox property and came back empty.
test('each radio option carries its own value, and a saved choice reads back as selected', async () => {
  const source = await PDFDocument.create();
  const page = source.addPage([300, 300]);
  const form = source.getForm();
  const plan = form.createRadioGroup('plan');
  plan.addOptionToPage('Basic', page, { x: 20, y: 200, width: 16, height: 16 });
  plan.addOptionToPage('Pro', page, { x: 80, y: 200, width: 16, height: 16 });
  plan.select('Pro');
  form.createCheckBox('agree').addToPage(page, { x: 20, y: 150, width: 16, height: 16 });

  const document = await pdfjs.getDocument({ data: await source.save() }).promise;
  const fields = await getPdfFormFields(document);
  const radios = fields.filter((field) => field.kind === 'radio');

  assert.deepEqual(radios.map((field) => field.radioValue), ['Basic', 'Pro']);
  assert.ok(radios.every((field) => field.value === 'Pro'), 'the saved choice is the group value');
  assert.equal(fields.find((field) => field.kind === 'checkbox')?.radioValue, undefined);
  await document.cleanup();
});

test('a radio group with nothing chosen reads as empty, not as an option called Off', async () => {
  const source = await PDFDocument.create();
  const page = source.addPage([300, 300]);
  const plan = source.getForm().createRadioGroup('plan');
  plan.addOptionToPage('Basic', page, { x: 20, y: 200, width: 16, height: 16 });
  plan.addOptionToPage('Pro', page, { x: 80, y: 200, width: 16, height: 16 });
  plan.acroField.dict.set(PDFName.of('V'), PDFName.of('Off'));

  const document = await pdfjs.getDocument({ data: await source.save() }).promise;
  const fields = await getPdfFormFields(document);
  assert.deepEqual(fields.map((field) => field.value), ['', '']);
  await document.cleanup();
});

// Review F-3: on a /Rotate 90 page, or one whose CropBox starts away from 0,0, the inputs were drawn
// as sideways strips away from the boxes.
test('a field on a rotated or cropped page sits on its box as the page is shown', async () => {
  const source = await PDFDocument.create();
  const rotated = source.addPage([600, 800]);
  source.getForm().createTextField('rotated').addToPage(rotated, { x: 100, y: 700, width: 200, height: 20 });
  rotated.setRotation((await import('pdf-lib')).degrees(90));
  const cropped = source.addPage([600, 800]);
  source.getForm().createTextField('cropped').addToPage(cropped, { x: 150, y: 650, width: 100, height: 30 });
  cropped.setCropBox(100, 100, 400, 600);

  const document = await pdfjs.getDocument({ data: await source.save() }).promise;
  const fields = await getPdfFormFields(document);
  // pdf-lib draws the widget half its 1 pt border wider on each side.
  const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) <= 1, `${actual} ≈ ${expected}`);
  const turned = fields.find((field) => field.fieldName === 'rotated')!;
  // Shown 800 wide and 600 tall, turned a quarter: the 200 x 20 box stands 20 wide and 200 tall.
  near(turned.width, 20);
  near(turned.height, 200);
  near(turned.x, 700);
  near(turned.y, 100);
  const crop = fields.find((field) => field.fieldName === 'cropped')!;
  near(crop.x, 50);
  // The CropBox starts at 100,100 and ends at 500,700: the box's top edge (680) is 20 below its top.
  near(crop.y, 20);
  near(crop.width, 100);
  near(crop.height, 30);
  await document.cleanup();
});
