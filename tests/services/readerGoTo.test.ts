import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  MAX_READER_BOOKMARKS, MAX_READER_ENTRIES_READ, currentBookmarkIndex, pageBeingRead, parsePageNumber, readReaderBookmarks, type BookmarkSource,
} from '../../services/readerBookmarks.ts';
import { forgetReaderPlaces, readerPlaceKey, recallReaderPlace, rememberReaderPlace } from '../../services/readerPlace.ts';
import { isSortedByName, sortedByName } from '../../services/naturalFileOrder.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

/** A PDF.js document as the reader sees it: 20 pages whose reference numbers are 100 + page index. */
const source = (outline: unknown, extra: Partial<BookmarkSource> = {}): BookmarkSource => ({
  numPages: 20,
  getOutline: async () => outline as never,
  getDestination: async (id) => (id === 'appendix' ? [{ num: 118, gen: 0 }, { name: 'Fit' }] : null),
  getPageIndex: async (ref) => {
    const index = (ref as { num: number }).num - 100;
    if (index < 0 || index >= 20) throw new Error('not a page');
    return index;
  },
  ...extra,
});

test('bookmarks: page of each entry, nested levels, entries that leave the file are skipped', async () => {
  const list = await readReaderBookmarks(source([
    { title: '  Introduction ', dest: [{ num: 100, gen: 0 }, { name: 'XYZ' }, 0, 800, null] },
    {
      title: 'Chapter 1', dest: [{ num: 103, gen: 0 }, { name: 'Fit' }],
      items: [
        { title: 'Section 1.1', dest: [4, { name: 'Fit' }] },
        { title: 'Website', url: 'https://example.com/', dest: null, items: [{ title: 'Under a link', dest: [{ num: 106, gen: 0 }] }] },
      ],
    },
    { title: 'Appendix', dest: 'appendix' },
    { title: 'Missing name', dest: 'nowhere' },
    { title: 'Not a page', dest: [{ num: 999, gen: 0 }] },
    { title: '', dest: [{ num: 101, gen: 0 }] },
  ]));
  assert.deepEqual(list, [
    { title: 'Introduction', page: 1, level: 0 },
    { title: 'Chapter 1', page: 4, level: 0 },
    { title: 'Section 1.1', page: 5, level: 1 },
    { title: 'Under a link', page: 7, level: 1 },
    { title: 'Appendix', page: 19, level: 0 },
  ]);
});

test('bookmarks: no outline, a failing reader and an endless outline all end with a list', async () => {
  assert.deepEqual(await readReaderBookmarks(source(null)), []);
  assert.deepEqual(await readReaderBookmarks(source([], { getOutline: async () => { throw new Error('destroyed'); } })), []);
  const loop: { title: string; dest: unknown[]; items: unknown[] } = { title: 'Loop', dest: [0], items: [] };
  loop.items.push(loop);
  assert.deepEqual(await readReaderBookmarks(source([loop])), [{ title: 'Loop', page: 1, level: 0 }]);
  const many = Array.from({ length: MAX_READER_BOOKMARKS + 25 }, (_, index) => ({ title: `Entry ${index}`, dest: [index % 20] }));
  assert.equal((await readReaderBookmarks(source(many))).length, MAX_READER_BOOKMARKS);
});

test('bookmarks: reading is bounded by the entries looked at, not only by the entries shown', async () => {
  // 30,000 entries that all name the same missing destination, then one good entry.
  let asked = 0;
  const nowhere = Array.from({ length: 30_000 }, (_, index) => ({ title: `Dead ${index}`, dest: 'missing' }));
  const counting = source([...nowhere, { title: 'Good', dest: [0] }], {
    getDestination: async () => { asked += 1; return null; },
  });
  assert.deepEqual(await readReaderBookmarks(counting), [], 'the walk stops before the end');
  assert.equal(asked, 1, 'one named destination is asked for once');

  // Entries that are left out still count as steps down: a chain of 100 of them ends.
  let chain: Record<string, unknown> = { title: 'Bottom', dest: [0] };
  for (let index = 0; index < 100; index += 1) chain = { title: `Link ${index}`, dest: null, items: [chain] };
  assert.deepEqual(await readReaderBookmarks(source([chain])), []);

  // Another file was opened: reading stops.
  let wanted = 3;
  const list = await readReaderBookmarks(
    source(Array.from({ length: 50 }, (_, index) => ({ title: `Entry ${index}`, dest: [0] }))),
    () => (wanted -= 1) >= 0,
  );
  assert.equal(list.length, 3);
  assert.ok(MAX_READER_ENTRIES_READ > MAX_READER_BOOKMARKS);

  assert.equal((await readReaderBookmarks(source([{ title: 'x'.repeat(5000), dest: [0] }])))[0].title.length, 300);
});

test('the current bookmark is the one that starts latest at or before the page being read', () => {
  const list = [
    { title: 'Intro', page: 1, level: 0 }, { title: 'One', page: 4, level: 0 }, { title: 'One A', page: 4, level: 1 },
    { title: 'Two', page: 9, level: 0 }, { title: 'Back matter', page: 3, level: 0 },
  ];
  assert.equal(currentBookmarkIndex(list, 1), 0);
  assert.equal(currentBookmarkIndex(list, 3), 4);
  assert.equal(currentBookmarkIndex(list, 6), 2, 'two entries on page 4: the deeper one');
  assert.equal(currentBookmarkIndex(list, 20), 3);
  assert.equal(currentBookmarkIndex([{ title: 'Late', page: 5, level: 0 }], 2), -1);
  assert.equal(currentBookmarkIndex([], 2), -1);
});

test('a typed page number: any script\'s digits, only pages of this file', () => {
  assert.equal(parsePageNumber('12', 36), 12);
  assert.equal(parsePageNumber(' 7 ', 36), 7);
  assert.equal(parsePageNumber('36', 36), 36);
  assert.equal(parsePageNumber('\u0967\u0968', 36), 12, 'Devanagari');
  assert.equal(parsePageNumber('\u0661\u0662', 36), 12, 'Arabic-Indic');
  assert.equal(parsePageNumber('\u06f1\u06f2', 36), 12, 'Persian');
  assert.equal(parsePageNumber('\uff11\uff12', 36), 12, 'full-width');
  for (const wrong of ['', ' ', '0', '37', '-3', '1.5', '1e1', 'twelve', '12a', '1 2', '9999999999']) {
    assert.equal(parsePageNumber(wrong, 36), null, JSON.stringify(wrong));
  }
});

test('the reading place: found again for the same bytes under another name and date, kept in memory only', async () => {
  forgetReaderPlaces();
  const bytes = new Uint8Array(300_000).map((_, index) => (index * 7) % 251);
  const first = new File([bytes], 'Report.pdf', { lastModified: 1 });
  const again = new File([bytes], 'Renamed by Recent.pdf', { lastModified: 2 });
  const changed = new File([bytes.map((value, index) => (index === 299_999 ? value ^ 1 : value))], 'Report.pdf', { lastModified: 1 });
  const key = await readerPlaceKey(first);
  assert.ok(key);
  assert.equal(await readerPlaceKey(again), key);
  assert.notEqual(await readerPlaceKey(changed), key);
  // The samples are the start, the middle and the end: a change in the middle is seen, and the
  // key is a sample, so a change between the samples is not (the service says so).
  const flip = (at: number) => new File([bytes.map((value, index) => (index === at ? value ^ 1 : value))], 'Report.pdf');
  assert.notEqual(await readerPlaceKey(flip(150_000)), key);
  assert.equal(await readerPlaceKey(flip(80_000)), key);
  assert.doesNotMatch(key!, /Report|Renamed/);
  assert.equal(await readerPlaceKey(new File([], 'empty.pdf')), null);

  assert.equal(recallReaderPlace(key!), null);
  rememberReaderPlace(key!, 14);
  assert.equal(recallReaderPlace((await readerPlaceKey(again))!), 14);
  rememberReaderPlace(key!, 1);
  assert.equal(recallReaderPlace(key!), null, 'page 1 is where a file opens anyway');
  for (let index = 0; index < 60; index += 1) rememberReaderPlace(`file-${index}`, 5);
  assert.equal(recallReaderPlace('file-0'), null, 'only the 50 newest are kept');
  assert.equal(recallReaderPlace('file-59'), 5);

  const service = read('services/readerPlace.ts').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  assert.doesNotMatch(service, /localStorage|sessionStorage|indexedDB|document\.cookie/, 'no reading history is written to storage');
});

test('the reader: the page line opens Go to, the place is not kept for a protected or preview-only file', () => {
  const reader = read('components/Tools/ViewPDF.tsx');
  assert.match(reader, /canGoTo = Boolean\(pdfDoc\) && \(pdfDoc\.numPages > 1 \|\| Boolean\(bookmarks\?\.length\)\)/);
  assert.match(reader, /<span aria-live="polite" className="tk-rtitle-page">\{pageStatus\}<\/span>/, 'the page is still announced');
  assert.match(reader, /openedPdf\.previewOnly \|\| verifiedPassword !== null\) return undefined;/);
  assert.match(reader, /Boolean\(metadata\?\.info\?\.EncryptFilterName\)/, 'nor for a file that is encrypted without a password to open it');
  assert.match(reader, /if \(!live \|\| !key \|\| isEncrypted \|\| pdfDocRef\.current !== pdfDoc\) return;/);
  assert.match(reader, /const startPage = jumpRef\.current\?\.page \?\? currentPageRef\.current;/, 'search starts at the page being read');
  assert.match(reader, /matches\.findIndex\(\(page\) => page >= startPage\)/);
  assert.match(reader, /const stale = \(\) => pdfDocRef\.current !== pdfDoc \|\| searchRunRef\.current !== run;/, 'a search of an earlier file is dropped');
  // The header keeps one row on a phone: the line is measured against the room of its block.
  assert.match(reader, /const room = opener\n      \? block\.clientWidth - /);
  const card = read('components/Tools/ReaderGoTo.tsx');
  assert.match(card, /useDialogFocus\(panelRef, onClose/);
  assert.match(card, /role="dialog"/);
});

test('Merge "Sort by name": numbers by value, case ignored, same names keep their order', () => {
  const files = ['10 Budget.pdf', '2 Plan.pdf', 'appendix.pdf', '1 Cover.pdf', 'Annex.pdf', '2 Plan.pdf']
    .map((name, id) => ({ id, name }));
  const sorted = sortedByName(files, 'en-US');
  assert.deepEqual(sorted.map((file) => file.name), ['1 Cover.pdf', '2 Plan.pdf', '2 Plan.pdf', '10 Budget.pdf', 'Annex.pdf', 'appendix.pdf']);
  assert.deepEqual(sorted.filter((file) => file.name === '2 Plan.pdf').map((file) => file.id), [1, 5]);
  assert.equal(sorted[0], files[3], 'the same objects, so each file keeps its id');
  assert.equal(isSortedByName(files, 'en-US'), false);
  assert.equal(isSortedByName(sorted, 'en-US'), true);
  assert.equal(isSortedByName([], 'en-US'), true);
  const merge = read('components/Tools/MergePDF.tsx');
  assert.match(merge, /files\.length >= 3 && !isSortedByName\(files, getLocale\(\)\)/, 'shown from three files that are not in order');
  assert.match(merge, /onSort=\{isPreflighting \? undefined : sortFiles\}/);
});

test('the page line follows where the pages are, not the order they crossed the reading band in', () => {
  // After a jump to page 30, page 29 above it is drawn, grows and crosses the band after page 30 did.
  assert.equal(pageBeingRead(new Set([30, 29])), 30);
  assert.equal(pageBeingRead(new Set([29, 30])), 30);
  assert.equal(pageBeingRead(new Set([7])), 7);
  // Between two pages the reader keeps the page it had.
  assert.equal(pageBeingRead(new Set()), null);

  const reader = read('components/Tools/ViewPDF.tsx');
  assert.match(reader, /onActivePage\(pageIndex \+ 1, entries\[entries\.length - 1\]\.isIntersecting\)/, 'a page reports leaving the band too');
  assert.match(reader, /if \(jumpRef\.current\) return;\n    const reading/, 'a jump keeps its page until the person moves');
  assert.match(reader, /if \(placeKeyRef\.current\) rememberReaderPlace\(placeKeyRef\.current, page\);\n    align\(\);/, 'the place is kept at the jump, not after it');
  assert.match(reader, /useEffect\(\(\) => \{ bandPagesRef\.current\.clear\(\); \}, \[pdfDoc\]\);/);
  assert.match(reader, /const reading = pageBeingRead\(pages\);/);
  assert.doesNotMatch(reader, /scrollIntoView\(\{ block: 'start' \}\)/, 'a jump puts the page under the header itself');
});
