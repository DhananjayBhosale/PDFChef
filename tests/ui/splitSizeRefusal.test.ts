import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { splitSizeRefusal } from '../../components/Tools/splitDelivery.ts';
import { localizeError } from '../../services/i18n/errors.ts';
import { pendingTranslation } from '../../services/i18n/pending.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const MB = 1024 * 1024;
const ANDROID_LIMIT = 256 * MB;
const sized = (bytes: number) => ({ blob: { size: bytes } });

// PC-SPLIT-1, Dec 2026 (Android emulator): big-image-500p.pdf (279 MB) split into parts of at most
// 50 MB, saved as separate PDFs. Every part fits the 256 MB limit, but the ZIP of all of them
// (267 MB) is the result, and it was refused with "…or split the PDF first", in the Split tool.
test('a split whose parts fit but whose ZIP is over the limit says to split fewer pages per run', () => {
  const parts = [50, 50, 50, 50, 50, 17].map((size) => sized(size * MB - 4096));
  const zip = 267 * MB - 100;
  const refusal = splitSizeRefusal({ blob: { size: zip }, isArchive: true, parts }, ANDROID_LIMIT, 'maximumSize');
  assert.ok(refusal);
  assert.equal(refusal.translationKey, 'split.tooLarge.zip');
  const message = localizeError(refusal);
  assert.equal(message, 'These parts come to 267 MB, too big to keep together as one ZIP. PDF Chef can keep files up to 256 MB. Choose fewer pages, then split the rest in a second run.');
  assert.doesNotMatch(message, /split the PDF first/i);
  assert.doesNotMatch(message, /part size|smaller size/i, 'a smaller part size makes the same ZIP');
});

test('a part that does not fit on its own says how to make each file smaller, in the mode in use', () => {
  // "One ZIP" or automatic saving off: the parts are not kept, only the largest part's size.
  for (const result of [
    { blob: { size: 601 * MB }, isArchive: true, parts: [sized(300 * MB), sized(300 * MB)] },
    { blob: { size: 601 * MB }, isArchive: true, largestPartBytes: 300 * MB },
  ]) {
    const pages = splitSizeRefusal(result, ANDROID_LIMIT, 'pageCount');
    assert.equal(pages?.translationKey, 'split.tooLarge.part');
    assert.equal(localizeError(pages!), 'A part is too big to save: 300 MB. PDF Chef can save files up to 256 MB. Put fewer pages in each file.');
  }
  // Split by size with a size over the limit: 279 MB, "at most 300 MB each", one part.
  const single = splitSizeRefusal({ blob: { size: 279 * MB }, isArchive: false }, ANDROID_LIMIT, 'maximumSize');
  assert.equal(single?.translationKey, 'split.tooLarge.partSize');
  assert.equal(localizeError(single!), 'A part is too big to save: 279 MB. PDF Chef can save files up to 256 MB. Choose files of at most 256 MB.');
  const onePage = splitSizeRefusal({ blob: { size: 270 * MB }, isArchive: false }, ANDROID_LIMIT, 'pageCount');
  assert.equal(onePage?.translationKey, 'split.tooLarge.part');
  for (const refusal of [single, onePage]) assert.doesNotMatch(localizeError(refusal!), /split the PDF first/i);
  // Parts that fit, kept or not: the ZIP case, whatever the mode.
  for (const mode of ['pageCount', 'maximumSize'] as const) {
    assert.equal(splitSizeRefusal({ blob: { size: 300 * MB }, isArchive: true, largestPartBytes: 50 * MB }, ANDROID_LIMIT, mode)?.translationKey, 'split.tooLarge.zip');
  }
});

test('a split that fits, or a platform with no limit (iPhone, web), is not refused', () => {
  assert.equal(splitSizeRefusal({ blob: { size: ANDROID_LIMIT }, isArchive: true, parts: [sized(ANDROID_LIMIT)] }, ANDROID_LIMIT, 'pageCount'), null);
  assert.equal(splitSizeRefusal({ blob: { size: 120 * MB }, isArchive: true, parts: [sized(60 * MB), sized(60 * MB)] }, ANDROID_LIMIT, 'maximumSize'), null);
  assert.equal(splitSizeRefusal({ blob: { size: 2000 * MB }, isArchive: true, parts: [sized(1000 * MB), sized(1000 * MB)] }, undefined, 'pageCount'), null);
});

test('Split checks before delivering, against the limit the Android delivery enforces', () => {
  const screen = read('components/Tools/SplitPDF.tsx');
  const deliver = screen.slice(screen.indexOf('const deliverSplitResult'), screen.indexOf('const reportFailure'));
  assert.match(deliver, /const refusal = splitSizeRefusal\(result, platform\.capabilities\.maximumOutputBytes, mode\);\s*if \(refusal\) throw refusal;/);
  assert.match(screen, /deliverSplitResult\(result, sourceFile, mode, separately, folder\)/);
  // Every ZIP says how large its largest part is, whether the parts are kept or not.
  const service = read('services/pdfDocument.ts');
  const zipper = service.slice(service.indexOf('const zipSplitParts'), service.indexOf('export const splitPDFByPagesPerFile'));
  assert.match(zipper, /largestPartBytes: entries\.reduce\(/);
  assert.ok(zipper.indexOf('largestPartBytes') < zipper.indexOf('...(keepParts'), 'set outside the keepParts branch');
  assert.ok(deliver.indexOf('splitSizeRefusal') < deliver.indexOf('downloadBlob('), 'before the generic refusal in downloadBlob');
  // The capability Split reads is the same number the delivery handler and the native writer refuse at.
  const android = read('services/platform/android/androidWorkspacePlatform.ts');
  assert.match(android, /maximumOutputBytes: ANDROID_DOCUMENT_MAXIMUM_FILE_BYTES,/);
  assert.match(android, /installOutputDeliveryHandler\(deliverOutput, \{ maximumBytes: ANDROID_DOCUMENT_MAXIMUM_FILE_BYTES \}\)/);
  for (const key of ['split.tooLarge.zip', 'split.tooLarge.part', 'split.tooLarge.partSize'] as const) assert.ok(pendingTranslation.has(key), `${key} is listed for translation`);
});
