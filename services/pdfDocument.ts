import english from './i18n/en-US.ts';
import { LocalizedError, classifyPdfError, namedPdfError } from './i18n/errors.ts';
import { t } from './i18n/core.ts';
import {
  PDFArray,
  PDFCheckBox,
  PDFDict,
  PDFDocument,
  PDFDropdown,
  PDFName,
  PDFOptionList,
  PDFRadioGroup,
  PDFRef,
  PDFStream,
  PDFTextField,
  rgb,
  degrees,
  StandardFonts,
} from 'pdf-lib';
import { flattenFormFields } from './pdfFormFlatten';
import { loadPdfLib } from './pdfPageTree';
import JSZip from 'jszip';
import { copyPagesWithForms } from './pdfPageCopy';
import type { PDFMetadata } from '../types';
import type { PdfFormFieldValue } from './pdfBrowser';
import { loadDisposablePDFDocument, loadPDFDocument, loadProtectedPDFDocument, opensWithoutPassword } from './pdfBrowser';
import { readFileAsArrayBuffer } from './pdfShared';
import { pageCanvasContext, whiteBehind } from './pageCanvas';
import { clearPDFMetadataAndCatalogActions, removeHiddenInfo, removeUnusedPdfObjects } from './pdfHiddenInfo.ts';
export { readHiddenInfo, type HiddenInfoItem, type HiddenInfoKey } from './pdfHiddenInfo.ts';
import { headerFooterFontSize, headerFooterLines, type HeaderFooterOptions } from './headerFooterText';
import { getPdfPageVisualGeometry } from './pdfPageGeometry';
import { layoutTextBox, PdfTextBoxError } from './pdfTextBoxLayout';
import { decryptPdf, encryptPdfWithAes128 } from './qpdfBrowser';
import { qpdfStoppedOnFile, runQpdfOnCopy } from './qpdfRetry';
import { type LoadedPageDrawers, pageDrawingsMatchInLoads } from './pageDrawingMatch';
import {
  getVisualPageSize,
  normalizePageRotation,
  rotatePointAroundCenter,
  rotatedBoxOrigin,
  shownPageRotation,
  visualPointToPdf,
  visualRectangleToPdf,
} from './pdfEditorGeometry';
import type { PdfSpaceRect } from './pdfNativeTextPlanning';
import { layoutParagraphLines, paragraphStandardFontKey } from './pdfParagraphLayout';
import { highlightPatches, type TextHighlight } from './pdfTextHighlight';
import { embeddedPdfFont, type EmbeddedPdfFontId } from './pdfEmbeddedFonts';
import {
  DevanagariPdfWriter,
  canShapeDevanagari,
  hasDevanagari,
  loadDevanagariFonts,
  measureDevanagariText,
  WATERMARK_DEVANAGARI_FONT,
  type DevanagariFontId,
} from './pdfDevanagari';
import {
  DELETE_ALL_PAGES_MESSAGE,
  DELETE_PAGES_TOO_LARGE_MESSAGE,
  MAX_DELETE_PAGES_INPUT_BYTES,
  MIN_PROTECT_PASSWORD_LENGTH,
  NO_PAGES_MESSAGE,
  PASSWORD_REQUIRED_MESSAGE,
  PASSWORD_TOO_SHORT_MESSAGE,
  UNLOCK_FAILED_MESSAGE,
  UNLOCK_PASSWORD_REQUIRED_MESSAGE,
  buildPageExportLabel,
  buildPageNumberText,
  pageNumberLayout,
  remainingPageIndices,
  resolveOptionalPageSelection,
  resolvePageNumberRange,
  resolvePageOrder,
  resolvePageSelection,
  rotatedTextOrigin,
  sanitizePageNumberFontSize,
  sanitizePdfText,
  sanitizeWatermarkText,
  watermarkLayout,
  DEFAULT_PAGE_NUMBER_FONT_SIZE,
  DEFAULT_PAGE_NUMBER_X_PERCENT,
  DEFAULT_PAGE_NUMBER_Y_PERCENT,
  DEFAULT_WATERMARK_COLOR_HEX,
  DEFAULT_WATERMARK_ROTATION_DEGREES,
  DEFAULT_WATERMARK_SIZE,
  DEFAULT_WATERMARK_X_PERCENT,
  DEFAULT_WATERMARK_Y_PERCENT,
  WATERMARK_MAX_ROTATION_DEGREES,
  WATERMARK_MIN_ROTATION_DEGREES,
  pageRotationFitScale,
  pageRotationMetadataDegreesOrNull,
  sanitizePageRotationDegrees,
} from './androidParity';

const pageCountCache = new WeakMap<File, Promise<number>>();

const throwIfPdfJobAborted = (signal?: AbortSignal) => {
  if (!signal?.aborted) return;
  if (signal.reason !== undefined) throw signal.reason;
  const error = new LocalizedError("pdf-document.pdf.operation.cancelled.0255bc");
  error.name = 'AbortError';
  throw error;
};

/** Give the browser a chance to deliver a pending Cancel tap between expensive file/page units. */
const pdfJobCheckpoint = async (signal?: AbortSignal, yieldToEvents = false) => {
  throwIfPdfJobAborted(signal);
  if (!signal || !yieldToEvents) return;
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  throwIfPdfJobAborted(signal);
};

export const mergePDFs = async (files: File[], signal?: AbortSignal): Promise<Uint8Array> => {
  await pdfJobCheckpoint(signal);
  const mergedPdf = await PDFDocument.create();
  for (let index = 0; index < files.length; index += 1) {
    await pdfJobCheckpoint(signal, index > 0);
    const file = files[index];
    const arrayBuffer = await readFileAsArrayBuffer(file);
    throwIfPdfJobAborted(signal);
    // The list holds several files, so a locked or broken one is named.
    const pdf = await loadPdfLib(arrayBuffer).catch((error) => { throw namedPdfError(error, file.name); });
    // A damaged page tree loads and then fails on its pages with a TypeError, which was shown
    // as it was; it is the file's problem too (round 4, desktop-03).
    let pageIndices: number[];
    try {
      pageIndices = pdf.getPageIndices();
    } catch (error) {
      throw namedPdfError(unreadablePdfError(error), file.name);
    }
    throwIfPdfJobAborted(signal);
    const copiedPages = await copyPagesWithForms(mergedPdf, pdf, pageIndices);
    copiedPages.forEach((page) => mergedPdf.addPage(page));
    throwIfPdfJobAborted(signal);
  }
  await pdfJobCheckpoint(signal, true);
  removeUnusedPdfObjects(mergedPdf);
  const bytes = await mergedPdf.save();
  await pdfJobCheckpoint(signal, true);
  return bytes;
};

export const createPDFFromImages = async (
  files: File[],
  layout: { fit: 'contain' | 'cover' | 'fill'; margin: number } = { fit: 'contain', margin: 0 },
): Promise<Uint8Array> => {
  const pdfDoc = await PDFDocument.create();

  for (const file of files) {
    const arrayBuffer = await readFileAsArrayBuffer(file);
    let image;

    if (file.type === 'image/jpeg') image = await pdfDoc.embedJpg(arrayBuffer);
    else if (file.type === 'image/png') image = await pdfDoc.embedPng(arrayBuffer);
    else throw new LocalizedError("pdf-document.this.image.format.cannot.be.included.in.493031");

    const pageWidth = 595.28;
    const pageHeight = 841.89;
    const page = pdfDoc.addPage([pageWidth, pageHeight]);
    const { width, height } = image.scale(1);
    const availableWidth = pageWidth - layout.margin * 2;
    const availableHeight = pageHeight - layout.margin * 2;
    const scale = Math.min(availableWidth / width, availableHeight / height);
    const displayWidth = width * scale;
    const displayHeight = height * scale;

    page.drawImage(image, {
      x: (pageWidth - displayWidth) / 2,
      y: (pageHeight - displayHeight) / 2,
      width: displayWidth,
      height: displayHeight,
    });
  }

  return pdfDoc.save();
};

export interface PDFPageLayout {
  width: number;
  height: number;
  elements: PDFImageElement[];
}

export interface PDFImageElement {
  file: File;
  x: number;
  y: number;
  width: number;
  height: number;
}

export const createPDFFromLayout = async (pages: PDFPageLayout[]): Promise<Uint8Array> => {
  const pdfDoc = await PDFDocument.create();
  const imageCache = new WeakMap<File, Promise<any>>();

  const loadEmbeddedImage = async (file: File) => {
    const cached = imageCache.get(file);
    if (cached) return cached;

    const promise = (async () => {
      const arrayBuffer = await readFileAsArrayBuffer(file);
      if (file.type === 'image/jpeg') return pdfDoc.embedJpg(arrayBuffer);
      if (file.type === 'image/png') return pdfDoc.embedPng(arrayBuffer);
      throw new LocalizedError("pdf-document.unsupported.image.type.3e9279", { v0: file.type });
    })();

    imageCache.set(file, promise);
    return promise;
  };

  for (const layout of pages) {
    const page = pdfDoc.addPage([
      layout.width > 0 ? layout.width : 595.28,
      layout.height > 0 ? layout.height : 841.89,
    ]);
    const { width: pageWidth, height: pageHeight } = page.getSize();

    for (const element of layout.elements) {
      const image = await loadEmbeddedImage(element.file);
      const pdfX = element.x * pageWidth;
      const pdfY = pageHeight - element.y * pageHeight;
      const pdfW = element.width * pageWidth;
      const pdfH = element.height * pageHeight;

      page.drawImage(image, {
        x: pdfX,
        y: pdfY - pdfH,
        width: pdfW,
        height: pdfH,
      });
    }
  }

  return pdfDoc.save();
};

/** One page per file, which is the Android tool's `pagesPerSplit=1` default. */
export const splitPDF = async (file: File, signal?: AbortSignal): Promise<SplitResult> =>
  splitPDFByPagesPerFile(file, 1, [], undefined, signal);

export interface SplitResult {
  blob: Blob;
  /** True when more than one part was produced and the parts had to be zipped to be delivered. */
  isArchive: boolean;
  partCount: number;
  /**
   * The ZIP's PDFs under their entry names, in order, when the caller asked for them (`keepParts`):
   * parts saved one by one need not be read back out of the ZIP.
   */
  parts?: SplitPart[];
}

export interface SplitPart { name: string; blob: Blob }

/** Zips the parts; with `keepParts`, also hands them back as PDFs. */
const zipSplitParts = async (entries: Array<{ name: string; bytes: Uint8Array }>, keepParts: boolean, signal?: AbortSignal): Promise<SplitResult> => {
  const zip = new JSZip();
  entries.forEach((entry) => zip.file(entry.name, entry.bytes));
  await pdfJobCheckpoint(signal, true);
  const archive = await zip.generateAsync({ type: 'blob' });
  await pdfJobCheckpoint(signal, true);
  return {
    blob: archive,
    isArchive: true,
    partCount: entries.length,
    ...(keepParts ? { parts: entries.map((entry) => ({ name: entry.name, blob: new Blob([entry.bytes], { type: 'application/pdf' }) })) } : {}),
  };
};

/**
 * `SplitPdfToolProcessor` in the Android app.
 *
 * A split that yields a single part is a single PDF on both surfaces — the app writes one file
 * instead of a folder, so handing back a one-entry zip here would make the same request produce a
 * different kind of result depending on which surface ran it. Multi-part names follow the app's
 * `part_<n>_<pageLabel>.pdf`.
 */
export const splitPDFByPagesPerFile = async (
  file: File,
  pagesPerFile: number,
  selectedPageIndices: number[] = [],
  onProgress?: (current: number, total: number) => void,
  signal?: AbortSignal,
  keepParts = false,
): Promise<SplitResult> => {
  await pdfJobCheckpoint(signal);
  const sanitizedPagesPerFile = Math.max(1, Math.floor(pagesPerFile || 1));
  const arrayBuffer = await readFileAsArrayBuffer(file);
  throwIfPdfJobAborted(signal);
  const pdfDoc = await loadPdfLib(arrayBuffer);
  throwIfPdfJobAborted(signal);
  const totalPages = pdfDoc.getPageCount();
  if (totalPages === 0) {
    throw new LocalizedError("android-parity.selected.pdf.has.no.pages.3882f9");
  }

  const exportIndices = resolveOptionalPageSelection(
    selectedPageIndices.map((index) => index + 1),
    totalPages,
    'Pages to split',
  );
  const totalParts = Math.ceil(exportIndices.length / sanitizedPagesPerFile);

  if (totalParts <= 1) {
    const singlePdf = await PDFDocument.create();
    const copiedPages = await copyPagesWithForms(singlePdf, pdfDoc, exportIndices);
    await pdfJobCheckpoint(signal, true);
    for (let index = 0; index < copiedPages.length; index += 1) {
      throwIfPdfJobAborted(signal);
      const page = copiedPages[index];
      onProgress?.(index + 1, exportIndices.length);
      singlePdf.addPage(page);
      if ((index + 1) % 8 === 0) await pdfJobCheckpoint(signal, true);
    }
    await pdfJobCheckpoint(signal, true);
    removeUnusedPdfObjects(singlePdf);
    const bytes = await singlePdf.save();
    await pdfJobCheckpoint(signal, true);
    return {
      blob: new Blob([bytes], { type: 'application/pdf' }),
      isArchive: false,
      partCount: 1,
    };
  }

  const entries: Array<{ name: string; bytes: Uint8Array }> = [];
  for (let startIndex = 0; startIndex < exportIndices.length; startIndex += sanitizedPagesPerFile) {
    await pdfJobCheckpoint(signal, true);
    const chunk = exportIndices.slice(startIndex, startIndex + sanitizedPagesPerFile);
    const partNumber = Math.floor(startIndex / sanitizedPagesPerFile) + 1;
    onProgress?.(partNumber, totalParts);
    const partPdf = await PDFDocument.create();
    const copiedPages = await copyPagesWithForms(partPdf, pdfDoc, chunk);
    throwIfPdfJobAborted(signal);
    copiedPages.forEach((page) => partPdf.addPage(page));
    removeUnusedPdfObjects(partPdf);
    const partBytes = await partPdf.save();
    throwIfPdfJobAborted(signal);
    entries.push({ name: `part_${partNumber}_${buildPageExportLabel(chunk)}.pdf`, bytes: partBytes });
  }

  return zipSplitParts(entries, keepParts, signal);
};

/** Greedy, measured split matching Android's maximum-size mode. Every candidate PDF is actually
 * serialized before it is accepted, so the limit is based on output bytes rather than a page-count
 * guess. A page that exceeds the limit on its own is refused with a recovery instruction. */
export const splitPDFByMaximumSize = async (
  file: File,
  maximumSizeMb: number,
  selectedPageIndices: number[] = [],
  onProgress?: (current: number, total: number) => void,
  signal?: AbortSignal,
  keepParts = false,
): Promise<SplitResult> => {
  await pdfJobCheckpoint(signal);
  const maximumBytes = Math.floor(maximumSizeMb * 1024 * 1024);
  if (!Number.isFinite(maximumBytes) || maximumBytes < 1024 * 1024) {
    throw new LocalizedError("pdf-document.maximum.split.size.must.be.at.least.c94100");
  }

  const sourceBytes = await readFileAsArrayBuffer(file);
  throwIfPdfJobAborted(signal);
  const source = await loadPdfLib(sourceBytes);
  throwIfPdfJobAborted(signal);
  const totalPages = source.getPageCount();
  if (!totalPages) throw new LocalizedError("android-parity.selected.pdf.has.no.pages.3882f9");
  const indices = resolveOptionalPageSelection(
    selectedPageIndices.map((index) => index + 1),
    totalPages,
    'Pages to split',
  );

  const serialize = async (chunk: number[]) => {
    throwIfPdfJobAborted(signal);
    const candidate = await PDFDocument.create();
    const pages = await copyPagesWithForms(candidate, source, chunk);
    throwIfPdfJobAborted(signal);
    pages.forEach((page) => candidate.addPage(page));
    removeUnusedPdfObjects(candidate);
    const bytes = await candidate.save();
    throwIfPdfJobAborted(signal);
    return bytes;
  };

  const parts: Array<{ indices: number[]; bytes: Uint8Array }> = [];
  let current: number[] = [];
  let currentBytes: Uint8Array | null = null;
  for (let position = 0; position < indices.length; position += 1) {
    await pdfJobCheckpoint(signal, true);
    const pageIndex = indices[position];
    const candidateIndices = [...current, pageIndex];
    const candidateBytes = await serialize(candidateIndices);
    if (candidateBytes.byteLength <= maximumBytes) {
      current = candidateIndices;
      currentBytes = candidateBytes;
    } else if (current.length) {
      parts.push({ indices: current, bytes: currentBytes ?? await serialize(current) });
      const singleBytes = await serialize([pageIndex]);
      if (singleBytes.byteLength > maximumBytes) {
        throw new LocalizedError("pdf-document.page.exceeds.the.mb.limit.on.its.16eb2d", { v0: pageIndex + 1, v1: maximumSizeMb });
      }
      current = [pageIndex];
      currentBytes = singleBytes;
    } else {
      throw new LocalizedError("pdf-document.page.exceeds.the.mb.limit.on.its.16eb2d", { v0: pageIndex + 1, v1: maximumSizeMb });
    }
    onProgress?.(position + 1, indices.length);
  }
  if (current.length) parts.push({ indices: current, bytes: currentBytes ?? await serialize(current) });

  await pdfJobCheckpoint(signal, true);
  if (parts.length === 1) {
    return { blob: new Blob([parts[0].bytes], { type: 'application/pdf' }), isArchive: false, partCount: 1 };
  }
  return zipSplitParts(parts.map((part, index) => ({ name: `part_${index + 1}_${buildPageExportLabel(part.indices)}.pdf`, bytes: part.bytes })), keepParts, signal);
};

/**
 * `ExtractPagesToolProcessor`. Takes 0-based indices, and refuses an empty or out-of-range
 * selection with the app's wording instead of quietly producing a zero-page PDF.
 */
export const extractPages = async (
  file: File,
  pageIndices: number[],
  label = 'Pages to extract',
  signal?: AbortSignal,
): Promise<Uint8Array> => {
  await pdfJobCheckpoint(signal);
  const arrayBuffer = await readFileAsArrayBuffer(file);
  throwIfPdfJobAborted(signal);
  const pdfDoc = await loadPdfLib(arrayBuffer);
  throwIfPdfJobAborted(signal);
  const totalPages = pdfDoc.getPageCount();
  if (totalPages === 0) {
    throw new LocalizedError("android-parity.selected.pdf.has.no.pages.3882f9");
  }

  const resolved = resolvePageSelection(pageIndices.map((index) => index + 1), totalPages, label);
  const newPdf = await PDFDocument.create();
  const copiedPages = await copyPagesWithForms(newPdf, pdfDoc, resolved);
  await pdfJobCheckpoint(signal, true);
  for (let index = 0; index < copiedPages.length; index += 1) {
    throwIfPdfJobAborted(signal);
    newPdf.addPage(copiedPages[index]);
    if ((index + 1) % 8 === 0) await pdfJobCheckpoint(signal, true);
  }
  await pdfJobCheckpoint(signal, true);
  removeUnusedPdfObjects(newPdf);
  const bytes = await newPdf.save();
  await pdfJobCheckpoint(signal, true);
  return bytes;
};

/**
 * `DeletePagesToolProcessor`. The app refuses to delete every page and refuses inputs over 128 MB,
 * both of which used to fall through here — deleting everything produced an empty document rather
 * than an explanation.
 */
export const deletePagesFromPDF = async (file: File, pageIndicesToDelete: number[]): Promise<Uint8Array> => {
  if (file.size > MAX_DELETE_PAGES_INPUT_BYTES) {
    throw new LocalizedError("android-parity.this.pdf.is.too.big.to.remove.b67882");
  }

  const arrayBuffer = await readFileAsArrayBuffer(file);
  const pdfDoc = await loadPdfLib(arrayBuffer);
  const totalPages = pdfDoc.getPageCount();
  if (totalPages === 0) {
    throw new LocalizedError("android-parity.selected.pdf.has.no.pages.3882f9");
  }

  const deleteIndices = resolvePageSelection(
    pageIndicesToDelete.map((index) => index + 1),
    totalPages,
    'Pages to delete',
  );
  if (deleteIndices.length >= totalPages) {
    throw new LocalizedError("android-parity.you.cannot.delete.all.pages.58dee9");
  }

  const keptIndices = remainingPageIndices(totalPages, new Set(deleteIndices));
  const newPdf = await PDFDocument.create();
  const copiedPages = await copyPagesWithForms(newPdf, pdfDoc, keptIndices);
  copiedPages.forEach((page) => newPdf.addPage(page));
  removeUnusedPdfObjects(newPdf);
  return newPdf.save();
};

/**
 * `ReorderPagesToolProcessor`. Takes 0-based indices and requires a complete permutation, so a
 * dropped or duplicated page is reported rather than silently written out.
 */
export const reorderPDFPages = async (file: File, pageOrderIndices: number[]): Promise<Uint8Array> => {
  const arrayBuffer = await readFileAsArrayBuffer(file);
  const pdfDoc = await loadPdfLib(arrayBuffer);
  const totalPages = pdfDoc.getPageCount();
  if (totalPages === 0) {
    throw new LocalizedError("android-parity.selected.pdf.has.no.pages.3882f9");
  }

  const order = resolvePageOrder(pageOrderIndices.map((index) => index + 1), totalPages);
  const newPdf = await PDFDocument.create();
  const copiedPages = await copyPagesWithForms(newPdf, pdfDoc, order);
  copiedPages.forEach((page) => newPdf.addPage(page));
  removeUnusedPdfObjects(newPdf);
  return newPdf.save();
};

/**
 * `RotatePagesToolProcessor` in the Android app.
 *
 * Quarter turns are written as `/Rotate`, which costs nothing and keeps the page byte-identical.
 * Any other angle has to be redrawn, and is redrawn shrunk by `pageRotationFitScale` so the
 * corners stay on the sheet. The app rasterizes at that point; embedding the page as a form
 * XObject keeps the text selectable, which is strictly better and produces the same geometry.
 *
 * `rotations` carries 0-based page indices and degrees relative to the page's current orientation.
 */
export const rotateSpecificPages = async (
  file: File,
  rotations: { pageIndex: number; rotation: number }[],
  onProgress?: (current: number, total: number) => void,
): Promise<Uint8Array> => {
  const arrayBuffer = await readFileAsArrayBuffer(file);
  const sourcePdf = await loadPdfLib(arrayBuffer);
  const totalPages = sourcePdf.getPageCount();
  if (totalPages === 0) {
    throw new LocalizedError("android-parity.selected.pdf.has.no.pages.3882f9");
  }

  const requested = new Map<number, number>();
  rotations.forEach(({ pageIndex, rotation }) => {
    if (pageIndex < 0 || pageIndex >= totalPages) return;
    const sanitized = sanitizePageRotationDegrees(rotation);
    if (sanitized !== 0) requested.set(pageIndex, sanitized);
  });

  const allQuarterTurns = [...requested.values()].every(
    (degreesValue) => pageRotationMetadataDegreesOrNull(degreesValue) !== null,
  );

  if (allQuarterTurns) {
    const pages = sourcePdf.getPages();
    let completed = 0;
    [...requested.entries()]
      .sort(([left], [right]) => left - right)
      .forEach(([pageIndex, degreesValue]) => {
        completed += 1;
        onProgress?.(completed, requested.size);
        const page = pages[pageIndex];
        const current = shownPageRotation(page.getRotation().angle);
        const metadataDegrees = pageRotationMetadataDegreesOrNull(degreesValue) ?? 0;
        page.setRotation(degrees((current + metadataDegrees) % 360));
      });
    return sourcePdf.save();
  }

  const outputPdf = await PDFDocument.create();
  for (let pageIndex = 0; pageIndex < totalPages; pageIndex += 1) {
    onProgress?.(pageIndex + 1, totalPages);
    const requestedDegrees = requested.get(pageIndex) ?? 0;
    const metadataDegrees = pageRotationMetadataDegreesOrNull(requestedDegrees);

    if (metadataDegrees !== null) {
      const [copied] = await outputPdf.copyPages(sourcePdf, [pageIndex]);
      const current = shownPageRotation(copied.getRotation().angle);
      copied.setRotation(degrees((current + metadataDegrees) % 360));
      outputPdf.addPage(copied);
      continue;
    }

    // A free angle is applied to the page's *visual* orientation, so any existing `/Rotate` is
    // folded into the total and dropped from the output rather than being applied twice.
    const sourcePage = sourcePdf.getPage(pageIndex);
    const { width, height } = sourcePage.getSize();
    const existingRotation = shownPageRotation(sourcePage.getRotation().angle);
    const totalRotation = sanitizePageRotationDegrees(existingRotation + requestedDegrees);
    const fitScale = pageRotationFitScale(width, height, totalRotation);
    const drawnWidth = width * fitScale;
    const drawnHeight = height * fitScale;
    const origin = rotatedBoxOrigin(width / 2, height / 2, drawnWidth, drawnHeight, totalRotation);

    const embedded = await outputPdf.embedPage(sourcePage);
    const outputPage = outputPdf.addPage([width, height]);
    outputPage.drawPage(embedded, {
      x: origin.x,
      y: origin.y,
      width: drawnWidth,
      height: drawnHeight,
      rotate: degrees(totalRotation),
    });
  }

  return outputPdf.save();
};

/** Every page by the same amount, which is the app's `degrees=<n>` option with no `pages=` token. */
export const rotatePDF = async (file: File, rotation: number): Promise<Uint8Array> => {
  const arrayBuffer = await readFileAsArrayBuffer(file);
  const pageCount = (await loadPdfLib(arrayBuffer)).getPageCount();
  return rotateSpecificPages(
    file,
    Array.from({ length: pageCount }, (_, pageIndex) => ({ pageIndex, rotation })),
  );
};

/** The long side of the small drawing each page is compared by. */
const SHOWN_PAGE_SIZE = 256;
/** A small drawing of a page, with its form fields and comments drawn. */
const drawShownPage = async (page: any): Promise<Uint8ClampedArray> => {
  const { width, height } = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: SHOWN_PAGE_SIZE / Math.max(width, height, 1) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(viewport.width));
  canvas.height = Math.max(1, Math.ceil(viewport.height));
  const context = pageCanvasContext(canvas);
  if (!context) throw new LocalizedError("pdf-document.canvas.context.failed.0fc40a");
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: context, viewport }).promise;
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  canvas.width = 0;
  canvas.height = 0;
  return pixels;
};

/** What a reader reads on a page besides its drawing: size, rotation, words, comment and widget values. */
const shownPageFacts = async (page: any): Promise<string> => {
  const { width, height } = page.getViewport({ scale: 1 });
  const words = (await page.getTextContent()).items.map((item: { str?: string }) => item.str ?? '').join('|');
  const notes = (await page.getAnnotations()).map((note: any) => [
    note.subtype, (note.rect ?? []).map((value: number) => Math.round(value)), note.fieldName ?? null,
    note.fieldValue ?? null, note.contentsObj?.str ?? null, note.url ?? null, note.exportValue ?? null,
    note.buttonValue ?? null,
  ]);
  return JSON.stringify([Math.round(width), Math.round(height), page.rotate, words, notes]);
};

/** Every form field's value, including fields on no page. */
const shownFieldValues = async (doc: any): Promise<string> => JSON.stringify(
  Object.entries((await doc.getFieldObjects()) ?? {}).sort(([a], [b]) => a.localeCompare(b))
    .map(([fieldName, widgets]) => [fieldName, (widgets as any[]).map((field) => [field.type ?? null, field.value ?? null])]),
);

/**
 * Page `number` of a fresh load of both documents, ready to draw (pageDrawingsMatchInLoads).
 * Closing it destroys both documents.
 */
const loadPageDrawers = async (
  openOne: () => Promise<any>,
  openOther: () => Promise<any>,
  number: number,
): Promise<LoadedPageDrawers> => {
  const one = await openOne();
  let other: any = null;
  const close = async () => {
    await Promise.all([one.destroy(), other?.destroy()]);
  };
  try {
    other = await openOther();
    const [page, otherPage] = [await one.getPage(number), await other.getPage(number)];
    return { drawOne: () => drawShownPage(page), drawOther: () => drawShownPage(otherPage), close };
  } catch (error) {
    await close();
    throw error;
  }
};

/**
 * Whether two documents show the same pages: on every page the same size, rotation, words,
 * comment and widget values and the same drawing, pixel for pixel (with form fields and comments
 * drawn), and the same form-field values. A page whose words are the same but whose drawing or a
 * field value is not, or a scan, still differs. A page whose drawings differ is drawn again, and
 * then compared in fresh loads of both documents (`openOne`, `openOther`), because pdf.js's noise
 * can last for one load (services/pageDrawingMatch.ts). Pages are compared one at a time, so only
 * one page's drawings are held.
 */
const showSamePages = async (
  one: any,
  other: any,
  openOne: () => Promise<any>,
  openOther: () => Promise<any>,
): Promise<boolean> => {
  if (one.numPages !== other.numPages) return false;
  for (let number = 1; number <= one.numPages; number += 1) {
    const [page, otherPage] = [await one.getPage(number), await other.getPage(number)];
    try {
      if (await shownPageFacts(page) !== await shownPageFacts(otherPage)) return false;
      if (!(await pageDrawingsMatchInLoads(
        () => drawShownPage(page),
        () => drawShownPage(otherPage),
        () => loadPageDrawers(openOne, openOther, number),
      ))) return false;
    } finally {
      page.cleanup();
      otherPage.cleanup();
    }
  }
  return await shownFieldValues(one) === await shownFieldValues(other);
};

/**
 * qpdf's WebAssembly build stops at damage that pdf-lib and pdf.js read past, such as wrong xref
 * offsets (corpus run, Dec 2026). When pdf-lib's clean copy shows the same pages as pdf.js (see
 * showSamePages: size, rotation, words, a small drawing, field and comment values), qpdf runs again
 * on that copy. A copy that differs was read from another version of the file, so the file is
 * refused instead (reviews pdfchef-correctness-1 finding 1, pdfchef-followups-1 must-fix 1). When pdf.js cannot open the file either, its reason (damaged, not a PDF, locked) is
 * the error, so the screen can say what is wrong. An encrypted file is never rewritten (pdf-lib
 * refuses it): when pdf.js opened it, it is damaged, not a password problem (finding 3).
 */
const runQpdfOnReadableCopy = async (
  file: File,
  input: Uint8Array,
  run: (bytes: Uint8Array) => Promise<Uint8Array>,
  password = '',
) => {
  try {
    return await run(input);
  } catch (error) {
    if (!qpdfStoppedOnFile(error)) throw error;
    // The password is tried only on a file that asks for one, so a file that is not a PDF is
    // still named as that. Both documents draw text as paths, so the comparison does not depend on
    // the browser's font loading (services/pageDrawingMatch.ts).
    const compared = { glyphsAsPaths: true };
    const openShown = () => loadDisposablePDFDocument(file, compared).catch((reason) => {
      if (!password || classifyPdfError(reason) !== 'locked') throw reason;
      return loadProtectedPDFDocument(file, password, compared);
    });
    let shown: any;
    try {
      shown = await openShown();
    } catch (reason) {
      throw classifyPdfError(reason) ? reason : error;
    }
    let copy: Uint8Array | null = null;
    try {
      const pdfDoc = await loadPdfLib(input.slice(), { updateMetadata: false }).catch(() => null);
      if (pdfDoc && shown.numPages > 0 && pdfDoc.getPageCount() === shown.numPages) {
        const saved = await pdfDoc.save({ useObjectStreams: false });
        copy = saved;
        const openCopy = () => loadDisposablePDFDocument(new File([saved], file.name, { type: 'application/pdf' }), compared);
        const copied = await openCopy();
        try {
          if (!(await showSamePages(shown, copied, openShown, openCopy))) copy = null;
        } finally {
          await copied.destroy();
        }
      }
    } catch {
      copy = null;
    } finally {
      await shown.destroy();
    }
    if (!copy) throw unreadablePdfError(error);
    return runQpdfOnCopy(run, copy, () => unreadablePdfError(error));
  }
};

export const protectPDF = async (file: File, password: string): Promise<Uint8Array> => {
  const exactPassword = password;
  if (!exactPassword || !/\S/.test(exactPassword)) {
    throw new LocalizedError("android-parity.password.is.required.to.protect.a.pdf.5153a4");
  }
  // The Android processor enforces the same floor, so a 3-character password is rejected on both
  // surfaces rather than producing a file whose protection is theatre.
  if (exactPassword.length < MIN_PROTECT_PASSWORD_LENGTH) {
    throw new LocalizedError("android-parity.password.must.be.at.least.4.characters.cf116c");
  }

  const input = new Uint8Array(await readFileAsArrayBuffer(file));
  return runQpdfOnReadableCopy(file, input, (bytes) => encryptPdfWithAes128(bytes, exactPassword));
};

export const getPDFMetadata = async (file: File): Promise<PDFMetadata> => {
  const arrayBuffer = await readFileAsArrayBuffer(file);
  const pdfDoc = await loadPdfLib(arrayBuffer, { updateMetadata: false });
  return {
    title: pdfDoc.getTitle(),
    author: pdfDoc.getAuthor(),
    subject: pdfDoc.getSubject(),
    keywords: pdfDoc.getKeywords(),
    creator: pdfDoc.getCreator(),
    producer: pdfDoc.getProducer(),
    creationDate: pdfDoc.getCreationDate(),
    modificationDate: pdfDoc.getModificationDate(),
  };
};

/**
 * `MetadataPdfToolProcessor` plus `parseMetadataUpdateOptions`/`MetadataUpdateOptions.asMap`.
 *
 * Undefined fields are unchanged; explicitly empty fields are cleared. Clearing all six can
 * be followed by new values, so editing one box after Clear does not restore old properties.
 */
export const setPDFMetadata = async (
  file: File,
  metadata: PDFMetadata,
  options?: { clearAll?: boolean },
): Promise<Uint8Array> => {
  const arrayBuffer = await readFileAsArrayBuffer(file);
  const pdfDoc = await loadPdfLib(arrayBuffer, { updateMetadata: false });

  if (options?.clearAll) {
    pdfDoc.setTitle('');
    pdfDoc.setAuthor('');
    pdfDoc.setSubject('');
    pdfDoc.setKeywords([]);
    pdfDoc.setCreator('');
    pdfDoc.setProducer('');
  }

  const write = (value: string | undefined, apply: (sanitized: string) => void) => {
    if (value === undefined) return;
    const sanitized = sanitizePdfText(value);
    apply(sanitized);
  };

  write(metadata.title, (value) => pdfDoc.setTitle(value));
  write(metadata.author, (value) => pdfDoc.setAuthor(value));
  write(metadata.subject, (value) => pdfDoc.setSubject(value));
  // The app stores the keywords string verbatim; pdf-lib joins the array with a space, so a
  // single-element array round-trips the same text instead of re-splitting the user's phrasing.
  write(metadata.keywords, (value) => pdfDoc.setKeywords([value]));
  write(metadata.creator, (value) => pdfDoc.setCreator(value));
  write(metadata.producer, (value) => pdfDoc.setProducer(value));

  if (metadata.creationDate !== undefined) pdfDoc.setCreationDate(metadata.creationDate);
  if (metadata.modificationDate !== undefined) pdfDoc.setModificationDate(metadata.modificationDate);
  return pdfDoc.save();
};

export const getPDFPageCount = async (file: File): Promise<number> => {
  const cached = pageCountCache.get(file);
  if (cached) return cached;

  // A file that cannot be counted cannot be split or extracted either, so the reason is given now
  // rather than a count of zero, which read as "this PDF has no pages".
  const next = (async () => {
    let pdfDoc: PDFDocument;
    try {
      pdfDoc = await loadPdfLib(await readFileAsArrayBuffer(file), { ignoreEncryption: true });
    } catch (error) {
      throw unreadablePdfError(error);
    }
    // Every page-changing tool loads without ignoreEncryption, which an encrypted file fails.
    // Asked first: an encrypted page tree cannot be counted either.
    if (pdfDoc.isEncrypted) throw new LocalizedError('error.pdfLocked');
    try {
      // A damaged page tree loads, then fails here with a TypeError (round 4, desktop-03).
      return pdfDoc.getPageCount();
    } catch (error) {
      throw unreadablePdfError(error);
    }
  })();

  pageCountCache.set(file, next);
  return next;
};

/** A failure to read a PDF's structure, as the reader's problem: kept when already classified, else "could not be read". */
const unreadablePdfError = (error: unknown): unknown => {
  if (classifyPdfError(error)) return error;
  const unreadable = new LocalizedError('error.pdfUnreadable');
  unreadable.cause = error;
  return unreadable;
};

/**
 * `FlattenPdfToolProcessor`. The app calls `documentCatalog?.acroForm?.flatten()`, so a PDF with no
 * form is re-saved untouched instead of failing; pdf-lib's `getForm()` synthesises an empty form
 * whose `flatten()` can still throw on unsupported widgets, so that case degrades the same way.
 */
export const flattenPDF = async (file: File): Promise<Uint8Array> => {
  const arrayBuffer = await readFileAsArrayBuffer(file);
  const pdfDoc = await loadPdfLib(arrayBuffer);
  if (pdfDoc.getPageCount() === 0) {
    throw new LocalizedError("android-parity.selected.pdf.has.no.pages.3882f9");
  }

  const hasAcroForm = pdfDoc.catalog.lookup(PDFName.of('AcroForm')) !== undefined;
  if (hasAcroForm) {
    flattenFormFields(pdfDoc);
  }

  return pdfDoc.save();
};

export const repairPDF = async (file: File): Promise<Uint8Array> => {
  const arrayBuffer = await readFileAsArrayBuffer(file);
  const pdfDoc = await loadPdfLib(arrayBuffer);
  if (pdfDoc.getPageCount() === 0) throw new LocalizedError("android-parity.selected.pdf.has.no.pages.3882f9");
  return pdfDoc.save({ useObjectStreams: false });
};

const removeCommentAnnotations = (pdfDoc: PDFDocument) => {
  for (const page of pdfDoc.getPages()) {
    const annotations = page.node.Annots();
    if (annotations) {
      for (let index = annotations.size() - 1; index >= 0; index -= 1) {
        const annotation = annotations.lookup(index, PDFDict);
        if (annotation.lookup(PDFName.of('Subtype')) !== PDFName.of('Widget')) annotations.remove(index);
      }
    }
    page.node.delete(PDFName.of('AA'));
  }
};

/** pdf-lib otherwise serializes detached objects, leaving removed private data recoverable. */
export const removePDFMetadata = async (file: File): Promise<Uint8Array> =>
  removeHiddenInfo(await readFileAsArrayBuffer(file));

export const removePDFAnnotations = async (file: File): Promise<Uint8Array> => {
  const arrayBuffer = await readFileAsArrayBuffer(file);
  const pdfDoc = await loadPdfLib(arrayBuffer, { updateMetadata: false });
  removeCommentAnnotations(pdfDoc);
  removeUnusedPdfObjects(pdfDoc);
  return pdfDoc.save();
};

export const sanitizePDF = async (file: File): Promise<Uint8Array> => {
  const arrayBuffer = await readFileAsArrayBuffer(file);
  const pdfDoc = await loadPdfLib(arrayBuffer, {
    updateMetadata: false,
  });

  removeCommentAnnotations(pdfDoc);

  // Loading a saved intermediate document makes pdf-lib stamp a new Producer/ModDate. Clear
  // metadata after every structural mutation and save once so sanitize stays metadata-free.
  clearPDFMetadataAndCatalogActions(pdfDoc);
  removeUnusedPdfObjects(pdfDoc);

  return pdfDoc.save();
};

export interface CropBoxOptions {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

const normalizeCropMargin = (value: number) => Math.max(0, Math.min(40, Number.isFinite(value) ? value : 0));

export const cropPDFMargins = async (file: File, options: CropBoxOptions): Promise<Uint8Array> => {
  const arrayBuffer = await readFileAsArrayBuffer(file);
  const pdfDoc = await loadPdfLib(arrayBuffer);
  const margins = {
    top: normalizeCropMargin(options.top),
    right: normalizeCropMargin(options.right),
    bottom: normalizeCropMargin(options.bottom),
    left: normalizeCropMargin(options.left),
  };

  for (const page of pdfDoc.getPages()) {
    // Trim what is currently visible, not the sheet it was cut from.
    //
    // getSize() reports the MediaBox and drops its origin, so cropping twice
    // used to throw the first crop away — a 20% trim followed by a 5% nudge
    // came back BIGGER than the 20% — and any page whose MediaBox does not
    // start at 0,0 (common from imposition and scanner software) was trimmed
    // against the wrong corner.
    const geometry = getPdfPageVisualGeometry(page);
    const box = { x: geometry.cropX, y: geometry.cropY, width: geometry.cropWidth, height: geometry.cropHeight };
    // The controls name visible edges; a clockwise quarter turn maps visible top to PDF left.
    const edges = [margins.top, margins.right, margins.bottom, margins.left];
    const turns = normalizePageRotation(page.getRotation().angle) / 90;
    const [topMargin, rightMargin, bottomMargin, leftMargin] = edges.map((_, index) => edges[(index + turns) % 4]);
    const left = box.width * (leftMargin / 100);
    const bottom = box.height * (bottomMargin / 100);
    const right = box.width * (rightMargin / 100);
    const top = box.height * (topMargin / 100);
    // Each margin is bounded to 40%, so at least 20% always remains.
    const cropWidth = box.width - left - right;
    const cropHeight = box.height - top - bottom;

    page.setCropBox(box.x + left, box.y + bottom, cropWidth, cropHeight);
  }

  return pdfDoc.save();
};

export { headerFooterFontSize, headerFooterLines, interpolateHeaderFooterText, type HeaderFooterOptions } from './headerFooterText';

export const addHeaderFooterToPDF = async (file: File, options: HeaderFooterOptions): Promise<Uint8Array> => {
  const arrayBuffer = await readFileAsArrayBuffer(file);
  const pdfDoc = await loadPdfLib(arrayBuffer);
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const pages = pdfDoc.getPages();
  const fontSize = headerFooterFontSize(options.fontSize);
  const totalPages = pages.length;

  pages.forEach((page, index) => {
    const pageNumber = index + 1;
    const geometry = getPdfPageVisualGeometry(page);
    const { width, height } = getVisualPageSize(geometry);
    const { header, footer } = headerFooterLines(options, pageNumber, totalPages);

    if (header) {
      const headerWidth = font.widthOfTextAtSize(header, fontSize);
      const origin = visualPointToPdf(geometry, Math.max(24, (width - headerWidth) / 2), fontSize + 18);
      page.drawText(header, {
        x: origin.x,
        y: origin.y,
        rotate: degrees(geometry.rotation),
        size: fontSize,
        font,
        color: rgb(0.25, 0.25, 0.25),
      });
    }

    if (footer) {
      const footerWidth = font.widthOfTextAtSize(footer, fontSize);
      const origin = visualPointToPdf(geometry, Math.max(24, (width - footerWidth) / 2), height - 18);
      page.drawText(footer, {
        x: origin.x,
        y: origin.y,
        rotate: degrees(geometry.rotation),
        size: fontSize,
        font,
        color: rgb(0.25, 0.25, 0.25),
      });
    }
  });

  return pdfDoc.save();
};

/** A share of ink this small is scanner dust; a one-word line at 8 pt is several times more. */
const DEFAULT_BLANK_INK_THRESHOLD = 0.0003;
/** Large enough that small type still leaves dark pixels after anti-aliasing. */
const BLANK_CHECK_SCALE = 0.4;

const isPageBlank = async (pdfDoc: any, pageIndex: number, threshold: number) => {
  const page = await pdfDoc.getPage(pageIndex + 1);
  // Any word on the page means it is not blank, however small it is drawn.
  const text = await page.getTextContent();
  if (text.items.some((item: { str?: unknown }) => typeof item.str === 'string' && item.str.trim() !== '')) return false;
  const viewport = page.getViewport({ scale: BLANK_CHECK_SCALE });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));

  const context = pageCanvasContext(canvas);
  if (!context) {
    throw new LocalizedError("pdf-document.canvas.context.failed.0fc40a");
  }

  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: context, viewport }).promise;
  whiteBehind(context);

  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  let nonWhite = 0;
  const maxDelta = 28;

  for (let index = 0; index < pixels.length; index += 4) {
    const alpha = pixels[index + 3];
    if (alpha < 20) continue;
    const delta = 255 - Math.min(pixels[index], pixels[index + 1], pixels[index + 2]);
    if (delta > maxDelta) {
      nonWhite += 1;
    }
  }

  return nonWhite / Math.max(1, pixels.length / 4) <= threshold;
};

/**
 * The pages that look blank (1-based), so Remove blank pages can mark them before it runs (path
 * to 9, part 2). Stops between pages when `signal` is aborted.
 */
export const findBlankPages = async (
  file: File,
  options?: { threshold?: number; onProgress?: (current: number, total: number) => void; signal?: AbortSignal },
): Promise<number[]> => {
  const renderedPdf = await loadPDFDocument(file);
  const totalPages = Number(renderedPdf.numPages) || 0;
  const threshold = Math.max(0.0001, Math.min(0.02, options?.threshold ?? DEFAULT_BLANK_INK_THRESHOLD));
  const blankPages: number[] = [];
  for (let pageIndex = 0; pageIndex < totalPages; pageIndex += 1) {
    options?.signal?.throwIfAborted();
    options?.onProgress?.(pageIndex + 1, totalPages);
    if (await isPageBlank(renderedPdf, pageIndex, threshold)) blankPages.push(pageIndex + 1);
  }
  return blankPages;
};

export const removeBlankPagesFromPDF = async (
  file: File,
  options?: {
    threshold?: number;
    onProgress?: (current: number, total: number) => void;
    /** The pages to drop (1-based), as marked on the page grid; found again when left out. */
    pages?: readonly number[];
  },
): Promise<{ bytes: Uint8Array; removedPages: number[] }> => {
  const sourceBuffer = await readFileAsArrayBuffer(file);
  const sourcePdf = await loadPdfLib(sourceBuffer);
  const totalPages = sourcePdf.getPageCount();
  const drop = new Set(options?.pages ?? await findBlankPages(file, options));
  const keptIndices: number[] = [];
  const removedPages: number[] = [];

  for (let pageIndex = 0; pageIndex < totalPages; pageIndex += 1) {
    if (drop.has(pageIndex + 1)) {
      removedPages.push(pageIndex + 1);
    } else {
      keptIndices.push(pageIndex);
    }
  }

  if (keptIndices.length === 0) {
    throw new LocalizedError("pdf-document.all.pages.look.blank.no.output.was.7f5ae1");
  }

  const outputPdf = await PDFDocument.create();
  const copiedPages = await copyPagesWithForms(outputPdf, sourcePdf, keptIndices);
  copiedPages.forEach((page) => outputPdf.addPage(page));
  removeUnusedPdfObjects(outputPdf);

  return {
    bytes: await outputPdf.save(),
    removedPages,
  };
};

/**
 * An empty password is a real request: a PDF that opens without one can still be encrypted to
 * limit changes, and every pdf-lib tool refuses it until it is decrypted.
 */
export const unlockPDF = async (file: File, password: string): Promise<Uint8Array> => {
  const input = new Uint8Array(await readFileAsArrayBuffer(file));
  // An owner-only file opens with no password, which is what Unlock sends for it. A typed password
  // that is wrong for it is not needed, so qpdf runs once more without it (review
  // pdfchef-followups-1, should-fix 1; Batch Unlock can send one before its lock check answers).
  const decrypt = (bytes: Uint8Array) => decryptPdf(bytes, password).catch(async (error) => {
    if (!password || !(await opensWithoutPassword(file))) throw error;
    return decryptPdf(bytes, '');
  });
  return runQpdfOnReadableCopy(file, input, decrypt, password).catch((error) => {
    // A file too large for qpdf, a damaged file, or one that is not a PDF, is named as that rather
    // than as a wrong password.
    if (error instanceof LocalizedError && error.translationKey === 'error.pdfTooLargeForQpdf') throw error;
    const problem = classifyPdfError(error);
    if (problem && problem !== 'locked') throw error;
    throw new LocalizedError("android-parity.unable.to.unlock.pdf.check.password.and.5aefc8");
  });
};

export interface EditorElement {
  id: string;
  type: 'text' | 'image' | 'rectangle' | 'ellipse' | 'line' | 'arrow';
  pageIndex: number;
  x: number;
  y: number;
  width?: number;
  height?: number;
  rotation?: number;
  content: string;
  fontSize?: number;
  color?: string;
  fillColor?: string;
  strokeWidth?: number;
  fontFamily?: string;
  fontWeight?: number;
  fontStyle?: 'normal' | 'italic';
}

/**
 * A paragraph edit that the original PDF text objects can express exactly. Nothing is painted
 * over: the document's own fonts keep drawing the text, so it stays selectable and searchable.
 */
export interface ParagraphDirectEdit {
  mode: 'direct';
  pageIndex: number;
  runEdits: Array<{
    sourceText: string;
    sourcePdfRect: PdfSpaceRect;
    replacementText: string;
  }>;
}

/**
 * A paragraph edit that changed shape — a new line, a removed line break, or text that outgrew
 * the space it had. The paragraph is redrawn, re-embedding the document's own font program when
 * one is available.
 *
 * `runDeletions` removes the original text objects first. That is what keeps the result honest:
 * without it the old words survive underneath the redraw, so the file still searches and copies as
 * the text that is no longer on the page. It also lets a flat background be filled with a vector
 * rectangle instead of a raster patch, because there is nothing left to hide.
 */
export interface ParagraphReflowEdit {
  mode: 'reflow';
  script?: 'devanagari';
  pageIndex: number;
  /** Paragraph box as fractions of the visual page. */
  x: number;
  y: number;
  width: number;
  height: number;
  runDeletions: Array<{ sourceText: string; sourcePdfRect: PdfSpaceRect }>;
  /** Raster re-render of the area, used only when the paragraph does not sit on a flat colour. */
  backgroundImage?: string;
  backgroundColor: string;
  /** True when the area is a single colour, so a vector fill reproduces it exactly. */
  backgroundFlat: boolean;
  /** The highlight the paragraph sits on, which a longer redraw carries on under its new words. */
  highlight?: TextHighlight;
  /**
   * The explicit paragraph rows, one entry per line, each a list of stretches with the face they are
   * drawn in. A paragraph that opens with a bold lead-in stays that way through the redraw.
   */
  lines: Array<Array<{ text: string; face: ParagraphFace; fontSize?: number; color?: string }>>;
  /** Original PDF origins, relative to the paragraph box, shared with the editing preview. */
  lineOrigins?: Array<{ x?: number; y: number }>;
  fontSize: number;
  lineHeight: number;
  align: 'left' | 'center' | 'right' | 'justify';
  /** The paragraph's colour, for every stretch that does not state its own. */
  color: string;
  /**
   * True when the colours were read off the rendered page rather than picked by the reader, so the
   * exact colours of the text this redraw removes may stand in for them.
   */
  colorsSampled?: boolean;
}

/** The removed text's own colour nearest a colour read off the screen, when one is that close. */
const exactInk = (sampled: string, exact: string[] | undefined) => {
  const [r, g, b] = [1, 3, 5].map((index) => Number.parseInt(sampled.slice(index, index + 2), 16));
  let best = sampled;
  let bestDistance = 64;
  exact?.forEach((candidate) => {
    const distance = Math.abs(Number.parseInt(candidate.slice(1, 3), 16) - r)
      + Math.abs(Number.parseInt(candidate.slice(3, 5), 16) - g)
      + Math.abs(Number.parseInt(candidate.slice(5, 7), 16) - b);
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  });
  return best;
};

/**
 * One typeface a redrawn paragraph needs.
 *
 * Latin redraws reuse usable original fonts, falling back to PDF standard faces. Devanagari uses
 * a shaped TrueType face, taking the original font stream when usable and a bundled face otherwise. PDF.js's
 * browser copy of a font is never used as an export font because its metrics can differ.
 */
export interface ParagraphFace {
  /** Stable key so the same face is embedded once per document. */
  key: string;
  family: 'Helvetica' | 'TimesRoman' | 'Courier' | DevanagariFontId;
  bold: boolean;
  italic: boolean;
  /** Original font program used by a Latin redraw when it covers the edited text. */
  embeddedFontId?: EmbeddedPdfFontId;
}

export type ParagraphSaveEdit = ParagraphDirectEdit | ParagraphReflowEdit;

/** Shown when a document's own permissions forbid writing it back. */
export const PDF_EDIT_PERMISSION_MESSAGE = english["error.pdfEditPermission"];

export const savePDFWithAnnotations = async (
  file: File,
  elements: EditorElement[],
  formValues: Record<string, PdfFormFieldValue> = {},
  paragraphEdits: ParagraphSaveEdit[] = [],
): Promise<Uint8Array> => {
  const arrayBuffer = await readFileAsArrayBuffer(file);
  const directParagraphEdits = paragraphEdits.filter(
    (edit): edit is ParagraphDirectEdit => edit.mode === 'direct',
  );
  const reflowParagraphEdits = paragraphEdits.filter(
    (edit): edit is ParagraphReflowEdit => edit.mode === 'reflow',
  );
  let sourceBytes = new Uint8Array(arrayBuffer);
  const nativeEdits = [
    ...directParagraphEdits.flatMap((edit) => edit.runEdits.map((run) => ({
      pageIndex: edit.pageIndex,
      sourceText: run.sourceText,
      replacementText: run.replacementText,
      pdfRect: run.sourcePdfRect,
      // A paragraph edit rewrites whole source runs, so the run and the target are the same span.
      sourceRun: {
        text: run.sourceText,
        start: 0,
        end: run.sourceText.length,
        pdfRect: run.sourcePdfRect,
      },
    }))),
  ];
  // A redrawn paragraph's originals come out by area rather than by matching their text. The words
  // are about to be painted over, so what has to leave the file is whatever the PDF drew inside
  // those rectangles — a question geometry answers even for documents that set each glyph as its
  // own text object, which is where asking the engine to find a matching word used to give up.
  // One area per paragraph, not per run. A single run's rectangle is the box PDF.js reports for
  // that run's advance, and a glyph's real ink routinely reaches past it — an ascender, a descender,
  // an italic overhang. Measured against the whole paragraph those overshoots are interior, so the
  // objects that belong to it are recognised while a line running on past the paragraph still is
  // not.
  const clearedEdits: ParagraphReflowEdit[] = [];
  const clearances = reflowParagraphEdits.flatMap((edit) => {
    const rects = edit.runDeletions.map((run) => run.sourcePdfRect);
    if (rects.length === 0) return [];
    clearedEdits.push(edit);
    // A run's rectangle is measured from its baseline upwards, so every descender in the paragraph
    // hangs below it. Without room for them a line ending in "g" or "y" reads as reaching outside
    // the paragraph and is left in the file. One third of a line is the usual depth of a descender
    // and stays well clear of the next paragraph's ink.
    const lineHeight = Math.max(...rects.map((rect) => Math.abs(rect[3] - rect[1])));
    const descender = Math.max(1, lineHeight * (edit.script === 'devanagari' ? 0.5 : 0.34));
    return [{
      pageIndex: edit.pageIndex,
      pdfRect: [
        Math.min(...rects.map((rect) => Math.min(rect[0], rect[2]))) - (edit.script === 'devanagari' ? 1 : 0),
        Math.min(...rects.map((rect) => Math.min(rect[1], rect[3]))) - descender,
        Math.max(...rects.map((rect) => Math.max(rect[0], rect[2]))) + (edit.script === 'devanagari' ? 1 : 0),
        Math.max(...rects.map((rect) => Math.max(rect[1], rect[3]))) + (edit.script === 'devanagari' ? Math.max(1, lineHeight * 0.15) : 0),
      ] as PdfSpaceRect,
      sourceTexts: edit.script === 'devanagari' ? edit.runDeletions.map((run) => run.sourceText) : undefined,
    }];
  });
  const removedInks = new Map<ParagraphReflowEdit, string[]>();
  if (nativeEdits.length > 0 || clearances.length > 0) {
    const {
      applyNativePdfTextEdits,
      clearNativePdfTextInAreas,
      releaseNativePdfTextDocument,
    } = await import('./pdfNativeTextEditor');
    await releaseNativePdfTextDocument(file);
    if (nativeEdits.length > 0) {
      sourceBytes = await applyNativePdfTextEdits(sourceBytes, nativeEdits);
    }
    if (clearances.length > 0) {
      const cleared = await clearNativePdfTextInAreas(sourceBytes, clearances);
      sourceBytes = cleared.bytes;
      cleared.inks.forEach((inks, index) => removedInks.set(clearedEdits[index], inks));
      if (cleared.uncleared > 0) {
        // Text that reaches outside the repainted area is left where it is, so say so rather than
        // letting the save claim the paragraph's originals are gone.
        throw new LocalizedError("pdf-document.direct.text.edit.failed.some.original.text.0b7352");
      }
    }
  }
  // A file whose only change is a set of in-place text rewrites is already finished: reloading it
  // through pdf-lib would rewrite objects the direct edit deliberately left alone.
  const containsOnlyDirectText = nativeEdits.length > 0
    && reflowParagraphEdits.length === 0
    && elements.length === 0
    && Object.keys(formValues).length === 0;
  if (containsOnlyDirectText) return sourceBytes;
  let pdfDoc: PDFDocument;
  try {
    pdfDoc = await loadPdfLib(sourceBytes);
  } catch (error) {
    // A PDF can carry an owner password that permits reading but forbids changes. It opens and
    // edits perfectly well on screen and then cannot be written, so the reason has to be named
    // here rather than reported as an unexplained failure.
    if (/encrypted/i.test(error instanceof Error ? error.message : '')) {
      throw new LocalizedError("error.pdfEditPermission");
    }
    throw error;
  }
  const pages = pdfDoc.getPages();
  const devanagariWriter = reflowParagraphEdits.some((edit) => edit.script === 'devanagari')
    ? new DevanagariPdfWriter(pdfDoc) : null;
  const fonts = {
    Helvetica: await pdfDoc.embedFont(StandardFonts.Helvetica),
    HelveticaBold: await pdfDoc.embedFont(StandardFonts.HelveticaBold),
    HelveticaOblique: await pdfDoc.embedFont(StandardFonts.HelveticaOblique),
    HelveticaBoldOblique: await pdfDoc.embedFont(StandardFonts.HelveticaBoldOblique),
    TimesRoman: await pdfDoc.embedFont(StandardFonts.TimesRoman),
    TimesRomanBold: await pdfDoc.embedFont(StandardFonts.TimesRomanBold),
    TimesRomanItalic: await pdfDoc.embedFont(StandardFonts.TimesRomanItalic),
    TimesRomanBoldItalic: await pdfDoc.embedFont(StandardFonts.TimesRomanBoldItalic),
    Courier: await pdfDoc.embedFont(StandardFonts.Courier),
    CourierBold: await pdfDoc.embedFont(StandardFonts.CourierBold),
    CourierOblique: await pdfDoc.embedFont(StandardFonts.CourierOblique),
    CourierBoldOblique: await pdfDoc.embedFont(StandardFonts.CourierBoldOblique),
  };

  const hexToRgb = (hex: string) => {
    const normalized = hex.trim().replace('#', '');
    const full = normalized.length === 3
      ? normalized.split('').map((char) => `${char}${char}`).join('')
      : normalized;

    if (!/^[0-9a-fA-F]{6}$/.test(full)) {
      return rgb(0, 0, 0);
    }

    return rgb(
      parseInt(full.slice(0, 2), 16) / 255,
      parseInt(full.slice(2, 4), 16) / 255,
      parseInt(full.slice(4, 6), 16) / 255,
    );
  };

  const form = pdfDoc.getForm();
  const fieldsByName = new Map(form.getFields().map((field) => [field.getName(), field]));

  for (const [fieldName, value] of Object.entries(formValues)) {
    const field = fieldsByName.get(fieldName);
    if (!field) continue;

    try {
      if (field instanceof PDFTextField) {
        field.setText(typeof value === 'string' ? value : '');
        continue;
      }

      if (field instanceof PDFCheckBox) {
        value ? field.check() : field.uncheck();
        continue;
      }

      if (field instanceof PDFRadioGroup) {
        if (typeof value === 'string' && value) field.select(value);
        else field.clear();
        continue;
      }

      if (field instanceof PDFDropdown) {
        if (Array.isArray(value)) {
          if (value.length > 0) field.select(field.isMultiselect() ? value : value[0]);
          else field.clear();
        } else if (typeof value === 'string' && value) {
          field.select(value);
        } else {
          field.clear();
        }
        continue;
      }

      if (field instanceof PDFOptionList) {
        if (Array.isArray(value)) {
          if (value.length > 0) field.select(value);
          else field.clear();
        } else if (typeof value === 'string' && value) {
          field.select(value);
        } else {
          field.clear();
        }
      }
    } catch (error) {
      console.warn(`Failed to set form field "${fieldName}"`, error);
    }
  }

  try {
    form.updateFieldAppearances(fonts.Helvetica);
  } catch (error) {
    // Some valid third-party forms omit /DA on one field. Preserve the document and the values we
    // could set instead of refusing every edit because one pre-existing appearance is malformed.
    console.warn('Some existing form appearances could not be refreshed.', error);
  }

  const visualTextRuns: Array<{ pageIndex: number; text: string; x: number; y: number }> = [];
  const embeddedParagraphFonts = new Map<EmbeddedPdfFontId, Awaited<ReturnType<typeof pdfDoc.embedFont>>>();
  if (reflowParagraphEdits.length > 0) {
    for (const edit of reflowParagraphEdits) {
      if (edit.pageIndex < 0 || edit.pageIndex >= pages.length) continue;
      const page = pages[edit.pageIndex];
      const cropBox = page.getCropBox();
      const geometry = {
        cropX: cropBox.x,
        cropY: cropBox.y,
        cropWidth: cropBox.width,
        cropHeight: cropBox.height,
        rotation: normalizePageRotation(page.getRotation().angle),
      };
      const visualSize = getVisualPageSize(geometry);
      const visualX = edit.x * visualSize.width;
      const visualY = edit.y * visualSize.height;
      const width = edit.width * visualSize.width;
      const height = edit.height * visualSize.height;

      // Successful text-object deletion already exposes the original background. Painting a
      // rectangle or image over it would hide or rasterise table rules and other vector artwork.
      if (edit.runDeletions.length === 0 && (edit.backgroundFlat || !edit.backgroundImage)) {
        // A uniform background reproduces exactly as a filled rectangle, so the page keeps its
        // vectors instead of gaining a resampled image of itself.
        const patch = visualRectangleToPdf(geometry, visualX, visualY, width, height);
        page.drawRectangle({ ...patch, color: hexToRgb(edit.backgroundColor) });
      } else if (edit.runDeletions.length === 0 && edit.backgroundImage) {
        const background = await pdfDoc.embedPng(edit.backgroundImage);
        const center = visualPointToPdf(geometry, visualX + width / 2, visualY + height / 2);
        const origin = rotatedBoxOrigin(center.x, center.y, width, height, geometry.rotation);
        page.drawImage(background, {
          x: origin.x,
          y: origin.y,
          width,
          height,
          rotate: degrees(geometry.rotation),
        });
      }

      // Colours read off the screen are close to the document's but not exact; the text just
      // removed from this paragraph carries the exact ones.
      const inkOf = (sampled: string) => hexToRgb(edit.colorsSampled ? exactInk(sampled, removedInks.get(edit)) : sampled);
      const color = inkOf(edit.color);
      const positioned = layoutParagraphLines(edit.lines, {
        width,
        fontSize: edit.fontSize,
        lineHeight: edit.lineHeight,
        align: edit.align,
        lineOrigins: edit.lineOrigins,
        measure: edit.script === 'devanagari'
          ? (text, face, size) => measureDevanagariText(text, face.family as DevanagariFontId, size)
          : undefined,
        normalizeText: edit.script === 'devanagari' ? (text) => text.replace(/\t/g, '    ') : undefined,
      });
      if (edit.highlight) {
        for (const box of highlightPatches(edit.highlight, positioned)) {
          page.drawRectangle({
            ...visualRectangleToPdf(geometry, visualX + box.left, visualY + box.top, box.right - box.left, box.bottom - box.top),
            color: hexToRgb(edit.highlight.color),
          });
        }
      }
      if (edit.script === 'devanagari' && devanagariWriter) {
        for (let lineIndex = 0; lineIndex < edit.lines.length; lineIndex += 1) {
          const pieces = positioned.filter((piece) => piece.lineIndex === lineIndex).map((piece) => {
            const point = visualPointToPdf(geometry, visualX + piece.x, visualY + piece.y);
            return {
              text: piece.text, fontId: piece.face.family as DevanagariFontId,
              italic: piece.face.italic,
              x: point.x, y: point.y, width: piece.width, fontSize: piece.fontSize,
              color: piece.color ? inkOf(piece.color) : undefined,
            };
          });
          await devanagariWriter.drawLine(page, pieces, edit.fontSize, color, geometry.rotation);
        }
        continue;
      }
      for (const piece of positioned) {
        // Space advances are already in the layout; empty ink needs no PDF text object.
        if (!piece.text.trim()) continue;
        const point = visualPointToPdf(geometry, visualX + piece.x, visualY + piece.y);
        // Check the saved text only when the original objects were removed; overlapping old
        // objects can otherwise make PDF extraction report duplicates instead of the drawn text.
        if (edit.runDeletions.length > 0 && piece.text.trim()) {
          visualTextRuns.push({ pageIndex: edit.pageIndex, text: piece.text, x: point.x, y: point.y });
        }
        let font = fonts[paragraphStandardFontKey(piece.face)];
        if (piece.face.embeddedFontId) {
          const id = piece.face.embeddedFontId;
          let originalFont = embeddedParagraphFonts.get(id);
          if (!originalFont) {
            const original = embeddedPdfFont(id);
            if (!original) throw new Error('The document font is not loaded');
            const module = await import('@pdf-lib/fontkit');
            pdfDoc.registerFontkit((module as any).default ?? module);
            originalFont = await pdfDoc.embedFont(original.bytes, { subset: true });
            embeddedParagraphFonts.set(id, originalFont);
          }
          font = originalFont;
        }
        page.drawText(piece.text, {
          x: point.x,
          y: point.y,
          size: piece.fontSize,
          font,
          color: piece.color ? inkOf(piece.color) : color,
          rotate: degrees(geometry.rotation),
        });
      }
    }
  }

  for (const element of elements) {
    if (element.pageIndex < 0 || element.pageIndex >= pages.length) continue;
    const page = pages[element.pageIndex];
    const geometry = getPdfPageVisualGeometry(page);
    const visualSize = getVisualPageSize(geometry);
    const visualX = element.x * visualSize.width;
    const visualY = element.y * visualSize.height;

    if (element.type === 'rectangle' || element.type === 'ellipse' || element.type === 'line' || element.type === 'arrow') {
      const width = Math.max(2, (element.width || 0.22) * visualSize.width);
      const height = Math.max(2, (element.height || 0.12) * visualSize.height);
      const borderColor = hexToRgb(element.color || '#2563eb');
      const fillColor = element.fillColor && element.fillColor !== 'transparent'
        ? hexToRgb(element.fillColor)
        : undefined;
      const borderWidth = Math.max(0.5, Math.min(16, element.strokeWidth || 2));

      if (element.type === 'rectangle') {
        const rotation = -(element.rotation || 0);
        const center = visualPointToPdf(
          geometry,
          visualX + width / 2,
          visualY + height / 2,
        );
        const origin = rotatedBoxOrigin(
          center.x,
          center.y,
          width,
          height,
          geometry.rotation + rotation,
        );
        page.drawRectangle({
          x: origin.x,
          y: origin.y,
          width,
          height,
          borderColor,
          borderWidth,
          color: fillColor,
          opacity: fillColor ? 0.22 : undefined,
          rotate: degrees(geometry.rotation + rotation),
        });
        continue;
      }

      if (element.type === 'ellipse') {
        const center = visualPointToPdf(
          geometry,
          visualX + width / 2,
          visualY + height / 2,
        );
        page.drawEllipse({
          x: center.x,
          y: center.y,
          xScale: width / 2,
          yScale: height / 2,
          borderColor,
          borderWidth,
          color: fillColor,
          opacity: fillColor ? 0.22 : undefined,
          rotate: degrees(geometry.rotation - (element.rotation || 0)),
        });
        continue;
      }

      const start = visualPointToPdf(geometry, visualX, visualY);
      const end = visualPointToPdf(geometry, visualX + width, visualY + height);
      page.drawLine({ start, end, thickness: borderWidth, color: borderColor });
      if (element.type === 'arrow') {
        const angle = Math.atan2(end.y - start.y, end.x - start.x);
        const headLength = Math.max(8, Math.min(24, width * 0.12));
        [Math.PI * 0.82, -Math.PI * 0.82].forEach((offset) => {
          page.drawLine({
            start: end,
            end: {
              x: end.x + Math.cos(angle + offset) * headLength,
              y: end.y + Math.sin(angle + offset) * headLength,
            },
            thickness: borderWidth,
            color: borderColor,
          });
        });
      }
      continue;
    }

    if (element.type === 'image') {
      try {
        const image = element.content.startsWith('data:image/png')
          ? await pdfDoc.embedPng(element.content)
          : await pdfDoc.embedJpg(element.content);
        const boxWidth = (element.width || 0.2) * visualSize.width;
        const boxHeight = (element.height || 0.2) * visualSize.height;
        // The editor uses object-contain: fit the image inside its box, then rotate
        // around the box's center so portrait/landscape images retain their shape.
        const fit = Math.min(boxWidth / image.width, boxHeight / image.height);
        const width = image.width * fit;
        const height = image.height * fit;
        // CSS turns clockwise; PDF text and images turn counterclockwise.
        const rotation = -(element.rotation || 0);
        const center = visualPointToPdf(
          geometry,
          visualX + boxWidth / 2,
          visualY + boxHeight / 2,
        );
        const origin = rotatedBoxOrigin(
          center.x,
          center.y,
          width,
          height,
          geometry.rotation + rotation,
        );

        page.drawImage(image, {
          x: origin.x,
          y: origin.y,
          width,
          height,
          rotate: degrees(geometry.rotation + rotation),
        });
      } catch (error) {
        console.warn('Failed to embed image', error);
      }
      continue;
    }

    const width = (element.width || 0.24) * visualSize.width;
    const height = (element.height || 0.07) * visualSize.height;
    let layout: ReturnType<typeof layoutTextBox>;
    try { layout = layoutTextBox(element, width, height); }
    catch { throw new PdfTextBoxError(element.id, 'error.pdfTextBoxUnsupported'); }
    if (layout.overflow) throw new PdfTextBoxError(element.id, 'error.pdfTextBoxOverflow');
    const font = fonts[layout.fontKey];
    const center = visualPointToPdf(
      geometry,
      visualX + width / 2,
      visualY + height / 2,
    );
    const rotation = -(element.rotation || 0);
    layout.lines.forEach((line) => {
      if (!line.text) return;
      const baseline = visualPointToPdf(
        geometry,
        visualX + line.x,
        visualY + line.baseline,
      );
      const origin = rotatePointAroundCenter(
        baseline.x,
        baseline.y,
        center.x,
        center.y,
        rotation,
      );
      page.drawText(line.text, {
        x: origin.x,
        y: origin.y,
        size: layout.fontSize,
        font,
        color: element.color ? hexToRgb(element.color) : rgb(0, 0, 0),
        rotate: degrees(geometry.rotation + rotation),
      });
    });
  }

  devanagariWriter?.finish();
  const output = await pdfDoc.save();
  if (visualTextRuns.length > 0) {
    const { verifyPdfTextRunsFitWithinPage } = await import('./pdfNativeTextEditor');
    await verifyPdfTextRunsFitWithinPage(output, visualTextRuns);
  }
  return output;
};

export interface SignaturePlacement {
  pageIndex: number;
  dataUrl: string;
  x: number;
  y: number;
  width: number;
  aspectRatio: number;
}

export const applySignaturesToPDF = async (file: File, signatures: SignaturePlacement[]) => {
  const arrayBuffer = await readFileAsArrayBuffer(file);
  const pdfDoc = await loadPdfLib(arrayBuffer);

  for (const signature of signatures) {
    if (signature.pageIndex < 0 || signature.pageIndex >= pdfDoc.getPageCount()) continue;

    const image = signature.dataUrl.startsWith('data:image/png')
      ? await pdfDoc.embedPng(signature.dataUrl)
      : await pdfDoc.embedJpg(signature.dataUrl);

    const page = pdfDoc.getPage(signature.pageIndex);
    const geometry = getPdfPageVisualGeometry(page);
    const { width, height } = getVisualPageSize(geometry);
    const targetW = width * signature.width;
    const targetH = targetW / signature.aspectRatio;

    const origin = visualPointToPdf(geometry, width * signature.x, height * signature.y + targetH);
    page.drawImage(image, {
      x: origin.x,
      y: origin.y,
      rotate: degrees(geometry.rotation),
      width: targetW,
      height: targetH,
    });
  }

  return pdfDoc.save();
};

const parseHexColor = (hex: string) => {
  const normalized = hex.trim().replace('#', '');
  const full = normalized.length === 3
    ? normalized.split('').map((c) => `${c}${c}`).join('')
    : normalized;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) {
    return rgb(0, 0, 0);
  }
  return rgb(
    parseInt(full.slice(0, 2), 16) / 255,
    parseInt(full.slice(2, 4), 16) / 255,
    parseInt(full.slice(4, 6), 16) / 255,
  );
};

/** The face a Devanagari watermark is drawn in: the bold sans that matches Helvetica Bold. */
export { WATERMARK_DEVANAGARI_FONT };

export interface WatermarkOptions {
  text: string;
  size: number;
  opacity: number;
  rotation: number;
  color: string;
  /** Fraction of the page width, 0-1, as in the Android option string (`x=0.5000`). */
  xPercent?: number;
  /** Fraction of the page height measured from the *bottom*, as in PDF user space. */
  yPercent?: number;
}

/**
 * `WatermarkPdfToolProcessor` in the Android app.
 *
 * Geometry comes from the shared `watermarkLayout`, including its rotated-bounding-box clamp, and
 * the glyph origin is pre-rotated so pdf-lib turns the mark about its centre. Drawing at the
 * centre and letting pdf-lib rotate about that origin would swing the text off the anchor the
 * preview shows, which is exactly the drift this path used to have.
 */
export const addWatermarkToPDF = async (file: File, options: WatermarkOptions): Promise<Uint8Array> => {
  const arrayBuffer = await readFileAsArrayBuffer(file);
  const pdfDoc = await loadPdfLib(arrayBuffer);
  const pages = pdfDoc.getPages();
  if (pages.length === 0) {
    throw new LocalizedError("android-parity.selected.pdf.has.no.pages.3882f9");
  }

  // Devanagari (Hindi, Marathi) cannot be written with a standard font: it is shaped with the same
  // bundled bold face Edit PDF and Invoice use, and written as real text (research r2, mobile-01).
  const devanagari = hasDevanagari(sanitizeWatermarkText(options.text));
  if (devanagari) {
    await loadDevanagariFonts();
    if (!canShapeDevanagari(sanitizeWatermarkText(options.text), WATERMARK_DEVANAGARI_FONT)) {
      throw new LocalizedError("watermark-pdf.failed.to.add.watermark.dade5d");
    }
  }
  const writer = devanagari ? new DevanagariPdfWriter(pdfDoc) : null;
  const font = devanagari ? null : await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const opacity = Math.max(0.05, Math.min(1, Number.isFinite(options.opacity) ? options.opacity : 0.3));
  const rotation = Math.max(
    WATERMARK_MIN_ROTATION_DEGREES,
    Math.min(
      WATERMARK_MAX_ROTATION_DEGREES,
      Number.isFinite(options.rotation) ? options.rotation : DEFAULT_WATERMARK_ROTATION_DEGREES,
    ),
  );
  const color = parseHexColor(options.color || DEFAULT_WATERMARK_COLOR_HEX);
  const measureTextWidth = (text: string, fontSize: number) => (font
    ? font.widthOfTextAtSize(text, fontSize)
    : measureDevanagariText(text, WATERMARK_DEVANAGARI_FONT, fontSize));

  for (const page of pages) {
    const geometry = getPdfPageVisualGeometry(page);
    const { width, height } = getVisualPageSize(geometry);
    const layout = watermarkLayout({
      pageWidth: width,
      pageHeight: height,
      text: options.text,
      fontSize: Number.isFinite(options.size) ? options.size : DEFAULT_WATERMARK_SIZE,
      rotationDegrees: rotation,
      placement: {
        xPercent: Number.isFinite(options.xPercent) ? Number(options.xPercent) : DEFAULT_WATERMARK_X_PERCENT,
        yPercent: Number.isFinite(options.yPercent) ? Number(options.yPercent) : DEFAULT_WATERMARK_Y_PERCENT,
      },
      measureTextWidth,
    });
    if (!layout) continue;

    const visualOrigin = rotatedTextOrigin(layout);
    const origin = visualPointToPdf(geometry, visualOrigin.x, height - visualOrigin.y);
    if (writer) {
      await writer.drawLine(page, [{
        text: layout.text, fontId: WATERMARK_DEVANAGARI_FONT, x: origin.x, y: origin.y, width: layout.textWidth,
      }], layout.fontSize, color, geometry.rotation + layout.rotationDegrees, opacity);
      continue;
    }
    page.drawText(layout.text, {
      x: origin.x,
      y: origin.y,
      size: layout.fontSize,
      font: font!,
      color,
      opacity,
      rotate: degrees(geometry.rotation + layout.rotationDegrees),
    });
  }

  writer?.finish();
  return pdfDoc.save();
};

export interface PageNumberOptions {
  format: string;
  fontSize: number;
  /** Fraction of the page width, 0-1. */
  xPercent: number;
  /** Fraction of the page height measured from the *bottom*, as in PDF user space. */
  yPercent: number;
  startPage: number;
  endPage: number;
}

/**
 * `PageNumbersToolProcessor` in the Android app: Helvetica at 30% grey, placed by the shared
 * `pageNumberLayout` so the label is centred on the anchor and clamped by its own measured box
 * rather than by a fixed 8pt margin.
 */
export const addPageNumbersToPDF = async (file: File, options: PageNumberOptions): Promise<Uint8Array> => {
  const arrayBuffer = await readFileAsArrayBuffer(file);
  const pdfDoc = await loadPdfLib(arrayBuffer);
  const pages = pdfDoc.getPages();
  const totalPages = pages.length;
  if (totalPages === 0) {
    throw new LocalizedError("android-parity.selected.pdf.has.no.pages.3882f9");
  }

  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const measureTextWidth = (text: string, size: number) => font.widthOfTextAtSize(text, size);
  const fontSize = sanitizePageNumberFontSize(
    Number.isFinite(options.fontSize) ? options.fontSize : DEFAULT_PAGE_NUMBER_FONT_SIZE,
  );
  const placement = {
    xPercent: Number.isFinite(options.xPercent) ? options.xPercent : DEFAULT_PAGE_NUMBER_X_PERCENT,
    yPercent: Number.isFinite(options.yPercent) ? options.yPercent : DEFAULT_PAGE_NUMBER_Y_PERCENT,
  };
  const { startPage, endPage } = resolvePageNumberRange(
    Number.isFinite(options.startPage) ? Math.floor(options.startPage) : null,
    Number.isFinite(options.endPage) ? Math.floor(options.endPage) : null,
    totalPages,
  );

  pages.forEach((page, index) => {
    const pageNumber = index + 1;
    if (pageNumber < startPage || pageNumber > endPage) return;

    const geometry = getPdfPageVisualGeometry(page);
    const { width, height } = getVisualPageSize(geometry);
    const layout = pageNumberLayout({
      pageWidth: width,
      pageHeight: height,
      text: buildPageNumberText(options.format, pageNumber, totalPages),
      placement,
      fontSize,
      measureTextWidth,
    });
    if (!layout) return;

    const origin = visualPointToPdf(geometry, layout.baselineX, height - layout.baselineY);
    page.drawText(layout.text, {
      x: origin.x,
      y: origin.y,
      rotate: degrees(geometry.rotation),
      size: layout.fontSize,
      font,
      color: rgb(0.3, 0.3, 0.3),
    });
  });

  return pdfDoc.save();
};
