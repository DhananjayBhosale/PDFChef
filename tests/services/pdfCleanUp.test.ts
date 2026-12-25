import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRef, PDFString } from 'pdf-lib';
import type { PDFContext } from 'pdf-lib';
import { asFile, engine, everythingIn, openWithPdfJs } from './pdfEngineNode.ts';

const name = PDFName.of;
const text = (value: string) => PDFString.of(value);

const attach = (context: PDFContext, fileName: string, content: string) => context.register(context.obj({
  Type: 'Filespec', F: text(fileName), UF: text(fileName), AFRelationship: 'Data',
  EF: { F: context.register(context.flateStream(content, { Type: 'EmbeddedFile' })) },
}));

test('Clean Up removes associated files from the document, its pages and its pictures', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  const { context } = doc;
  const invoice = attach(context, 'factur-x.xml', '<Invoice>Secret buyer</Invoice>');
  // A PDF/A-3 invoice lists the same file twice: by name, and under /AF.
  doc.catalog.set(name('Names'), context.obj({ EmbeddedFiles: { Names: [text('factur-x.xml'), invoice] } }));
  doc.catalog.set(name('AF'), context.obj([invoice]));
  page.node.set(name('AF'), attach(context, 'page.csv', 'Secret page data'));
  const picture = context.stream(new Uint8Array(3), {
    Type: 'XObject', Subtype: 'Image', Width: 1, Height: 1, ColorSpace: 'DeviceRGB', BitsPerComponent: 8,
    AF: [attach(context, 'picture.csv', 'Secret picture data')],
  });
  page.node.setXObject(name('Im1'), context.register(picture));
  // A font that happens to be called AF is not a file.
  page.node.setFontDictionary(name('AF'), context.register(context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' })));
  const source = await doc.save();
  assert.match(await everythingIn(source), /Secret buyer/);

  const saved = await engine.sanitizePDF(asFile(source));
  assert.doesNotMatch(await everythingIn(saved), /Secret|factur-x|page\.csv|picture\.csv|EmbeddedFile|Filespec/);
  const copy = await PDFDocument.load(saved);
  const fonts = copy.getPage(0).node.Resources()!.lookup(name('Font'), PDFDict);
  assert.equal(fonts.lookup(name('AF'), PDFDict).lookup(name('BaseFont'))?.toString(), '/Helvetica');
  assert.equal(copy.getPage(0).node.Resources()!.lookup(name('XObject'), PDFDict).has(name('Im1')), true);
});

test('Clean Up takes scripts and programs off bookmarks and keeps the bookmarks and their pages', async () => {
  const doc = await PDFDocument.create();
  const pages = [doc.addPage([200, 200]), doc.addPage([200, 200])];
  const { context } = doc;
  const goTo = (index: number) => ({ S: 'GoTo', D: [pages[index].ref, name('Fit')] });
  const script = { S: 'JavaScript', JS: text('app.alert("script")') };
  const entries: Array<[string, Record<string, unknown>]> = [
    ['Script', { A: script }],
    ['Program', { A: { S: 'Launch', F: text('secret.exe') } }],
    ['Page by action', { A: goTo(1) }],
    ['Page, then script', { A: { ...goTo(1), Next: [script] } }],
    ['Script, then page', { A: { ...script, Next: goTo(1) } }],
    ['Page by destination', { Dest: [pages[1].ref, name('Fit')] }],
    ['Website', { A: { S: 'URI', URI: text('https://example.org/') } }],
  ];
  const root = context.nextRef();
  const refs = entries.map(() => context.nextRef());
  entries.forEach(([title, more], index) => context.assign(refs[index], context.obj({
    Title: PDFHexString.fromText(title), Parent: root,
    ...(index ? { Prev: refs[index - 1] } : {}), ...(index < refs.length - 1 ? { Next: refs[index + 1] } : {}), ...more,
  } as never)));
  context.assign(root, context.obj({ Type: 'Outlines', First: refs[0], Last: refs.at(-1)!, Count: refs.length }));
  doc.catalog.set(name('Outlines'), root);

  const saved = await engine.sanitizePDF(asFile(await doc.save()));
  assert.doesNotMatch(await everythingIn(saved), /JavaScript|app\.alert|Launch|secret\.exe/);
  const shown = await openWithPdfJs(saved, async (pdf) => Promise.all((await pdf.getOutline()).map(async (item) => [
    item.title, Array.isArray(item.dest) ? await pdf.getPageIndex(item.dest[0]) : item.url ?? null,
  ])));
  assert.deepEqual(shown, [
    ['Script', null], ['Program', null], ['Page by action', 1], ['Page, then script', 1], ['Script, then page', 1],
    ['Page by destination', 1], ['Website', 'https://example.org/'],
  ]);
});

/** A tagged page: a paragraph, a comment with its own tag, a link inside a tag that holds text, a field. */
const taggedFile = async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  const { context } = doc;
  page.drawText('Kept words', { x: 20, y: 150, size: 12 });
  const refs = { root: context.nextRef(), document: context.nextRef(), paragraph: context.nextRef(), note: context.nextRef(), link: context.nextRef(), form: context.nextRef() };
  const look = context.register(context.flateStream('BT (Secret drawn comment) Tj ET', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 50, 20] }));
  const comment = context.register(context.obj({
    Type: 'Annot', Subtype: 'FreeText', Rect: [20, 20, 70, 40], StructParent: 1, AP: { N: look },
    Contents: text('Secret comment'), T: text('Secret Reviewer'),
  }));
  const link = context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [20, 60, 70, 80], StructParent: 2, A: { S: 'URI', URI: text('https://secret.example/') } }));
  const field = doc.getForm().createTextField('name');
  field.addToPage(page, { x: 20, y: 100, width: 100, height: 20 });
  const widget = page.node.Annots()!.get(0) as PDFRef;
  context.lookup(widget, PDFDict).set(name('StructParent'), context.obj(3));
  page.node.addAnnot(comment);
  page.node.addAnnot(link);
  const element = (ref: PDFRef, more: object) => context.assign(ref, context.obj({ Type: 'StructElem', P: refs.document, Pg: page.ref, ...more } as never));
  const object = (target: PDFRef) => ({ Type: 'OBJR', Obj: target, Pg: page.ref });
  element(refs.paragraph, { S: 'P', K: 0 });
  element(refs.note, { S: 'Annot', ID: text('note'), Alt: text('Secret alternative text'), K: [object(comment), { Type: 'MCR', Pg: page.ref, Stm: look, StmOwn: comment, MCID: 0 }] });
  element(refs.link, { S: 'Link', K: [1, object(link)] });
  element(refs.form, { S: 'Form', K: object(widget) });
  context.assign(refs.document, context.obj({ Type: 'StructElem', S: 'Document', P: refs.root, K: [refs.paragraph, refs.note, refs.link, refs.form] }));
  context.assign(refs.root, context.obj({
    Type: 'StructTreeRoot', K: refs.document,
    ParentTree: { Kids: [{ Limits: [0, 3], Nums: [0, [refs.paragraph, refs.link], 1, refs.note, 2, refs.link, 3, refs.form] }] },
    IDTree: { Names: [text('note'), refs.note] },
  }));
  doc.catalog.set(name('StructTreeRoot'), refs.root);
  doc.catalog.set(name('MarkInfo'), context.obj({ Marked: true }));
  page.node.set(name('StructParents'), context.obj(0));
  return doc.save();
};

for (const [title, run] of [['Clean Up', 'sanitizePDF'], ['Remove comments', 'removePDFAnnotations']] as const) {
  test(`${title} leaves no comment text or author in a tagged PDF, and keeps the other tags`, async () => {
    const source = await taggedFile();
    assert.match(await everythingIn(source), /Secret comment/);
    const saved = await engine[run](asFile(source));
    assert.doesNotMatch(await everythingIn(saved), /Secret|secret\.example|FreeText/);

    const doc = await PDFDocument.load(saved);
    const root = doc.catalog.lookup(name('StructTreeRoot'), PDFDict);
    const document = root.lookup(name('K'), PDFDict);
    const kids = document.lookup(name('K'), PDFArray);
    assert.deepEqual(kids.asArray().map((_, index) => kids.lookup(index, PDFDict).lookup(name('S'))?.toString()), ['/P', '/Link', '/Form']);
    assert.equal(kids.lookup(1, PDFDict).lookup(name('K'))?.toString(), '[ 1 ]', 'the link text keeps its tag');
    const nums = root.lookup(name('ParentTree'), PDFDict).lookup(name('Kids'), PDFArray).lookup(0, PDFDict).lookup(name('Nums'), PDFArray);
    assert.deepEqual([0, 2, 4].map((index) => nums.get(index)?.toString()), ['0', '2', '3']);
    assert.equal(doc.getForm().getTextField('name').acroField.getWidgets().length, 1);
    const tree = await openWithPdfJs(saved, async (pdf) => (await pdf.getPage(1)).getStructTree());
    assert.match(JSON.stringify(tree), /"role":"P"/);
  });
}

test('a damaged structure tree that loops does not stop Clean Up', async () => {
  const doc = await PDFDocument.load(await taggedFile());
  const document = doc.catalog.lookup(name('StructTreeRoot'), PDFDict).lookup(name('K'), PDFDict);
  document.lookup(name('K'), PDFArray).push(doc.catalog.lookup(name('StructTreeRoot'), PDFDict).get(name('K'))!);
  assert.doesNotMatch(await everythingIn(await engine.sanitizePDF(asFile(await doc.save()))), /Secret/);
});
