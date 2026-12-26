import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openScreen } from './screenHarness.ts';

// Previews show only what they can stand behind.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

// The preview needs a real browser to draw, so the two ends of the number are read here.
test('the Compress preview does not show a file size it cannot stand behind', () => {
  assert.match(read('services/pdfBrowser.ts'), /metrics: \{ estimatedTotalSize: 0 \}/);
  assert.match(read('components/Tools/ReadabilityPreview.tsx'), /setSizeEstimate\(result\.metrics\.estimatedTotalSize > 0 \?/);
});

const preview = async (render: (file: File) => Promise<string>) => {
  const screen = openScreen('components/Tool/FilePreview.tsx', 'FilePreview');
  screen.open({ file: new File(['x'], 'talk.pptx'), render });
  await screen.settle();
  return screen;
};

test('a file that is not a PDF shows the picture its tool draws, or its card when that fails', async () => {
  const slide = await preview(async () => 'blob:first-slide');
  assert.equal(slide.one('img').src, 'blob:first-slide');
  assert.equal(slide.all('FileCard').length, 0);
  const broken = await preview(async () => { throw new Error('damaged'); });
  assert.equal(broken.all('img').length, 0);
  assert.equal(broken.one('FileCard').name, 'talk.pptx');
});

test('PowerPoint to PDF shows the first slide', async () => {
  const drawn: File[] = [];
  const screen = openScreen('components/Tools/PowerPointToPDF.tsx', 'PowerPointToPDF', {
    officeDocument: { renderPptxFirstSlide: async (file: File) => { drawn.push(file); return 'blob:first-slide'; } },
    useConverterRun: { useConverterRun: () => ({ file: null, status: {}, run() {}, fail() {}, chooseChecked() {} }) },
  });
  screen.open();
  const file = new File(['x'], 'talk.pptx');
  assert.equal(await screen.one('ConverterScreen').renderPreview(file), 'blob:first-slide');
  assert.deepEqual(drawn, [file]);
});
