import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as core from '../../services/i18n/core.ts';
import * as errors from '../../services/i18n/errors.ts';
import * as format from '../../components/UI/format.ts';
import english from '../../services/i18n/en-US.ts';
import { later, openScreen } from './screenHarness.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const source = readFileSync(resolve(root, 'components/Tools/PDFToImage.tsx'), 'utf8');
const between = (start: string, end: string) => {
  const from = source.indexOf(start);
  assert.ok(from > -1, `missing ${start}`);
  const to = source.indexOf(end, from + start.length);
  assert.ok(to > from, `missing ${end} after ${start}`);
  return source.slice(from, to);
};

/** PDF to Image with a file of `pages` pages and `stored` pictures, whose save waits for the test. */
const pdfToImage = async (pages: number, stored = 0) => {
  const delivery = later();
  const saved: string[] = [];
  const images = Array.from({ length: stored }, (_, index) => ({
    id: String(index), extension: 'png', pageNumbers: [1], objectUrl: 'blob:x', blob: new Blob(['p'], { type: 'image/png' }),
  }));
  const screen = openScreen('components/Tools/PDFToImage.tsx', 'PDFToImage', {
    core, errors, format,
    uuid: { v4: () => '1' },
    pdfShared: { isPdfFile: () => true, deliverBlob: (_: Blob, name: string) => { saved.push(name); return delivery.promise; }, revokeObjectUrls: () => undefined },
    pdfLazy: {
      loadPDFDocument: async () => ({ numPages: pages, getPage: async () => ({ getViewport: () => ({ width: 100, height: 100 }) }) }),
      extractEmbeddedImagesFromPDF: async () => images,
      renderPageAsImage: async () => ({ width: 100, height: 100, sizeBytes: 10, objectUrl: 'blob:x' }),
      renderPdfPageToBlob: async () => ({ blob: new Blob(['p']) }),
      loadJSZip: async () => class { file() {} async generateAsync() { return new Blob(['zip']); } },
    },
    mapWithConcurrency: 'services/mapWithConcurrency.ts',
    pixelPool: { pixelJobsAtOnce: () => 2 },
    storedZip: { storedZip: async () => new Blob(['zip']) },
    androidParity: {
      resolveOptionalPageSelection: () => Array.from({ length: pages }, (_, index) => index),
      imageExportExtension: () => 'jpg', imageExportRenderScale: () => 1, imageExportPageFileName: (index: number) => `${index}.jpg`,
      DEFAULT_IMAGE_EXPORT_QUALITY: 85, DEFAULT_IMAGE_EXPORT_SCALE: 1.2, MIN_IMAGE_EXPORT_QUALITY: 40, MIN_IMAGE_EXPORT_SCALE: 1, MAX_IMAGE_EXPORT_SCALE: 3,
    },
    workspace: { shouldWarnForBytes: () => false },
    toolScreenSession: { replacedOnItsTool: () => false },
    usePanZoom: { usePanZoom: () => ({}), ZOOM_GLIDE: '' },
    parts: { useAnnouncer: () => [null, () => undefined] },
    values: 'components/Tool/values.ts',
  });
  screen.open();
  screen.one('FileUpload').onFilesSelected([new File(['%PDF-1.7'], 'a.pdf', { type: 'application/pdf' })]);
  await screen.settle();
  const status = () => screen.one('StatusToast').status;
  const storedPictures = async () => { screen.one('ChoiceRow').onChange('embedded-images'); await screen.settle(2); };
  const press = async () => { screen.one('ToolScreen').onRun(); await screen.settle(); };
  return { screen, delivery, saved, status, storedPictures, press };
};

// CNV-19: "Done!" showed and Convert came back while a zip was still being written for up to 80 s.
for (const [result, pages, stored] of [
  ['one page', 1, 0], ['a ZIP of pages', 2, 0], ['one stored picture', 1, 1], ['a ZIP of stored pictures', 1, 2],
] as const) {
  test(`PDF to Image stays busy until ${result} is written, then says Done`, async () => {
    const { screen, delivery, saved, status, storedPictures, press } = await pdfToImage(pages, stored);
    if (stored) await storedPictures();
    await press();
    assert.equal(saved.length, 1);
    assert.equal(status().isProcessing, true);
    assert.equal(status().message, english['pdfto-image.saving.23e392']);
    assert.equal(screen.one('ToolScreen').runDisabled, true);
    delivery.resolve();
    await screen.settle();
    assert.equal(status().isProcessing, false);
    assert.equal(status().message, english['pdfto-image.done.b4e19e']);
  });
}

test('a picture cannot be downloaded again while a save is running', async () => {
  const { screen, storedPictures, press } = await pdfToImage(1, 2);
  await storedPictures();
  const downloads = () => screen.all('button').filter((button) => screen.text(button).includes(english['output-center.download.9ce5b1']));
  assert.equal(downloads().length, 2);
  assert.ok(downloads().every((button) => !button.props.disabled));
  await press();
  assert.ok(downloads().every((button) => button.props.disabled));
});

// On Android the save refuses a result over 256 MB; the screen said only "Embedded image export failed".
test('a ZIP of stored pictures too big to save says so', async () => {
  const { screen, delivery, status, storedPictures, press } = await pdfToImage(1, 2);
  await storedPictures();
  await press();
  delivery.reject(new errors.LocalizedError('error.outputTooLarge', { v0: '300', v1: '256' }));
  await screen.settle();
  assert.match(status().error, /too big to save: 300 MB/);
});

// NAV-39: a page taller than its box showed only its blank middle. No browser check measures it.
test('the PDF to Image preview does not show only the middle of the page', () => {
  const preview = between('const PageImagePreview', 'export const PDFToImage');
  assert.match(preview, /max-h-full max-w-full /);
  assert.doesNotMatch(preview, /max-h-\[\d+[a-z]*\]/);
});
