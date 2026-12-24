import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString } from 'pdf-lib';
import type { PDFObject } from 'pdf-lib';
import { copyPagesWithForms, readNamedDestinations } from '../../services/pdfPageCopy.ts';
import {
  MAX_OUTLINE_DEPTH, MAX_OUTLINE_ENTRIES, MAX_RESULT_OUTLINE_ENTRIES, MAX_RESULT_TITLE_CHARACTERS,
  placePdfOutline, readPdfOutline, writePdfOutline,
  type PdfOutlineEntry,
} from '../../services/pdfOutline.ts';
import { removeUnusedPdfObjects } from '../../services/pdfHiddenInfo.ts';
import { planSizeChunks } from '../../services/sizeChunks.ts';

// Bookmarks used to be lost by every tool that copies pages into a new PDF (Merge, Split, Extract,
// Delete pages, Reorder, Remove blank pages). These tests hold the contract of the fix.

const name = PDFName.of;

interface Item { title: string; dest?: unknown; action?: Record<string, unknown>; open?: boolean; children?: Item[]; extra?: Record<string, unknown> }

/** Writes a raw outline the way other programs do, so reading is tested against real structures. */
const attachOutline = (pdf: PDFDocument, items: Item[]) => {
  const { context } = pdf;
  const level = (list: Item[], parent: PDFRef): PDFRef[] => {
    const refs = list.map(() => context.nextRef());
    list.forEach((item, index) => {
      const dict = context.obj({ Title: PDFHexString.fromText(item.title), Parent: parent, ...(item.extra ?? {}) } as Record<string, PDFObject>);
      if (index > 0) dict.set(name('Prev'), refs[index - 1]);
      if (index < list.length - 1) dict.set(name('Next'), refs[index + 1]);
      if (item.dest !== undefined) dict.set(name('Dest'), context.obj(item.dest as never));
      if (item.action) dict.set(name('A'), context.obj(item.action as never));
      if (item.children?.length) {
        const kids = level(item.children, refs[index]);
        dict.set(name('First'), kids[0]);
        dict.set(name('Last'), kids[kids.length - 1]);
        dict.set(name('Count'), PDFNumber.of(item.open ? item.children.length : -item.children.length));
      }
      context.assign(refs[index], dict);
    });
    return refs;
  };
  const rootRef = context.nextRef();
  const top = level(items, rootRef);
  context.assign(rootRef, context.obj({ Type: 'Outlines', First: top[0], Last: top[top.length - 1], Count: items.length }));
  pdf.catalog.set(name('Outlines'), rootRef);
  return { rootRef, top };
};

const blank = async (pageCount: number) => {
  const pdf = await PDFDocument.create();
  for (let index = 0; index < pageCount; index += 1) pdf.addPage([300, 400]);
  return pdf;
};

/** Ten pages: three chapters, the second with two sections, each written in a different legal way. */
const book = async () => {
  const pdf = await blank(10);
  const page = (index: number) => pdf.getPage(index).ref;
  pdf.catalog.set(name('Dests'), pdf.context.obj({ chapterThree: [page(7), 'FitH', 380] }));
  pdf.catalog.set(name('Names'), pdf.context.obj({
    Dests: { Kids: [{ Names: [PDFString.of('section-2-2'), { D: [page(5), 'XYZ', 0, 200, null] }] }] },
  }));
  attachOutline(pdf, [
    { title: 'Chapter 1', dest: [page(0), 'XYZ', 0, 400, null] },
    {
      title: 'Chapter 2 \u0905\u0927\u094d\u092f\u093e\u092f', dest: [page(3), 'Fit'], open: true, extra: { C: [0.8, 0, 0], F: 2 },
      children: [
        { title: 'Section 2.1', action: { S: 'GoTo', D: [page(4), 'FitH', 300] } },
        { title: 'Section 2.2', dest: PDFString.of('section-2-2') },
      ],
    },
    { title: 'Chapter 3', dest: name('chapterThree') },
    { title: 'Our website', action: { S: 'URI', URI: PDFString.of('https://example.com/') } },
    { title: 'Another file', action: { S: 'GoToR', F: PDFString.of('other.pdf'), D: [0, 'Fit'] } },
    { title: 'Run script', action: { S: 'JavaScript', JS: PDFString.of('app.alert(1)') } },
  ]);
  return pdf;
};

const shape = (entries: PdfOutlineEntry[]): unknown[] =>
  entries.map((entry) => (entry.children.length ? [entry.title, entry.pageIndex, shape(entry.children)] : [entry.title, entry.pageIndex]));

const reloaded = async (bytes: Uint8Array | ArrayBuffer) => PDFDocument.load(bytes);
const outlineOf = async (bytes: Uint8Array | ArrayBuffer) => shape(readPdfOutline(await reloaded(bytes)));

/**
 * The steps every page tool in services/pdfDocument.ts takes (that file cannot be loaded by Node,
 * so the last test checks that each tool really has these steps): copy pages from each source,
 * add them, write the bookmarks, prune, save.
 */
const build = async (parts: Array<{ source: PDFDocument; indices: number[] }>) => {
  const output = await PDFDocument.create();
  const bookmarks = [];
  for (const { source, indices } of parts) {
    const pages = await copyPagesWithForms(output, source, indices);
    pages.forEach((page) => output.addPage(page));
    bookmarks.push(...placePdfOutline(source, indices, pages));
  }
  writePdfOutline(output, bookmarks);
  removeUnusedPdfObjects(output);
  return output.save();
};
const saved = async (pdf: PDFDocument) => reloaded(await pdf.save());

test('reads direct, named and "go to" bookmarks; entries that leave the file have no page', async () => {
  const entries = readPdfOutline(await reloaded(await (await book()).save()));
  assert.deepEqual(shape(entries), [
    ['Chapter 1', 0],
    ['Chapter 2 \u0905\u0927\u094d\u092f\u093e\u092f', 3, [['Section 2.1', 4], ['Section 2.2', 5]]],
    ['Chapter 3', 7],
    ['Our website', -1],
    ['Another file', -1],
    ['Run script', -1],
  ]);
  assert.deepEqual(entries[0].view, ['XYZ', 0, 400, null]);
  assert.deepEqual(entries[1].view, ['Fit']);
  assert.deepEqual(entries[1].color, [0.8, 0, 0]);
  assert.equal(entries[1].style, 2);
  assert.equal(entries[1].open, true);
  assert.deepEqual(entries[1].children[0].view, ['FitH', 300]);
  assert.deepEqual(entries[1].children[1].view, ['XYZ', 0, 200, null]);
  assert.deepEqual(entries[2].view, ['FitH', 380]);
});

test('a PDF without bookmarks reads as empty and gets no outline', async () => {
  const source = await blank(3);
  assert.deepEqual(readPdfOutline(source), []);
  const output = await PDFDocument.create();
  const pages = await copyPagesWithForms(output, source, [0, 1, 2]);
  pages.forEach((page) => output.addPage(page));
  writePdfOutline(output, placePdfOutline(source, [0, 1, 2], pages));
  assert.equal(output.catalog.has(name('Outlines')), false);
});

test('the written outline is a valid tree: links, counts, titles and pages', async () => {
  const source = await reloaded(await (await book()).save());
  const output = await PDFDocument.create();
  const indices = source.getPageIndices();
  const pages = await copyPagesWithForms(output, source, indices);
  pages.forEach((page) => output.addPage(page));
  writePdfOutline(output, placePdfOutline(source, indices, pages));
  removeUnusedPdfObjects(output);
  const saved = await reloaded(await output.save());

  const root = saved.catalog.lookup(name('Outlines'), PDFDict);
  assert.equal(root.lookup(name('Type')), name('Outlines'));
  // Three chapters, and Chapter 2 is open with two sections: five entries show.
  assert.equal(root.lookup(name('Count'), PDFNumber).asNumber(), 5);
  const pageRefs = saved.getPages().map((page) => page.ref);
  const seen: string[] = [];
  const check = (firstRef: unknown, lastRef: unknown, parentRef: unknown) => {
    let ref = firstRef as PDFRef | undefined;
    let previous: PDFRef | undefined;
    while (ref) {
      const item = saved.context.lookup(ref, PDFDict);
      assert.equal(item.get(name('Parent')), parentRef, 'every entry names its parent');
      assert.equal(item.get(name('Prev')), previous, 'Prev is the entry before');
      const destination = item.lookup(name('Dest')) as unknown as { get(index: number): unknown };
      assert.ok(pageRefs.includes(destination.get(0) as PDFRef), 'the destination is a page of this file');
      assert.equal(item.has(name('A')), false, 'no action is carried over');
      seen.push(item.lookup(name('Title'), PDFHexString).decodeText());
      if (item.has(name('First'))) check(item.get(name('First')), item.get(name('Last')), ref);
      previous = ref;
      const next = item.get(name('Next')) as PDFRef | undefined;
      if (!next) assert.equal(ref, lastRef, 'Last is the entry without a Next');
      ref = next;
    }
  };
  check(root.get(name('First')), root.get(name('Last')), saved.catalog.get(name('Outlines')));
  assert.deepEqual(seen, ['Chapter 1', 'Chapter 2 \u0905\u0927\u094d\u092f\u093e\u092f', 'Section 2.1', 'Section 2.2', 'Chapter 3']);

  const again = readPdfOutline(saved);
  assert.deepEqual(shape(again), [
    ['Chapter 1', 0],
    ['Chapter 2 \u0905\u0927\u094d\u092f\u093e\u092f', 3, [['Section 2.1', 4], ['Section 2.2', 5]]],
    ['Chapter 3', 7],
  ]);
  assert.deepEqual(again[1].color, [0.8, 0, 0]);
  assert.equal(again[1].style, 2);
  assert.equal(again[1].open, true);
  assert.deepEqual(again[1].children[1].view, ['XYZ', 0, 200, null]);
  const text = Buffer.from(await output.save({ useObjectStreams: false })).toString('latin1');
  assert.doesNotMatch(text, /example\.com|other\.pdf|app\.alert/, 'links, other files and scripts are not copied');
});

test('Extract keeps the bookmarks of the kept pages and moves sub-sections up when their chapter page is gone', async () => {
  const source = await saved(await book());
  // Pages 5, 6 and 8 (0-based 4, 5, 7): Chapter 2's own page (4th) is not in the result, so its
  // title is not either.
  const bytes = await build([{ source, indices: [4, 5, 7] }]);
  assert.deepEqual(await outlineOf(bytes), [['Section 2.1', 0], ['Section 2.2', 1], ['Chapter 3', 2]]);
  const text = Buffer.from(await (await reloaded(bytes)).save({ useObjectStreams: false })).toString('latin1');
  assert.doesNotMatch(text, /Chapter 1|430068006100700074006500720020003[12]/i, 'titles of left-out chapters are not in the file');
});

test('Delete pages and Reorder keep the bookmarks on the right pages', async () => {
  const source = await saved(await book());
  assert.deepEqual(await outlineOf(await build([{ source, indices: [3, 4, 5, 6, 7, 8, 9] }])), [
    ['Chapter 2 \u0905\u0927\u094d\u092f\u093e\u092f', 0, [['Section 2.1', 1], ['Section 2.2', 2]]],
    ['Chapter 3', 4],
  ]);
  const reversed = await build([{ source, indices: [9, 8, 7, 6, 5, 4, 3, 2, 1, 0] }]);
  assert.deepEqual(await outlineOf(reversed), [
    ['Chapter 1', 9],
    ['Chapter 2 \u0905\u0927\u094d\u092f\u093e\u092f', 6, [['Section 2.1', 5], ['Section 2.2', 4]]],
    ['Chapter 3', 2],
  ]);
});

test('Merge keeps each file\'s own bookmarks in order, adds none, and keeps same-named destinations apart', async () => {
  const cover = await saved(await blank(2));
  const first = await saved(await book());
  const second = await saved(await book());
  const merged = await build([cover, first, second].map((source) => ({ source, indices: source.getPageIndices() })));
  const chapters = (offset: number) => [
    ['Chapter 1', offset],
    ['Chapter 2 \u0905\u0927\u094d\u092f\u093e\u092f', offset + 3, [['Section 2.1', offset + 4], ['Section 2.2', offset + 5]]],
    ['Chapter 3', offset + 7],
  ];
  // Both books name a destination "chapterThree" and "section-2-2": each must lead into its own file.
  // Nothing but the files' own entries: the cover has none, so it adds none.
  assert.deepEqual(await outlineOf(merged), [...chapters(2), ...chapters(12)]);
});

test('Split gives each part the bookmarks of its own pages', async () => {
  const source = await saved(await book());
  assert.deepEqual(await outlineOf(await build([{ source, indices: [0, 1, 2, 3, 4] }])), [
    ['Chapter 1', 0], ['Chapter 2 \u0905\u0927\u094d\u092f\u093e\u092f', 3, [['Section 2.1', 4]]],
  ]);
  assert.deepEqual(await outlineOf(await build([{ source, indices: [5, 6, 7, 8, 9] }])), [['Section 2.2', 0], ['Chapter 3', 2]]);
  assert.deepEqual(await outlineOf(await build([{ source, indices: [0, 7] }])), [['Chapter 1', 0], ['Chapter 3', 1]]);
});

test('Split by size measures the part with its bookmarks: a limit that only the bookmarks break gives smaller parts', async () => {
  // Six pages of about 0.45 MB each, and one bookmark with a long title on each page.
  // Letters without a pattern, so the titles do not shrink to nothing when the file is compressed.
  const letters = (seed: number) => {
    let state = seed * 2654435761 % 4294967296;
    return Array.from({ length: 480 }, () => {
      state = (state * 1664525 + 1013904223) % 4294967296;
      return String.fromCharCode(97 + Math.floor(state / 4294967296 * 26));
    }).join('');
  };
  const titles = Array.from({ length: 6 }, (_, index) => `Part ${index + 1} ${letters(index + 1)}`);
  const make = async (withBookmarks: boolean) => {
    const pdf = await blank(6);
    pdf.getPages().forEach((page, pageNumber) => {
      const bytes = new Uint8Array(450 * 1024);
      for (let index = 0; index < bytes.length; index += 1) bytes[index] = (index * 131 + pageNumber * 17) % 251;
      page.node.set(name('Contents'), pdf.context.register(pdf.context.stream(bytes)));
    });
    if (withBookmarks) attachOutline(pdf, pdf.getPages().map((page, index) => ({ title: titles[index], dest: [page.ref, 'Fit'] })));
    return saved(pdf);
  };
  const source = await make(true);
  const twoPagesPlain = (await build([{ source: await make(false), indices: [0, 1] }])).byteLength;
  const twoPagesWithBookmarks = (await build([{ source, indices: [0, 1] }])).byteLength;
  assert.ok(twoPagesWithBookmarks > twoPagesPlain + 200, `the bookmarks add to the file: ${twoPagesPlain} and ${twoPagesWithBookmarks}`);
  // Two pages fit under this limit only without their bookmarks.
  const limit = Math.floor((twoPagesPlain + twoPagesWithBookmarks) / 2);
  // splitPDFByMaximumSize hands planSizeChunks a serialize that writes the bookmarks before saving.
  const parts = await planSizeChunks([0, 1, 2, 3, 4, 5], limit, (chunk) => build([{ source, indices: chunk }]), () => new Error('too large'));
  assert.deepEqual(parts.map((part) => part.indices), [[0], [1], [2], [3], [4], [5]], 'a part measured without its bookmarks would hold two pages');
  for (const [index, part] of parts.entries()) {
    assert.ok(part.bytes.byteLength <= limit, `pages ${part.indices} are ${part.bytes.byteLength} bytes`);
    assert.deepEqual(await outlineOf(part.bytes), [[titles[index], 0]], 'each part has the bookmark of its own page, and only that');
  }
});

test('a looping or endless outline ends: reading stops at the limits and never hangs', async () => {
  const looping = await blank(2);
  const { top, rootRef } = attachOutline(looping, [
    { title: 'A', dest: [looping.getPage(0).ref, 'Fit'] },
    { title: 'B', dest: [looping.getPage(1).ref, 'Fit'] },
  ]);
  // B's Next goes back to A, B's First is its own parent list, and A's child list is the root.
  looping.context.lookup(top[1], PDFDict).set(name('Next'), top[0]);
  looping.context.lookup(top[1], PDFDict).set(name('First'), top[0]);
  looping.context.lookup(top[0], PDFDict).set(name('First'), rootRef);
  assert.deepEqual(shape(readPdfOutline(looping)), [['A', 0], ['B', 1]]);

  const wide = await blank(1);
  attachOutline(wide, Array.from({ length: MAX_OUTLINE_ENTRIES + 50 }, (_, index) => ({ title: `Entry ${index}`, dest: [wide.getPage(0).ref, 'Fit'] })));
  assert.equal(readPdfOutline(wide).length, MAX_OUTLINE_ENTRIES);

  const deep = await blank(1);
  let chain: Item = { title: 'leaf', dest: [deep.getPage(0).ref, 'Fit'] };
  for (let index = 0; index < MAX_OUTLINE_DEPTH + 20; index += 1) chain = { title: `level ${index}`, dest: [deep.getPage(0).ref, 'Fit'], children: [chain] };
  attachOutline(deep, [chain]);
  let depth = 0;
  for (let entry = readPdfOutline(deep)[0]; entry; entry = entry.children[0]) depth += 1;
  assert.equal(depth, MAX_OUTLINE_DEPTH);
});

test('a broken outline never stops the tool: the pages are still copied', async () => {
  const broken = await blank(3);
  broken.catalog.set(name('Outlines'), broken.context.obj({ First: 12, Count: 'many' }));
  assert.deepEqual(readPdfOutline(broken), []);
  const wrongTypes = await blank(3);
  attachOutline(wrongTypes, [
    { title: 'No destination' },
    { title: 'Page number instead of a page', dest: [1, 'Fit'] },
    { title: 'Unknown name', dest: name('nowhere') },
    { title: 'Odd view', dest: [wrongTypes.getPage(2).ref, 'Sideways', 'x', 5] },
  ]);
  const extracted = await build([{ source: await saved(wrongTypes), indices: [1, 2] }]);
  const entries = readPdfOutline(await reloaded(extracted));
  assert.deepEqual(shape(entries), [['Odd view', 1]]);
  assert.deepEqual(entries[0].view, ['XYZ', null, null, null]);
  assert.equal((await reloaded(extracted)).getPageCount(), 2);
});

test('a view that a reader would refuse is put right, so the bookmark still works', async () => {
  const pdf = await blank(4);
  const page = (index: number) => pdf.getPage(index).ref;
  attachOutline(pdf, [
    { title: 'FitR with two numbers', dest: [page(0), 'FitR', 10, 20] },
    { title: 'Fit with a number', dest: [page(1), 'Fit', 123] },
    { title: 'XYZ with no numbers', dest: [page(2), 'XYZ'] },
    { title: 'FitH with too many', dest: [page(3), 'FitH', 300, 5, 6] },
    { title: 'A good FitR', dest: [page(3), 'FitR', 0, 0, 200, 300] },
  ]);
  const result = await reloaded(await build([{ source: await saved(pdf), indices: [0, 1, 2, 3] }]));
  assert.deepEqual(readPdfOutline(result).map((entry) => entry.view), [
    ['XYZ', null, null, null], ['Fit'], ['XYZ', null, null, null], ['FitH', 300], ['FitR', 0, 0, 200, 300],
  ]);
  // What is written, not only what is read back: the number of values after the fit name.
  const written: number[] = [];
  for (let node = result.catalog.lookup(name('Outlines'), PDFDict).lookup(name('First')); node instanceof PDFDict; node = node.lookup(name('Next'))) {
    written.push(node.lookup(name('Dest'), PDFArray).size() - 2);
  }
  assert.deepEqual(written, [3, 0, 3, 1, 4]);
});

test('one result has its own limits: a merge of many large outlines, or of very long titles, gets none', async () => {
  const withEntries = async (count: number, title: (index: number) => string) => {
    const pdf = await blank(1);
    attachOutline(pdf, Array.from({ length: count }, (_, index) => ({ title: title(index), dest: [pdf.getPage(0).ref, 'Fit'] })));
    return pdf;
  };
  const perFile = MAX_OUTLINE_ENTRIES - 500;
  const files = await Promise.all(Array.from({ length: 5 }, () => withEntries(perFile, (index) => `E${index}`)));
  assert.ok(perFile * 4 <= MAX_RESULT_OUTLINE_ENTRIES && perFile * 5 > MAX_RESULT_OUTLINE_ENTRIES);
  const four = await reloaded(await build(files.slice(0, 4).map((source) => ({ source, indices: [0] }))));
  assert.equal(readPdfOutline(four).length, MAX_OUTLINE_ENTRIES, 'four files: written (read back up to the limit for one file)');
  const five = await reloaded(await build(files.map((source) => ({ source, indices: [0] }))));
  assert.equal(five.catalog.has(name('Outlines')), false, 'five files: over the limit, so none and no error');
  assert.equal(five.getPageCount(), 5);

  const long = await withEntries(Math.ceil(MAX_RESULT_TITLE_CHARACTERS / 500) + 10, (index) => `${index} `.padEnd(500, 'w'));
  const longResult = await reloaded(await build([{ source: long, indices: [0] }]));
  assert.equal(longResult.catalog.has(name('Outlines')), false);

  // A stored title far longer than a title can be is not decoded: the entry is left out, its sub-entry kept.
  const huge = await blank(2);
  attachOutline(huge, [{ title: 'h'.repeat(6000), dest: [huge.getPage(0).ref, 'Fit'], children: [{ title: 'Kept', dest: [huge.getPage(1).ref, 'Fit'] }] }]);
  assert.deepEqual(shape(readPdfOutline(huge)), [['', -1, [['Kept', 1]]]]);
  assert.deepEqual(await outlineOf(await build([{ source: huge, indices: [0, 1] }])), [['Kept', 1]]);
});

test('damaged named destinations never stop a page tool: what can be read is used', async () => {
  const wrongTypes = await blank(2);
  wrongTypes.catalog.set(name('Dests'), PDFNumber.of(7));
  wrongTypes.catalog.set(name('Names'), wrongTypes.context.obj({ Dests: { Names: 5, Kids: 'none' } }));
  assert.equal(readNamedDestinations(wrongTypes).size, 0);
  assert.equal((await reloaded(await build([{ source: wrongTypes, indices: [0, 1] }]))).getPageCount(), 2);

  // A chain of 30,000 nested /Kids: read without recursion, up to the node limit, with no error.
  const deep = await blank(1);
  let node = deep.context.obj({ Names: [PDFString.of('deepest'), [deep.getPage(0).ref, 'Fit']] });
  for (let index = 0; index < 30_000; index += 1) node = deep.context.obj({ Kids: [deep.context.register(node)] });
  const top = deep.context.obj({ Names: [PDFString.of('top'), [deep.getPage(0).ref, 'Fit']] });
  deep.catalog.set(name('Names'), deep.context.obj({ Dests: { Kids: [deep.context.register(top), deep.context.register(node)] } }));
  const names = readNamedDestinations(deep);
  assert.equal(names.has('top'), true);
  assert.equal(names.has('deepest'), false, 'past the limit');
  const output = await PDFDocument.create();
  assert.equal((await copyPagesWithForms(output, deep, [0])).length, 1);

  // A loop in the tree ends.
  const looping = await blank(1);
  const loopRef = looping.context.nextRef();
  looping.context.assign(loopRef, looping.context.obj({ Names: [PDFString.of('here'), [looping.getPage(0).ref, 'Fit']], Kids: [loopRef] }));
  looping.catalog.set(name('Names'), looping.context.obj({ Dests: loopRef }));
  assert.deepEqual([...readNamedDestinations(looping).keys()], ['here']);
});

test('every tool that copies pages writes the bookmarks before it prunes and saves', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const service = readFileSync(resolve(root, 'services/pdfDocument.ts'), 'utf8');
  const copies = service.split('await copyPagesWithForms(').slice(1);
  assert.equal(copies.length, 8, 'Merge, Split (one part, parts, by size), Extract, Delete, Reorder, Remove blank pages');
  for (const after of copies) {
    const write = after.indexOf('writePdfOutline(');
    const prune = after.indexOf('removeUnusedPdfObjects(');
    const save = after.indexOf('.save()');
    assert.ok(write > 0 && write < prune && prune < save, `bookmarks, prune, save in that order after copyPagesWithForms(${after.slice(0, 40)}`);
    assert.ok(after.slice(0, prune).includes('placePdfOutline('));
  }
  // Merge adds no entry of its own: a file name in a bookmark would outlive "Remove metadata".
  const merge = service.slice(service.indexOf('export const mergePDFs'), service.indexOf('export const createPDFFromImages'));
  assert.doesNotMatch(merge, /title:|file\.name[^)]*bookmark/);
});
