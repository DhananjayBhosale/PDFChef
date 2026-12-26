import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, StandardFonts, TextRenderingMode, setTextRenderingMode } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import * as core from '../../services/i18n/core.ts';
import * as errors from '../../services/i18n/errors.ts';
import { inOrder } from '../../services/mapWithConcurrency.ts';
import { startOcrReaders } from '../../services/ocrReaders.ts';
import * as ocrStartMode from '../../services/ocrStartMode.ts';
import english from '../../services/i18n/en-US.ts';
import { openScreen } from '../ui/screenHarness.ts';
import { modeForNewFile, mostPagesLookScanned, PAGE_SIZED_PICTURE, pdfHasTextLayer, pictureShareOfPage, spreadSample, type ExtractionMode } from '../../services/ocrStartMode.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const between = (source: string, start: string, end: string) => {
  const from = source.indexOf(start);
  assert.ok(from > -1, `missing ${start}`);
  const to = source.indexOf(end, from + start.length);
  assert.ok(to > from, `missing ${end} after ${start}`);
  return source.slice(from, to);
};

const scanned = () => new Uint8Array(readFileSync(resolve(root, 'tests/fixtures/pdf-corpus/scanned-2p.pdf')));

const PROSE = [
  'The committee met on Tuesday to review the quarterly figures.',
  'Revenue rose by four per cent while costs stayed broadly flat.',
  'Members agreed to publish the full accounts before the year end.',
];

/** A text PDF of `pages` pages; `blankFirst` leaves page 1 without words (a cover or a blank verso). */
const textPdf = async (pages: number, blankFirst = false) => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let number = 1; number <= pages; number += 1) {
    const page = doc.addPage([595, 842]);
    if (blankFirst && number === 1) continue;
    // A few lines of running text, as a page of a report or a book carries.
    PROSE.forEach((line, index) => page.drawText(index === 0 ? `Chapter text on page ${number}. ${line}` : line, { x: 50, y: 780 - index * 16, size: 12, font }));
  }
  return doc.save();
};

/** Opens the bytes in PDF.js, as Extract Text does, and hands the document to `use`. */
const withPdfJs = async <T>(bytes: Uint8Array, use: (doc: any) => Promise<T>): Promise<T> => {
  const task = pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 });
  try {
    return await use(await task.promise);
  } finally {
    await task.destroy();
  }
};

/**
 * Extract Text's choice for a newly chosen file: the person's own choice for it wins, otherwise the
 * kept mode follows the file (OCRPDF runExtraction with followFile).
 */
const startMode = (kept: ExtractionMode, chosenForThisFile: boolean, bytes: Uint8Array) =>
  chosenForThisFile ? Promise.resolve(kept) : withPdfJs(bytes, (doc) => modeForNewFile(kept, doc));

test('after an OCR job on a scan, a 500-page text PDF is read from its stored words on every page', async () => {
  // The scan: the person chose "Scanned pages" for it, so it is OCR'd and the mode is kept.
  let kept: ExtractionMode = await startMode('ocr', true, scanned());
  assert.equal(kept, 'ocr');

  // The next file is a normal 500-page PDF, chosen without touching the mode (iPhone, 9b7b1e9:
  // it was OCR'd on 5 pages and said "Showing 5 of 500 pages").
  const text = await textPdf(500);
  kept = await startMode(kept, false, text);
  assert.equal(kept, 'text-layer');
  assert.equal(await withPdfJs(text, (doc) => doc.numPages), 500);
});

test('a scan chosen with the kept Scanned pages mode is still OCR\'d', async () => {
  assert.equal(await startMode('ocr', false, scanned()), 'ocr');
  assert.equal(await withPdfJs(scanned(), pdfHasTextLayer), false);
});

test('a kept Normal PDF mode is left alone, and a chosen Scanned pages mode is kept for a text PDF', async () => {
  // A scan read as Normal PDF already offers "Use OCR on this PDF" (unchanged).
  assert.equal(await startMode('text-layer', false, scanned()), 'text-layer');
  // Choosing Scanned pages on purpose (a PDF whose stored words are poor) still OCRs it.
  assert.equal(await startMode('ocr', true, await textPdf(3)), 'ocr');
});

/** A scan behind a typed cover sheet: page 1 has words, the scanned pages behind it have none. */
const coveredScan = async (scans: number) => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([595, 842]).drawText('Fax cover sheet: 3 pages follow', { x: 50, y: 780, size: 14, font });
  const source = await PDFDocument.load(scanned());
  for (let index = 0; index < scans; index += 1) {
    const [page] = await doc.copyPages(source, [index % source.getPageCount()]);
    doc.addPage(page);
  }
  return doc.save();
};

/** Scanned pages, each with a line of text typed onto it by `stamp` (or nothing for null). */
const stampedScan = async (pages: number, stamp: (pageNumber: number) => string | null) => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const source = await PDFDocument.load(scanned());
  for (let index = 0; index < pages; index += 1) {
    const [page] = await doc.copyPages(source, [index % source.getPageCount()]);
    doc.addPage(page);
    const text = stamp(index + 1);
    if (text) page.drawText(text, { x: 40, y: 20, size: 8, font });
  }
  return doc.save();
};

test('a scan with a line typed onto every page is still OCR\'d with the kept Scanned pages mode', async () => {
  // Independent review FE-MB-3: PDF Chef's own page numbers on a scan, a Bates number, an e-sign
  // envelope ID or a fax header gave every page words, so the scan was read as Normal PDF: "Done.
  // The words are below." with only the stamp on each page, and no Use OCR button.
  assert.equal(await startMode('ocr', false, await stampedScan(6, (n) => `Page ${n} of 6`)), 'ocr');
  assert.equal(await startMode('ocr', false, await stampedScan(6, (n) => `ACME-${String(122 + n).padStart(6, '0')}`)), 'ocr');
  assert.equal(await startMode('ocr', false, await stampedScan(6, () => 'Docusign Envelope ID: 3A1B2C3D-4E5F-6789-ABCD-EF0123456789')), 'ocr');
  assert.equal(await startMode('ocr', false, await stampedScan(6, (n) => `Dec 12 2026 10:31 FROM: ACME LTD +91 22 1234 5678 TO: 1800 PAGE: 00${n}`)), 'ocr');
  assert.equal(await startMode('ocr', false, await stampedScan(6, (n) => (n === 1 ? 'ACME-000123' : null))), 'ocr');
});

test('how much text a page needs: a sparse page leans to OCR, CJK characters count as words', async () => {
  // A page of a few CJK sentences, and pages with only a slide title, as PDF.js items.
  const pages = (texts: string[]) => ({ numPages: texts.length, getPage: async (n: number) => ({ getTextContent: async () => ({ items: [{ str: texts[n - 1] }, { str: ' ', hasEOL: true }] }) }) });
  const cjk = '本報告は第三四半期の売上と費用の推移をまとめたものです。売上は前年同期比四パーセント増加しました。';
  assert.equal(await modeForNewFile('ocr', pages([cjk, cjk, cjk])), 'text-layer');
  // A sparse text PDF (slide titles) is read with the kept OCR mode, which still reads its words.
  assert.equal(await modeForNewFile('ocr', pages(['Quarterly review', 'Revenue up 4%', 'Next steps'])), 'ocr');
  assert.equal(await modeForNewFile('ocr', pages(['x'.repeat(99), 'x'.repeat(99)])), 'ocr');
  assert.equal(await modeForNewFile('ocr', pages(['x'.repeat(100), 'x'.repeat(100)])), 'text-layer');
});

test('a scan that already has an OCR text layer reads as text', async () => {
  // A scanner or Acrobat writes the recognised words invisibly (text render mode 3) over each picture.
  const doc = await PDFDocument.load(await stampedScan(4, () => null));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const page of doc.getPages()) {
    page.pushOperators(setTextRenderingMode(TextRenderingMode.Invisible));
    PROSE.forEach((line, index) => page.drawText(line, { x: 60, y: 700 - index * 16, size: 12, font }));
  }
  assert.equal(await startMode('ocr', false, await doc.save()), 'text-layer');
});

test('a scan behind a typed cover sheet is still OCR\'d with the kept Scanned pages mode', async () => {
  // Chromium, da7c78d: the cover's words made the whole file "Normal PDF", so the scanned pages
  // came out "This page has no words stored in it." with no Use OCR button.
  assert.equal(await startMode('ocr', false, await coveredScan(2)), 'ocr');
  assert.equal(await startMode('ocr', false, await coveredScan(12)), 'ocr');
});

test('a text PDF with a few blank pages among its first ten still reads as text', async () => {
  const doc = await PDFDocument.load(await textPdf(12));
  for (const index of [1, 4, 7]) doc.removePage(index), doc.insertPage(index, [595, 842]);
  assert.equal(await startMode('ocr', false, await doc.save()), 'text-layer');
});

test('only a clear majority of worded pages reads as text: a tie or a 2-page file with a blank page is OCR\'d', async () => {
  // Leaning to OCR is deliberate: OCR still reads a text page (up to the page count, and says so),
  // while reading a scan as text reads nothing and offers no OCR when some page has words.
  const tie = await PDFDocument.load(await textPdf(10));
  for (const index of [1, 3, 5, 7, 9]) tie.removePage(index), tie.insertPage(index, [595, 842]);
  assert.equal(await startMode('ocr', false, await tie.save()), 'ocr');
  const six = await PDFDocument.load(await textPdf(10));
  for (const index of [1, 3, 5, 7]) six.removePage(index), six.insertPage(index, [595, 842]);
  assert.equal(await startMode('ocr', false, await six.save()), 'text-layer');
  const two = await PDFDocument.load(await textPdf(2));
  two.removePage(1); two.insertPage(1, [595, 842]);
  assert.equal(await startMode('ocr', false, await two.save()), 'ocr');
  assert.equal(await startMode('ocr', false, await textPdf(1)), 'text-layer');
});

test('a text PDF whose first page has no words still counts as text', async () => {
  assert.equal(await startMode('ocr', false, await textPdf(4, true)), 'text-layer');
  assert.equal(await withPdfJs(await textPdf(1, true), pdfHasTextLayer), false);
});

test('a PDF whose first pages cannot be read for words keeps the kept mode', async () => {
  const broken = { numPages: 2, getPage: async () => { throw new Error('bad page'); } };
  assert.equal(await modeForNewFile('ocr', broken), 'ocr');
  assert.equal(await modeForNewFile('text-layer', broken), 'text-layer');
});

/** Each page as Normal PDF reads it: its words ('' for none) and whether a picture covers it. */
const pagesRead = (bytes: Uint8Array) => withPdfJs(bytes, async (doc) => {
  const pages: { text: string; picture: boolean }[] = [];
  for (let number = 1; number <= doc.numPages; number += 1) {
    const page = await doc.getPage(number);
    const { items } = await page.getTextContent();
    const { fnArray, argsArray } = await page.getOperatorList();
    pages.push({
      text: items.map((item: { str?: string }) => item.str ?? '').join(' ').trim(),
      picture: pictureShareOfPage(fnArray, argsArray, pdfjs.OPS, page.view) >= PAGE_SIZED_PICTURE,
    });
  }
  return pages;
});

/** Pages with a line or two of words and no picture: a short note, a deck of title slides. */
const shortTextPdf = async (pages: number, words: (pageNumber: number) => string) => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let number = 1; number <= pages; number += 1) {
    doc.addPage([960, 540]).drawText(words(number), { x: 60, y: 300, size: 32, font });
  }
  return doc.save();
};

/** Title slides with a small logo: a picture, but not one that covers the page. */
const logoDeck = async (pages: number) => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const [logo] = await doc.embedPdf(await PDFDocument.load(scanned()), [0]);
  for (let number = 1; number <= pages; number += 1) {
    const page = doc.addPage([960, 540]);
    page.drawPage(logo, { x: 860, y: 440, width: 70, height: 80 });
    page.drawText(`Q${number} results`, { x: 60, y: 300, size: 32, font });
  }
  return doc.save();
};

// 12 Dec review, item 6: a scan with page numbers read as Normal PDF showed only "Page 1 of 6" and so
// on, and no "Use OCR on this PDF", because some words were found.
test('Normal PDF on a scan with page numbers offers OCR; text PDFs, short notes and sparse decks do not', async () => {
  const numbered = await pagesRead(await stampedScan(6, (n) => `Page ${n} of 6`));
  assert.deepEqual(numbered.map((page) => page.text), [1, 2, 3, 4, 5, 6].map((n) => `Page ${n} of 6`), 'only the page numbers are found');
  assert.ok(numbered.every((page) => page.picture), 'each scanned page draws its picture');
  assert.equal(mostPagesLookScanned(numbered), true);
  assert.equal(mostPagesLookScanned(await pagesRead(await stampedScan(6, (n) => `ACME-${String(122 + n).padStart(6, '0')}`))), true, 'Bates numbers');
  assert.equal(mostPagesLookScanned(await pagesRead(await stampedScan(4, (n) => (n === 1 ? 'A typed cover sheet. '.repeat(8) : null)))), true, 'a cover sheet before scanned pages');
  assert.equal(mostPagesLookScanned(await pagesRead(await stampedScan(2, (n) => (n === 1 ? 'A typed cover sheet. '.repeat(8) : 'Page 2')))), true, 'half the pages scanned');

  assert.equal(mostPagesLookScanned(await pagesRead(await textPdf(6))), false, 'a text PDF');
  assert.equal(mostPagesLookScanned(await pagesRead(await textPdf(6, true))), false, 'a text PDF with a blank first page');
  assert.equal(mostPagesLookScanned(await pagesRead(await shortTextPdf(1, () => 'Back at 3 pm. Keys are on the desk.'))), false, 'a one-page note');
  assert.equal(mostPagesLookScanned(await pagesRead(await shortTextPdf(8, (n) => `Q${(n % 4) + 1} results`))), false, 'a deck of title slides');
  assert.equal(mostPagesLookScanned(await pagesRead(await logoDeck(6))), false, 'title slides with a small logo');
  assert.equal(mostPagesLookScanned([]), false);

  // PDF.js hands a form's matrix over as a Float32Array; a scan drawn through a shrinking form is small.
  const ops = pdfjs.OPS;
  const view = [0, 0, 100, 100];
  const fullPicture = [ops.transform, ops.paintImageXObject];
  assert.equal(pictureShareOfPage(fullPicture, [[100, 0, 0, 100, 0, 0], ['img']], ops, view), 1);
  const inShrinkingForm = pictureShareOfPage([ops.paintFormXObjectBegin, ...fullPicture, ops.paintFormXObjectEnd],
    [[new Float32Array([0.1, 0, 0, 0.1, 0, 0]), null], [100, 0, 0, 100, 0, 0], ['img'], []], ops, view);
  assert.ok(Math.abs(inShrinkingForm - 0.01) < 1e-6, String(inShrinkingForm));
  // A scan in strips: PDF.js folds them into one repeat or group operation, each strip counted.
  assert.equal(pictureShareOfPage([ops.paintImageXObjectRepeat], [['img', 100, 10, new Float32Array(20)]], ops, view), 1);
  assert.equal(pictureShareOfPage([ops.paintImageMaskXObjectRepeat], [['img', 100, 0, 0, 10, new Float32Array(10)]], ops, view), 0.5);
  assert.equal(pictureShareOfPage([ops.paintImageMaskXObjectGroup], [[Array.from({ length: 6 }, () => ({ transform: [100, 0, 0, 10, 0, 0] }))]], ops, view), 0.6);
  assert.deepEqual(spreadSample([1, 2, 3], 10), [1, 2, 3]);
  assert.deepEqual(spreadSample(Array.from({ length: 500 }, (_, index) => index), 10), [0, 55, 111, 166, 222, 277, 333, 388, 444, 499], 'at most 10 pages are looked at, spread through the PDF');

  // The app measures a page's pictures with the same function, and lets the decoded pictures go.
  const browser = read('services/pdfBrowser.ts');
  assert.match(browser, /getOperatorList\(\{ annotationMode: pdfjs\.AnnotationMode\.DISABLE \}\);\s*return pictureShareOfPage\(fnArray, argsArray, pdfjs\.OPS, page\.view\) >= PAGE_SIZED_PICTURE;\s*\} finally \{\s*page\.cleanup\(\);/);

  const source = read('components/Tools/OCRPDF.tsx');
  // Up to 10 nearly wordless pages are looked at, and only when the PDF has some words.
  assert.match(source, /if \(nearlyWordlessPages\.length \* 2 >= nextResults\.length && nextResults\.some\(\(page\) => wordsOf\(page\) !== ''\)\) \{\s*const sample = spreadSample\(nearlyWordlessPages, 10\);/);
  assert.match(source, /for \(const page of nextResults\) page\.stampedScan = scanLike && nearlyWordless\(wordsOf\(page\)\);/);
  assert.match(source, /const offerOcr = mode === 'text-layer' && pageResults\.some\(\(page\) => page\.stampedScan !== undefined\)\s*&& mostPagesLookScanned\(pageResults\.map\(\(page\) => \(\{\s*text: pageHasExtractedText\(page\) \? page\.text : '',\s*picture: Boolean\(page\.stampedScan\),\s*\}\)\)\);/);
  // The same notice and button as for a scan with no words; the words found stay below it.
  assert.match(source, /\{pageResults\.length > 0 && \(offerOcr \|\| !hasExtractedText\) && \(/);
  assert.match(between(source, '(offerOcr || !hasExtractedText)', 'ocrpdf.ocr.did.not.detect'), /t\('ocrpdf\.scan\.notice'\)[\s\S]*?onClick=\{switchToOcr\}[\s\S]*?t\("ocrpdf\.use\.ocr\.on\.this\.pdf\.ae24db"\)/);
});

/** Extract Text with "Scanned pages" kept from an earlier file, and a 7-page text PDF to choose. */
const extractText = (options: { state?: object; failFirst?: boolean } = {}) => {
  let mode: ExtractionMode = options.state ? 'text-layer' : 'ocr';
  let failing = options.failFirst ?? false;
  const reads: string[] = [];
  const opened = { openedPdf: null };
  const location = { state: options.state ?? null };
  const page = {
    getViewport: () => ({ width: 100, height: 100 }),
    getTextContent: async () => ({ items: [{ str: PROSE.join(' ') }] }),
  };
  const screen = openScreen('components/Tools/OCRPDF.tsx', 'OCRPDF', {
    core, errors: { ...errors, fileHasPdfHeader: async () => true }, ocrStartMode, 'en-US': { default: english },
    mapWithConcurrency: { inOrder }, ocrReaders: { startOcrReaders, ocrReadersFor: async () => 2 },
    PagePeek: { usePagePreview: () => ({ peek: () => null }) },
    uuid: { v4: () => '1' },
    useRemembered: { useRemembered: (name: string, initial: unknown) => (name === 'mode'
      ? [mode, (next: ExtractionMode) => { mode = next; }]
      : [initial, () => undefined]) },
    'react-router-dom': { useLocation: () => location },
    useOpenedPdf: { useOpenedPdf: () => opened },
    useHeavyJobCheck: { useHeavyJobCheck: () => ({ confirm: async () => true }) },
    useMonetization: { useMonetization: () => ({ completeJob: async () => 'allowed' }) },
    pdfShared: { isPdfFile: () => true, revokeObjectUrl: () => undefined },
    pdfLazy: {
      loadPDFDocument: async () => {
        if (failing) { failing = false; throw new Error('busy'); }
        return { numPages: 7, getPage: async () => page };
      },
      getPageSelectableTextLines: async () => { reads.push('words'); return []; },
      renderPageAsImage: async () => ({ objectUrl: 'data:,', width: 1, height: 1 }),
    },
    'tesseract.js': { OEM: {}, createWorker: async () => ({ reinitialize: async () => undefined, recognize: async () => { reads.push('ocr'); return { data: { text: 'word' } }; }, terminate: async () => undefined }) },
  });
  screen.open();
  const choose = async () => {
    reads.length = 0;
    screen.one('FileUpload').onFilesSelected([new File(['%PDF-1.7'], 'a.pdf', { type: 'application/pdf' })]);
    await screen.settle(30);
  };
  // The Normal PDF / Scanned pages switch (the language choice is a segmented control too).
  const modeSwitch = () => screen.all('SegmentedControl').find((node) => node.props.options.some((option: { value: string }) => option.value === 'ocr'))!.props;
  const pick = async (next: ExtractionMode) => { modeSwitch().onChange(next); screen.open(); await screen.settle(2); };
  return { screen, reads, choose, pick, mode: () => mode };
};

test('a text PDF chosen after a scan is read from its own words, every page', async () => {
  const { reads, choose, mode } = extractText();
  await choose();
  assert.deepEqual(reads, Array(7).fill('words'));
  assert.equal(mode(), 'text-layer', 'and the switch shows how it was read');
});

test('"Scanned pages" chosen for this file stays, and is forgotten for the next file', async () => {
  const { screen, reads, choose, pick } = extractText();
  await pick('ocr');
  await choose();
  assert.deepEqual(reads, Array(5).fill('ocr'), 'only OCR stops at the page count');
  screen.one('ChangeFile').onClick();
  await screen.settle(2);
  await choose();
  assert.deepEqual(reads, Array(7).fill('words'), 'the kept mode is OCR, and the next file is followed again');
});

test('a scan handed on from its result is read as a scan', async () => {
  const { reads, choose, mode } = extractText({ state: { ocrMode: 'ocr' } });
  await choose();
  assert.deepEqual(reads, Array(5).fill('ocr'));
  assert.equal(mode(), 'ocr', 'and the switch shows it');
});

test('"Try again" after a first read that failed still follows the file', async () => {
  const { screen, reads, choose } = extractText({ failFirst: true });
  await choose();
  assert.deepEqual(reads, []);
  screen.all('button').find((button) => screen.text(button) === english['ocrpdf.try.again.d8b839'])!.props.onClick();
  await screen.settle(30);
  assert.deepEqual(reads, Array(7).fill('words'));
});
