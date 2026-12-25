import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { downloadBlob, installOutputDeliveryHandler, outputScreen, type OutputReadyRecord } from '../../services/pdfShared.ts';
import { newToolScreen, placeFinishedResult, replacedOnItsTool, showToolScreen } from '../../services/toolScreenSession.ts';
import { OUTPUT_EVENT } from '../../services/workspace.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

// A file shared into the tool that is already open starts a new screen on the same path. The ten
// tools below did not stop a running job, so its result arrived on the new file's screen as the
// new file's result (12 Dec review, item 5). Grouped by how each tool makes its result.
const families = {
  'page tools with a page preview': ['/delete-pages', '/reorder', '/rotate'],
  'password tools': ['/protect', '/unlock'],
  'one-pass rewrites': ['/flatten', '/metadata', '/page-numbers', '/repair', '/watermark'],
} as const;
const toolFiles: Record<string, string> = {
  '/delete-pages': 'DeletePages', '/reorder': 'ReorderPDF', '/rotate': 'RotatePDF',
  '/protect': 'SecurityPDF', '/unlock': 'UnlockPDF',
  '/flatten': 'FlattenPDF', '/metadata': 'MetadataPDF', '/page-numbers': 'PageNumbersPDF', '/repair': 'RepairPDF', '/watermark': 'WatermarkPDF',
};

const installBrowser = (pathname: string, settings = { keepLocalHistory: false, autoDownload: true }) => {
  const saved = {
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    createObjectURL: Object.getOwnPropertyDescriptor(URL, 'createObjectURL'),
    revokeObjectURL: Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL'),
  };
  const results: OutputReadyRecord[] = [];
  const downloads: string[] = [];
  const location = { pathname };
  const link = { href: '', download: '', click() { downloads.push(link.download); } };
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      location,
      localStorage: { getItem: () => JSON.stringify(settings) },
      dispatchEvent(event: CustomEvent) {
        if (event.type === OUTPUT_EVENT) results.push(event.detail);
        return true;
      },
      // A download link is released 45 s later. Do not keep the test process open for it.
      setTimeout: (callback: () => void, delay: number) => setTimeout(callback, delay).unref(),
    },
  });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => link } });
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => 'blob:test' });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => undefined });
  return {
    results,
    downloads,
    restore() {
      for (const [key, descriptor] of Object.entries(saved)) {
        const target = key === 'createObjectURL' || key === 'revokeObjectURL' ? URL : globalThis;
        if (descriptor) Object.defineProperty(target, key, descriptor);
        else delete (target as unknown as Record<string, unknown>)[key];
      }
    },
  };
};

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
};
const settle = () => new Promise((done) => setTimeout(done, 0));

/** What each of the ten tools does: start on its screen, wait for the work, then deliver. */
const startSlowJob = (screen: ReturnType<typeof newToolScreen>, name: string) => {
  const work = deferred();
  const finished = (async () => {
    await work.promise;
    downloadBlob(new Blob([new Uint8Array([37, 80, 68, 70])], { type: 'application/pdf' }), name, 'application/pdf', { screen });
  })();
  return { finish: async () => { work.resolve(); await finished; await settle(); } };
};

for (const [family, paths] of Object.entries(families)) {
  test(`${family}: a job's result is ignored once a second file arrives in the same tool`, async () => {
    for (const path of paths) {
      const browser = installBrowser(path);
      try {
        const first = newToolScreen(path);
        showToolScreen(first);
        const job = startSlowJob(first, 'first-file.pdf');
        // The second file arrives: the tool starts a new screen on the same path.
        showToolScreen(newToolScreen(path));
        await job.finish();
        assert.deepEqual(browser.results, [], `${path}: the first file's result is not announced`);
        assert.deepEqual(browser.downloads, [], `${path}: and not saved`);

        // A job on the screen that is showing still delivers.
        const second = newToolScreen(path);
        showToolScreen(second);
        const current = startSlowJob(second, 'second-file.pdf');
        await current.finish();
        assert.deepEqual(browser.results.map((record) => record.filename), ['second-file.pdf'], path);
      } finally {
        browser.restore();
      }
    }
  });
}

test('a job whose tool was left for another screen still delivers, as before', async () => {
  const browser = installBrowser('/rotate');
  try {
    const rotate = newToolScreen('/rotate');
    showToolScreen(rotate);
    const job = startSlowJob(rotate, 'rotated.pdf');
    showToolScreen(newToolScreen('/'));
    await job.finish();
    assert.deepEqual(browser.results.map((record) => record.filename), ['rotated.pdf']);
    assert.equal(replacedOnItsTool(outputScreen(browser.results[0])), false);
  } finally {
    browser.restore();
  }
});

// Leaving the tool and coming back makes a new screen there: the job that was left now belongs to a
// screen that no longer shows, so its result is not delivered to the new one either.
test('a job left for Home is dropped once the person opens the same tool again', async () => {
  const browser = installBrowser('/rotate');
  try {
    const rotate = newToolScreen('/rotate');
    showToolScreen(rotate);
    const job = startSlowJob(rotate, 'rotated.pdf');
    showToolScreen(newToolScreen('/'));
    showToolScreen(newToolScreen('/rotate'));
    await job.finish();
    assert.deepEqual(browser.results, []);
    assert.deepEqual(browser.downloads, []);
  } finally {
    browser.restore();
  }
});

test('the result strip shows a finished result, keeps a replaced screen\'s unsaved one as earlier, or drops it', () => {
  const nothing = { stripHoldsResult: false, saveFailed: false, keptNowhere: false };
  const rotate = newToolScreen('/rotate');
  showToolScreen(rotate);
  assert.equal(placeFinishedResult(rotate, nothing), 'show', 'the screen showing');
  assert.equal(placeFinishedResult(undefined, nothing), 'show', 'a result delivered without a screen');
  showToolScreen(newToolScreen('/'));
  assert.equal(placeFinishedResult(rotate, { ...nothing, stripHoldsResult: true }), 'show', 'a tool that was left');
  showToolScreen(newToolScreen('/rotate'));
  assert.equal(placeFinishedResult(rotate, nothing), 'drop', 'saved or kept elsewhere: the new file\'s screen does not show it');
  assert.equal(placeFinishedResult(rotate, { ...nothing, saveFailed: true }), 'earlier', 'a failed save is not lost');
  assert.equal(placeFinishedResult(rotate, { ...nothing, keptNowhere: true }), 'earlier', 'nor a result kept nowhere');
  assert.equal(placeFinishedResult(rotate, { stripHoldsResult: true, saveFailed: true, keptNowhere: true }), 'drop', 'the strip keeps what it holds');
});

// Android writes a large result for a while after downloadBlob returns. If a second file arrives
// during the write, the finished save must not be announced as the new file's result.
test('Android: a save that finishes after a second file arrives is the earlier file\'s result', async () => {
  const browser = installBrowser('/watermark', { keepLocalHistory: false, autoDownload: true });
  const write = deferred();
  const uninstall = installOutputDeliveryHandler(async () => {
    await write.promise;
    return { externallyExported: true };
  });
  try {
    const first = newToolScreen('/watermark');
    showToolScreen(first);
    // Any tool: this one does not pass its screen, so the screen showing at delivery is used.
    downloadBlob(new Blob([new Uint8Array([1, 2, 3])], { type: 'application/pdf' }), 'first-file.pdf');
    showToolScreen(newToolScreen('/watermark'));
    write.resolve();
    await settle();
    assert.equal(browser.results.length, 1, 'the completed save is still reported');
    const [record] = browser.results;
    assert.equal(record.filename, 'first-file.pdf');
    assert.equal(record.externallyExported, true, 'and its file was saved');
    assert.equal(replacedOnItsTool(outputScreen(record)), true, 'the result strip can tell it is not the new file\'s');
  } finally {
    uninstall();
    browser.restore();
  }
});

test('each of the ten tools passes the screen it runs on, and the strip keeps a replaced screen\'s result as earlier', () => {
  // Sign and Edit stop their own work for a new file; they pass the screen too, for the Android save.
  // Make Fillable kept running like the ten; the others delivered a job left for Home on the same
  // tool's next screen (tool → Home → the tool again).
  const others = {
    '/sign': 'SignPDF', '/edit': 'EditPDF', '/make-fillable': 'MakeFillable', '/image-to-pdf': 'ImageToPDF',
    '/scan': 'MakePDF', '/batch': 'BatchPDF', '/pdf-to-jpg': 'PDFToImage', '/ocr': 'OCRPDF', 'Remove metadata, Crop, Header & Footer, Remove blank pages, Extract images': 'PdfAdvancedTools',
  };
  for (const [path, file] of Object.entries({ ...toolFiles, ...others })) {
    const source = read(`components/Tools/${file}.tsx`);
    assert.match(source, /const screen = useToolScreen\(\);/, path);
    // A saved picture tapped in Extract Images is saved by the person on the screen showing.
    const calls = (source.match(/(?:downloadBlob|downloadBytes|deliverBlob)\([\s\S]*?\);/g) ?? [])
      .filter((call) => !call.startsWith('downloadBlob(image.blob,'));
    assert.ok(calls.length > 0, `${path} delivers its result`);
    for (const call of calls) assert.match(call, /\{ (?:operationId, )?screen \}/, `${path}: ${call}`);
  }
  // PDF to JPG packs its ZIP after its last cancel check, and deliverBlob does not drop a replaced
  // screen's result as downloadBlob does: saveResult stops first, and every result goes through it
  // (13 Dec review).
  const pdfToImage = read('components/Tools/PDFToImage.tsx');
  assert.match(pdfToImage, /const saveResult = async \(blob: Blob, name: string, mimeType\?: string\) => \{(?:\s*\/\/[^\n]*\n)*\s*if \(replacedOnItsTool\(screen\)\) return;[^]*?await deliverBlob\(blob, name, mimeType, \{ screen \}\);/);
  assert.equal(pdfToImage.match(/deliverBlob\(/g)?.length, 1, 'PDF to JPG delivers only through saveResult');
  const app = read('App.tsx');
  assert.match(app, /<ToolScreenContext\.Provider value=\{screen\}>\s*<div key=\{screenKey\}/);
  // One id per screen: state set while rendering, so an abandoned render's id is dropped with it.
  assert.match(app, /if \(shownScreen\.key !== screenKey\) \{\s*shownScreen = \{ key: screenKey, screen: newToolScreen\(location\.pathname\) \};\s*setShownScreen\(shownScreen\);/);
  const strip = read('components/UI/OutputCenter.tsx');
  assert.match(strip, /const placement = placeFinishedResult\(outputScreen\(next\), \{/);
  assert.match(strip, /if \(placement === 'drop'\) return;\s*const earlier = placement === 'earlier';/);
  assert.match(strip, /setStale\(earlier\);/);
  assert.match(strip, /if \(earlierRef\.current\?\.id === recordId\) \{ setStale\(true\); return; \}/);
  // An earlier result that lands as the new screen opens is not cleared with the screen's results,
  // and later screens treat it as any other result.
  assert.match(strip, /earlierRef\.current = earlier \? \{ id: next\.id, screenId: shownToolScreen\(\)\.id \} : null;/);
  assert.match(strip, /const landedHere = Boolean\(earlier && earlier\.screenId === shownToolScreen\(\)\.id\);\s*setRecord\(current => keep \|\| \(landedHere && current\?\.id === earlier\?\.id\) \? current : null\);/);
  // A saved result of a replaced screen, about to give way, does not keep out an unsaved earlier one.
  assert.match(strip, /stripHoldsResult: Boolean\(recordRef\.current\) && !\(\s*replacedOnItsTool\(outputScreen\(recordRef\.current!\)\) && !recordRef\.current!\.deliveryIssue && !unsavedRef\.current\s*\),/);
  // The status message of the new file's screen is not handed to the earlier file's result.
  assert.match(read('components/UI/StatusToast.tsx'), /const onOutput = \(event: Event\) => \{\s*\/\/[^\n]*\n\s*\/\/[^\n]*\n\s*if \(replacedOnItsTool\(outputScreen\(\(event as CustomEvent<OutputReadyRecord>\)\.detail\)\)\) return;/);
});
