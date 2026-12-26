import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  beginIncomingFile,
  firstRunSheetMayShow,
  incomingFileOpening,
  subscribeIncomingFile,
} from '../../services/incomingFileFlow.ts';
import { later, openScreen } from './screenHarness.ts';

/**
 * Owner, 11 Dec 2026 ("Wait until the shared file is done"): in the Android and iPhone apps the
 * first-run "Before you start" sheet opened on top of a PDF shared into the app (share sheet, Open
 * with, Open in, Mail); over Extract Text it hid the action bar, so the tool looked stuck. It now
 * shows only on Home once the shared file is done, as the website already did; a first launch with
 * no shared file still shows it.
 */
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

// Owner-reported phone bug; nothing runs App.tsx.
test('the apps do not open "Before you start" over a PDF shared into them', () => {
  const app = readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8');
  assert.match(app, /firstRunSheetMayShow\(\{\s*pathname: location\.pathname,\s*incomingFile,/);
  // A file another app handed over reaches the page a moment after launch.
  assert.match(app, /if \(!Capacitor\.isNativePlatform\(\)\) return undefined;\s*const done = beginIncomingFile\(\);\s*const timer = window\.setTimeout\(done, INCOMING_FILE_SETTLE_MS\);/);
});

/** Delivers a shared file to the handler and reads whether the sheet is held back, during and after. */
const heldWhileOpening = async (path: string, name: string, modules: (arrive: Promise<void>) => Record<string, Record<string, unknown>>, deliver: () => void) => {
  const opening = later();
  const screen = openScreen(path, name, {
    incomingFileFlow: { beginIncomingFile },
    'react-router-dom': { useNavigate: () => () => undefined },
    ...modules(opening.promise),
  });
  screen.open();
  deliver();
  await screen.settle(3);
  const during = incomingFileOpening();
  return async (failure?: Error) => {
    if (failure) opening.reject(failure);
    else opening.resolve();
    await screen.settle();
    screen.close();
    return [during, incomingFileOpening()];
  };
};

for (const failure of [undefined, new Error('refused')]) {
  const outcome = failure ? 'has failed' : 'is open';
  test(`a PDF shared into the Android app holds the sheet back until it ${outcome}`, async () => {
    let arrive = () => {};
    const finish = await heldWhileOpening('components/Layout/AndroidIncomingPdfHandler.tsx', 'AndroidIncomingPdfHandler', (opening) => ({
      useWorkspaceRuntime: { useWorkspacePlatform: () => ({}) },
      useOpenedPdf: { useOpenedPdf: () => ({}) },
      workspace: { announceRecordsChanged: () => undefined },
      openIncomingPdf: { openIncomingAndroidPdf: () => opening },
      androidDocuments: {
        isAndroidDocumentsAvailable: () => true,
        AndroidDocumentsClient: class {
          addIncomingPdfRejectedListener() { return Promise.resolve(async () => undefined); }
          addIncomingPdfListener(listener: (ref: string, tool: string) => void) {
            arrive = () => listener('ref', '/ocr-pdf');
            return Promise.resolve(async () => undefined);
          }
        },
      },
    }), () => arrive());
    assert.deepEqual(await finish(failure), [true, false]);
  });

  test(`a PDF opened in the iPhone app holds the sheet back until it ${outcome}`, async () => {
    let arrive = () => {};
    const finish = await heldWhileOpening('components/Layout/IosIncomingPdfHandler.tsx', 'IosIncomingPdfHandler', (opening) => {
      const platform = {
        reopen: () => opening.then(() => ({})),
        pdfOpenHandoffs: {
          start: async (handler: (handoff: object) => Promise<void>) => {
            arrive = () => void handler({ record: {}, toolPath: '/view' });
            return async () => undefined;
          },
        },
      };
      return {
        useWorkspaceRuntime: { useWorkspacePlatform: () => platform },
        useOpenedPdf: { useOpenedPdf: () => ({ setOpenedPdfFile: () => ({ id: '1' }) }) },
      };
    }, () => arrive());
    assert.deepEqual(await finish(failure), [true, false]);
  });
}
