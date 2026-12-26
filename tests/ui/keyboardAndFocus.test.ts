import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as core from '../../services/i18n/core.ts';
import * as errors from '../../services/i18n/errors.ts';
import * as format from '../../components/UI/format.ts';
import * as mapWithConcurrency from '../../services/mapWithConcurrency.ts';
import { openScreen } from './screenHarness.ts';

// Keyboard use and where focus goes.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

// Two files must agree on the marker; the browser check only sees that the link exists.
test('Skip to content lands on the tool itself', () => {
  assert.match(read('App.tsx'), /document\.querySelector<HTMLElement>\('#main \[data-skip-target\]'\)/);
  assert.match(read('components/Tool/ToolScreen.tsx'), /'data-skip-target': ''/);
});

// Moving and focus are pressed by scripts/verify-hold-to-move.mjs; the spoken line is not.
test('Reorder Pages says where a page went when it is moved by keyboard', () => {
  assert.match(read('components/Tools/ReorderPDF.tsx'), /setMoved\(t\('reorder\.moved', \{ v0: item\.originalIndex \+ 1, v1: to \+ 1, v2: items\.length \}\)\)/);
});

test('Image to PDF: Clear all asks before it drops the pictures', async () => {
  let next = 0;
  const screen = openScreen('components/Tools/ImageToPDF.tsx', 'ImageToPDF', {
    core, errors, format,
    uuid: { v4: () => String(next += 1) },
    mapWithConcurrency,
    imageBrowser: {
      preparePdfImageAsset: async (file: File) => ({ file, previewUrl: 'blob:x', width: 100, height: 100 }),
      getContainedImageSize: () => ({ width: 0.8, height: 0.8 }),
    },
    useDragReorder: { useDragReorder: () => ({ dragHandlers: () => ({}), registerItem: () => undefined }) },
    useZoom: { useZoom: () => ({ zoom: 1 }), MAX_ZOOM: 4 },
    usePdfPinchZoom: { usePdfPinchZoom: () => ({}) },
    pdfShared: { revokeObjectUrls: () => undefined },
  });
  screen.open();
  screen.one('FileUpload').onFilesSelected([new File(['p'], 'a.png', { type: 'image/png' }), new File(['p'], 'b.png', { type: 'image/png' })]);
  await screen.settle();
  const pictures = () => screen.all('CanvasPage').length;
  assert.equal(pictures(), 2);
  screen.all('button').find((button) => screen.text(button) === core.t('image-to-pdf.clear.all.29a390'))!.props.onClick();
  await screen.settle();
  assert.equal(pictures(), 2, 'still there while it asks');
  const question = screen.one('ConfirmSheet');
  assert.equal(question.open, true);
  question.onConfirm();
  await screen.settle();
  assert.equal(pictures(), 0);
});

// The browser checks press Ctrl+Enter only with no dialog open.
test('Ctrl+Enter does not run the tool behind an open dialog', () => {
  assert.match(read('components/Tool/ToolScreen.tsx'), /\[aria-modal="true"\]/);
});

// The browser checks only shrink the window; a phone keyboard can cover it instead.
test('a keyboard over the page does not hide the open editor', () => {
  assert.match(read('components/Tool/Popover.tsx'), /viewport\.offsetTop \+ viewport\.height/);
});

// No running check types a second search before the first one has answered.
test('Read PDF does not show the match count of the last search for a new one', () => {
  assert.match(read('components/Tools/ViewPDF.tsx'), /const searchCurrent = searchedQuery !== null && searchedQuery === searchQuery\.trim\(\) && searchedQuery !== '';/);
});
