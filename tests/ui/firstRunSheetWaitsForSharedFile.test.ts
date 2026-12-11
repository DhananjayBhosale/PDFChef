import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  beginIncomingFile,
  firstRunSheetMayShow,
  incomingFileOpening,
  subscribeIncomingFile,
} from '../../services/incomingFileFlow.ts';

/**
 * Owner, 11 Dec 2026 ("Wait until the shared file is done"): in the Android and iPhone apps the
 * first-run "Before you start" sheet opened on top of a PDF shared into the app (share sheet, Open
 * with, Open in, Mail); over Extract Text it hid the action bar, so the tool looked stuck. It now
 * shows only on Home once the shared file is done, as the website already did; a first launch with
 * no shared file still shows it.
 */
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

test('"Before you start" shows on Home only, not during an incoming file, and not over another dialog', () => {
  const home = { pathname: '/', incomingFile: false, otherDialogOpen: false, shown: false };
  assert.equal(firstRunSheetMayShow(home), true, 'a first launch with no shared file still shows it');
  assert.equal(firstRunSheetMayShow({ ...home, pathname: '/ocr-pdf' }), false, 'not over the tool a shared file opened in');
  assert.equal(firstRunSheetMayShow({ ...home, incomingFile: true }), false, 'not while a shared file is being opened');
  assert.equal(firstRunSheetMayShow({ ...home, otherDialogOpen: true }), false, 'never stacked on another dialog');
  assert.equal(firstRunSheetMayShow({ ...home, otherDialogOpen: true, shown: true }), true, 'its own sheet does not hide it');
  assert.equal(firstRunSheetMayShow({ ...home, incomingFile: true, shown: true }), false, 'a file shared while it is up takes over');
});

test('an incoming file is open from its start until it is done, once, however often done is called', () => {
  const seen: boolean[] = [];
  const stop = subscribeIncomingFile(() => seen.push(incomingFileOpening()));
  try {
    assert.equal(incomingFileOpening(), false);
    const first = beginIncomingFile();
    const second = beginIncomingFile();
    first();
    first();
    assert.equal(incomingFileOpening(), true, 'the second file is still on its way');
    second();
    assert.equal(incomingFileOpening(), false);
    assert.deepEqual(seen, [true, true, true, false]);
  } finally {
    stop();
  }
});

test('the apps wait for Home and for the shared file, and keep the sheet back for a moment at launch', () => {
  const app = read('App.tsx');
  assert.doesNotMatch(app, /useState\(\(\) => Capacitor\.isNativePlatform\(\)\)/, 'the apps no longer show it straight away');
  assert.doesNotMatch(app, /if \(Capacitor\.isNativePlatform\(\)\) return;\s*setOnboardingHere/, 'the apps follow the Home rule too');
  assert.match(app, /useSyncExternalStore\(subscribeIncomingFile, incomingFileOpening\)/);
  assert.match(app, /firstRunSheetMayShow\(\{\s*pathname: location\.pathname,\s*incomingFile,/);
  assert.match(app, /\}, \[location\.pathname, incomingFile\]\);/);
  // A file another app handed over reaches the page a moment after launch.
  assert.match(app, /if \(!Capacitor\.isNativePlatform\(\)\) return undefined;\s*const done = beginIncomingFile\(\);\s*const timer = window\.setTimeout\(done, INCOMING_FILE_SETTLE_MS\);/);
  assert.match(app, /\{onboardingHere && <Onboarding \/>\}/);
});

test('each way a shared PDF arrives holds the sheet back until it is open', () => {
  const android = read('components/Layout/AndroidIncomingPdfHandler.tsx');
  assert.match(android, /addIncomingPdfListener\(\(ref, toolPath\) => \{\s*\/\/[^\n]*\n\s*const done = beginIncomingFile\(\);/);
  assert.match(android, /\} finally \{\s*done\(\);\s*\}/);
  const ios = read('components/Layout/IosIncomingPdfHandler.tsx');
  assert.match(ios, /const done = beginIncomingFile\(\);\s*setContinuing\(true\);/);
  assert.match(ios, /\} finally \{\s*done\(\);\s*if \(!stopped\) setContinuing\(false\);/);
  const iosImports = read('services/platform/capacitor/iosDocumentServices.ts');
  assert.match(iosImports, /for \(const imported of imports\) \{\s*\/\/[^\n]*\n\s*const done = beginIncomingFile\(\);\s*try \{/);
});
