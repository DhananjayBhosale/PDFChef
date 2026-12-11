import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFArray, PDFDocument, PDFName, PDFNumber, PDFPageTree, PDFRef, PDFStream, degrees } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { LocalizedError, classifyPdfError } from '../../services/i18n/errors.ts';
import { loadPdfLib, prunePageTree } from '../../services/pdfPageTree.ts';
import { qpdf } from '../../scripts/pdf-corpus/qpdf-node.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const latin = (bytes: Uint8Array) => Array.from(bytes, (b) => String.fromCharCode(b)).join('');
const bytesOf = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

/** Six pages, saved without object streams, then with page 1's object cut out (a damaged file). */
const missingFirstPage = async () => {
  const doc = await PDFDocument.create();
  for (let i = 0; i < 6; i += 1) doc.addPage([200, 200]).drawText(`Page ${i + 1}`, { x: 20, y: 100 });
  const text = latin(await doc.save({ useObjectStreams: false }));
  const firstKid = /\/Kids \[ (\d+) 0 R/.exec(text)![1];
  return bytesOf(text.replace(new RegExp(`\\n${firstKid} 0 obj[\\s\\S]*?endobj`), '\n'));
};

/** Every page as PDF.js opens it: the count it believes, and whether each page opens. */
const pdfJsPages = async (bytes: Uint8Array) => {
  const task = pdfjs.getDocument({ data: bytes, verbosity: 0 });
  try {
    const doc = await task.promise;
    const opened: boolean[] = [];
    for (let i = 1; i <= doc.numPages; i += 1) opened.push(await doc.getPage(i).then(() => true, () => false));
    return { count: doc.numPages, opened };
  } finally {
    await task.destroy();
  }
};

/** The text of each page as PDF.js reads it, joined with single spaces. */
const pdfJsTexts = async (bytes: Uint8Array) => {
  const task = pdfjs.getDocument({ data: bytes, verbosity: 0 });
  try {
    const doc = await task.promise;
    const texts: string[] = [];
    for (let i = 1; i <= doc.numPages; i += 1) {
      const content = await (await doc.getPage(i)).getTextContent();
      texts.push(content.items.map((item) => ('str' in item ? item.str : '')).join(' ').replace(/\s+/g, ' ').trim());
    }
    return texts;
  } finally {
    await task.destroy();
  }
};

// Fuzz corpus, Dec 2026: a file whose page tree lists a page object that is gone loaded in pdf-lib
// with the five pages it could find, and Metadata, Compress, Rotate, Watermark, Repair and 10 other
// tools saved it with the dead entry and "/Count 6" kept: PDF.js then counted six pages and page 1
// would not open (a saved file that is silently broken).
test('a saved file lists only the pages pdf-lib edited, with a true page count', async () => {
  const input = await missingFirstPage();
  const before = await PDFDocument.load(input, { updateMetadata: false });
  assert.equal(before.getPageCount(), 5);
  const plain = await pdfJsPages(await before.save());
  assert.ok(plain.count !== 5 || plain.opened.includes(false), 'without the fix, the saved file is broken');

  const doc = await loadPdfLib(input, { updateMetadata: false });
  assert.equal(doc.getPageCount(), 5);
  doc.setTitle('Edited');
  const saved = await pdfJsPages(await doc.save());
  assert.deepEqual(saved, { count: 5, opened: [true, true, true, true, true] });
});

test('kids that are not pages, cycles and nested counts are put right; a sound tree is left alone', async () => {
  const doc = await PDFDocument.create();
  for (let i = 0; i < 3; i += 1) doc.addPage([100, 100]);
  const rootRef = doc.catalog.get(PDFName.of('Pages'))!;
  const rootNode = doc.catalog.lookup(PDFName.of('Pages'), PDFPageTree);
  const kids = rootNode.lookup(PDFName.of('Kids'), PDFArray);
  assert.equal(prunePageTree(doc), 0, 'nothing to change');

  // A nested node that holds page 3, itself and a number; the root also lists a number, a
  // dictionary that is not a page and a missing object.
  const leaf = kids.get(2);
  const nested = PDFPageTree.withContext(doc.context, rootRef as PDFRef);
  const nestedRef = doc.context.register(nested);
  nested.set(PDFName.of('Kids'), doc.context.obj([leaf, nestedRef, 42]));
  nested.set(PDFName.of('Count'), PDFNumber.of(9));
  kids.set(2, nestedRef);
  kids.push(doc.context.obj(999));
  kids.push(doc.context.register(doc.context.obj({ Type: 'Annot' })));
  kids.push(PDFRef.of(9999));
  rootNode.set(PDFName.of('Count'), PDFNumber.of(40));

  // Nested: two kids dropped and its count; root: three kids dropped and its count.
  assert.equal(prunePageTree(doc), 7);
  assert.equal(nested.lookup(PDFName.of('Kids'), PDFArray).size(), 1);
  assert.equal(nested.get(PDFName.of('Count'))!.toString(), '1');
  assert.equal(kids.size(), 3);
  assert.equal(rootNode.get(PDFName.of('Count'))!.toString(), '3');
  const saved = await pdfJsPages(await doc.save());
  assert.deepEqual(saved, { count: 3, opened: [true, true, true] });
});

// Review, Dec 2026: pdf-lib knows a page only by an exact /Type /Page, and PDF.js takes a dictionary
// typed /Page or without /Kids as a page and any other one as a node. The page-tree repair dropped an
// untyped page, or an untyped or misspelt node with all its pages, that the preview showed, so
// Metadata, Compress, Watermark and the other in-place tools saved the file with those pages silently
// gone; with every page untyped, one blank page was saved.
test('untyped pages and untyped or mis-typed nodes that PDF.js opens are kept and edited', async () => {
  const doc = await PDFDocument.create();
  for (let i = 0; i < 3; i += 1) doc.addPage([200, 200]).drawText(`Page ${i + 1}`, { x: 20, y: 100 });
  const sound = latin(await doc.save({ useObjectStreams: false }));
  const kidNumbers = Array.from(/\/Kids \[ ([^\]]*)\]/.exec(sound)![1].matchAll(/(\d+) 0 R/g), (m) => m[1]);
  assert.equal(kidNumbers.length, 3);
  // Same length, so the cross-reference offsets stay right.
  const untype = (text: string, number: string) =>
    text.replace(new RegExp(`(\\n${number} 0 obj[\\s\\S]*?)/Type /Page\\b`), '$1/Tipe /Page');

  /** A node with these entries in place of page 3, holding page 3. */
  const withNode = async (entries: Record<string, unknown>) => {
    const nodeDoc = await PDFDocument.load(bytesOf(sound), { updateMetadata: false });
    const kids = nodeDoc.catalog.lookup(PDFName.of('Pages'), PDFPageTree).lookup(PDFName.of('Kids'), PDFArray);
    const parent = nodeDoc.catalog.get(PDFName.of('Pages'));
    const node = nodeDoc.context.obj({ ...entries, Kids: [kids.get(2)], Count: 1, Parent: parent });
    kids.set(2, nodeDoc.context.register(node));
    return nodeDoc.save({ useObjectStreams: false });
  };

  const cases: [string, Uint8Array][] = [
    ['one untyped page', bytesOf(untype(sound, kidNumbers[1]))],
    ['every page untyped', bytesOf(kidNumbers.reduce(untype, sound))],
    ['an untyped node', await withNode({})],
    ['a node typed /pages', await withNode({ Type: 'pages' })],
  ];
  for (const [name, bytes] of cases) {
    // PDF.js takes over the buffer it is given, so it gets a copy.
    assert.equal((await pdfJsPages(bytes.slice())).count, 3, `${name}: the preview shows three pages`);
    const edited = await loadPdfLib(bytes, { updateMetadata: false });
    assert.equal(edited.getPageCount(), 3, `${name}: pdf-lib lists every page`);
    const rootKids = edited.catalog.lookup(PDFName.of('Pages'), PDFPageTree).lookup(PDFName.of('Kids'), PDFArray);
    assert.ok(rootKids.asArray().every((kid) => kid instanceof PDFRef), `${name}: kids stay references`);
    // What Watermark and Page numbers do: draw on every page.
    edited.getPages().forEach((page, i) => page.drawText(`Stamp ${i + 1}`, { x: 20, y: 40 }));
    const saved = await edited.save();
    assert.deepEqual(await pdfJsPages(saved.slice()), { count: 3, opened: [true, true, true] }, name);
    assert.deepEqual(
      await pdfJsTexts(saved),
      ['Page 1 Stamp 1', 'Page 2 Stamp 2', 'Page 3 Stamp 3'],
      `${name}: every page keeps its content and is edited`,
    );
  }
});

test('every service that saves a PDF it loaded with pdf-lib loads it through the page-tree check', () => {
  for (const file of ['services/pdfDocument.ts', 'services/fillableForms.ts']) {
    assert.ok(!/PDFDocument\.load\(/.test(read(file)), `${file} loads with PDFDocument.load`);
  }
  assert.ok(/export const removeHiddenInfo[^}]*?loadPdfLib\(bytes/.test(read('services/pdfHiddenInfo.ts')), 'Remove hidden info');
  assert.ok(/if \(!flatten\) \{\s*const arrayBuffer = await readFileAsArrayBuffer\(file\);\s*const pdfDoc = await loadPdfLib\(arrayBuffer\)/.test(read('services/pdfBrowser.ts')), 'Compress');
});

// Fuzz corpus, Dec 2026: a file whose catalog object was cut out, and one whose /Pages lost its
// /Type, loaded in pdf-lib and then failed inside its page listing as a bare TypeError ("Cannot read
// properties of undefined (reading 'Pages')", "traverse is not a function"). Split, Rotate, Compress
// and every other pdf-lib tool showed only its own generic line instead of saying the file is damaged.
// Review, Dec 2026: the preview (PDF.js) opens the file whose /Pages lost its /Type, so calling it
// unreadable was untrue; it is now read as PDF.js reads it, and only a file with no page tree is refused.
test('a file with no catalog or no page tree is refused as unreadable; an untyped /Pages is read', async () => {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]).drawText('Page 1', { x: 20, y: 100 });
  const sound = latin(await doc.save({ useObjectStreams: false }));
  const catalogNumber = /\/Root (\d+) 0 R/.exec(sound)![1];
  const catalogObject = new RegExp(`(\\n${catalogNumber} 0 obj[\\s\\S]*?)/Pages `);
  const noCatalog = bytesOf(sound.replace(new RegExp(`\\n${catalogNumber} 0 obj[\\s\\S]*?endobj`), '\n'));
  const noTree = bytesOf(sound.replace(catalogObject, '$1/Pagez '));
  for (const [name, bytes] of [['no catalog', noCatalog], ['no /Pages in the catalog', noTree]] as const) {
    await assert.rejects(loadPdfLib(bytes), (error: unknown) => {
      assert.equal((error as { translationKey?: string }).translationKey, 'error.pdfUnreadable', name);
      return true;
    });
  }
  assert.equal((await loadPdfLib(bytesOf(sound))).getPageCount(), 1);

  for (const [name, type] of [['no /Type', '/Tipe /Pages'], ['a misspelt /Type', '/Type /pages']] as const) {
    const untypedTree = bytesOf(sound.replace('/Type /Pages', type));
    assert.equal((await pdfJsPages(untypedTree.slice())).count, 1, `${name}: the preview shows the page`);
    const edited = await loadPdfLib(untypedTree, { updateMetadata: false });
    assert.equal(edited.getPageCount(), 1, `${name}: pdf-lib lists the page`);
    edited.getPage(0).drawText('Stamp 1', { x: 20, y: 40 });
    const saved = await edited.save();
    assert.deepEqual(await pdfJsTexts(saved), ['Page 1 Stamp 1'], `${name}: the page is kept and edited`);
  }
});

/** Two pages saved with object streams (as pdf-lib, qpdf and Acrobat write PDF 1.5+), then encrypted by qpdf. */
const encryptedWithObjectStreams = async (encrypt: string[]) => {
  const doc = await PDFDocument.create();
  for (let i = 0; i < 2; i += 1) doc.addPage([200, 200]).drawText(`Page ${i + 1}`, { x: 20, y: 100 });
  return new Uint8Array(await qpdf(await doc.save({ useObjectStreams: true }), [...encrypt, '--']));
};
const encryptions = [
  ['AES-256, user and owner password', ['--encrypt', 'user', 'owner', '256']],
  ['AES-256, owner password only', ['--encrypt', '', 'owner', '256']],
  ['AES-128, user and owner password', ['--encrypt', 'user', 'owner', '128', '--use-aes=y']],
  ['AES-128, owner password only', ['--encrypt', '', 'owner', '128', '--use-aes=y']],
  // Acrobat's "Fast Web View": pdf-lib keeps only the last cross-reference stream's trailer and
  // loses the first one's /Encrypt, so it calls the file unencrypted.
  ['linearized, AES-256, owner password only', ['--linearize', '--encrypt', '', 'owner', '256']],
  ['linearized, AES-128, user and owner password', ['--linearize', '--encrypt', 'user', 'owner', '128', '--use-aes=y']],
] as const;

/** What getPDFPageCount (services/pdfDocument.ts) answers for these bytes: a count, or its error's class. */
const pageCountAnswer = async (bytes: Uint8Array) => {
  try {
    const pdfDoc = await loadPdfLib(bytes, { ignoreEncryption: true });
    if (pdfDoc.isEncrypted) throw new LocalizedError('error.pdfLocked');
    return pdfDoc.getPageCount();
  } catch (error) {
    return classifyPdfError(error);
  }
};

// Fresh-eyes review PC-3, Dec 2026: a password-protected PDF with object streams (normal for qpdf and
// Acrobat) keeps its page tree inside an encrypted object stream. The page-tree check refused it as
// "could not be read" before getPDFPageCount asked isEncrypted, so Split and Extract Pages said
// "could not be read… try Repair PDF" and Merge no longer marked the row locked.
test('a password-protected file with object streams is locked, not unreadable', async () => {
  for (const [name, encrypt] of encryptions) {
    const bytes = await encryptedWithObjectStreams([...encrypt]);
    assert.match(latin(bytes), /\/ObjStm/, `${name}: object streams are kept`);
    const plain = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    assert.throws(() => plain.getPageCount(), undefined, `${name}: pdf-lib cannot read the encrypted page tree`);

    assert.equal(await pageCountAnswer(bytes), 'locked', name);
    // Every tool, which loads without ignoreEncryption, is refused as locked too.
    for (const options of [undefined, { ignoreEncryption: true }]) {
      await assert.rejects(loadPdfLib(bytes, options), (error: unknown) => classifyPdfError(error) === 'locked', name);
    }
  }
  // Without object streams the tree is readable: also locked, as before.
  const flat = await PDFDocument.create();
  flat.addPage([200, 200]);
  const flatLocked = new Uint8Array(await qpdf(await flat.save({ useObjectStreams: false }), ['--encrypt', '', 'owner', '256', '--']));
  assert.equal(await pageCountAnswer(flatLocked), 'locked');
  // An unencrypted file with no page tree is still unreadable (above, and here with a name that only
  // starts with /Encrypt), and a sound one is counted.
  const noTree = latin(await flat.save({ useObjectStreams: false })).replace(/\/Pages \d+ 0 R/, '/EncryptMetadata 1 0 R');
  assert.match(noTree, /\/Type \/Catalog[^>]*\/EncryptMetadata 1 0 R/);
  assert.equal(await pageCountAnswer(bytesOf(noTree)), 'unreadable');
  const sound = await PDFDocument.create();
  sound.addPage([200, 200]);
  assert.equal(await pageCountAnswer(await sound.save()), 1);
  const source = read('services/pdfDocument.ts');
  const pageCount = source.slice(source.indexOf('export const getPDFPageCount'), source.indexOf('/** A failure to read'));
  assert.match(pageCount, /loadPdfLib\(await readFileAsArrayBuffer\(file\), \{ ignoreEncryption: true \}\)[\s\S]*catch[\s\S]*if \(pdfDoc\.isEncrypted\) throw new LocalizedError\('error\.pdfLocked'\)[\s\S]*getPageCount\(\)/, 'pageCountAnswer follows getPDFPageCount');
});

// Corpus run, Dec 2026 (page-contents-not-stream): Header and footer, Watermark, Page numbers, Sign and
// Edit failed with "Contents.push is not a function" on a page whose /Contents is a dictionary.
test('a page whose /Contents is not a stream or an array can be drawn on, as PDF.js shows it empty', async () => {
  const source = await PDFDocument.create();
  source.addPage([300, 300]);
  source.addPage([300, 300]).drawText('Kept', { x: 20, y: 20 });
  for (const value of [source.context.obj({ Not: 'AStream' }), PDFNumber.of(7)]) {
    source.getPage(0).node.set(PDFName.of('Contents'), source.context.register(value));
    const bytes = await source.save();
    const doc = await loadPdfLib(bytes);
    for (const page of doc.getPages()) page.drawText('Added', { x: 20, y: 200 });
    assert.deepEqual(await pdfJsTexts(await doc.save()), ['Added', 'Kept Added']);
  }
});

// Review, Dec 2026: the fix above also removed a content stream that pdf-lib could not parse (a stream
// dictionary with "/Foo --1", which PDF.js reads as -1), so Rotate, Merge or a drawing tool blanked
// a page that PDF.js shows with its text.
test('a page whose content stream pdf-lib cannot parse keeps its text, and a tool can still draw on it', async () => {
  const source = await PDFDocument.create();
  const page = source.addPage([300, 300]);
  page.drawText('Kept', { x: 20, y: 20 });
  const ref = (page.node.Contents() as PDFArray).get(0) as PDFRef;
  (source.context.lookup(ref) as PDFStream).dict.set(PDFName.of('Fooo'), PDFNumber.of(11));
  page.node.set(PDFName.of('Contents'), ref);
  const text = latin(await source.save());
  assert.ok(text.includes('/Fooo 11'));
  const damaged = bytesOf(text.replace('/Fooo 11', '/Foo --1'));
  assert.deepEqual(await pdfJsTexts(damaged.slice()), ['Kept'], 'PDF.js reads the damaged stream');

  const rotated = await loadPdfLib(damaged);
  rotated.getPage(0).setRotation(degrees(90));
  assert.deepEqual(await pdfJsTexts(await rotated.save()), ['Kept'], 'Rotate');

  const merged = await PDFDocument.create();
  for (const copied of await merged.copyPages(await loadPdfLib(damaged), [0])) merged.addPage(copied);
  assert.deepEqual(await pdfJsTexts(await merged.save()), ['Kept'], 'Merge');

  const drawn = await loadPdfLib(damaged);
  drawn.getPage(0).drawText('Added', { x: 20, y: 200 });
  assert.deepEqual(await pdfJsTexts(await drawn.save()), ['Kept Added'], 'a drawing tool');
});
