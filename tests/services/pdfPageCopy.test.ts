import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef, PDFString, PDFTextField, StandardFonts } from 'pdf-lib';
import { copyPagesWithForms } from '../../services/pdfPageCopy.ts';

const fixture = async (answer = 'First answer', fontName = StandardFonts.Courier) => {
  const pdf = await PDFDocument.create();
  const pages = [pdf.addPage(), pdf.addPage(), pdf.addPage()];
  const font = await pdf.embedFont(fontName);
  const form = pdf.getForm();
  const customer = form.createTextField('group.Customer');
  customer.setText(answer);
  customer.addToPage(pages[0], { x: 40, y: 600, width: 150, height: 25, font });
  customer.addToPage(pages[2], { x: 40, y: 500, width: 150, height: 25, font });
  const removed = form.createTextField('OnlyOnMiddlePage');
  removed.setText('Private middle-page answer');
  removed.addToPage(pages[1], { x: 40, y: 600, width: 150, height: 25 });
  const check = form.createCheckBox('Accepted');
  check.addToPage(pages[0], { x: 40, y: 550, width: 20, height: 20 });
  check.check();
  const radio = form.createRadioGroup('Choice');
  radio.addOptionToPage('A', pages[0], { x: 80, y: 550, width: 20, height: 20 });
  radio.addOptionToPage('B', pages[2], { x: 80, y: 550, width: 20, height: 20 });
  radio.select('A');
  const select = form.createDropdown('Priority');
  select.addOptions(['Normal', 'High']);
  select.select('High');
  select.addToPage(pages[2], { x: 40, y: 400, width: 150, height: 25 });
  form.updateFieldAppearances();
  // Exercise inherited default resources, including a colliding name in a second donor.
  const acro = pdf.catalog.lookup(PDFName.of('AcroForm'), PDFDict);
  acro.set(PDFName.of('DR'), pdf.context.obj({ Font: { F0: font.ref } }));
  acro.set(PDFName.of('DA'), PDFString.of('/F0 12 Tf 0 g'));
  const root = customer.acroField.getParent()!.dict;
  customer.acroField.dict.delete(PDFName.of('DA'));
  root.delete(PDFName.of('DA'));
  return pdf;
};

const append = async (output: PDFDocument, source: PDFDocument, indices: number[]) => {
  const copied = await copyPagesWithForms(output, source, indices);
  copied.forEach(page => output.addPage(page));
};
const reload = async (pdf: PDFDocument) => PDFDocument.load(await pdf.save());

test('selected pages retain text fields, checkbox, radio and dropdown values and widget geometry', async () => {
  const source = await fixture();
  const output = await PDFDocument.create();
  await append(output, source, [2, 0]);
  const saved = await reload(output);
  const form = saved.getForm();
  assert.deepEqual(form.getFields().map(field => field.getName()).sort(), ['Accepted', 'Choice', 'Priority', 'group.Customer']);
  assert.equal(form.getTextField('group.Customer').getText(), 'First answer');
  assert.equal(form.getCheckBox('Accepted').isChecked(), true);
  assert.equal(form.getRadioGroup('Choice').getSelected(), 'A');
  assert.deepEqual(form.getDropdown('Priority').getSelected(), ['High']);
  for (const [index, original] of [2, 0].entries()) {
    const annotations = saved.getPage(index).node.Annots()!;
    const originalAnnotations = source.getPage(original).node.Annots()!;
    assert.equal(annotations.size(), originalAnnotations.size());
    for (let i = 0; i < annotations.size(); i += 1) {
      const widget = annotations.lookup(i, PDFDict);
      assert.equal(widget.get(PDFName.of('P')), saved.getPage(index).ref);
      assert.equal(widget.lookup(PDFName.of('Rect'), PDFArray).toString(),
        originalAnnotations.lookup(i, PDFDict).lookup(PDFName.of('Rect'), PDFArray).toString());
    }
  }
});

test('a partial copy filters shared widgets without mutating the donor or later split parts', async () => {
  const source = await fixture();
  const first = await PDFDocument.create();
  await append(first, source, [0]);
  assert.equal(first.getForm().getTextField('group.Customer').acroField.getWidgets().length, 1);
  assert.equal(source.getForm().getTextField('group.Customer').acroField.getWidgets().length, 2);
  const second = await PDFDocument.create();
  await append(second, source, [1]);
  assert.deepEqual(second.getForm().getFields().map(field => field.getName()), ['OnlyOnMiddlePage']);
  assert.equal(source.getPageCount(), 3);
});

test('merged forms keep colliding field names and default fonts independent', async () => {
  const output = await PDFDocument.create();
  await append(output, await fixture('First answer', StandardFonts.Courier), [0]);
  await append(output, await fixture('Second answer', StandardFonts.TimesRoman), [0]);
  const saved = await reload(output);
  const form = saved.getForm();
  const first = form.getTextField('group.Customer');
  const second = form.getTextField('group_2.Customer');
  assert.equal(first.getText(), 'First answer');
  assert.equal(second.getText(), 'Second answer');
  const fonts = saved.catalog.lookup(PDFName.of('AcroForm'), PDFDict)
    .lookup(PDFName.of('DR'), PDFDict).lookup(PDFName.of('Font'), PDFDict);
  for (const [field, expected] of [[first, 'Courier'], [second, 'Times-Roman']] as const) {
    const appearance = field.acroField.getParent()!.getDefaultAppearance()!;
    const fontKey = /\/([^ ]+) 12 Tf/.exec(appearance)![1];
    assert.equal(fonts.lookup(PDFName.of(fontKey), PDFDict).get(PDFName.of('BaseFont'))?.toString(), `/${expected}`);
  }
  second.setText('Changed separately');
  assert.equal(first.getText(), 'First answer');
});

const withXfa = (source: PDFDocument) => {
  source.catalog.lookup(PDFName.of('AcroForm'), PDFDict).set(PDFName.of('XFA'), PDFString.of('fixture'));
  return source;
};

test('page copying refuses dynamic XFA, whose pages only say "Please wait" without it', async () => {
  const drawnFromXfa = withXfa(await fixture());
  drawnFromXfa.catalog.set(PDFName.of('NeedsRendering'), drawnFromXfa.context.obj(true));
  await assert.rejects(copyPagesWithForms(await PDFDocument.create(), drawnFromXfa, [0]), /uses XFA forms/);

  // No page shows a form field, so the form lives only in the XFA layer.
  const noWidgets = await PDFDocument.create();
  noWidgets.addPage();
  const field = noWidgets.getForm().createTextField('form1[0].Name[0]');
  field.setText('Only in XFA');
  withXfa(noWidgets);
  await assert.rejects(copyPagesWithForms(await PDFDocument.create(), noWidgets, [0]), /uses XFA forms/);

  // A widget on the page but an empty /Fields list: no reader without XFA fills it in.
  const noFields = withXfa(await fixture());
  noFields.catalog.lookup(PDFName.of('AcroForm'), PDFDict).set(PDFName.of('Fields'), noFields.context.obj([]));
  await assert.rejects(copyPagesWithForms(await PDFDocument.create(), noFields, [0]), /uses XFA forms/);
});

test('page copying keeps static XFA forms as normal form fields and leaves the XFA layer out', async () => {
  const source = withXfa(await fixture('Static answer'));
  const output = await PDFDocument.create();
  await append(output, source, [0, 1, 2]);
  const reloaded = await PDFDocument.load(await output.save());
  assert.equal(reloaded.catalog.lookup(PDFName.of('AcroForm'), PDFDict).has(PDFName.of('XFA')), false);
  assert.equal(reloaded.catalog.has(PDFName.of('NeedsRendering')), false);
  const form = reloaded.getForm();
  assert.equal(form.getTextField('group.Customer').getText(), 'Static answer');
  assert.equal(form.getTextField('OnlyOnMiddlePage').getText(), 'Private middle-page answer');
  assert.equal(form.getCheckBox('Accepted').isChecked(), true);
  assert.equal(form.getRadioGroup('Choice').getSelected(), 'A');
  assert.deepEqual(form.getDropdown('Priority').getSelected(), ['High']);
  // A Split copies the same source several times, so the source keeps its XFA layer.
  assert.equal(source.catalog.lookup(PDFName.of('AcroForm'), PDFDict).has(PDFName.of('XFA')), true);
});

test('indirect widget subtypes and field names survive partial copies and merges', async () => {
  const output = await PDFDocument.create();
  for (const answer of ['First', 'Second']) {
    const source = await fixture(answer);
    for (const page of source.getPages()) {
      for (const ref of page.node.Annots()?.asArray() ?? []) {
        source.context.lookup(ref, PDFDict).set(PDFName.of('Subtype'), source.context.register(PDFName.of('Widget')));
      }
    }
    const root = source.getForm().getTextField('group.Customer').acroField.getParent()!.dict;
    root.set(PDFName.of('T'), source.context.register(root.get(PDFName.of('T'))!));
    await append(output, source, [0]);
  }
  const saved = await reload(output);
  assert.equal(saved.getForm().getTextField('group.Customer').getText(), 'First');
  assert.equal(saved.getForm().getTextField('group_2.Customer').getText(), 'Second');
});

test('unnamed field groups keep their names unless real descendant names collide', async () => {
  const output = await PDFDocument.create();
  for (const [leafName, answer] of [['Customer', 'First'], ['OtherCustomer', 'Second'], ['Customer', 'Third']]) {
    const source = await fixture(answer);
    const field = source.getForm().getTextField('group.Customer');
    field.acroField.setPartialName(leafName);
    field.acroField.getParent()!.dict.delete(PDFName.of('T'));
    await append(output, source, [0]);
  }
  const form = (await reload(output)).getForm();
  const textFields = form.getFields().filter(field => field instanceof PDFTextField);
  for (const value of ['First', 'Second']) {
    assert.equal(textFields.find(field => field.getText() === value)!.acroField.getParent()!.dict.has(PDFName.of('T')), false);
  }
  const names = form.getFields().map(field => field.getName());
  assert.equal(new Set(names).size, names.length, 'actual collisions still require independent names');
  assert.ok(textFields.some(field => field.getText() === 'Third'));
});

test('default font and colour-space aliases are rewritten in their own resource categories', async () => {
  const output = await PDFDocument.create();
  for (const index of [0, 1]) {
    const source = await fixture('Answer', index ? StandardFonts.TimesRoman : StandardFonts.Courier);
    const acro = source.catalog.lookup(PDFName.of('AcroForm'), PDFDict);
    acro.lookup(PDFName.of('DR'), PDFDict).set(PDFName.of('ColorSpace'), source.context.obj(
      index ? { F0: 'DeviceCMYK' } : { F0: 'DeviceRGB', F0_2: 'DeviceRGB' },
    ));
    acro.set(PDFName.of('DA'), PDFString.of('/F0 12 Tf /F0 cs'));
    await append(output, source, [0]);
  }
  const saved = await reload(output);
  const appearance = saved.getForm().getTextField('group_2.Customer').acroField.getParent()!.getDefaultAppearance()!;
  const resources = saved.catalog.lookup(PDFName.of('AcroForm'), PDFDict).lookup(PDFName.of('DR'), PDFDict);
  const fontName = /\/([^ ]+) 12 Tf/.exec(appearance)![1];
  const colorName = /\/([^ ]+) cs/.exec(appearance)![1];
  assert.equal(resources.lookup(PDFName.of('Font'), PDFDict).lookup(PDFName.of(fontName), PDFDict)
    .get(PDFName.of('BaseFont')), PDFName.of('Times-Roman'));
  assert.equal(resources.lookup(PDFName.of('ColorSpace'), PDFDict).lookup(PDFName.of(colorName)), PDFName.of('DeviceCMYK'));
});

const linkedFixture = async (withForm = false) => {
  const pdf = await PDFDocument.create();
  const pages = [pdf.addPage(), pdf.addPage()];
  pages[0].drawText('Public page');
  pages[1].drawText('PRIVATE-EXCLUDED-PAGE');
  const target = pdf.context.obj([pages[1].ref, 'Fit']);
  const link = (entries: Record<string, unknown>) => pdf.context.register(pdf.context.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [20, 20, 100, 40], P: pages[0].ref, ...entries,
  }));
  pages[0].node.set(PDFName.of('Annots'), pdf.context.obj([
    link({ Dest: target }),
    link({ A: { S: 'GoTo', D: target } }),
    link({ A: { S: 'URI', URI: PDFString.of('https://example.com/') } }),
    link({ A: { S: 'GoToR', F: PDFString.of('other.pdf'), D: [0, 'Fit'] } }),
  ]));
  if (withForm) {
    const field = pdf.getForm().createTextField('Customer');
    field.setText('Retain this answer');
    for (const page of pages) field.addToPage(page, { x: 40, y: 600, width: 150, height: 25 });
  }
  return pdf;
};
const annotationAt = (pdf: PDFDocument, pageIndex: number, index: number) =>
  pdf.getPage(pageIndex).node.Annots()!.lookup(index, PDFDict);

// The caller prunes detached objects before export. No excluded page must remain
// reachable through a retained page, action, annotation, or form field.
const reachablePageRefs = (pdf: PDFDocument) => {
  const pending: unknown[] = [pdf.catalog];
  const visited = new Set<unknown>();
  const pages = new Set<string>();
  while (pending.length) {
    const object = pending.pop();
    if (!object || visited.has(object)) continue;
    visited.add(object);
    if (object instanceof PDFRef) {
      const target = pdf.context.lookup(object);
      if (target instanceof PDFDict && target.lookup(PDFName.of('Type')) === PDFName.of('Page')) pages.add(object.toString());
      pending.push(target);
    } else if (object instanceof PDFDict) pending.push(...object.values());
    else if (object instanceof PDFArray) pending.push(...object.asArray());
  }
  return [...pages].sort();
};

test('reorder and merge remap direct and GoTo links to the actual output pages without forms', async () => {
  const source = await linkedFixture();
  const output = await PDFDocument.create();
  await append(output, source, [1, 0]);
  await append(output, source, [0, 1]);
  const saved = await reload(output);
  for (const [from, to] of [[1, 0], [2, 3]]) {
    assert.equal(annotationAt(saved, from, 0).lookup(PDFName.of('Dest'), PDFArray).get(0), saved.getPage(to).ref);
    assert.equal(annotationAt(saved, from, 1).lookup(PDFName.of('A'), PDFDict).lookup(PDFName.of('D'), PDFArray).get(0), saved.getPage(to).ref);
  }
  assert.deepEqual(reachablePageRefs(saved), saved.getPages().map(page => page.ref.toString()).sort());
  assert.equal(annotationAt(source, 0, 0).lookup(PDFName.of('Dest'), PDFArray).get(0), source.getPage(1).ref);
});

test('excluding a linked page severs its reachable content while retaining remote links and form answers', async () => {
  for (const withForm of [false, true]) {
    const source = await linkedFixture(withForm);
    const output = await PDFDocument.create();
    await append(output, source, [0]);
    const saved = await reload(output);
    assert.equal(annotationAt(saved, 0, 0).has(PDFName.of('Dest')), false);
    assert.equal(annotationAt(saved, 0, 1).has(PDFName.of('A')), false);
    assert.equal(annotationAt(saved, 0, 2).lookup(PDFName.of('A'), PDFDict).lookup(PDFName.of('URI'), PDFString).decodeText(), 'https://example.com/');
    assert.equal(annotationAt(saved, 0, 3).lookup(PDFName.of('A'), PDFDict).lookup(PDFName.of('S')), PDFName.of('GoToR'));
    assert.deepEqual(reachablePageRefs(saved), [saved.getPage(0).ref.toString()]);
    if (withForm) {
      assert.equal(saved.getForm().getTextField('Customer').getText(), 'Retain this answer');
      assert.equal(saved.getForm().getTextField('Customer').acroField.getWidgets().length, 1);
      assert.equal(source.getForm().getTextField('Customer').acroField.getWidgets().length, 2);
    }
  }
});

test('named destinations resolve within each donor and are removed when their target is excluded', async () => {
  const source = await linkedFixture();
  const destination = source.context.obj([source.getPage(1).ref, 'Fit']);
  source.catalog.set(PDFName.of('Dests'), source.context.obj({ LegacyTarget: { D: destination } }));
  source.catalog.set(PDFName.of('Names'), source.context.obj({ Dests: {
    Kids: [{ Names: [PDFString.of('TreeTarget'), { D: destination }] }],
  } }));
  annotationAt(source, 0, 0).set(PDFName.of('Dest'), PDFName.of('LegacyTarget'));
  annotationAt(source, 0, 1).lookup(PDFName.of('A'), PDFDict).set(PDFName.of('D'), PDFString.of('TreeTarget'));
  const reordered = await PDFDocument.create();
  await append(reordered, source, [1, 0]);
  const saved = await reload(reordered);
  assert.equal(annotationAt(saved, 1, 0).lookup(PDFName.of('Dest'), PDFArray).get(0), saved.getPage(0).ref);
  assert.equal(annotationAt(saved, 1, 1).lookup(PDFName.of('A'), PDFDict).lookup(PDFName.of('D'), PDFArray).get(0), saved.getPage(0).ref);
  const extracted = await PDFDocument.create();
  await append(extracted, source, [0]);
  assert.equal(annotationAt(extracted, 0, 0).has(PDFName.of('Dest')), false);
  assert.equal(annotationAt(extracted, 0, 1).has(PDFName.of('A')), false);
  assert.equal(annotationAt(source, 0, 0).lookup(PDFName.of('Dest')), PDFName.of('LegacyTarget'));
});

test('excluded targets in chained and additional actions do not keep deleted pages reachable', async () => {
  const source = await linkedFixture();
  const target = source.context.obj([source.getPage(1).ref, 'Fit']);
  const local = source.context.obj({ S: 'GoTo', D: target });
  const remote = source.context.obj({ S: 'URI', URI: PDFString.of('https://example.com/next') });
  annotationAt(source, 0, 2).lookup(PDFName.of('A'), PDFDict).set(PDFName.of('Next'), source.context.obj([local, remote]));
  source.getPage(0).node.set(PDFName.of('AA'), source.context.obj({ O: local }));
  const output = await PDFDocument.create();
  await append(output, source, [0]);
  const saved = await reload(output);
  const next = annotationAt(saved, 0, 2).lookup(PDFName.of('A'), PDFDict).lookup(PDFName.of('Next'), PDFArray);
  assert.equal(next.size(), 1);
  assert.equal(next.lookup(0, PDFDict).lookup(PDFName.of('S')), PDFName.of('URI'));
  assert.equal(saved.getPage(0).node.lookup(PDFName.of('AA'), PDFDict).has(PDFName.of('O')), false);
  assert.deepEqual(reachablePageRefs(saved), [saved.getPage(0).ref.toString()]);
});

// Review pdfchef-followups-2, should-fix 2: a real static XFA form, not only the generated one.
test('a real static XFA form (IRS W-9) keeps every field and its value and loses the XFA layer', async () => {
  const bytes = await readFile(new URL('../fixtures/xfa/irs-fw9-static.pdf', import.meta.url));
  // pdf-lib's getForm() drops the XFA layer of the document it is called on, so the names and
  // field references come from a second copy and the copied document is left as it was read.
  const listed = (await PDFDocument.load(bytes)).getForm().getFields();
  const source = await PDFDocument.load(bytes);
  assert.equal(source.catalog.lookup(PDFName.of('AcroForm'), PDFDict).has(PDFName.of('XFA')), true);
  const name = listed.find(field => field instanceof PDFTextField)!.getName();
  const reference = listed.find(field => field.getName() === name)!.ref;
  source.context.lookup(reference, PDFDict).set(PDFName.of('V'), PDFString.of('Asha Patil'));

  const output = await PDFDocument.create();
  await append(output, source, source.getPageIndices());
  const saved = await PDFDocument.load(await output.save());
  assert.equal(saved.getPageCount(), 6);
  assert.equal(saved.catalog.lookup(PDFName.of('AcroForm'), PDFDict).has(PDFName.of('XFA')), false);
  assert.deepEqual(saved.getForm().getFields().map(field => field.getName()).sort(), listed.map(field => field.getName()).sort());
  assert.equal(saved.getForm().getTextField(name).getText(), 'Asha Patil');
});

test('copying part of a linked form brings no left-out page along', async () => {
  const source = await PDFDocument.create();
  const pages = Array.from({ length: 30 }, () => source.addPage());
  const form = source.getForm();
  const { context } = source;
  pages.forEach((page, index) => {
    page.drawText(`page ${index}`, { x: 40, y: 700 });
    form.createTextField(`field${index}`).addToPage(page, { x: 40, y: 600, width: 100, height: 20 });
    const link = (target: number) => page.node.addAnnot(context.register(context.obj({
      Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 20, 20], Dest: [pages[target].ref, 'Fit'],
    })));
    link(0);
    link((index + 1) % pages.length);
  });
  const loaded = await PDFDocument.load(await source.save());

  const destination = await PDFDocument.create();
  const [first, second] = await copyPagesWithForms(destination, loaded, [0, 1]);
  destination.addPage(first);
  destination.addPage(second);

  // Before any pruning: two pages' worth of objects, not the thirty the links and the form lead to.
  assert.ok(destination.context.enumerateIndirectObjects().length < 70);
  const targets = destination.getPages().flatMap((page) => page.node.Annots()!.asArray()
    .map((reference) => destination.context.lookup(reference, PDFDict))
    .filter((annotation) => annotation.lookup(PDFName.of('Subtype')) === PDFName.of('Link'))
    .map((annotation) => annotation.lookupMaybe(PDFName.of('Dest'), PDFArray)?.get(0)));
  // Page 1 links to page 1 and 2; page 2 to page 1, and its link to page 3 lost its target.
  assert.deepEqual(targets, [first.ref, second.ref, first.ref, undefined]);
  const reopened = await PDFDocument.load(await destination.save());
  assert.deepEqual(reopened.getForm().getFields().map((field) => field.getName()), ['field0', 'field1']);
});

test('a field that is also a widget on a left-out page keeps its other widgets', async () => {
  const source = await PDFDocument.create();
  const pages = [source.addPage(), source.addPage()];
  const { context } = source;
  const parent = context.nextRef();
  const kids = pages.map((page) => context.register(context.obj({
    Type: 'Annot', Subtype: 'Widget', Parent: parent, Rect: [0, 0, 80, 20], P: page.ref,
  })));
  context.assign(parent, context.obj({ FT: 'Tx', T: PDFString.of('name'), V: PDFString.of('Asha'), Subtype: 'Widget', Rect: [0, 0, 0, 0], Kids: kids }));
  pages.forEach((page, index) => page.node.addAnnot(kids[index]));
  pages[1].node.addAnnot(parent);
  source.catalog.set(PDFName.of('AcroForm'), context.obj({ Fields: [parent] }));
  const loaded = await PDFDocument.load(await source.save());

  const destination = await PDFDocument.create();
  destination.addPage((await copyPagesWithForms(destination, loaded, [0]))[0]);
  const form = (await PDFDocument.load(await destination.save())).getForm();
  assert.equal(form.getTextField('name').getText(), 'Asha');
});
