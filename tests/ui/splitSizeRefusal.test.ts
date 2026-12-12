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
  const refusal = splitSizeRefusal({ blob: { size: zip }, isArchive: true, parts }, ANDROID_LIMIT);
  assert.ok(refusal);
  assert.equal(refusal.translationKey, 'split.tooLarge.zip');
  const message = localizeError(refusal);
  assert.equal(message, 'These parts come to 267 MB, too big to keep together as one ZIP. PDF Chef can keep files up to 256 MB. Choose fewer pages, then split the rest in a second run.');
  assert.doesNotMatch(message, /split the PDF first/i);
  assert.doesNotMatch(message, /part size|smaller size/i, 'a smaller part size makes the same ZIP');
});

test('a part that does not fit on its own says to put fewer pages in each file', () => {
  const archive = splitSizeRefusal({ blob: { size: 400 * MB }, isArchive: true, parts: [sized(300 * MB), sized(100 * MB)] }, ANDROID_LIMIT);
  assert.equal(archive?.translationKey, 'split.tooLarge.part');
  assert.equal(localizeError(archive!), 'One part is too big to save: 300 MB. PDF Chef can save files up to 256 MB. Put fewer pages in each file.');
  // One part only: the result is that PDF itself.
  const single = splitSizeRefusal({ blob: { size: 270 * MB }, isArchive: false }, ANDROID_LIMIT);
  assert.equal(single?.translationKey, 'split.tooLarge.part');
  assert.doesNotMatch(localizeError(single!), /split the PDF first/i);
});

test('a split that fits, or a platform with no limit (iPhone, web), is not refused', () => {
  assert.equal(splitSizeRefusal({ blob: { size: ANDROID_LIMIT }, isArchive: true, parts: [sized(ANDROID_LIMIT)] }, ANDROID_LIMIT), null);
  assert.equal(splitSizeRefusal({ blob: { size: 120 * MB }, isArchive: true, parts: [sized(60 * MB), sized(60 * MB)] }, ANDROID_LIMIT), null);
  assert.equal(splitSizeRefusal({ blob: { size: 2000 * MB }, isArchive: true, parts: [sized(1000 * MB), sized(1000 * MB)] }, undefined), null);
});

test('Split checks before delivering, against the limit the Android delivery enforces', () => {
  const screen = read('components/Tools/SplitPDF.tsx');
  const deliver = screen.slice(screen.indexOf('const deliverSplitResult'), screen.indexOf('const reportFailure'));
  assert.match(deliver, /const refusal = splitSizeRefusal\(result, platform\.capabilities\.maximumOutputBytes\);\s*if \(refusal\) throw refusal;/);
  assert.ok(deliver.indexOf('splitSizeRefusal') < deliver.indexOf('downloadBlob('), 'before the generic refusal in downloadBlob');
  // The capability Split reads is the same number the delivery handler and the native writer refuse at.
  const android = read('services/platform/android/androidWorkspacePlatform.ts');
  assert.match(android, /maximumOutputBytes: ANDROID_DOCUMENT_MAXIMUM_FILE_BYTES,/);
  assert.match(android, /installOutputDeliveryHandler\(deliverOutput, \{ maximumBytes: ANDROID_DOCUMENT_MAXIMUM_FILE_BYTES \}\)/);
  for (const key of ['split.tooLarge.zip', 'split.tooLarge.part'] as const) assert.ok(pendingTranslation.has(key), `${key} is listed for translation`);
});
