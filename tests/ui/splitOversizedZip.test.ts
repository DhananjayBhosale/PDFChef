import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';
import * as splitDelivery from '../../components/Tools/splitDelivery.ts';
import { splitSizeRefusal } from '../../components/Tools/splitDelivery.ts';
import { t } from '../../services/i18n/core.ts';

// Owner, 14 Dec 2026 (item 3, "yes, separate PDFs"): on Android, when every part of a split fits
// the 256 MB limit but their ZIP does not, the parts are saved as separate PDFs for that run
// instead of the refusal. A ZIP that fits stays the result; a part over the limit is still refused.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const MB = 1024 * 1024;
const ANDROID_LIMIT = 256 * MB;
const part = (name: string, megabytes: number) => ({ name, blob: { size: Math.round(megabytes * MB) } });
// PC-SPLIT-1: big-image-500p.pdf (279 MB) in parts of at most 50 MB, whose stored ZIP is 267 MB.
const sixParts = [part('part_1_1-90.pdf', 49), part('part_2_91-180.pdf', 48), part('part_3_181-270.pdf', 47),
  part('part_4_271-360.pdf', 46), part('part_5_361-450.pdf', 45), part('part_6_451-500.pdf', 32)];

const oversized = () => {
  const pick = (splitDelivery as Record<string, unknown>).oversizedZipParts;
  assert.equal(typeof pick, 'function', 'Split has no way to save the parts of a ZIP that is too big: it refuses the whole run');
  return pick as typeof import('../../components/Tools/splitDelivery.ts').oversizedZipParts;
};

test('a ZIP over the limit whose parts each fit is saved as its parts', () => {
  const result = { blob: { size: 267 * MB }, isArchive: true, parts: sixParts };
  assert.deepEqual(oversized()(result, ANDROID_LIMIT), sixParts);
  // Today's refusal still describes the ZIP; Split asks for the parts first (contract below).
  assert.equal(splitSizeRefusal(result, ANDROID_LIMIT)?.translationKey, 'split.tooLarge.zip');
});

test('a ZIP that fits, a platform with no limit, a part over the limit or one PDF keep today\'s path', () => {
  const pick = oversized();
  assert.equal(pick({ blob: { size: ANDROID_LIMIT }, isArchive: true, parts: sixParts }, ANDROID_LIMIT), null, 'the ZIP fits: it stays the result');
  assert.equal(pick({ blob: { size: 2000 * MB }, isArchive: true, parts: sixParts }, undefined), null, 'iPhone and web: no limit');
  const bigPart = [part('part_1.pdf', 257), part('part_2.pdf', 10)];
  assert.equal(pick({ blob: { size: 267 * MB }, isArchive: true, parts: bigPart }, ANDROID_LIMIT), null, 'a part over the limit: refused as before');
  assert.equal(pick({ blob: { size: 279 * MB }, isArchive: false }, ANDROID_LIMIT), null, 'one PDF over the limit: refused as before');
  assert.equal(pick({ blob: { size: 267 * MB }, isArchive: true }, ANDROID_LIMIT), null, 'no parts handed over: refused, never read back out of the ZIP');
});

test('the line says what was saved and where, in plain words', () => {
  assert.equal(
    t('split.tooLarge.savedSeparately', { count: 6, v0: 267, folder: 'Download/PDF Chef' }),
    'These parts came to 267 MB, too big for one ZIP, so 6 separate PDFs were saved in Download/PDF Chef.',
  );
});

test('a split hands its parts back only when the ZIP is over the limit it is given', async () => {
  const { splitPDFByPagesPerFile } = await import('../../services/pdfDocument.ts');
  const source = await PDFDocument.create();
  for (let page = 0; page < 4; page += 1) source.addPage([200, 200]);
  const file = new File([await source.save()], 'four.pdf', { type: 'application/pdf' });
  const over = await splitPDFByPagesPerFile(file, 2, [], undefined, undefined, 1);
  assert.equal(over.parts?.length, 2, 'the ZIP is over a 1-byte limit: its parts come back');
  const under = await splitPDFByPagesPerFile(file, 2, [], undefined, undefined, 1024 * MB);
  assert.equal(under.parts, undefined, 'the ZIP fits: no second copy of every part is kept');
  assert.equal((await splitPDFByPagesPerFile(file, 2, [], undefined, undefined, true)).parts?.length, 2);
  assert.equal((await splitPDFByPagesPerFile(file, 2)).parts, undefined);
});

test('Split saves the parts of a ZIP too big to keep before refusing it, through the platform\'s own saves', () => {
  const screen = read('components/Tools/SplitPDF.tsx');
  const deliver = screen.slice(screen.indexOf('const deliverSplitResult'), screen.indexOf('const reportFailure'));
  assert.match(deliver, /const oversized = oversizedZipParts\(result, maximumBytes\);\s*if \(oversized\) return saveOversizedSplit\(/);
  assert.ok(deliver.indexOf('oversizedZipParts') < deliver.indexOf('splitSizeRefusal('), 'the parts are tried before the refusal');
  // The parts come back from the split only where a limit applies, or when saved one by one anyway.
  assert.match(screen, /const keepParts = separately \|\| \(platform\.capabilities\.maximumOutputBytes \?\? false\);/);
  const save = screen.slice(screen.indexOf('const saveOversizedSplit'), screen.indexOf('const deliverSplitResult'));
  // Android's saveFresh writes to Download/PDF Chef; with automatic saving off and Recent on, Recent.
  assert.match(save, /saveParts\(named, 'sequential'/);
  assert.match(save, /intoRecent && keep \? \(part\) => keep\(\{ \.\.\.part, toolPath \}\) : \(part\) => platform\.saveFresh\(part\)/);
  assert.match(save, /platform\.capabilities\.exportFolder/);
  assert.match(save, /new LocalizedError\('output\.separate\.partial', \{ saved, count \}\)/);
  // The parts are named as "Save N files separately" names them.
  assert.match(save, /separatePartName\(zipName, part\.name\)/);
});
