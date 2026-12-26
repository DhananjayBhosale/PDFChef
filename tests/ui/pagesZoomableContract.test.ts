import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

// Pass 5, the owner: "PDFs are always zoomable". The apps' WebView never zooms the screen, so every
// place that shows a PDF page needs the app's own way to enlarge it (REVIEW.md section 2a).

test('a first-page preview opens the large preview: a tap, its eye, or two fingers', () => {
  const preview = read('components/Tool/FilePreview.tsx');
  assert.match(preview, /className="tk-filepreview-page tk-filepreview-open"/);
  assert.match(preview, /onClick=\{\(\) => setLarge\(true\)\}/);
  assert.match(preview, /usePinchToOpen/);
  assert.match(preview, /<PDFPreviewModal/);
});

test('every page grid gives each page Reorder\'s eye, and two fingers open the page under them', () => {
  const tools: Array<[string, RegExp]> = [
    ['components/Tools/SplitPDF.tsx', /<PageGrid/],
    ['components/Tools/DeletePages.tsx', /<PageGrid/],
    ['components/Tools/ExtractPages.tsx', /<PageGrid/],
    ['components/Tools/RotatePDF.tsx', /<PageGrid/],
    ['components/Tools/PdfAdvancedTools.tsx', /<PageGrid/],
  ];
  for (const [path, grid] of tools) {
    const source = read(path);
    assert.match(source, grid, path);
    assert.match(source, /usePagePreview\(/, path);
    assert.match(source, /gestureRef=\{preview\.pinchRef\}/, path);
    assert.match(source, /data-peek-page=\{index\}/, path);
    assert.match(source, /\{preview\.peek\(index\)\}/, path);
    assert.match(source, /\{preview\.modal\}/, path);
  }
});

test('Extract Text page cards, and Merge and Batch rows, open their page large', () => {
  const ocr = read('components/Tools/OCRPDF.tsx');
  assert.match(ocr, /ref=\{pagePreview\.pinchRef\}/);
  assert.match(ocr, /pagePreview\.peek\(page\.pageNumber - 1\)/);
  const row = read('components/Tool/QueueRow.tsx');
  assert.match(row, /<PeekButton page=\{1\} label=\{t\('queue-row\.preview\.file'/);
  assert.match(row, /\{preview\.modal\}/);
});

// verify-crop-frame.mjs has no second finger.
test('pinching on the crop frame does not drag its edge', () => {
  assert.match(read('components/Tool/CropFrame.tsx'), /onPointerDownCapture=\{cancelOnSecondFinger\}/);
});

// No browser check puts a second finger on the page.
test('pinching the Make Fillable page does not draw a field', () => {
  assert.match(read('components/Tools/MakeFillable.tsx'), /if \(!event\.isPrimary\) \{ dragStart\.current = null; return; \}/);
});

test('the moved-page previews pinch about the fingers through the reader\'s gesture code', () => {
  const hook = read('hooks/usePanZoom.ts');
  assert.match(hook, /usePdfPinchZoom\(\{ zoom, setZoom: setExactZoom, min, max, zoomAt: gestureZoomAt \}\)/);
  assert.match(hook, /pdfButtonZoomAnchor/);
  for (const path of ['components/UI/PDFPreviewModal.tsx', 'components/Tools/PDFToImage.tsx', 'components/Tools/ComparePDF.tsx']) {
    assert.match(read(path), /usePanZoom\(/, path);
  }
  assert.match(read('components/Tools/ImageToPDF.tsx'), /usePdfPinchZoom\(/);
});

test('Create PDF photos, Compare panes, Watermark, Page Numbers, Reorder and queue rows open large', () => {
  const make = read('components/Tools/MakePDF.tsx');
  assert.match(make, /gestureRef=\{photoPinchRef\}/);
  assert.match(make, /<PeekButton page=\{index \+ 1\} onOpen=\{\(\) => openPhoto\(index\)\} \/>/);
  assert.match(make, /<PDFPreviewModal file=\{largePhoto\.file\} image=\{largePhoto\.url\}/);
  const compare = read('components/Tools/ComparePDF.tsx');
  assert.match(compare, /usePanZoom\(\{ max: MAX_ZOOM \}\)/);
  assert.match(compare, /onOpen=\{\(\) => entry\.large\.open\(pageIndex\)\}/);
  assert.match(compare, /\{!wide && summary\}/);
  assert.match(read('components/Tools/WatermarkPDF.tsx'), /<div ref=\{previewPinchRef\} className="tk-pinchbox">/);
  assert.match(read('components/Tools/PageNumbersPDF.tsx'), /<div ref=\{previewPinchRef\} className="tk-pinchbox">/);
  const reorder = read('components/Tools/ReorderPDF.tsx');
  assert.match(reorder, /if \(draggingRef\.current\) return;/);
  assert.equal((reorder.match(/data-peek-page=\{item\.originalIndex\}/g) ?? []).length, 2);
  assert.match(read('components/Tool/QueueRow.tsx'), /<div ref=\{attachMain\} className="tk-qrow-main" data-peek-page="0">/);
});
