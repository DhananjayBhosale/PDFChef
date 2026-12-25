import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { setLocalePreference } from '../../services/i18n/core.ts';
import {
  LocalizedError,
  classifyPdfError,
  hasPdfHeader,
  localizeError,
  namedPdfError,
  pdfFailureMessage,
  pdfFailureNotice,
  pdfProblemMessage,
} from '../../services/i18n/errors.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const fixture = (name: string) => new Uint8Array(readFileSync(resolve(root, 'tests/fixtures/signatures', name)));
// Opens with no password but is encrypted to limit changes, which pdf-lib refuses.
const ownerOnly = () => fixture('layered-owner-only-rc4.pdf');
// Needs a password to open at all.
const userLocked = () => fixture('detached-sha256-rc4.pdf');
const jpeg = () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(2000).fill(0x41)]);
const damaged = () => new TextEncoder().encode('%PDF-1.7\n1 0 obj << /Type /Catalog >> garbage');

const pdfLibError = async (bytes: Uint8Array) => PDFDocument.load(bytes).then(() => null, (error: unknown) => error);
const pdfJsError = async (bytes: Uint8Array) => {
  const task = pdfjs.getDocument({ data: bytes });
  try {
    await task.promise;
    return null;
  } catch (error) {
    return error;
  } finally {
    await task.destroy();
  }
};

// ORG-08, FIL-23, CNV-53: the library's own wording reached the screen.
test('real pdf-lib errors are classified from the error, not from its text on screen', async () => {
  assert.equal(classifyPdfError(await pdfLibError(ownerOnly())), 'locked');
  assert.equal(classifyPdfError(await pdfLibError(userLocked())), 'locked');
  assert.equal(classifyPdfError(await pdfLibError(jpeg())), 'notPdf');
  assert.equal(classifyPdfError(await pdfLibError(new Uint8Array())), 'notPdf');
  const locked = await pdfLibError(userLocked()) as Error;
  assert.match(locked.message, /ignoreEncryption/);
  assert.equal(localizeError(locked), 'This PDF is password-protected. Unlock it with Unlock PDF first.');
  assert.equal(localizeError(await pdfLibError(jpeg()) as Error), 'This file is not a PDF. Choose another file.');
});

// ORG-49, CNV-33: pdf.js said "No password given" and "Invalid PDF structure."
test('real pdf.js errors are classified by the exception name it keeps across the worker', async () => {
  assert.equal(await pdfJsError(ownerOnly()), null, 'an owner-only file opens, so Unlock PDF needs no password for it');
  const password = await pdfJsError(userLocked()) as Error;
  assert.equal(password.name, 'PasswordException');
  assert.equal(classifyPdfError(password), 'locked');
  assert.equal(localizeError(password), 'This PDF is password-protected. Unlock it with Unlock PDF first.');
  assert.equal(classifyPdfError(await pdfJsError(new Uint8Array())), 'notPdf');
  assert.equal(classifyPdfError(await pdfJsError(damaged())), 'unreadable');
  // pdf.js reports a JPEG like a damaged PDF; the missing header is what tells them apart.
  assert.equal(classifyPdfError(await pdfJsError(jpeg())), 'unreadable');
  assert.equal(hasPdfHeader(jpeg()), false);
  assert.equal(hasPdfHeader(damaged()), true);
  assert.equal(hasPdfHeader(new Uint8Array()), false);
  assert.equal(hasPdfHeader(new Uint8Array([...new Array(1019).fill(0x20), ...new TextEncoder().encode('%PDF-')])), true);
  assert.equal(hasPdfHeader(new Uint8Array([...new Array(1020).fill(0x20), ...new TextEncoder().encode('%PDF-')])), false);
});

test('a classified problem keeps its meaning after the interface language changes', async () => {
  const error = await pdfLibError(userLocked());
  try {
    await setLocalePreference('fr-FR', false);
    assert.equal(classifyPdfError(error), 'locked');
    assert.ok(pdfProblemMessage(error));
  } finally {
    await setLocalePreference('en-US', false);
  }
});

// ORG-08: Merge did not say which file was the problem.
test('a merge names the locked or non-PDF file and says what to do', async () => {
  const locked = namedPdfError(await pdfLibError(ownerOnly()), 'QA Encrypted.pdf') as Error;
  assert.ok(locked instanceof LocalizedError);
  assert.equal(localizeError(locked), 'QA Encrypted.pdf is password-protected. Unlock it first, or remove it.');
  assert.equal(classifyPdfError(locked), 'locked');
  assert.ok(locked.cause, 'the library error stays available for the console');
  const notPdf = namedPdfError(await pdfLibError(jpeg()), 'QA NotPdf.pdf') as Error;
  assert.equal(localizeError(notPdf), 'QA NotPdf.pdf is not a PDF. Remove it.');
  assert.equal(pdfProblemMessage(notPdf), 'QA NotPdf.pdf is not a PDF. Remove it.');
  const other = new Error('Expected instance of PDFDict');
  assert.equal(namedPdfError(other, 'x.pdf'), other);
});

test('screens that used a fixed Repair PDF sentence show the real cause instead', async () => {
  const locked = await pdfJsError(userLocked());
  assert.equal(pdfFailureMessage(locked, 'fallback'), 'This PDF is password-protected. Unlock it with Unlock PDF first.');
  assert.equal(pdfFailureMessage(new Error('internal detail'), 'fallback'), 'fallback');
  // ADD1R-15: an all-blank file is this tool's own answer, not a reason to run Repair PDF.
  assert.equal(
    pdfFailureMessage(new LocalizedError('pdf-document.all.pages.look.blank.no.output.was.7f5ae1'), 'fallback'),
    'All pages look blank. No output was created.',
  );
  assert.deepEqual(pdfFailureNotice(locked, 'The pages could not be shown.'), {
    title: 'This PDF is password-protected. Unlock it with Unlock PDF first.',
  });
  assert.deepEqual(pdfFailureNotice(new Error('Canvas failed'), 'The pages could not be shown.'), {
    title: 'The pages could not be shown.',
    detail: 'Canvas failed',
  });
});

test('PDF services raise the classified problem instead of a count of zero or a raw sentence', () => {
  const documentService = read('services/pdfDocument.ts');
  // FIL-22: a JPEG renamed .pdf counted as zero pages, which read as "Selected PDF has no pages."
  const pageCount = documentService.slice(documentService.indexOf('export const getPDFPageCount'), documentService.indexOf('export const flattenPDF'));
  assert.doesNotMatch(pageCount, /return 0;/);
  assert.match(pageCount, /if \(pdfDoc\.isEncrypted\) throw new LocalizedError\('error\.pdfLocked'\)/);
  assert.match(pageCount, /new LocalizedError\('error\.pdfUnreadable'\)/);
  assert.match(documentService, /loadPdfLib\(arrayBuffer\)\.catch\(\(error\) => \{ throw namedPdfError\(error, file\.name\); \}\)/);
  // An owner-only file is refused by every pdf-lib tool and sent to Unlock PDF, which must take it.
  const unlock = documentService.slice(documentService.indexOf('export const unlockPDF'), documentService.indexOf('export interface EditorElement'));
  assert.doesNotMatch(unlock, /password\.is\.required/);
  assert.match(read('services/qpdfBrowser.ts'), /\.\.\.\(password \? \[`--password=\$\{password\}`\] : \[\]\)/);
  const browser = read('services/pdfBrowser.ts');
  const loader = browser.slice(browser.indexOf('const loadOwnedPDFDocument'), browser.indexOf('export const loadDisposablePDFDocument'));
  // The bytes move to the worker when the document is opened (on the shared worker, openDocumentTask).
  assert.ok(loader.indexOf('openDocumentTask(') > 0, 'the loader opens the document');
  assert.ok(loader.indexOf('hasPdfHeader(data)') < loader.indexOf('openDocumentTask('), 'the header is read before the bytes move to the worker');
  assert.match(loader, /new LocalizedError\('error\.pdfNotPdf'\)/);
});

// ADD1R-15: a page holding only "Signed" at 8 pt was removed.
test('blank-page removal keeps any page with words and counts fainter ink at a larger scale', () => {
  const documentService = read('services/pdfDocument.ts');
  const blank = documentService.slice(documentService.indexOf('const isPageBlank'), documentService.indexOf('export const removeBlankPagesFromPDF'));
  assert.ok(blank.indexOf('getTextContent()') < blank.indexOf('page.render('), 'words are checked before pixels');
  assert.match(blank, /item\.str\.trim\(\) !== ''\)\) return false;/);
  assert.match(documentService, /const BLANK_CHECK_SCALE = 0\.4;/);
  assert.match(documentService, /const DEFAULT_BLANK_INK_THRESHOLD = 0\.0003;/);
  assert.match(documentService, /options\?\.threshold \?\? DEFAULT_BLANK_INK_THRESHOLD/);
  const tools = read('components/Tools/PdfAdvancedTools.tsx');
  assert.match(tools, /pdfFailureMessage\(error, t\("pdf-advanced-tools\.the\.blank\.pages\.could\.not\.be\.removed\.e20ac8"\)\)/);
});

// CNV-53, ORG-49, CNV-33: these screens dropped the error for a fixed "run Repair PDF" sentence.
test('every screen that used a fixed sentence asks the classifier first', () => {
  const expectations: Array<[string, RegExp[]]> = [
    ['components/Tools/FlattenPDF.tsx', [/pdfProblemMessage\(error\) \?\? t\("flatten-pdf\./]],
    ['components/Tools/ExtractPages.tsx', [/pdfProblemMessage\(error\) \?\? t\("extract-pages\.the\.pages\.could\.not/, /pdfFailureMessage\(error, t\("extract-pages\.the\.selected/]],
    ['components/Tools/PdfAdvancedTools.tsx', [/pdfProblemMessage\(error\) \?\? t\("pdf-advanced-tools\.this\.pdf\.could\.not\.be\.changed/, /pdfProblemMessage\(error\) \?\? t\("pdf-advanced-tools\.this\.pdf\.could\.not\.be\.cropped/, /pdfProblemMessage\(error\) \?\? t\("pdf-advanced-tools\.the\.header\.and\.footer/, /pdfProblemMessage\(error\) \?\? t\("pdf-advanced-tools\.the\.pictures\.could\.not\.be\.saved/]],
    ['components/Tools/PDFToImage.tsx', [/pdfProblemMessage\(error\) \?\? t\("pdfto-image\.this\.pdf\.could\.not\.be\.opened/]],
    ['components/Tools/ComparePDF.tsx', [/pdfFailureMessage\(error, t\("compare-pdf\.could\.not\.be\.opened/, /pdfProblemMessage\(error\) \?\? t\("compare-pdf\.unable\.to\.create/]],
    ['components/Tools/PageNumbersPDF.tsx', [/pdfFailureMessage\(error, t\("page-numbers-pdf\.the\.preview/]],
    ['components/Tools/MetadataPDF.tsx', [/pdfProblemMessage\(error\) \?\? t\("metadata-pdf\./]],
    ['components/Tools/RepairPDF.tsx', [/classifyPdfError\(error\) !== 'unreadable' && pdfProblemMessage\(error\)/]],
    ['components/Tools/SignPDF.tsx', [/pdfProblemMessage\(error\) \?\? t\("sign-pdf\./]],
    ['components/Tools/OCRPDF.tsx', [/pdfProblemMessage\(error\) \?\? \(extractionMode === 'ocr'/]],
    ['components/Tools/RotatePDF.tsx', [/pdfFailureNotice\(err, t\("rotate-pdf\.the\.pages/, /\{previewError\.title\}/]],
    ['components/Tools/ReorderPDF.tsx', [/pdfFailureNotice\(error, t\("reorder-pdf\.the\.pages/, /\{previewError\.title\}/]],
    ['components/Tools/DeletePages.tsx', [/pdfFailureNotice\(error, t\("delete-pages\.the\.pages/, /\{previewError\.title\}/]],
  ];
  for (const [path, patterns] of expectations) {
    const source = read(path);
    for (const pattern of patterns) assert.match(source, pattern, path);
  }
  // A regex over translated text stopped matching the moment the message was not English.
  const compress = read('components/Tools/CompressPDF.tsx');
  assert.doesNotMatch(compress, /\/password\|encrypted\/i/);
  assert.match(compress, /classifyPdfError\(error\) === 'locked'/);
});

test('Unlock PDF asks for no password when the file opens without one', () => {
  const unlock = read('components/Tools/UnlockPDF.tsx');
  // Review C-20: a file that fails for another reason is named unreadable, not asked for a password.
  assert.match(unlock, /needsOpenPassword\(selected\)/);
  assert.match(unlock, /if \(locked === null\) \{\s+setStatus\(\{ \.\.\.EMPTY_STATUS, error: t\('error\.pdfUnreadable'\) \}\);/);
  assert.match(unlock, /const form = needsPassword \? \(/);
  assert.match(unlock, /unlockPDF\(file\.file, needsPassword \? password : ''\)/);
  assert.match(unlock, /\(needsPassword !== false && password\.length === 0\)/);
});

// NAV-45, FIL-31: "Open with PDF Chef" failed silently.
test('a refused Open with hand-over shows why', () => {
  const handler = read('components/Layout/AndroidIncomingPdfHandler.tsx');
  assert.match(handler, /addIncomingPdfRejectedListener\(reason =>/);
  assert.match(handler, /<IncomingPdfNotice notice=\{notice\}/);
  assert.match(read('components/Layout/IosIncomingPdfHandler.tsx'), /catch \{[^}]*setNotice\('failed'\);/);
  const notice = read('components/Layout/IncomingPdfNotice.tsx');
  assert.match(notice, /"android-incoming-pdf-handler\.this\.pdf\.is\.too\.large\.to\.open\.080096"/);
  assert.match(notice, /'error\.pdfNotPdf'/);
  assert.match(notice, /"android-incoming-pdf-handler\.this\.file\.could\.not\.be\.opened\.bf6e8b"/);
});

// Fuzz corpus, Dec 2026: Merge, Split and Rotate showed pdf-lib's own words for a damaged file
// ("Failed to parse number (line:861 col:2 offset=5421)", and in the built app "Expected instance of
// t, but got instance of undefined"), and Read PDF showed pdf.js's "Page dictionary kid reference…".
test('damage that pdf-lib or pdf.js meets past the header is named as a file that could not be read', async () => {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  doc.addPage([200, 200]);
  const text = new TextDecoder('latin1').decode(await doc.save({ useObjectStreams: false }));
  const bytes = (value: string) => Uint8Array.from(value, (c) => c.charCodeAt(0));
  const failure = async (value: string) => {
    try {
      const loaded = await PDFDocument.load(bytes(value));
      loaded.getPageCount();
      return null;
    } catch (error) {
      return error as Error;
    }
  };
  const badNumber = await failure(text.replace(/0000000000 65535 f/, '00000000.0 65535 f'));
  assert.match(badNumber!.message, /^Failed to parse number/);
  const missingPages = await failure(text.replace(/\/Type \/Pages/, '/Type /Pagez').replace(/\d+ 0 obj\n<<\n\/Type \/Pagez[\s\S]*?endobj/, ''));
  assert.match(missingPages!.message, /^Expected instance of PDFDict, but got instance of undefined/);
  const invalidCount = await failure(text.replace(/\/Count 2/, '/Count -'));
  assert.match(invalidCount!.message, /^Expected instance of PDFDict, but got instance of PDFInvalidObject/);
  // The built app's minified class names.
  const minified = new Error('Expected instance of t, but got instance of undefined');
  for (const error of [badNumber, missingPages, invalidCount, minified]) {
    assert.equal(classifyPdfError(error), 'unreadable', error!.message);
    assert.equal(pdfFailureMessage(error, 'Merge failed'), 'This PDF could not be read. Choose another file, or try Repair PDF.');
    assert.equal(localizeError(namedPdfError(error, 'Report.pdf') as Error), 'Report.pdf could not be read. Remove it, or try Repair PDF.');
  }

  // A kid of the page tree that is not a page: pdf.js opens the file and fails on that page.
  const raw = '%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>\nendobj\n'
    + '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>\nendobj\n4 0 obj\n(not a page)\nendobj\ntrailer\n<< /Root 1 0 R /Size 5 >>\n%%EOF\n';
  const task = pdfjs.getDocument({ data: bytes(raw) });
  try {
    const opened = await task.promise;
    const pageError = await opened.getPage(2).then(() => null, (error: unknown) => error as Error);
    assert.match(pageError!.message, /Page dictionary kid reference points to wrong type of object/);
    assert.equal(classifyPdfError(pageError), 'unreadable');
  } finally {
    await task.destroy();
  }

  // Not every failure is the file's: an app error keeps its own words.
  assert.equal(classifyPdfError(new TypeError('Cannot read properties of undefined (reading \'width\')')), null);
});

// Corpus run, Dec 2026: Read, PDF to JPG, Extract Text, Remove Blank Pages and Protect showed their
// generic line for these pdf.js errors (messages as pdf.js 6 words them).
test('pdf.js parser errors and an unknown security handler are named as a file that could not be read', async () => {
  for (const message of ['Illegal character: 41', 'Bad (uncompressed) XRef entry: 7R', 'unknown encryption method']) {
    assert.equal(classifyPdfError({ name: 'UnknownErrorException', message }), 'unreadable', message);
    assert.equal(pdfFailureMessage({ name: 'UnknownErrorException', message }, 'generic'), localizeError(new LocalizedError('error.pdfUnreadable')));
  }
  // The text alone must match: a longer sentence that only contains the words is not this error.
  assert.equal(classifyPdfError(new Error('Bad character in a name')), null);
  // A real password error stays a password error.
  assert.equal(classifyPdfError({ name: 'PasswordException', message: 'No password given' }), 'locked');

  // A file locked by a handler other than /Standard, as pdf.js really reports it.
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  const text = Buffer.from(await doc.save({ useObjectStreams: false })).toString('latin1');
  const locked = text.replace(/trailer\s*<</, `trailer\n<< /Encrypt << /Filter /AcmeSecure /V 1 /R 2 /Length 40 /P -4 /O <${'00'.repeat(32)}> /U <${'00'.repeat(32)}> >> /ID [<${'00'.repeat(16)}> <${'00'.repeat(16)}>]`);
  assert.notEqual(locked, text);
  const task = pdfjs.getDocument({ data: new Uint8Array(Buffer.from(locked, 'latin1')), verbosity: 0 });
  const error = await task.promise.then(() => null, (reason) => reason);
  await task.destroy();
  assert.ok(error, 'pdf.js refuses the file');
  assert.equal(classifyPdfError(error), 'unreadable', `${error.name}: ${error.message}`);
});
