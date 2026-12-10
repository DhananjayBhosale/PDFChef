import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { MAX_EXPORT_CANVAS_PIXELS, MAX_EXPORT_CANVAS_SIDE, exportCanvasScale } from '../../services/pdfPageGeometry.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
/** A page as PDF.js measures it at scale 1 (/UserUnit included). */
const page = (width: number, height: number) => ({ getViewport: ({ scale }: { scale: number }) => ({ width: width * scale, height: height * scale }) });
const drawn = (width: number, height: number, scale: number) => {
  const used = exportCanvasScale(page(width, height), scale);
  return { width: Math.floor(width * used), height: Math.floor(height * used), used };
};

// Fuzz corpus, Dec 2026: PDF to JPG on a 200,000 pt page (and on a 14,400 pt page with /UserUnit 75,
// 1,080,000 pt as PDF.js measures it) asked for a canvas 150,000 px or more across, and the export
// failed with "Canvas export failed". PDF.js opens and shows both pages. Batch's page images and
// Compress's page redraw used the same renderer with no limit.
test('a page far larger than paper is exported at the largest size a browser can draw', () => {
  for (const [width, height] of [[200_000, 200_000], [1_080_000, 1_080_000], [200_000, 300], [14_400, 14_400], [2384, 3370]]) {
    for (const scale of [0.75, 1, 1.5, 4]) {
      const out = drawn(width, height, scale);
      assert.ok(out.width * out.height <= MAX_EXPORT_CANVAS_PIXELS, `${width}x${height} at ${scale}: ${out.width}x${out.height}`);
      assert.ok(Math.max(out.width, out.height) <= MAX_EXPORT_CANVAS_SIDE, `${width}x${height} at ${scale}: ${out.width}x${out.height}`);
      assert.ok(out.width >= 1 && out.height >= 1);
    }
  }
  // As large as allowed, not a thumbnail.
  assert.equal(drawn(200_000, 200_000, 1).width, 4096);
});

test('paper-sized pages keep their scale, and the export renderer uses the limit', () => {
  for (const [width, height] of [[595, 842], [842, 595], [612, 792], [842, 1191], [72, 72]]) {
    for (const scale of [0.75, 1, 1.5, 2.4, 3]) assert.equal(drawn(width, height, scale).used, scale, `${width}x${height} at ${scale}`);
  }
  assert.equal(exportCanvasScale(page(0, 0), 2), 2, 'a page with no size is left to PDF.js');
  const browser = readFileSync(resolve(root, 'services/pdfBrowser.ts'), 'utf8');
  const renderer = browser.slice(browser.indexOf('const renderPageToBlob = async'), browser.indexOf('const canvas', browser.indexOf('const renderPageToBlob = async')));
  assert.match(renderer, /page\.getViewport\(\{ scale: exportCanvasScale\(page, scale\) \}\)/);
});
