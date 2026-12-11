import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, rgb } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { noWordsReason, type WordlessPage } from '../../services/docxNoWords.ts';
import { isNoWordsRefusal } from '../../services/docxConstants.ts';
import { LocalizedError, localizeError } from '../../services/i18n/errors.ts';
import english from '../../services/i18n/en-US.ts';
import { pendingTranslation } from '../../services/i18n/pending.ts';
import { qpdf } from '../../scripts/pdf-corpus/qpdf-node.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const corpus = (name: string) => new Uint8Array(readFileSync(resolve(root, `tests/fixtures/pdf-corpus/${name}.pdf`)));
const latin = (bytes: Uint8Array) => Array.from(bytes, (b) => String.fromCharCode(b)).join('');
const bytesOf = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

/** plain-6p saved without object streams, as the fuzz corpus cuts it (scripts/pdf-corpus/make-fuzz-corpus.mjs). */
const flatPlain = async () => latin(await (await PDFDocument.load(corpus('plain-6p'), { updateMetadata: false })).save({ useObjectStreams: false }));
const objects = (text: string) => [...text.matchAll(/\n(\d+) 0 obj([\s\S]*?)endobj/g)].map((m) => ({ start: m.index!, end: m.index! + m[0].length, body: m[0] }));

/** delobj-plain-6p-page: the first page object removed. PDF.js shows one empty page. */
const pageRemoved = async () => {
  const text = await flatPlain();
  const page = objects(text).find((o) => /\/Type\s*\/Page\b(?!s)/.test(o.body))!;
  return bytesOf(text.slice(0, page.start) + text.slice(page.end));
};

/** dupobj-plain-6p-pages: the /Pages object repeated with /Kids pointing at a missing object. */
const pagesRepeated = async () => {
  const text = await flatPlain();
  const pages = objects(text).find((o) => /\/Type\s*\/Pages/.test(o.body))!;
  const broken = pages.body.replace(/\/Kids\s*\[[^\]]*\]/, '/Kids [999 0 R]');
  return bytesOf(`${text.slice(0, pages.end)}\n${broken}\n${text.slice(pages.end)}`);
};

/** What PDF to Word sees: each page's words and drawing, as convertPDFToDocx collects them. */
const pdfJsPages = async (bytes: Uint8Array) => {
  const task = pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 });
  const doc = await task.promise;
  try {
    let words = '';
    const drawn: WordlessPage[] = [];
    const pictures = new Set([pdfjs.OPS.paintImageXObject, pdfjs.OPS.paintImageXObjectRepeat, pdfjs.OPS.paintInlineImageXObject, pdfjs.OPS.paintInlineImageXObjectGroup]);
    for (let number = 1; number <= doc.numPages; number += 1) {
      const page = await doc.getPage(number);
      words += (await page.getTextContent()).items.map((item: any) => item.str ?? '').join('');
      const { fnArray } = await page.getOperatorList();
      drawn.push({ operators: fnArray.length, picture: fnArray.some((fn: number) => pictures.has(fn)) });
    }
    return { words: words.trim(), drawn };
  } finally {
    await task.destroy();
  }
};

const reasonFor = async (bytes: Uint8Array) => {
  const { words, drawn } = await pdfJsPages(bytes);
  assert.equal(words, '', 'PDF.js reads no words from this file');
  return (await noWordsReason(bytes, drawn)).translationKey;
};

test('a damaged file whose words PDF.js could not read is called damaged, not a scan', async () => {
  // Corpus run, Dec 2026: delobj-*-page and dupobj-*-pages were told "This PDF is a scan".
  assert.equal(await reasonFor(await pageRemoved()), 'error.pdfUnreadable');
  assert.equal(await reasonFor(await pagesRepeated()), 'error.pdfUnreadable');
});

test('a scan is still a scan, and a sound file with no words says just that', async () => {
  assert.equal(await reasonFor(corpus('scanned-2p')), 'pdfto-word.scanned');
  const blank = await PDFDocument.create();
  blank.addPage([300, 300]);
  blank.addPage([300, 300]).drawRectangle({ x: 20, y: 20, width: 100, height: 50, color: rgb(0.2, 0.4, 0.8) });
  assert.equal(await reasonFor(await blank.save()), 'pdfto-word.noWords');
});

// Fresh-eyes review PC-3, Dec 2026: an owner-password-only PDF (PDF.js opens it) saved with object
// streams keeps its page tree inside an encrypted object stream pdf-lib cannot read, and a file with
// no words was called "could not be read" instead of "has no words".
test('an owner-password-only file with object streams and no words says it has no words', async () => {
  const blank = await PDFDocument.create();
  blank.addPage([300, 300]);
  blank.addPage([300, 300]).drawRectangle({ x: 20, y: 20, width: 100, height: 50, color: rgb(0.2, 0.4, 0.8) });
  const saved = await blank.save({ useObjectStreams: true });
  for (const encrypt of [['', 'owner', '256'], ['', 'owner', '128', '--use-aes=y'], ['--linearize', '', 'owner', '256']]) {
    const args = encrypt[0] === '--linearize' ? ['--linearize', '--encrypt', ...encrypt.slice(1)] : ['--encrypt', ...encrypt];
    const locked = new Uint8Array(await qpdf(saved, [...args, '--']));
    assert.match(latin(locked), /\/ObjStm/);
    assert.equal(await reasonFor(locked), 'pdfto-word.noWords', encrypt.join(' '));
  }
  // Without object streams too. pdf-lib may read only part of an encrypted page tree (an incremental
  // update outside the object stream), so a page count that differs from PDF.js's is not damage there.
  const flatLocked = new Uint8Array(await qpdf(await blank.save({ useObjectStreams: false }), ['--encrypt', '', 'owner', '256', '--']));
  assert.equal(await reasonFor(flatLocked), 'pdfto-word.noWords');
  const { drawn } = await pdfJsPages(flatLocked);
  assert.equal((await noWordsReason(flatLocked, drawn.slice(1))).translationKey, 'pdfto-word.noWords');
  // A damaged unencrypted file is still unreadable (above).
});

test('the refusal is a translated message told apart by its key, not by its English text', () => {
  assert.equal(isNoWordsRefusal(new LocalizedError('pdfto-word.scanned')), true);
  assert.equal(isNoWordsRefusal(new LocalizedError('pdfto-word.noWords')), true);
  assert.equal(isNoWordsRefusal(new LocalizedError('error.pdfUnreadable')), false);
  assert.equal(isNoWordsRefusal(new Error(english['pdfto-word.scanned'])), false);
  assert.equal(localizeError(new LocalizedError('pdfto-word.scanned')), english['pdfto-word.scanned']);
  for (const key of ['pdfto-word.scanned', 'pdfto-word.noWords'] as const) assert.ok(pendingTranslation.has(key), `${key} is listed for translation`);
  for (const locale of ['de-DE', 'ja-JP', 'ar-SA']) assert.match(read(`services/i18n/locales/${locale}.ts`), /"pdfto-word\.scanned": /);
  const screen = read('components/Tools/PDFToWord.tsx');
  assert.match(screen, /setRefusal\(isNoWordsRefusal\(error\)\)/);
  assert.doesNotMatch(screen, /status\.error ===/);
  const converter = read('services/docxExport.ts');
  assert.match(converter, /throw await noWordsError\(file\)/);
  assert.doesNotMatch(converter + read('services/docxConstants.ts'), /This PDF is a scan/);
});
