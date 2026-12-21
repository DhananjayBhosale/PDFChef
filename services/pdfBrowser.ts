import { LocalizedError, classifyPdfError, hasPdfHeader } from './i18n/errors.ts';
import { t } from './i18n/core.ts';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { pictureShareOfPage, PAGE_SIZED_PICTURE } from './ocrStartMode.ts';
import pdfWorkerSrc from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef } from 'pdf-lib';
import { canvasToBlob, readFileAsArrayBuffer } from './pdfShared';
import { loadPdfLib } from './pdfPageTree';
import { createOriginalJpegReader } from './embeddedJpeg';
import { pageCanvasContext, whiteBehind } from './pageCanvas';
import { pdfColourChannels } from './iccProfile';
import { jpegExifOrientation } from './jpegOrientation';
import { imageSamples, runLosslessPasses, withoutExif } from './pdfCompressionPasses';
import {
  getAdaptiveConfig,
  projectCompressedSize,
  samplePageIndices,
  type AdaptiveConfig,
  type CompressionLevel,
  type CompressionSizeMeasurement,
} from './pdfCompressionConfig';
import { positionedTextItemsToWordTargets, sortForReading } from './pdfTextLineGrouping';
import { pageTextFromItems } from './pdfPageText.ts';
import { exportCanvasScale, getPdfRenderScale } from './pdfPageGeometry';
import { createWorkerLease, openOnLease } from './sharedWorkerLease';
export type { PageSelectableTextLine } from './pdfTextLineGrouping';
import type { PageSelectableTextLine } from './pdfTextLineGrouping';
import type { RenderPause } from './renderPause.ts';

export {
  calculateTargetSize,
  getAdaptiveConfig,
  getInterpolatedConfig,
  type AdaptiveConfig,
  type CompressionLevel,
} from './pdfCompressionConfig';

const pdfjs = pdfjsLib;

if (typeof window !== 'undefined' && pdfjs.GlobalWorkerOptions && !pdfjs.GlobalWorkerOptions.workerSrc) {
  pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerSrc;
}

/**
 * Where PDF.js finds the pieces it fetches rather than bundles.
 *
 * Without `wasmUrl` this build refuses to decode JPEG 2000 and JBIG2 images outright — it has no
 * fallback — so a scanned or image-heavy PDF renders with the pictures missing. Without `cMapUrl`
 * a CJK document with a non-Identity encoding extracts unusable text, and without
 * `standardFontDataUrl` the standard fourteen fonts are measured from approximations. All three
 * are vendored locally by scripts/prepare-local-assets.mjs so this keeps working with no network.
 */
const PDFJS_ASSET_BASE = '/vendor/pdfjs';
const pdfjsResourceOptions = {
  wasmUrl: `${PDFJS_ASSET_BASE}/wasm/`,
  cMapUrl: `${PDFJS_ASSET_BASE}/cmaps/`,
  cMapPacked: true,
  standardFontDataUrl: `${PDFJS_ASSET_BASE}/standard_fonts/`,
  // An embedded image above 16 megapixels is decoded at a reduced size instead of in full. A
  // 300 dpi A4 scan is under 9 megapixels, so ordinary scans are untouched; only outsized photos
  // stop costing hundreds of megabytes of pixels on a phone.
  canvasMaxAreaInBytes: 64 * 1024 * 1024,
};

/**
 * Every document opens on one shared PDF.js worker. Without `worker`, getDocument starts a new
 * Web Worker per document and loads the worker script into it again (about 300 ms per open on
 * a desktop). Handed in explicitly, the worker is not destroyed with the document (PDF.js only
 * destroys a worker it created), so closing one screen's document never affects another's.
 * The worker ends 30 s after the last document closes.
 */
const pdfjsWorkers = createWorkerLease(() => new pdfjs.PDFWorker(), 30_000);

/**
 * An open or close still running after this long is treated as stuck: its worker is retired and
 * later documents start on a fresh one. Opening even a 150-page, 34 MB file takes a few seconds on
 * a slow phone, and a slow open is not harmed: it finishes on the worker it has.
 */
const WORKER_STALL_MS = 15_000;

/** getDocument on the shared worker. `release` must run once, after the task is destroyed. */
const openDocumentTask = (params: Record<string, unknown>) => {
  const { task, release } = openOnLease(
    pdfjsWorkers,
    (worker) => pdfjs.getDocument({ ...params, worker }),
    WORKER_STALL_MS,
  );
  return { loadingTask: task, release };
};

const pdfDocumentCache = new WeakMap<File, Promise<any>>();

/**
 * PDF.js moves these bytes into its worker, so each open reads the file afresh and hands over
 * the only copy. Keeping a cached buffer to protect would have meant a second full copy of the
 * file in memory for as long as it stayed open.
 */
const readPdfBytes = async (file: File) => new Uint8Array(await readFileAsArrayBuffer(file));

const nextFrame = () => new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));

const renderPageToBlob = async (
  page: any,
  scale: number,
  format: ImageExportConfig['format'] | 'image/jpeg',
  quality: number,
  signal?: AbortSignal,
) => {
  signal?.throwIfAborted();
  const viewport = page.getViewport({ scale: exportCanvasScale(page, scale) });
  const canvas = document.createElement('canvas');
  canvas.width = viewport.width;
  canvas.height = viewport.height;

  const context = pageCanvasContext(canvas);
  if (!context) {
    throw new LocalizedError("pdf-browser.canvas.context.failed.0fc40a");
  }

  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);

  const renderTask = page.render({ canvasContext: context, viewport });
  const cancel = () => renderTask.cancel();
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    await renderTask.promise;
    signal?.throwIfAborted();
    whiteBehind(context);
    const width = canvas.width;
    const height = canvas.height;
    const blob = await canvasToBlob(canvas, format, quality);
    signal?.throwIfAborted();
    return { blob, width, height };
  } finally {
    signal?.removeEventListener('abort', cancel);
    canvas.width = 0;
    canvas.height = 0;
    // The decoded images PDF.js kept for this page are not needed once the pixels are in the blob.
    try {
      page.cleanup();
    } catch {
      // A page with nothing cached is already where this wants it.
    }
  }
};

/** How a caller wants a document opened. */
export interface PdfOpenOptions {
  /**
   * Draw text as paths from the font data instead of through the browser's font loading. The
   * Protect and Unlock repair guard compares drawings pixel for pixel, and a page drawn through
   * the browser's fonts can come out a few pixels different in one load out of several
   * (issue12337.pdf page 7, review pdfchef-followups-3). Not for what the reader sees.
   */
  glyphsAsPaths?: boolean;
}
const openOptions = (options?: PdfOpenOptions) => (options?.glyphsAsPaths ? { disableFontFace: true } : {});

const loadOwnedPDFDocument = async (file: File, onDestroy?: () => void, options?: PdfOpenOptions): Promise<any> => {
  const data = await readPdfBytes(file);
  // Checked before the bytes move to the worker: pdf.js reports a JPEG and a damaged PDF alike.
  const startsLikePdf = hasPdfHeader(data);
  const { loadingTask, release } = openDocumentTask({ data, ...pdfjsResourceOptions, ...openOptions(options) });
  try {
    const doc = await loadingTask.promise;
    let destroyed = false;
    Object.defineProperty(doc, 'destroy', {
      configurable: true,
      value: async () => {
        if (destroyed) return;
        destroyed = true;
        onDestroy?.();
        try {
          await loadingTask.destroy();
        } finally {
          release();
        }
      },
    });
    return doc;
  } catch (error) {
    try {
      await loadingTask.destroy();
    } catch {
      // Preserve the document-opening error; cleanup failure is secondary.
    } finally {
      release();
    }
    if (startsLikePdf || classifyPdfError(error) !== 'unreadable') throw error;
    const notPdf = new LocalizedError('error.pdfNotPdf');
    notPdf.name = 'InvalidPDFException';
    notPdf.cause = error;
    throw notPdf;
  }
};

/**
 * Opens a PDF that the caller exclusively owns and must destroy.
 *
 * Long-lived readers use this instead of the shared probe cache so a closing
 * screen can release its PDF.js worker without invalidating another consumer.
 */
export const loadDisposablePDFDocument = (file: File, options?: PdfOpenOptions) => loadOwnedPDFDocument(file, undefined, options);

/** True for a PDF that opens without a password, such as one that only limits printing or changes. */
export const opensWithoutPassword = async (file: File): Promise<boolean> => {
  try {
    const doc = await loadOwnedPDFDocument(file);
    await doc.destroy();
    return true;
  } catch {
    return false;
  }
};

/**
 * Whether a PDF asks for a password before it opens: true, false, or null when it cannot be read
 * at all. Batch Unlock says which files are locked with it (path to 9, part 2).
 */
export const needsOpenPassword = async (file: File): Promise<boolean | null> => {
  try {
    const doc = await loadOwnedPDFDocument(file);
    await doc.destroy();
    return false;
  } catch (error) {
    return classifyPdfError(error) === 'locked' ? true : null;
  }
};

// Counts every request for a file's shared document, so a release can tell whether another
// screen asked for it after the release began.
const pdfDocumentRequests = new WeakMap<File, number>();

export const loadPDFDocument = async (file: File) => {
  pdfDocumentRequests.set(file, (pdfDocumentRequests.get(file) ?? 0) + 1);
  const cached = pdfDocumentCache.get(file);
  if (cached) return cached;

  let next: Promise<any>;
  next = loadOwnedPDFDocument(file, () => {
    if (pdfDocumentCache.get(file) === next) pdfDocumentCache.delete(file);
  }).catch((error) => {
    if (pdfDocumentCache.get(file) === next) pdfDocumentCache.delete(file);
    throw error;
  });

  pdfDocumentCache.set(file, next);
  return next;
};

/**
 * Closes the shared document for a file once nothing on screen needs it.
 *
 * Every open document keeps a worker and a full copy of the file until it is destroyed, so a
 * batch that opens one file after another has to let each one go as it finishes.
 */
export const releasePDFDocument = async (file: File) => {
  const cached = pdfDocumentCache.get(file);
  if (!cached) return;
  const requests = pdfDocumentRequests.get(file);
  const doc = await cached.catch(() => null);
  // The same opened file moves between tools: when the next screen has already picked the
  // document up, it is still in use and that screen's own release will close it.
  if (pdfDocumentRequests.get(file) !== requests || pdfDocumentCache.get(file) !== cached) return;
  if (doc?.destroy) await doc.destroy();
};

const editablePdfDocumentCache = new WeakMap<File, Promise<any>>();

/**
 * Open a PDF for the inline text editor.
 *
 * `fontExtraProperties` is what exposes each font's embedded binary through `commonObjs`, and the
 * editor needs it to draw its overlay in the document's own typeface instead of an approximation.
 * It is deliberately kept off the shared loader: the font programs are large, and every other tool
 * renders pages without ever needing them.
 */
export const loadEditablePDFDocument = async (file: File) => {
  const cached = editablePdfDocumentCache.get(file);
  if (cached) return cached;

  const next = (async () => {
    const { loadingTask, release } = openDocumentTask({
      data: await readPdfBytes(file),
      ...pdfjsResourceOptions,
      fontExtraProperties: true,
      // Local system fonts would render without ever registering a FontFace, leaving the overlay
      // unable to check whether the face it wants is actually available.
      useSystemFonts: false,
    });
    let doc;
    try {
      doc = await loadingTask.promise;
    } catch (error) {
      try {
        await loadingTask.destroy();
      } catch {
        // Preserve the opening error; cleanup failure is secondary.
      } finally {
        release();
      }
      throw error;
    }
    let destroyed = false;
    Object.defineProperty(doc, 'destroy', {
      configurable: true,
      value: async () => {
        if (destroyed) return;
        destroyed = true;
        editablePdfDocumentCache.delete(file);
        try {
          await loadingTask.destroy();
        } finally {
          release();
        }
      },
    });

    return doc;
  })().catch((error) => {
    editablePdfDocumentCache.delete(file);
    throw error;
  });

  editablePdfDocumentCache.set(file, next);
  return next;
};

export const loadProtectedPDFDocument = async (file: File, password: string, options?: PdfOpenOptions): Promise<any> => {
  const exactPassword = password;
  if (!exactPassword) {
    throw new LocalizedError("pdf-browser.password.is.required.7aeae1");
  }

  const { loadingTask, release } = openDocumentTask({
    data: await readPdfBytes(file),
    ...pdfjsResourceOptions,
    ...openOptions(options),
    password: exactPassword,
  });
  let doc;
  try {
    doc = await loadingTask.promise;
  } catch (error) {
    try {
      await loadingTask.destroy();
    } catch {
      // Preserve the password/opening error; cleanup failure is secondary.
    } finally {
      release();
    }
    throw error;
  }
  let destroyed = false;
  Object.defineProperty(doc, 'destroy', {
    configurable: true,
    value: async () => {
      if (destroyed) return;
      destroyed = true;
      try {
        await loadingTask.destroy();
      } finally {
        release();
      }
    },
  });
  return doc;
};

/** Whether a PDF is mostly text, and its page count (null when the file could not be read). */
export const analyzePDF = async (file: File): Promise<{ isTextHeavy: boolean; pageCount: number | null }> => {
  try {
    const pdf = await loadPDFDocument(file);
    const numPages = pdf.numPages;
    const maxPagesToCheck = Math.min(numPages, 3);
    let totalTextItems = 0;

    for (let i = 1; i <= maxPagesToCheck; i += 1) {
      const page = await pdf.getPage(i);
      const textContent = await page.getTextContent();
      totalTextItems += textContent.items.length;
    }

    const avgTextItems = totalTextItems / maxPagesToCheck;
    return {
      isTextHeavy: avgTextItems > 20,
      pageCount: numPages,
    };
  } catch (error) {
    console.error('Analysis failed', error);
    return { isTextHeavy: false, pageCount: null };
  }
};

export interface PdfPreviewProgress { completed: number; total: number; }

export const getPdfPagePreviews = async (
  file: File,
  options?: {
    limit?: number;
    scale?: number;
    signal?: AbortSignal;
    onProgress?: (progress: PdfPreviewProgress) => void;
    /**
     * The previews drawn so far, so a grid can show pages while the rest are drawn: after 1 and 4
     * pages, then each time the count doubles (8, 16, 32...). Each call re-renders the whole grid,
     * so calling it every few pages made a 120-page file 45% slower to finish on a slow phone;
     * doubling fills the first screens early for a handful of renders. The URLs stay owned by this
     * batch: they are the start of the array it resolves with, and are revoked if it is aborted or fails.
     */
    onDrawn?: (previews: readonly string[]) => void;
    /** Drawing waits here between pages while a heavier job holds it (Split, speed item 11). */
    pause?: Pick<RenderPause, 'wait'>;
  },
): Promise<string[]> => {
  options?.signal?.throwIfAborted();
  // A batch started during a split opens no second copy of the file until the split lets go.
  await options?.pause?.wait(options.signal);
  // A preview batch owns its worker. The shared cache has other consumers whose documents
  // must remain usable when this batch finishes or the user chooses a different file.
  const pdf = await loadDisposablePDFDocument(file);
  const previews: string[] = [];

  try {
    options?.signal?.throwIfAborted();
    // A valid PDF with no pages otherwise drew an empty grid with no word of why.
    if (!pdf.numPages) throw new LocalizedError('extract-pages.this.pdf.has.no.pages.in.it.8c754b');
    const pageLimit = options?.limit ? Math.min(pdf.numPages, options.limit) : pdf.numPages;
    const scale = options?.scale ?? 0.3;
    options?.onProgress?.({ completed: 0, total: pageLimit });
    let nextDrawn = 1;
    for (let index = 0; index < pageLimit; index += 1) {
      options?.signal?.throwIfAborted();
      await options?.pause?.wait(options.signal);
      const page = await pdf.getPage(index + 1);
      // Never above the page canvas cap: an A0 or larger page asked for more canvas than a phone has (s4-04).
      const { blob } = await renderPageToBlob(page, getPdfRenderScale(page, scale), 'image/jpeg', 0.7, options?.signal);
      previews.push(URL.createObjectURL(blob));
      // Progress only at the paints (the first page, every fourth, the last): each report
      // re-renders the screen, and once pages are drawn that means the whole grid.
      if (index === 0 || (index + 1) % 4 === 0 || index + 1 === pageLimit) {
        options?.onProgress?.({ completed: index + 1, total: pageLimit });
      }
      // Paint the first completed preview, then keep the existing four-page yield cadence.
      if (previews.length === nextDrawn && previews.length < pageLimit) {
        options?.onDrawn?.(previews.slice());
        nextDrawn = previews.length < 4 ? 4 : previews.length * 2;
      }
      if (index === 0 || (index + 1) % 4 === 0) await nextFrame();
    }
    options?.signal?.throwIfAborted();
    return previews;
  } catch (error) {
    previews.forEach(url => URL.revokeObjectURL(url));
    throw error;
  } finally {
    await pdf.destroy();
  }
};

export interface ImageExportConfig {
  format: 'image/jpeg' | 'image/png' | 'image/webp';
  quality: number;
  scale: number;
}

export const renderPdfPageToBlob = async (
  page: any,
  config: ImageExportConfig,
): Promise<{ blob: Blob; width: number; height: number; sizeBytes: number }> => {
  const { blob, width, height } = await renderPageToBlob(
    page,
    config.scale,
    config.format,
    config.quality,
  );

  return {
    blob,
    width,
    height,
    sizeBytes: blob.size,
  };
};

/** Draws a page and returns its pixels (RGBA, row by row), for code that reads a page instead of showing it. */
export const renderPdfPagePixels = async (page: any, scale: number) => {
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  const context = pageCanvasContext(canvas);
  if (!context) throw new LocalizedError("pdf-browser.canvas.context.failed.0fc40a");
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  try {
    await page.render({ canvasContext: context, viewport }).promise;
    whiteBehind(context);
    const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
    return { pixels: data, width, height };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    try {
      page.cleanup();
    } catch {
      // A page with nothing cached is already where this wants it.
    }
  }
};

export interface EmbeddedPdfImageAsset {
  id: string;
  objectUrl: string;
  blob: Blob;
  width: number;
  height: number;
  byteSize: number;
  pageNumbers: number[];
  source: 'xobject' | 'inline';
  /** 'jpg' for a photo saved as its original JPEG bytes, 'png' for a picture PDF.js decoded. */
  extension: 'jpg' | 'png';
}

export { getPdfFormFields } from './pdfFormFields';
import { viewportRectFromPdfRect } from './pdfFormFields';
export type {
  PdfFormFieldDefinition, PdfFormFieldKind, PdfFormFieldOption, PdfFormFieldValue,
} from './pdfFormFields';

export const getPageSelectableTextLines = async (
  pdfDoc: any,
  pageIndex: number,
  scale = 1,
): Promise<PageSelectableTextLine[]> => {
  const page = await pdfDoc.getPage(pageIndex + 1);
  const viewport = page.getViewport({ scale });
  const textContent = await page.getTextContent();

  const positionedItems = textContent.items
    .map((item: any) => {
      const text = typeof item.str === 'string' ? item.str : '';
      if (!text.trim()) return null;

      const tx = pdfjs.Util.transform(viewport.transform, item.transform);
      const fontHeight = Math.max(1, Math.hypot(tx[2], tx[3]) || (item.height || 0) * scale || 12);
      const width = Math.max(1, (item.width || 0) * scale);
      const advanceLength = Math.hypot(tx[0], tx[1]);
      const advanceX = advanceLength > 0 ? tx[0] / advanceLength * width : width;
      const advanceY = advanceLength > 0 ? tx[1] / advanceLength * width : 0;
      const riseLength = Math.hypot(tx[2], tx[3]);
      const riseX = riseLength > 0 ? tx[2] / riseLength * fontHeight : 0;
      const riseY = riseLength > 0 ? tx[3] / riseLength * fontHeight : -fontHeight;
      const viewportCorners = [
        [tx[4], tx[5]],
        [tx[4] + advanceX, tx[5] + advanceY],
        [tx[4] + riseX, tx[5] + riseY],
        [tx[4] + advanceX + riseX, tx[5] + advanceY + riseY],
      ];
      const viewportXValues = viewportCorners.map(([x]) => x);
      const viewportYValues = viewportCorners.map(([, y]) => y);
      const left = Math.min(...viewportXValues);
      const top = Math.min(...viewportYValues);
      const right = Math.max(...viewportXValues);
      const bottom = Math.max(...viewportYValues);

      const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = item.transform || [];
      const pdfAdvanceLength = Math.hypot(a, b);
      const pdfAdvanceX = pdfAdvanceLength > 0 ? a / pdfAdvanceLength * (item.width || 0) : item.width || 0;
      const pdfAdvanceY = pdfAdvanceLength > 0 ? b / pdfAdvanceLength * (item.width || 0) : 0;
      const pdfRiseLength = Math.hypot(c, d);
      const pdfHeight = Math.max(1, item.height || pdfRiseLength || fontHeight / scale);
      const pdfRiseX = pdfRiseLength > 0 ? c / pdfRiseLength * pdfHeight : 0;
      const pdfRiseY = pdfRiseLength > 0 ? d / pdfRiseLength * pdfHeight : pdfHeight;
      const pdfCorners = [
        [e, f],
        [e + pdfAdvanceX, f + pdfAdvanceY],
        [e + pdfRiseX, f + pdfRiseY],
        [e + pdfAdvanceX + pdfRiseX, f + pdfAdvanceY + pdfRiseY],
      ];
      const pdfXValues = pdfCorners.map(([x]) => x);
      const pdfYValues = pdfCorners.map(([, y]) => y);

      return {
        text,
        left,
        top,
        right,
        bottom,
        height: Math.max(1, bottom - top),
        centerY: (top + bottom) / 2,
        quad: {
          x: tx[4],
          y: tx[5],
          advanceX,
          advanceY,
          riseX,
          riseY,
        },
        sourcePdfRect: [
          Math.min(...pdfXValues),
          Math.min(...pdfYValues),
          Math.max(...pdfXValues),
          Math.max(...pdfYValues),
        ] as [number, number, number, number],
      };
    })
    .filter(Boolean);

  return positionedTextItemsToWordTargets(sortForReading(positionedItems)).map((word) => {
    const corners = [
      viewport.convertToPdfPoint(word.left, word.top),
      viewport.convertToPdfPoint(word.left + word.width, word.top),
      viewport.convertToPdfPoint(word.left, word.top + word.height),
      viewport.convertToPdfPoint(word.left + word.width, word.top + word.height),
    ];
    const xValues = corners.map(([x]: [number, number]) => x);
    const yValues = corners.map(([, y]: [number, number]) => y);
    const sourceRunCorners = word.sourceRun && !word.sourceRun.pdfRect ? [
      viewport.convertToPdfPoint(word.sourceRun.left, word.sourceRun.top),
      viewport.convertToPdfPoint(word.sourceRun.left + word.sourceRun.width, word.sourceRun.top),
      viewport.convertToPdfPoint(word.sourceRun.left, word.sourceRun.top + word.sourceRun.height),
      viewport.convertToPdfPoint(
        word.sourceRun.left + word.sourceRun.width,
        word.sourceRun.top + word.sourceRun.height,
      ),
    ] : [];
    const sourceRunXValues = sourceRunCorners.map(([x]: [number, number]) => x);
    const sourceRunYValues = sourceRunCorners.map(([, y]: [number, number]) => y);
    return {
      ...word,
      pdfRect: [
        Math.min(...xValues),
        Math.min(...yValues),
        Math.max(...xValues),
        Math.max(...yValues),
      ],
      sourceRun: word.sourceRun ? {
        ...word.sourceRun,
        pdfRect: word.sourceRun.pdfRect ?? [
          Math.min(...sourceRunXValues),
          Math.min(...sourceRunYValues),
          Math.max(...sourceRunXValues),
          Math.max(...sourceRunYValues),
        ],
      } : undefined,
    };
  });
};

export const pdfSpaceRectToViewportRect = async (
  pdfDoc: any,
  pageIndex: number,
  pdfRect: [number, number, number, number],
) => {
  const page = await pdfDoc.getPage(pageIndex + 1);
  return viewportRectFromPdfRect(page.getViewport({ scale: 1 }), pdfRect);
};

const textRenderingOperations = new Set<number>([
  pdfjs.OPS.showText,
  pdfjs.OPS.showSpacedText,
  pdfjs.OPS.nextLineShowText,
  pdfjs.OPS.nextLineSetSpacingShowText,
].filter((operation): operation is number => typeof operation === 'number'));

/**
 * Free a scratch canvas's pixels once PDF.js has finished with it.
 *
 * Rendering the same page twice makes PDF.js tidy up the earlier task, and that tidy-up restores
 * the graphics state on the context it drew into. Resizing the canvas in the same turn wipes that
 * state out from under it, which throws. Deferring the release lets the tidy-up run first.
 */
export const releaseCanvas = (canvas: HTMLCanvasElement) => {
  setTimeout(() => {
    canvas.width = 0;
    canvas.height = 0;
  }, 0);
};

export const getPageTextBackgroundPatch = async (
  pdfDoc: any,
  pageIndex: number,
  line: PageSelectableTextLine,
  renderScale = 2,
): Promise<string> => {
  const page = await pdfDoc.getPage(pageIndex + 1);
  const scale = Math.max(1, Math.min(3, renderScale));
  const viewport = page.getViewport({ scale });
  const operatorList = await page.getOperatorList({ intent: 'display' });
  const left = Math.max(0, line.left);
  const top = Math.max(0, line.top);
  const right = Math.min(viewport.width / scale, line.left + Math.max(1, line.width));
  const bottom = Math.min(viewport.height / scale, line.top + Math.max(1, line.height));
  const width = Math.max(1, Math.ceil((right - left) * scale));
  const height = Math.max(1, Math.ceil((bottom - top) * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = pageCanvasContext(canvas);
  if (!context) throw new LocalizedError("pdf-browser.the.highlight.behind.the.text.could.not.85b523");

  let maximumObservedOperationIndex = -1;
  await page.render({
    canvasContext: context,
    viewport,
    background: '#ffffff',
    transform: [1, 0, 0, 1, -left * scale, -top * scale],
    operationsFilter: (index: number) => {
      maximumObservedOperationIndex = Math.max(maximumObservedOperationIndex, index);
      return !textRenderingOperations.has(operatorList.fnArray[index]);
    },
  }).promise;

  // In the pinned PDF.js build, getOperatorList(OPLIST) is unoptimised while render(display)
  // may run a shorter QueueOptimizer list. Every registered optimisation strictly shrinks the
  // list, so equal lengths mean the operation indexes used by this filter are still aligned.
  // Revisit this invariant whenever PDF.js changes its optimiser registrations.
  if (maximumObservedOperationIndex + 1 !== operatorList.fnArray.length) {
    releaseCanvas(canvas);
    throw new LocalizedError("pdf-browser.automatic.text.reconstruction.is.unavailable.for.this.7b828c");
  }

  whiteBehind(context);
  const dataUrl = canvas.toDataURL('image/png');
  releaseCanvas(canvas);
  return dataUrl;
};

/**
 * Whether a picture covers most of the page, as on a scanned page. The page's decoded pictures are
 * let go afterwards (`cleanup`): the document stays open for the pages' previews.
 */
export const pageIsPicture = async (pdfDoc: any, pageIndex: number): Promise<boolean> => {
  const page = await pdfDoc.getPage(pageIndex + 1);
  try {
    // Annotations' appearances are drawn with transforms this does not follow: left out.
    const { fnArray, argsArray } = await page.getOperatorList({ annotationMode: pdfjs.AnnotationMode.DISABLE });
    return pictureShareOfPage(fnArray, argsArray, pdfjs.OPS, page.view) >= PAGE_SIZED_PICTURE;
  } finally {
    page.cleanup();
  }
};

export const renderPageAsImage = async (
  pdfDoc: any,
  pageIndex: number,
  config: ImageExportConfig,
  /** An export asks for its full size; a preview stays within the page canvas cap (s4-04). */
  options: { fullSize?: boolean } = {},
): Promise<{ objectUrl: string; blob: Blob; width: number; height: number; sizeBytes: number }> => {
  const page = await pdfDoc.getPage(pageIndex + 1);
  const scale = options.fullSize ? config.scale : getPdfRenderScale(page, config.scale);
  const rendered = await renderPdfPageToBlob(page, { ...config, scale });
  const objectUrl = URL.createObjectURL(rendered.blob);

  return {
    ...rendered,
    objectUrl,
  };
};

const hashUint8 = (bytes: Uint8Array) => {
  let hash = 2166136261;
  for (let index = 0; index < bytes.length; index += 1) {
    hash ^= bytes[index];
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
};

/**
 * Resolves a page's decoded object. PDF.js never sends an object again once a page's
 * cleanup dropped it, so a wait without an end would spin forever (B-022): after
 * `timeoutMs` it rejects and the caller skips that picture.
 */
const PDF_OBJECT_TIMEOUT_MS = 15_000;
const waitForPdfObject = (pool: any, objectId: string, timeoutMs = PDF_OBJECT_TIMEOUT_MS) =>
  new Promise<any>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (value: any) => {
      if (timer !== undefined) clearTimeout(timer);
      resolve(value);
    };
    try {
      if (pool.has(objectId)) {
        resolve(pool.get(objectId));
        return;
      }
      timer = setTimeout(() => reject(new Error(`PDF object ${objectId} did not arrive within ${timeoutMs} ms`)), timeoutMs);
      pool.get(objectId, settle);
    } catch (error) {
      if (timer !== undefined) clearTimeout(timer);
      reject(error);
    }
  });

const toRgbaPixels = (image: any) => {
  const width = image.width || 0;
  const height = image.height || 0;
  const data = image.data;
  if (!width || !height || !(data instanceof Uint8Array)) {
    throw new LocalizedError("pdf-browser.this.picture.is.in.a.format.the.b0dc49");
  }

  if (image.kind === pdfjs.ImageKind.RGBA_32BPP) {
    return new Uint8ClampedArray(data);
  }

  if (image.kind === pdfjs.ImageKind.RGB_24BPP) {
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let src = 0, dest = 0; src < data.length; src += 3, dest += 4) {
      rgba[dest] = data[src];
      rgba[dest + 1] = data[src + 1];
      rgba[dest + 2] = data[src + 2];
      rgba[dest + 3] = 255;
    }
    return rgba;
  }

  if (image.kind === pdfjs.ImageKind.GRAYSCALE_1BPP) {
    const rgba = new Uint8ClampedArray(width * height * 4);
    const stride = Math.ceil(width / 8);
    let dest = 0;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const byte = data[y * stride + (x >> 3)];
        const bit = (byte >> (7 - (x & 7))) & 1;
        const value = bit ? 0 : 255;
        rgba[dest] = value;
        rgba[dest + 1] = value;
        rgba[dest + 2] = value;
        rgba[dest + 3] = 255;
        dest += 4;
      }
    }
    return rgba;
  }

  throw new LocalizedError("pdf-browser.unsupported.embedded.image.kind.27b45e", { v0: String(image.kind) });
};

const exportEmbeddedImageAsPng = async (image: any) => {
  if (image?.bitmap) {
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d');
    if (!context) {
      throw new LocalizedError("pdf-browser.canvas.context.failed.0fc40a");
    }
    context.drawImage(image.bitmap, 0, 0);
    const blob = await canvasToBlob(canvas, 'image/png');
    return { blob, width: canvas.width, height: canvas.height };
  }

  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext('2d');
  if (!context) {
    throw new LocalizedError("pdf-browser.canvas.context.failed.0fc40a");
  }

  const rgba = toRgbaPixels(image);
  const imageData = context.createImageData(canvas.width, canvas.height);
  imageData.data.set(rgba);
  context.putImageData(imageData, 0, 0);
  const blob = await canvasToBlob(canvas, 'image/png');

  return {
    blob,
    width: canvas.width,
    height: canvas.height,
  };
};

/**
 * Every picture the pages draw, once each. With `file` (the PDF that `pdfDoc` was opened from), a
 * photo stored as a plain JPEG is kept as its original bytes instead of being encoded again as PNG.
 */
export const extractEmbeddedImagesFromPDF = async (
  pdfDoc: any,
  options?: { onProgress?: (currentPage: number, totalPages: number) => void; file?: Blob },
): Promise<EmbeddedPdfImageAsset[]> => {
  const imagesByHash = new Map<string, EmbeddedPdfImageAsset>();
  const totalPages = pdfDoc.numPages || 0;
  const file = options?.file;
  const originalJpeg = file
    ? createOriginalJpegReader(async () => PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false }))
    : null;
  // A JPEG already kept, by PDF.js's reference: drawn again on another page, it is the same picture.
  const keptJpegs = new Map<string, string>();

  for (let pageIndex = 0; pageIndex < totalPages; pageIndex += 1) {
    options?.onProgress?.(pageIndex + 1, totalPages);

    const page = await pdfDoc.getPage(pageIndex + 1);
    const operatorList = await page.getOperatorList();
    const pageImageRefs = new Set<string>();

    for (let opIndex = 0; opIndex < operatorList.fnArray.length; opIndex += 1) {
      const fn = operatorList.fnArray[opIndex];
      const args = operatorList.argsArray[opIndex];

      if (
        fn !== pdfjs.OPS.paintImageXObject &&
        fn !== pdfjs.OPS.paintImageXObjectRepeat &&
        fn !== pdfjs.OPS.paintInlineImageXObject &&
        fn !== pdfjs.OPS.paintInlineImageXObjectGroup
      ) {
        continue;
      }

      const source = fn === pdfjs.OPS.paintImageXObject || fn === pdfjs.OPS.paintImageXObjectRepeat ? 'xobject' : 'inline';
      const refKey = source === 'xobject' ? String(args[0]) : `inline-${pageIndex}-${opIndex}`;

      if (pageImageRefs.has(refKey)) {
        continue;
      }
      pageImageRefs.add(refKey);

      let imageObject: any = null;
      try {
        if (source === 'xobject') {
          const objectId = String(args[0]);
          const pool = objectId.startsWith('g_') ? page.commonObjs : page.objs;
          imageObject = await waitForPdfObject(pool, objectId);
        } else {
          imageObject = args[0];
        }
      } catch (error) {
        console.error('Failed to resolve embedded image', error);
        continue;
      }

      if (!imageObject?.width || !imageObject?.height) {
        continue;
      }

      try {
        const ref: string | null = typeof imageObject.ref === 'string' ? imageObject.ref : null;
        const kept = ref ? imagesByHash.get(keptJpegs.get(ref) ?? '') : undefined;
        if (kept) {
          if (!kept.pageNumbers.includes(pageIndex + 1)) kept.pageNumbers.push(pageIndex + 1);
          continue;
        }
        const jpeg = originalJpeg && ref ? await originalJpeg(ref) : null;
        const { blob, width, height } = jpeg
          ? { blob: new Blob([jpeg], { type: 'image/jpeg' }), width: imageObject.width, height: imageObject.height }
          : await exportEmbeddedImageAsPng(imageObject);
        const bytes = jpeg ?? new Uint8Array(await blob.arrayBuffer());
        const imageHash = `${width}x${height}-${hashUint8(bytes)}`;
        if (jpeg && ref) keptJpegs.set(ref, imageHash);
        const existing = imagesByHash.get(imageHash);

        if (existing) {
          if (!existing.pageNumbers.includes(pageIndex + 1)) {
            existing.pageNumbers.push(pageIndex + 1);
            existing.pageNumbers.sort((a, b) => a - b);
          }
          continue;
        }

        const objectUrl = URL.createObjectURL(blob);
        imagesByHash.set(imageHash, {
          id: imageHash,
          objectUrl,
          blob,
          width,
          height,
          byteSize: blob.size,
          pageNumbers: [pageIndex + 1],
          source,
          extension: jpeg ? 'jpg' : 'png',
        });
      } catch (error) {
        console.error('Failed to export embedded image', error);
      }
    }

    // The page's decoded pictures are no longer needed once each is a file; without this, every
    // picture of the PDF stayed decoded in memory until the end.
    try {
      page.cleanup();
    } catch {
      // A page with nothing cached is already where this wants it.
    }

    if ((pageIndex + 1) % 2 === 0) {
      await nextFrame();
    }
  }

  return Array.from(imagesByHash.values()).sort((left, right) => {
    const pageDelta = (left.pageNumbers[0] || 0) - (right.pageNumbers[0] || 0);
    if (pageDelta !== 0) return pageDelta;
    return right.byteSize - left.byteSize;
  });
};

export const extractTextFromPDF = async (file: File): Promise<string> => {
  const pdf = await loadPDFDocument(file);
  let fullText = '';

  for (let i = 1; i <= pdf.numPages; i += 1) {
    const page = await pdf.getPage(i);
    const textContent = await page.getTextContent();
    const pageText = pageTextFromItems(textContent.items);
    fullText += `--- Page ${i} ---\n${pageText}\n\n`;
  }

  return fullText;
};

export const getFirstPageTextSignature = async (file: File, maxChars = 500): Promise<string> => {
  const pdf = await loadPDFDocument(file);
  if (pdf.numPages <= 0) return '';
  const page = await pdf.getPage(1);
  const textContent = await page.getTextContent();
  const text = textContent.items
    .map((item: any) => item.str)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.slice(0, maxChars);
};

export const getPageTextSignatures = async (
  file: File,
  options?: { maxPages?: number; maxCharsPerPage?: number },
): Promise<string[]> => {
  // Comparing must not destroy the cached document still used by the page preview.
  const pdf = await loadDisposablePDFDocument(file);
  const maxChars = options?.maxCharsPerPage ?? 500;
  const totalPages = options?.maxPages
    ? Math.min(pdf.numPages, Math.max(1, options.maxPages))
    : pdf.numPages;
  const signatures: string[] = [];

  try {
    for (let pageNumber = 1; pageNumber <= totalPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const textContent = await page.getTextContent();
      const text = textContent.items
        .map((item: any) => item.str)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxChars);
      signatures.push(text);
    }

    return signatures;
  } finally {
    await pdf.destroy();
  }
};

// Keep the preview and size sample on the same raster scale and JPEG encoder as export.
const renderCompressedPage = (page: any, config: AdaptiveConfig) =>
  renderPageToBlob(page, config.scale * 1.5, 'image/jpeg', config.quality);

const blobToDataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result as string);
  reader.onerror = () => reject(new LocalizedError("pdf-browser.preview.render.failed.abb8ce"));
  reader.readAsDataURL(blob);
});

/** The source of a keep-text preview, parsed once per file (pdf-lib copies pages out of it without changing it). */
const keepTextSources = new WeakMap<File, Promise<PDFDocument>>();
const keepTextSource = (file: File) => {
  let source = keepTextSources.get(file);
  if (!source) {
    source = readFileAsArrayBuffer(file).then((buffer) => PDFDocument.load(buffer));
    source.catch(() => keepTextSources.delete(file));
    keepTextSources.set(file, source);
  }
  return source;
};

/**
 * One page in both text modes (plan 2.6). Pictures mode draws the page as export will
 * encode it. Keep-text mode copies the page into its own one-page PDF, runs the same
 * selectable-text compression export uses on that copy, and draws page 1 of the
 * original copy and of the result at the same scale; text and drawings stay as they
 * are, and only the photos change. Everything happens on this device.
 */
export const generatePreviewPair = async (
  file: File,
  config: AdaptiveConfig,
  options?: { pageIndex?: number; keepText?: boolean },
) => {
  const pdf = await loadPDFDocument(file);
  const pageCount = Math.max(1, pdf.numPages || 1);
  const requestedPageIndex = Number.isFinite(options?.pageIndex)
    ? Math.floor(options?.pageIndex || 0)
    : 0;
  const pageIndex = Math.max(0, Math.min(pageCount - 1, requestedPageIndex));
  const page = await pdf.getPage(pageIndex + 1);

  const original = await renderPageToBlob(page, 1.5, 'image/jpeg', 0.9);

  if (options?.keepText) {
    const source = await keepTextSource(file);
    const single = await PDFDocument.create();
    const [copied] = await single.copyPages(source, [pageIndex]);
    single.addPage(copied);
    await recompressSelectableImages(single, config, () => undefined);
    const after = await single.save({ useObjectStreams: true });
    const resultFile = new File([after], 'preview.pdf', { type: 'application/pdf' });
    const result = await loadOwnedPDFDocument(resultFile);
    try {
      const resultPage = await result.getPage(1);
      const compressed = await renderPageToBlob(resultPage, 1.5, 'image/jpeg', 0.9);
      const [originalImage, compressedImage] = await Promise.all([
        blobToDataUrl(original.blob), blobToDataUrl(compressed.blob),
      ]);
      // No size: how much one page's pictures shrank says little about the rest of the file
      // (an image-heavy 14.4 MB file showed ~566 kB for a 6.8 MB result, round 5 desktop-02),
      // and the Compress screen shows no estimate in this mode either.
      return {
        original: originalImage,
        compressed: compressedImage,
        metrics: { estimatedTotalSize: 0 },
        pageCount,
        pageIndex,
      };
    } finally {
      await result.destroy();
    }
  }

  const compressed = await renderCompressedPage(page, config);
  const [originalImage, compressedImage] = await Promise.all([
    blobToDataUrl(original.blob), blobToDataUrl(compressed.blob),
  ]);
  // The same sampled measurement as the Compress screen's estimate (pages spread across the
  // file), so the two agree; one page projected to the whole file was off by up to 3× (desktop-02).
  const estimatedTotalSize = await measureProjectedSize(file, config, { maxSamples: 2 });

  return {
    original: originalImage,
    compressed: compressedImage,
    metrics: { estimatedTotalSize },
    pageCount,
    pageIndex,
  };
};

/** Gray or RGB (see `pdfColourChannels`): the canvas re-encodes those without shifting colours. */
const imageChannels = (dictionary: PDFDict): 1 | 3 | null => pdfColourChannels(dictionary.lookup(PDFName.of('ColorSpace')));

/** Re-encode ordinary opaque image objects without touching text, forms, or drawings. */
const recompressSelectableImages = async (
  pdfDoc: PDFDocument,
  config: AdaptiveConfig,
  onProgress: (progress: number) => void,
) => {
  const name = (value: string) => PDFName.of(value);
  // From Medium up, no picture is kept larger than its page needs at the chosen DPI; without
  // this cap Medium and High only re-quantised a 300 DPI scan. Low still shrinks every picture
  // by its own scale, and like Medium keeps none above 144 DPI for its page.
  const longestPagePoints = pdfDoc.getPages().reduce((longest, page) => {
    try {
      const { width, height } = page.getSize();
      // UserUnit makes one page unit larger than 1/72 inch on very large-format pages.
      const unit = page.node.lookup(name('UserUnit'));
      const scale = unit instanceof PDFNumber && unit.asNumber() > 0 ? unit.asNumber() : 1;
      const longestSide = Math.max(Math.abs(width), Math.abs(height)) * scale;
      return Number.isFinite(longestSide) ? Math.max(longest, longestSide) : longest;
    } catch {
      // A page without a readable MediaBox adds no size; it never stops compression.
      return longest;
    }
  }, 0);
  // Low keeps no picture above 96 DPI for its page, Medium none above 144 and High none above its
  // own DPI, so the three levels give three clearly different sizes.
  const longestUsefulPixels = (longestPagePoints / 72) * Math.max(96, config.projectedDPI);
  // Soft and stencil masks are images too, but must stay gray; leave them as they are.
  const masks = new Set<PDFRef>();
  for (const [, object] of pdfDoc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    for (const key of ['SMask', 'Mask']) {
      const target = object.dict.get(name(key));
      if (target instanceof PDFRef) masks.add(target);
    }
  }
  const images = pdfDoc.context.enumerateIndirectObjects().filter(([ref, object]) => {
    if (!(object instanceof PDFRawStream) || masks.has(ref)) return false;
    const dictionary = object.dict;
    const width = dictionary.lookupMaybe(name('Width'), PDFNumber)?.asNumber() ?? 0;
    const height = dictionary.lookupMaybe(name('Height'), PDFNumber)?.asNumber() ?? 0;
    const filter = dictionary.lookup(name('Filter'));
    const filterName = filter instanceof PDFArray && filter.size() === 1 ? filter.lookup(0)?.toString() : filter?.toString();
    // A soft mask (a PNG's transparency) stays as it is and still lines up with a smaller picture;
    // a colour-key or stencil Mask names exact colours that JPEG would not keep.
    // Flate pictures with PNG or TIFF predictors (Word, LibreOffice, most scanners) are decoded too:
    // without them a 14 MB scan PDF came back 0% smaller.
    return dictionary.get(name('Subtype'))?.toString() === '/Image'
      && (filterName === '/DCTDecode' || filterName === '/FlateDecode' || filterName === undefined)
      && dictionary.lookupMaybe(name('BitsPerComponent'), PDFNumber)?.asNumber() === 8
      && !dictionary.has(name('Mask')) && !dictionary.has(name('Decode'))
      && !(filterName === '/DCTDecode' && dictionary.has(name('DecodeParms')))
      && width >= 128 && height >= 128 && width * height <= 24_000_000
      && imageChannels(dictionary) !== null;
  }) as Array<[PDFRef, PDFRawStream]>;

  for (let index = 0; index < images.length; index += 1) {
    const [ref, original] = images[index];
    let objectUrl: string | null = null;
    let sourceCanvas: HTMLCanvasElement | null = null;
    let canvas: HTMLCanvasElement | null = null;
    try {
      const width = original.dict.lookup(name('Width'), PDFNumber).asNumber();
      const height = original.dict.lookup(name('Height'), PDFNumber).asNumber();
      const channels = imageChannels(original.dict) ?? 3;
      let drawable: CanvasImageSource;
      const filter = original.dict.lookup(name('Filter'));
      const isJpeg = (filter instanceof PDFArray ? filter.lookup(0) : filter)?.toString() === '/DCTDecode';
      if (isJpeg) {
        let contents = original.getContents();
        // The browser would turn a JPEG with an EXIF orientation upright; the PDF shows the stored
        // pixels. Without its EXIF block the browser decodes those pixels too (phone-camera PDFs).
        if (jpegExifOrientation(contents) !== 1) contents = withoutExif(contents);
        if (jpegExifOrientation(contents) !== 1) continue;
        objectUrl = URL.createObjectURL(new Blob([contents], { type: 'image/jpeg' }));
        const image = new Image();
        image.src = objectUrl;
        await image.decode();
        if (image.naturalWidth !== width || image.naturalHeight !== height) continue;
        drawable = image;
      } else {
        const pixels = imageSamples(original, width, height, channels);
        if (!pixels) continue;
        sourceCanvas = document.createElement('canvas');
        sourceCanvas.width = width;
        sourceCanvas.height = height;
        const sourceContext = sourceCanvas.getContext('2d');
        if (!sourceContext) continue;
        const rgba = sourceContext.createImageData(width, height);
        for (let pixel = 0; pixel < width * height; pixel += 1) {
          const source = pixel * channels;
          const target = pixel * 4;
          rgba.data[target] = pixels[source];
          rgba.data[target + 1] = pixels[source + (channels === 3 ? 1 : 0)];
          rgba.data[target + 2] = pixels[source + (channels === 3 ? 2 : 0)];
          rgba.data[target + 3] = 255;
        }
        sourceContext.putImageData(rgba, 0, 0);
        drawable = sourceCanvas;
      }
      const pageCap = longestUsefulPixels > 0 ? longestUsefulPixels / Math.max(width, height) : 1;
      const scale = Math.min(1, config.scale, pageCap);
      const nextWidth = Math.max(1, Math.round(width * scale));
      const nextHeight = Math.max(1, Math.round(height * scale));
      canvas = document.createElement('canvas');
      canvas.width = nextWidth;
      canvas.height = nextHeight;
      const context = canvas.getContext('2d');
      if (!context) continue;
      // The default smoothing breaks thin strokes when a scan shrinks by more than half.
      context.imageSmoothingQuality = 'high';
      context.drawImage(drawable, 0, 0, nextWidth, nextHeight);
      const encoded = await canvasToBlob(canvas, 'image/jpeg', config.quality);
      if (encoded.size >= original.getContentsSize() * 0.95) continue;

      const bytes = new Uint8Array(await encoded.arrayBuffer());
      const dictionary = original.dict.clone();
      dictionary.set(name('Width'), PDFNumber.of(nextWidth));
      dictionary.set(name('Height'), PDFNumber.of(nextHeight));
      // A gray picture comes back as an RGB JPEG; an sRGB profile still describes the new pixels.
      if (channels === 1) dictionary.set(name('ColorSpace'), name('DeviceRGB'));
      dictionary.set(name('Filter'), name('DCTDecode'));
      dictionary.delete(name('DecodeParms'));
      dictionary.set(name('Length'), PDFNumber.of(bytes.length));
      pdfDoc.context.assign(ref, PDFRawStream.of(dictionary, bytes));
    } catch {
      // Unsupported or corrupt images are preserved byte-for-byte in the saved PDF.
    } finally {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      if (canvas) { canvas.width = 0; canvas.height = 0; }
      if (sourceCanvas) { sourceCanvas.width = 0; sourceCanvas.height = 0; }
      onProgress(10 + ((index + 1) / images.length) * 80);
    }
  }
};

export const compressPDFAdaptive = async (
  file: File,
  level: CompressionLevel,
  onProgress: (p: number) => void,
  overrideSafety = false,
  customConfig?: AdaptiveConfig,
  // Turning every page into a picture is the opt-in; by default text stays selectable.
  flatten = false,
  isTextHeavy = false,
) => {
  const config = customConfig || getAdaptiveConfig(level, isTextHeavy);

  if (!overrideSafety && config.projectedDPI < 72 && flatten) {
    return {
      data: new Uint8Array(0),
      meta: {
        compressedSize: 0,
        projectedDPI: config.projectedDPI,
        strategyUsed: 'Blocked (Low DPI)',
      },
      status: 'blocked' as const,
    };
  }

  if (!flatten) {
    const arrayBuffer = await readFileAsArrayBuffer(file);
    const pdfDoc = await loadPdfLib(arrayBuffer);
    await recompressSelectableImages(pdfDoc, config, onProgress);
    onProgress(90);
    // Lossless clean-up: duplicate pictures and fonts kept once, unfiltered streams compressed, and
    // objects nothing shows (deleted pages' photos, page thumbnails) left out.
    runLosslessPasses(pdfDoc);
    const saved = await pdfDoc.save({ useObjectStreams: true });
    onProgress(100);
    return {
      data: saved,
      meta: {
        compressedSize: saved.byteLength,
        projectedDPI: config.projectedDPI,
        strategyUsed: 'Selectable Text Image Compression',
      },
      status: 'success' as const,
    };
  }

  const pdf = await loadPDFDocument(file);
  const numPages = pdf.numPages;
  const newPdf = await PDFDocument.create();
  let completedPages = 0;

  // Render two pages at a time for throughput, then embed and release that batch before rendering
  // more. Keeping every rendered JPEG until the end made peak memory grow with the page count.
  const renderBatchSize = 2;
  for (let batchStart = 0; batchStart < numPages; batchStart += renderBatchSize) {
    const batchEnd = Math.min(numPages, batchStart + renderBatchSize);
    const renderedPages = await Promise.all(
      Array.from({ length: batchEnd - batchStart }, async (_, offset) => {
        const page = await pdf.getPage(batchStart + offset + 1);
        const originalViewport = page.getViewport({ scale: 1.0 });
        const { blob } = await renderCompressedPage(page, config);
        completedPages += 1;
        onProgress((completedPages / numPages) * 90);

        return {
          imageBytes: await blob.arrayBuffer(),
          width: originalViewport.width,
          height: originalViewport.height,
        };
      }),
    );

    for (const renderedPage of renderedPages) {
      const embed = await newPdf.embedJpg(renderedPage.imageBytes);
      const outputPage = newPdf.addPage([renderedPage.width, renderedPage.height]);
      outputPage.drawImage(embed, {
        x: 0,
        y: 0,
        width: renderedPage.width,
        height: renderedPage.height,
      });
    }
  }

  const saved = await newPdf.save();
  return {
    data: saved,
    meta: {
      compressedSize: saved.byteLength,
      projectedDPI: config.projectedDPI,
      strategyUsed: 'Adaptive Rasterization',
    },
    status: 'success' as const,
  };
};

/* ------------------------------------------- Measured size estimation --- */

/**
 * What the export will actually weigh, measured rather than guessed.
 *
 * The rasterising path writes exactly one JPEG per page, so encoding a handful
 * of real pages through the same call the exporter uses and multiplying by the
 * page count describes this document instead of a fitted average. A scanned
 * page and a text page no longer get the same prediction, which is the whole
 * reason the ratio table was wrong.
 */
const measurementCache = new WeakMap<File, Map<string, CompressionSizeMeasurement>>();

const measurementKey = (config: AdaptiveConfig) =>
  `${config.scale.toFixed(3)}:${config.quality.toFixed(3)}`;

export const measureCompressedSize = async (
  file: File,
  config: AdaptiveConfig,
  options?: { maxSamples?: number },
): Promise<CompressionSizeMeasurement> => {
  const key = measurementKey(config);
  const cached = measurementCache.get(file)?.get(key);
  if (cached) return cached;

  const pdf = await loadPDFDocument(file);
  const pageCount = Math.max(1, pdf.numPages || 1);
  const indices = samplePageIndices(pageCount, options?.maxSamples ?? 3);

  let totalBytes = 0;
  let sampledPages = 0;
  for (const pageIndex of indices) {
    const page = await pdf.getPage(pageIndex + 1);
    // The exporter's own arguments, verbatim. Anything else would measure a
    // different encoder than the one that writes the file.
    const { blob } = await renderCompressedPage(page, config);
    totalBytes += blob.size;
    sampledPages += 1;
  }

  const measurement: CompressionSizeMeasurement = {
    bytesPerPage: sampledPages > 0 ? totalBytes / sampledPages : 0,
    pageCount,
    sampledPages,
  };

  const perFile = measurementCache.get(file) ?? new Map<string, CompressionSizeMeasurement>();
  perFile.set(key, measurement);
  measurementCache.set(file, perFile);
  return measurement;
};

/** The measured projection for one config, or 0 when the document could not be sampled. */
export const measureProjectedSize = async (
  file: File,
  config: AdaptiveConfig,
  options?: { maxSamples?: number },
): Promise<number> => {
  try {
    return projectCompressedSize(await measureCompressedSize(file, config, options));
  } catch {
    return 0;
  }
};
