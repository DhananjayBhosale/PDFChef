import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { createRenderPause, withRenderPaused, type RenderPause } from '../../services/renderPause.ts';
import { copyPagesWithForms } from '../../services/pdfPageCopy.ts';

// Speed item 11: Split's thumbnails stop drawing while a split runs, then carry on, however the
// split ends. PDF.js cannot draw under node, so the drawing loop here has the shape of
// getPdfPagePreviews' loop (wait, then draw one page, then yield), and the last test pins the real
// loop and the Split screen to the same calls.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');
const tick = () => new Promise<void>((done) => setImmediate(done));

const drawThumbnails = async (pages: number, drawn: number[], pause?: RenderPause, signal?: AbortSignal) => {
  for (let index = 0; index < pages; index += 1) {
    signal?.throwIfAborted();
    await pause?.wait(signal);
    drawn.push(index);
    await tick();
  }
};

/** A split that runs for `steps` turns of the event loop, then ends the way `end` says. */
const fakeSplit = (steps: number, end: 'done' | 'cancelled' | 'failed', controller = new AbortController()) => async () => {
  for (let step = 0; step < steps; step += 1) {
    // Cancel pressed halfway: the split stops at its next checkpoint, as the real ones do.
    if (end === 'cancelled' && step === Math.floor(steps / 2)) controller.abort(new DOMException('Cancelled', 'AbortError'));
    controller.signal.throwIfAborted();
    await tick();
  }
  if (end === 'failed') throw new Error('the split failed');
  return 'parts';
};

for (const end of ['done', 'cancelled', 'failed'] as const) {
  test(`thumbnails stop while a split runs and carry on after it is ${end}`, async () => {
    const pause = createRenderPause();
    const drawn: number[] = [];
    const drawing = drawThumbnails(40, drawn, pause);
    for (let i = 0; i < 5; i += 1) await tick();
    const before = drawn.length;
    assert.ok(before > 0 && before < 40, `${before} drawn before the split`);

    let duringSplit = -1;
    const split = withRenderPaused(pause, async () => {
      try {
        return await fakeSplit(30, end)();
      } finally {
        duringSplit = drawn.length - before;
      }
    });
    if (end === 'done') assert.equal(await split, 'parts');
    else await assert.rejects(split);
    // At most the page already being drawn when the split started finishes; nothing after it.
    assert.ok(duringSplit <= 1, `${duringSplit} pages drawn during the split`);
    assert.equal(pause.held, false);
    await drawing;
    assert.deepEqual(drawn, Array.from({ length: 40 }, (_, index) => index), 'every page, once, in order');
  });
}

// Only the stand-in loop is aborted here. In getPdfPagePreviews the wait sits inside the try whose
// catch revokes the drawn pages and whose finally closes the document; that is read, not tested.
test('a held pause still lets a cancelled preview batch stop, and holds stack', async () => {
  const pause = createRenderPause();
  const outer = pause.hold();
  const inner = pause.hold();
  const controller = new AbortController();
  const drawn: number[] = [];
  const drawing = drawThumbnails(10, drawn, pause, controller.signal);
  await tick();
  controller.abort(new DOMException('Changed file', 'AbortError'));
  await assert.rejects(drawing, { name: 'AbortError' });
  assert.equal(drawn.length, 0);
  inner();
  inner();
  assert.equal(pause.held, true, 'calling one hold\'s release twice does not release another hold');
  outer();
  assert.equal(pause.held, false);
  await pause.wait();
});

// What this shows: the stand-in drawing loop gets no turns while a real pdf-lib split holds the
// pause. It is not a time or memory figure: the stand-in draws nothing and allocates nothing.
test('500-page split: stand-in draw turns while it runs, without and with the pause', async (t) => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let page = 1; page <= 500; page += 1) doc.addPage([595, 842]).drawText(`Page ${page}`, { x: 50, y: 780, size: 12, font });
  const source = await PDFDocument.load(await doc.save());
  // One page per part: a pdf-lib copy and save per part, yielding between parts (the real split
  // also strips unused objects, zips, and yields with setTimeout).
  const split = async () => {
    for (let index = 0; index < 500; index += 1) {
      const part = await PDFDocument.create();
      (await copyPagesWithForms(part, source, [index])).forEach((page) => part.addPage(page));
      await part.save();
      await tick();
    }
  };
  const drawsDuringSplit = async (pause?: RenderPause) => {
    const drawn: number[] = [];
    const controller = new AbortController();
    const drawing = drawThumbnails(500, drawn, pause, controller.signal).catch(() => undefined);
    await tick();
    const start = drawn.length;
    let during = 0;
    const measured = async () => { await split(); during = drawn.length - start; };
    if (pause) await withRenderPaused(pause, measured);
    else await measured();
    controller.abort();
    await drawing;
    return during;
  };
  const without = await drawsDuringSplit();
  const withPause = await drawsDuringSplit(createRenderPause());
  t.diagnostic(`stand-in draw turns during a 500-page split: ${without} without the pause, ${withPause} with it`);
  assert.ok(without >= 400, `${without} draws without the pause`);
  assert.ok(withPause <= 1, `${withPause} draws with the pause`);
});

test('the real preview loop and the Split screen use the pause', () => {
  const browser = read('services/pdfBrowser.ts');
  // The batch waits before it opens the file, and between groups of pages before it asks for the next.
  assert.match(browser, /options\?\.signal\?\.throwIfAborted\(\);\s*\/\/[^\n]*\n\s*await options\?\.pause\?\.wait\(options\.signal\);\s*\/\/[^\n]*\n[^\n]*\n\s*const pdf = await loadDisposablePDFDocument\(file\);/);
  assert.match(browser, /options\?\.signal\?\.throwIfAborted\(\);\s*await options\?\.pause\?\.wait\(options\.signal\);\s*const end = /);
  const split = read('components/Tools/SplitPDF.tsx');
  assert.match(split, /const \[previewPause\] = useState\(createRenderPause\);/);
  // Both preview batches (the first one and the sharper redraw) wait on it.
  assert.equal(split.match(/pause: previewPause/g)?.length, 2);
  // Both kinds of split run inside it, so it lets go when the split is done, cancelled or failed.
  assert.match(split, /await withRenderPaused\(previewPause, \(\) => mode === 'pageCount'\s*\? splitPDFByPagesPerFile\([\s\S]*?: splitPDFByMaximumSize\([\s\S]*?keepParts,\s*\)\);/);
});

// PDF.js draws one step of a page per screen frame; pages drawn one at a time took one frame each.
test('the preview loop draws a small group of pages at once and waits for all of them', () => {
  const browser = read('services/pdfBrowser.ts');
  assert.match(browser, /const PREVIEW_GROUP = 4;/);
  assert.match(browser, /const group = await Promise\.allSettled\(Array\.from\(\{ length: end - start \}, \(_, offset\) => drawPage\(start \+ offset\)\)\);/);
});
