import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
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

type Delivery = typeof import('../../components/Tools/splitDelivery.ts');
const named = <K extends keyof Delivery>(name: K): Delivery[K] => {
  const value = (splitDelivery as Record<string, unknown>)[name];
  assert.equal(typeof value, 'function', `Split has no ${String(name)}: a ZIP too big to keep refuses the whole run`);
  return value as Delivery[K];
};
const oversized = () => named('oversizedZipParts');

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
  const { keepsSplitParts } = await import('../../services/splitKeepParts.ts');
  assert.equal(keepsSplitParts(ANDROID_LIMIT, 267 * MB), true, 'the ZIP is over the limit: its parts come back');
  assert.equal(keepsSplitParts(ANDROID_LIMIT, ANDROID_LIMIT), false, 'the ZIP fits: no second copy of every part is kept');
  assert.equal(keepsSplitParts(true, 1), true);
  assert.equal(keepsSplitParts(false, 2000 * MB), false);
  assert.match(read('services/pdfDocument.ts'), /\.\.\.\(keepsSplitParts\(keepParts, archive\.size\) \? \{ parts:/);
});

/** Fake platform saves that record where each part went. */
const fakePlatform = (fail: { save?: string[]; keep?: string[] } = {}) => {
  const downloads: string[] = [];
  const recent: string[] = [];
  return {
    downloads, recent,
    saveFresh: async (result: { name: string }) => { if (fail.save?.includes(result.name)) throw new Error('disk full'); downloads.push(result.name); },
    keepFresh: async (result: { name: string; toolPath?: string }) => { if (fail.keep?.includes(result.name)) throw new Error('no space'); recent.push(`${result.name}@${result.toolPath}`); },
  };
};
const realParts = sixParts.map((p) => ({ name: `report-split-${p.name}`, blob: new Blob([p.name]) }));
const settings = (autoDownload: boolean, keepLocalHistory: boolean) => ({ autoDownload, keepLocalHistory });

test('the parts go where a result goes, for each pair of settings', async () => {
  const save = named('saveOversizedSplitParts');
  const names = realParts.map((p) => p.name);
  // Save automatically and keep in Recent: written to Download/PDF Chef and kept in Recent.
  let platform = fakePlatform();
  let outcome = await save({ parts: realParts, settings: settings(true, true), ...platform, toolPath: '/split' });
  assert.deepEqual(platform.downloads, names);
  assert.deepEqual(platform.recent, names.map((n) => `${n}@/split`));
  assert.deepEqual({ saved: outcome.saved, where: outcome.where, keptInRecent: outcome.keptInRecent }, { saved: 6, where: 'downloads', keptInRecent: 6 });
  // Save automatically only.
  platform = fakePlatform();
  outcome = await save({ parts: realParts, settings: settings(true, false), ...platform, toolPath: '/split' });
  assert.deepEqual([platform.downloads.length, platform.recent.length, outcome.where], [6, 0, 'downloads']);
  // Recent only.
  platform = fakePlatform();
  outcome = await save({ parts: realParts, settings: settings(false, true), ...platform, toolPath: '/split' });
  assert.deepEqual([platform.downloads.length, platform.recent.length, outcome.where], [0, 6, 'recent']);
  // Neither: Split asks first; after a yes they are written to Download/PDF Chef.
  platform = fakePlatform();
  outcome = await save({ parts: realParts, settings: settings(false, false), ...platform, toolPath: '/split' });
  assert.deepEqual([platform.downloads.length, platform.recent.length, outcome.where], [6, 0, 'downloads']);
  // No Recent on the platform: Download/PDF Chef.
  const { saveFresh } = fakePlatform();
  outcome = await save({ parts: realParts, settings: settings(false, true), saveFresh, toolPath: '/split' });
  assert.equal(outcome.where, 'downloads');
});

test('with automatic saving off, nothing goes to Downloads without a yes', () => {
  const needsYes = named('oversizedNeedsYes');
  assert.equal(needsYes(settings(true, true), true), false);
  assert.equal(needsYes(settings(true, false), true), false);
  assert.equal(needsYes(settings(false, true), true), false, 'kept in Recent only');
  assert.equal(needsYes(settings(false, false), true), true);
  assert.equal(needsYes(settings(false, true), false), true, 'no Recent on the platform');
  const screen = read('components/Tools/SplitPDF.tsx');
  const save = screen.slice(screen.indexOf('const saveOversizedSplit'), screen.indexOf('const deliverSplitResult'));
  assert.ok(save.indexOf('oversizedNeedsYes(') > 0 && save.indexOf('question.ask(') < save.indexOf('await saveOversizedSplitParts('), 'asked before the first write');
  assert.match(save, /if \(!yes \|\| controller\.signal\.aborted\) return/);
  assert.match(screen, /\{question\.sheet\}/);
});

test('progress names the part being written; Cancel leaves the rest', async () => {
  const save = named('saveOversizedSplitParts');
  const platform = fakePlatform();
  const controller = new AbortController();
  const seen: string[] = [];
  const outcome = await save({
    parts: realParts, settings: settings(true, false), ...platform, toolPath: '/split', signal: controller.signal,
    onProgress: (current, total) => { seen.push(`${current}/${total}`); if (current === 3) controller.abort(); },
  });
  assert.deepEqual(seen, ['1/6', '2/6', '3/6']);
  assert.deepEqual({ saved: outcome.saved, cancelled: outcome.cancelled }, { saved: 3, cancelled: true });
  assert.equal(platform.downloads.length, 3, 'nothing is written after Cancel');
});

test('the line says what was saved and where; a failure is said without a "try again" that would save twice', () => {
  const line = named('oversizedSplitLine');
  const all = { saved: 6, count: 6, where: 'downloads' as const, keptInRecent: 0, cancelled: false };
  assert.deepEqual(line(all, 267 * MB - 100, 'Download/PDF Chef'), { message: 'These parts came to 267 MB, too big for one ZIP, so 6 separate PDFs were saved in Download/PDF Chef.', lasting: true });
  assert.deepEqual(line({ ...all, where: 'recent' }, 267 * MB, 'Download/PDF Chef'), { message: 'These parts came to 267 MB, too big for one ZIP, so 6 separate PDFs were saved in Recent.', lasting: true });
  assert.deepEqual(line(all, 267 * MB, undefined), { message: '6 files saved', lasting: true }, 'no folder name: never "saved in ."');
  assert.deepEqual(line({ ...all, saved: 4, error: new Error('disk full') }, 267 * MB, 'Download/PDF Chef'), { error: 'Saved 4 of 6 PDFs in Download/PDF Chef. The rest were not saved.' });
  // A Cancel part way: said as the error, which stays (a toast would vanish after 3.5 s).
  assert.deepEqual(line({ ...all, saved: 2, cancelled: true }, 267 * MB, 'Download/PDF Chef'), { error: 'Saved 2 of 6 PDFs in Download/PDF Chef. The rest were not saved.' });
  assert.deepEqual(line({ ...all, saved: 0, cancelled: true }, 267 * MB, 'Download/PDF Chef'), { message: 'Split canceled.' });
  // Nothing saved: the cause itself (a full disk), as the split's error.
  assert.throws(() => line({ ...all, saved: 0, error: new Error('disk full') }, 267 * MB, 'Download/PDF Chef'), /disk full/);
  for (const text of [line({ ...all, saved: 4 }, 267 * MB, 'Download/PDF Chef')]) assert.doesNotMatch(JSON.stringify(text), /try again/i);
});

test('a part that fails is left out and the rest are still saved', async () => {
  const save = named('saveOversizedSplitParts');
  const platform = fakePlatform({ save: [realParts[1].name] });
  const outcome = await save({ parts: realParts, settings: settings(true, true), ...platform, toolPath: '/split' });
  assert.equal(outcome.saved, 5);
  assert.equal(platform.recent.length, 5, 'a part not written is not kept either');
  assert.match(String(outcome.error), /disk full/);
  // Kept in Recent only: a part Recent refused is not saved.
  const recentOnly = fakePlatform({ keep: [realParts[0].name] });
  assert.equal((await save({ parts: realParts, settings: settings(false, true), ...recentOnly, toolPath: '/split' })).saved, 5);
});

test('Split saves the parts of a ZIP too big to keep before refusing it, and stops with the screen', () => {
  const screen = read('components/Tools/SplitPDF.tsx');
  const deliver = screen.slice(screen.indexOf('const deliverSplitResult'), screen.indexOf('const reportFailure'));
  assert.match(deliver, /const oversized = oversizedZipParts\(result, maximumBytes\);\s*if \(oversized\) return saveOversizedSplit\(/);
  assert.ok(deliver.indexOf('oversizedZipParts') < deliver.indexOf('splitSizeRefusal('), 'the parts are tried before the refusal');
  // The parts come back from the split only where a limit applies, or when saved one by one anyway.
  assert.match(screen, /const keepParts = separately \|\| \(platform\.capabilities\.maximumOutputBytes \?\? false\);/);
  const save = screen.slice(screen.indexOf('const saveOversizedSplit'), screen.indexOf('const deliverSplitResult'));
  assert.match(save, /signal: controller\.signal,/, 'Cancel and leaving the tool stop the saves (unmount aborts the controller)');
  assert.match(save, /settings: getWorkspaceSettings\(\),/);
  assert.match(save, /if \(outcome\.keptInRecent > 0\) announceRecordsChanged\(\);/);
  assert.match(save, /oversizedSplitLine\(outcome, zipBytes, platform\.capabilities\.exportFolder\)/);
  // The line stays on the screen until the next run or file: no result strip follows to hold it.
  assert.match(screen, /if \('lasting' in outcome && outcome\.lasting\) setSavedLine\(outcome\.message\);/);
  assert.match(screen, /useEffect\(\(\) => \{ setSavedLine\(null\); \}, \[file\?\.id\]\);/);
  assert.match(screen, /<Notice role="status"><span data-live>\{savedLine\}<\/span><\/Notice>/);
  assert.match(screen, /setActiveJob\('extract'\);\s*setSavedLine\(null\);/);
  // The parts are named as "Save N files separately" names them.
  assert.match(save, /separatePartName\(zipName, part\.name\)/);
});
