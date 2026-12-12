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

/** The advice that would only lead to the same refusal: smaller parts make the same stored ZIP. */
const futileAdvice = /split the PDF first|part size|smaller (part|file|size)|fewer pages in each|pages per file|at most \d+ MB/i;

// PC-SPLIT-1, Dec 2026 (Android emulator): big-image-500p.pdf (279 MB) split into parts of at most
// 50 MB, saved as separate PDFs. Every part fits the 256 MB limit, but the ZIP of all of them
// (267 MB) is the result, and it was refused with "…or split the PDF first", in the Split tool.
test('a split whose ZIP is over the limit says to split fewer pages per run', () => {
  const refusal = splitSizeRefusal({ blob: { size: 267 * MB - 100 }, isArchive: true }, ANDROID_LIMIT);
  assert.ok(refusal);
  assert.equal(refusal.translationKey, 'split.tooLarge.zip');
  const message = localizeError(refusal);
  assert.equal(message, 'These parts come to 267 MB, too big to keep together as one ZIP. PDF Chef can keep files up to 256 MB. Include fewer pages in “Pages to include”, then split the rest in further runs.');
  assert.doesNotMatch(message, futileAdvice);
  assert.equal(refusal.message, message, 'the error’s own message (the console) has no raw {v2}');
});

// Review: with one part over the limit, "put fewer pages in each file" or "choose files of at most
// 256 MB" only made more parts in a ZIP just as large, and the next run was refused again.
test('a split into one PDF over the limit says the same: fewer pages per run', () => {
  const refusal = splitSizeRefusal({ blob: { size: 279 * MB }, isArchive: false }, ANDROID_LIMIT);
  assert.equal(refusal?.translationKey, 'split.tooLarge.single');
  const message = localizeError(refusal!);
  assert.equal(message, 'This split PDF is too big to save: 279 MB. PDF Chef can save files up to 256 MB. Include fewer pages in “Pages to include”, then split the rest in further runs.');
  assert.doesNotMatch(message, futileAdvice);
});

test('the control is named in the language in use', async () => {
  const { setLocalePreference } = await import('../../services/i18n/core.ts');
  const { t } = await import('../../services/i18n/core.ts');
  try {
    await setLocalePreference('de-DE', false);
    const message = localizeError(splitSizeRefusal({ blob: { size: 300 * MB }, isArchive: true }, ANDROID_LIMIT)!);
    assert.ok(message.includes(`“${t('split-pdf.pages.to.include.225127')}”`), message);
    assert.notEqual(t('split-pdf.pages.to.include.225127'), 'Pages to include');
  } finally {
    await setLocalePreference('en-US', false);
  }
});

test('a split that fits, or a platform with no limit (iPhone, web), is not refused', () => {
  assert.equal(splitSizeRefusal({ blob: { size: ANDROID_LIMIT }, isArchive: true }, ANDROID_LIMIT), null);
  assert.equal(splitSizeRefusal({ blob: { size: ANDROID_LIMIT }, isArchive: false }, ANDROID_LIMIT), null);
  // One byte over reads as assertOutputSize reads it.
  assert.match(localizeError(splitSizeRefusal({ blob: { size: ANDROID_LIMIT + 1 }, isArchive: true }, ANDROID_LIMIT)!), /257 MB.*256 MB/);
  assert.equal(splitSizeRefusal({ blob: { size: 2000 * MB }, isArchive: true }, undefined), null);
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
  for (const key of ['split.tooLarge.zip', 'split.tooLarge.single'] as const) assert.ok(pendingTranslation.has(key), `${key} is listed for translation`);
});
