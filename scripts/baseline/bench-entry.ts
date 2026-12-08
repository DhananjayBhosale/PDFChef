// Loaded by scripts/baseline/operations.mjs through the Vite dev server (it imports TypeScript
// sources). Each operation calls the same service functions the tool screens call, with the
// tools' default settings, on a File the driver hands in.
import * as pdf from '../../services/pdfService';
import { convertPDFToDocx } from '../../services/docxExport';
import {
  DEFAULT_IMAGE_EXPORT_QUALITY,
  DEFAULT_IMAGE_EXPORT_SCALE,
  imageExportRenderScale,
} from '../../services/androidParity';

export interface OperationResult {
  outputBytes?: number;
  detail?: Record<string, unknown>;
}

type Operation = (file: File, second: File) => Promise<OperationResult>;

const revokeAll = (urls: string[]) => urls.forEach((url) => URL.revokeObjectURL(url));

export const operations: Record<string, Operation> = {
  /** PDF.js opens the file (what every preview starts with). */
  'open.pdfjs': async (file) => {
    const doc = await pdf.loadDisposablePDFDocument(file);
    const pages = doc.numPages;
    await doc.destroy();
    return { detail: { pages } };
  },
  /** pdf-lib parses the file (what every editing operation starts with). */
  'open.pdflib': async (file) => ({ detail: { pages: await pdf.getPDFPageCount(file) } }),
  /** Grid tools (Rotate, Delete, Reorder, Split) draw every page at 0.3x first. */
  'thumbnails.all': async (file) => {
    const urls = await pdf.getPdfPagePreviews(file, { scale: 0.3 });
    const count = urls.length;
    revokeAll(urls);
    return { detail: { pages: count } };
  },
  'render.page1.2x': async (file) => {
    const doc = await pdf.loadDisposablePDFDocument(file);
    const image = await pdf.renderPageAsImage(doc, 0, { format: 'image/jpeg', quality: 0.92, scale: 2 });
    URL.revokeObjectURL(image.objectUrl);
    await doc.destroy();
    return { outputBytes: image.sizeBytes, detail: { width: image.width, height: image.height } };
  },
  'merge.two': async (file, second) => ({ outputBytes: (await pdf.mergePDFs([file, second])).length }),
  'split.everyPage': async (file) => {
    const result = await pdf.splitPDFByPagesPerFile(file, 1);
    return { outputBytes: result.blob.size, detail: { parts: result.partCount } };
  },
  'rotate.all90': async (file) => ({ outputBytes: (await pdf.rotatePDF(file, 90)).length }),
  'compress.recommended': async (file) => {
    const result = await pdf.compressPDFAdaptive(file, 'recommended', () => {});
    return { outputBytes: result.meta.compressedSize, detail: { status: result.status, strategy: result.meta.strategyUsed } };
  },
  'watermark.text': async (file) => ({
    outputBytes: (await pdf.addWatermarkToPDF(file, { text: 'CONFIDENTIAL', size: 48, opacity: 0.3, rotation: 45, color: '#d9480f' })).length,
  }),
  'pageNumbers': async (file) => {
    const pages = await pdf.getPDFPageCount(file);
    const bytes = await pdf.addPageNumbersToPDF(file, {
      format: '{n} / {total}', fontSize: 12, xPercent: 0.5, yPercent: 0.04, startPage: 1, endPage: pages,
    });
    return { outputBytes: bytes.length };
  },
  'protect.aes128': async (file) => ({ outputBytes: (await pdf.protectPDF(file, 'baseline-pass')).length }),
  'extractText': async (file) => ({ detail: { chars: (await pdf.extractTextFromPDF(file)).length } }),
  'pdfToWord': async (file) => ({ outputBytes: (await convertPDFToDocx(file)).size }),
  /** PDF to Image with its default settings (JPEG 85%, 1.2x), every page, into one ZIP. */
  'pdfToImages.zip': async (file) => {
    const doc = await pdf.loadDisposablePDFDocument(file);
    const JSZip = (await import('jszip')).default;
    const zip = new JSZip();
    for (let i = 0; i < doc.numPages; i += 1) {
      const page = await doc.getPage(i + 1);
      const viewport = page.getViewport({ scale: 1 });
      const { blob } = await pdf.renderPdfPageToBlob(page, {
        format: 'image/jpeg',
        quality: DEFAULT_IMAGE_EXPORT_QUALITY / 100,
        scale: imageExportRenderScale(viewport.width, viewport.height, DEFAULT_IMAGE_EXPORT_SCALE),
      });
      zip.file(`page-${i + 1}.jpg`, blob);
    }
    const pages = doc.numPages;
    await doc.destroy();
    const content = await zip.generateAsync({ type: 'blob' });
    return { outputBytes: content.size, detail: { pages } };
  },
  /** OCR PDF as the tool runs it: one Tesseract worker, each page rendered at 2x PNG, in order. */
  'ocr.allPages': async (file) => {
    const doc = await pdf.loadDisposablePDFDocument(file);
    const { createWorker, OEM } = await import('tesseract.js');
    const worker = await createWorker('eng', OEM.LSTM_ONLY, {
      workerPath: '/vendor/tesseract/worker.min.js',
      corePath: '/vendor/tesseract/core',
      langPath: '/vendor/tesseract/lang',
      gzip: false,
    });
    let words = 0;
    let confidence = 0;
    try {
      for (let i = 0; i < doc.numPages; i += 1) {
        const rendered = await pdf.renderPageAsImage(doc, i, { format: 'image/png', quality: 0.95, scale: 2 });
        const result = await worker.recognize(rendered.objectUrl, {}, { text: true, blocks: true });
        URL.revokeObjectURL(rendered.objectUrl);
        words += (result.data.text || '').split(/\s+/).filter(Boolean).length;
        confidence += result.data.confidence || 0;
      }
    } finally {
      await worker.terminate();
    }
    const pages = doc.numPages;
    await doc.destroy();
    return { detail: { pages, words, meanConfidence: Math.round(confidence / Math.max(1, pages)) } };
  },
};

/** Runs one operation and reports wall time and how long the page's main thread was blocked. */
export async function runOperation(name: string, bytes: ArrayBuffer, fileName: string) {
  const make = () => new File([bytes.slice(0)], fileName, { type: 'application/pdf' });
  const file = make();
  const second = make();
  const longTasks: Array<[number, number]> = [];
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) longTasks.push([entry.startTime, entry.duration]);
  });
  observer.observe({ type: 'longtask' });
  const memory = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
  let peakHeap = memory?.usedJSHeapSize ?? 0;
  const sampler = window.setInterval(() => { peakHeap = Math.max(peakHeap, memory?.usedJSHeapSize ?? 0); }, 50);
  const start = performance.now();
  let result: OperationResult = {};
  let error: string | null = null;
  try {
    result = await operations[name](file, second);
  } catch (caught) {
    error = caught instanceof Error ? `${caught.name}: ${caught.message}` : String(caught);
  }
  const durationMs = performance.now() - start;
  window.clearInterval(sampler);
  // Long tasks are delivered asynchronously; give the observer a moment to catch up.
  await new Promise((resolve) => setTimeout(resolve, 100));
  observer.disconnect();
  const inside = longTasks.filter(([taskStart]) => taskStart >= start - 1 && taskStart <= start + durationMs);
  return {
    durationMs: Math.round(durationMs),
    blockedMs: Math.round(inside.reduce((sum, [, duration]) => sum + duration, 0)),
    longestTaskMs: Math.round(inside.reduce((max, [, duration]) => Math.max(max, duration), 0)),
    peakHeapMB: Math.round((peakHeap / 1048576) * 10) / 10,
    error,
    ...result,
  };
}
