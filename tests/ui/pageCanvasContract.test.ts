import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// The black form page on Android (fix round 2 Dec 2026, item 1): the emulator's GPU canvas lost
// a page's white background outside the area later drawing touched. Every PDF page is drawn on
// the software canvas from services/pageCanvas.ts, and a saved page gets white behind it.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const sources = (folder: string): string[] => readdirSync(join(root, folder), { withFileTypes: true }).flatMap((entry) =>
  entry.isDirectory() ? sources(join(folder, entry.name)) : /\.tsx?$/.test(entry.name) ? [join(folder, entry.name)] : []);

test('every PDF page is drawn on the shared software canvas', () => {
  const drawing = ['components', 'services', 'hooks', 'lib'].flatMap(sources)
    .filter((path) => readFileSync(join(root, path), 'utf8').includes('canvasContext'));
  assert.ok(drawing.length >= 7, `files that draw pages: ${drawing.join(', ')}`);
  for (const path of drawing) {
    const source = readFileSync(join(root, path), 'utf8');
    assert.match(source, /pageCanvasContext\(/, `${relative(root, join(root, path))} draws a page without pageCanvasContext`);
  }
  const helper = readFileSync(join(root, 'services/pageCanvas.ts'), 'utf8');
  assert.match(helper, /getContext\('2d', \{ alpha, willReadFrequently: true \}\)/);
});

test('a page saved as a picture has white behind it', () => {
  const browser = readFileSync(join(root, 'services/pdfBrowser.ts'), 'utf8');
  // renderPageToBlob (thumbnails, PDF to Image, Compress with text off, OCR) and renderPdfPagePixels (Detect fields).
  assert.match(browser, /await renderTask\.promise;\s*signal\?\.throwIfAborted\(\);\s*whiteBehind\(context\);/);
  assert.match(browser, /export const renderPdfPagePixels[\s\S]*?whiteBehind\(context\);/);
  assert.match(readFileSync(join(root, 'components/Tool/SharpPageLayer.tsx'), 'utf8'), /pageCanvasContext\(canvas, \{ alpha: false \}\)/);
});
