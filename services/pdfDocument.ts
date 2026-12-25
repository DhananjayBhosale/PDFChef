import { spacedText, withStrokeWidths, originalFill, type InkRun } from './pdfStreamStyle';
import english from './i18n/en-US.ts';
import { LocalizedError, classifyPdfError, namedPdfError } from './i18n/errors.ts';
import { t } from './i18n/core.ts';
import {
  PDFAcroSignature,
  PDFHexString,
  PDFString,
  PDFArray,
  PDFCheckBox,
  PDFDict,
  PDFDocument,
  PDFDropdown,
  PDFName,
  PDFOperator,
  PDFNumber,
  drawText,
  PDFOptionList,
  PDFRadioGroup,
  PDFRef,
  PDFStream,
  PDFTextField,
  rgb,
  grayscale,
  cmyk,
  degrees,
  defaultDropdownAppearanceProvider,
  defaultOptionListAppearanceProvider,
  popGraphicsState,
  pushGraphicsState,
  setCharacterSpacing,
  setLineWidth, setDashPattern, setLineCap, setLineJoin,
  setStrokingColor,
  setTextRenderingMode,
  setGraphicsState,
  setCharacterSqueeze,
  StandardFonts,
  type PDFFont,
} from 'pdf-lib';
import { flattenFormFields } from './pdfFormFlatten';
import { waitForTick } from './yieldToBrowser';
import { loadPdfLib, namesEncryption } from './pdfPageTree';
import JSZip from 'jszip';
import { keepsSplitParts, type KeepSplitParts } from './splitKeepParts.ts';
import { copyPagesWithForms } from './pdfPageCopy';
import { placePdfOutline, writePdfOutline, type PlacedOutlineEntry } from './pdfOutline.ts';
import { planSizeChunks } from './sizeChunks.ts';
import type { PDFMetadata } from '../types';
import type { PdfFormFieldValue } from './pdfBrowser';
import { loadDisposablePDFDocument, loadPDFDocument, loadProtectedPDFDocument, opensWithoutPassword, releaseCanvas } from './pdfBrowser';
import { readFileAsArrayBuffer } from './pdfShared';
import { pageCanvasContext, whiteBehind } from './pageCanvas';
import { clearPDFMetadataAndCatalogActions, readSafely, removeActiveContent, removeCommentAnnotations, removeHiddenInfo, removeUnusedPdfObjects, removeXmpMetadata } from './pdfHiddenInfo.ts';
import { updateXmpDetails, type XmpDetail } from './pdfXmp.ts';
export { readHiddenInfo, type HiddenInfoItem, type HiddenInfoKey } from './pdfHiddenInfo.ts';
import { headerFooterFontSize, headerFooterLines, type HeaderFooterOptions } from './headerFooterText';
import { getPdfPageVisualGeometry } from './pdfPageGeometry';
import { assertFormValuesDrawable, formFieldText, layoutTextBox, PdfFormFieldError, PdfTextBoxError } from './pdfTextBoxLayout';
import { decryptPdf, encryptPdfWithAes256 } from './qpdfBrowser';
import { qpdfStoppedOnFile, runQpdfOnCopy } from './qpdfRetry';
import { type LoadedPageDrawers, pageDrawingsMatchInLoads } from './pageDrawingMatch';
import {
  getVisualPageSize,
  rotatePointAroundCenter,
  rotatedBoxOrigin,
  shownPageRotation,
  visualPointToPdf,
  visualRectangleToPdf,
} from './pdfEditorGeometry';
import { paragraphClearances, type PdfSpaceRect } from './pdfNativeTextPlanning';
import type { StrokedTextScale } from './pdfTextBlocks';
import { layoutParagraphLines, paragraphStandardFontKey } from './pdfParagraphLayout';
import { highlightPatches, type TextHighlight } from './pdfTextHighlight';
import { embeddedPdfFont, type EmbeddedPdfFontId } from './pdfEmbeddedFonts';
import { createLineTextFont } from './pdfLineText';
import { nearestInk, redrawInk } from './pdfRedrawInk.ts';
import { fitInside } from './imagePixels.ts';
import {
  DevanagariPdfWriter,
  loadDevanagariFonts,
  textAlphaKey,
  measureDevanagariText,
  WATERMARK_DEVANAGARI_FONT,
  type DevanagariFontId,
} from './pdfDevanagari';
import { canDrawText, drawTextAsImage, drawnTextAppearance, fontCanEncode, measureDrawnText } from './pdfDrawnText';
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
  await waitForTick();
  throwIfPdfJobAborted(signal);
};

export const mergePDFs = async (files: File[], signal?: AbortSignal): Promise<Uint8Array> => {
  await pdfJobCheckpoint(signal);
  const mergedPdf = await PDFDocument.create();
  // Each file's own bookmarks, in merge order. No entry is made up, so no file name gets into the result.
  const bookmarks: PlacedOutlineEntry[] = [];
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
    bookmarks.push(...placePdfOutline(pdf, pageIndices, copiedPages));
    throwIfPdfJobAborted(signal);
  }
  await pdfJobCheckpoint(signal, true);
  writePdfOutline(mergedPdf, bookmarks);
  removeUnusedPdfObjects(mergedPdf);
  const bytes = await mergedPdf.save();
  await pdfJobCheckpoint(signal, true);
  return bytes;
};

// Each image is drawn whole and centred on an A4 page.
export const createPDFFromImages = async (files: File[]): Promise<Uint8Array> => {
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
    const scale = Math.min(pageWidth / width, pageHeight / height);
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
      const boxX = element.x * pageWidth;
      const boxTop = pageHeight - element.y * pageHeight;
      const boxW = element.width * pageWidth;
      const boxH = element.height * pageHeight;
      // The picture is fitted whole inside its box and never stretched to it: a box whose shape
      // drifted from the picture's (a resize clamp, a rounding) made a distorted page (Play
      // review, Aug 2026: "when we create a new pdf with a local image, it gets distorted").
      const own = image.scale(1);
      const fit = fitInside(own.width, own.height, boxW, boxH, 'contain');

      page.drawImage(image, {
        x: boxX + fit.x,
        y: boxTop - boxH + fit.y,
        width: fit.width,
        height: fit.height,
      });
    }
  }

  return pdfDoc.save();
};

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
const zipSplitParts = async (entries: Array<{ name: string; bytes: Uint8Array }>, keepParts: KeepSplitParts, signal?: AbortSignal): Promise<SplitResult> => {
  const zip = new JSZip();
  entries.forEach((entry) => zip.file(entry.name, entry.bytes));
  await pdfJobCheckpoint(signal, true);
  const archive = await zip.generateAsync({ type: 'blob' });
  await pdfJobCheckpoint(signal, true);
  return {
    blob: archive,
    isArchive: true,
    partCount: entries.length,
    ...(keepsSplitParts(keepParts, archive.size) ? { parts: entries.map((entry) => ({ name: entry.name, blob: new Blob([entry.bytes], { type: 'application/pdf' }) })) } : {}),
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
  keepParts: KeepSplitParts = false,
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
    writePdfOutline(singlePdf, placePdfOutline(pdfDoc, exportIndices, copiedPages));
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
    writePdfOutline(partPdf, placePdfOutline(pdfDoc, chunk, copiedPages));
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
  keepParts: KeepSplitParts = false,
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
    await pdfJobCheckpoint(signal, true);
    const candidate = await PDFDocument.create();
    const pages = await copyPagesWithForms(candidate, source, chunk);
    throwIfPdfJobAborted(signal);
    pages.forEach((page) => candidate.addPage(page));
    // Before the size is measured: the bytes measured here are the bytes saved.
    writePdfOutline(candidate, placePdfOutline(source, chunk, pages));
    removeUnusedPdfObjects(candidate);
    const bytes = await candidate.save();
    throwIfPdfJobAborted(signal);
    return bytes;
  };

  const parts = await planSizeChunks(
    indices,
    maximumBytes,
    serialize,
    (pageIndex) => new LocalizedError("pdf-document.page.exceeds.the.mb.limit.on.its.16eb2d", { v0: pageIndex + 1, v1: maximumSizeMb }),
    onProgress,
  );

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
  writePdfOutline(newPdf, placePdfOutline(pdfDoc, resolved, copiedPages));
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
  writePdfOutline(newPdf, placePdfOutline(pdfDoc, keptIndices, copiedPages));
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
  writePdfOutline(newPdf, placePdfOutline(pdfDoc, order, copiedPages));
  removeUnusedPdfObjects(newPdf);
  return newPdf.save();
};

/**
 * `RotatePagesToolProcessor` in the Android app.
 *
 * Quarter turns are written as `/Rotate`, which costs nothing and keeps the page byte-identical.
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

  // Every caller (Rotate, Batch) sends quarter turns, so another angle is refused.
  if ([...requested.values()].some((degreesValue) => pageRotationMetadataDegreesOrNull(degreesValue) === null)) {
    throw new Error('Rotate accepts quarter turns only.');
  }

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
  return runQpdfOnReadableCopy(file, input, (bytes) => encryptPdfWithAes256(bytes, exactPassword));
};

export const getPDFMetadata = async (file: File): Promise<PDFMetadata> => {
  const arrayBuffer = await readFileAsArrayBuffer(file);
  const pdfDoc = await loadPdfLib(arrayBuffer, { updateMetadata: false });
  // A malformed Info entry (`/Title 5`, an ISO date) shows as empty instead of refusing the file (review C-25).
  return {
    title: readSafely(() => pdfDoc.getTitle()),
    author: readSafely(() => pdfDoc.getAuthor()),
    subject: readSafely(() => pdfDoc.getSubject()),
    keywords: readSafely(() => pdfDoc.getKeywords()),
    creator: readSafely(() => pdfDoc.getCreator()),
    producer: readSafely(() => pdfDoc.getProducer()),
    creationDate: readSafely(() => pdfDoc.getCreationDate()),
    modificationDate: readSafely(() => pdfDoc.getModificationDate()),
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
    // XMP holds the same details again, also on pages and pictures. It goes whole, with its PDF/A mark.
    removeXmpMetadata(pdfDoc);
  }

  const details: Partial<Record<XmpDetail, string>> = {};
  const write = (detail: XmpDetail, apply: (sanitized: string) => void) => {
    const value = metadata[detail];
    if (value === undefined) return;
    const sanitized = sanitizePdfText(value);
    details[detail] = sanitized;
    apply(sanitized);
  };

  write('title', (value) => pdfDoc.setTitle(value));
  write('author', (value) => pdfDoc.setAuthor(value));
  write('subject', (value) => pdfDoc.setSubject(value));
  // The app stores the keywords string verbatim; pdf-lib joins the array with a space, so a
  // single-element array round-trips the same text instead of re-splitting the user's phrasing.
  write('keywords', (value) => pdfDoc.setKeywords([value]));
  write('creator', (value) => pdfDoc.setCreator(value));
  write('producer', (value) => pdfDoc.setProducer(value));

  if (metadata.creationDate !== undefined) pdfDoc.setCreationDate(metadata.creationDate);
  if (metadata.modificationDate !== undefined) pdfDoc.setModificationDate(metadata.modificationDate);
  updateXmpDetails(pdfDoc, details);
  // pdf-lib writes objects nothing points at any more, so the old details would still be in the file.
  removeUnusedPdfObjects(pdfDoc);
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
 * form is re-saved untouched instead of failing.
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
  removeActiveContent(pdfDoc);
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
    const turns = geometry.rotation / 90;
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
  const pages = pdfDoc.getPages();
  const fontSize = headerFooterFontSize(options.fontSize);
  const totalPages = pages.length;
  const firstLines = headerFooterLines(options, 1, totalPages);
  const textFont = await createLineTextFont(pdfDoc, [firstLines.header, firstLines.footer].filter(Boolean),
    StandardFonts.Helvetica, 'MuktaRegular', "pdf-advanced-tools.the.header.and.footer.could.not.be.90a336");
  const color = rgb(0.25, 0.25, 0.25);

  for (const [index, page] of pages.entries()) {
    const pageNumber = index + 1;
    const geometry = getPdfPageVisualGeometry(page);
    const { width, height } = getVisualPageSize(geometry);
    const { header, footer } = headerFooterLines(options, pageNumber, totalPages);

    if (header) {
      const headerWidth = textFont.measure(header, fontSize);
      const origin = visualPointToPdf(geometry, Math.max(24, (width - headerWidth) / 2), fontSize + 18);
      await textFont.draw(page, header, { x: origin.x, y: origin.y, size: fontSize, color, rotation: geometry.rotation });
    }

    if (footer) {
      const footerWidth = textFont.measure(footer, fontSize);
      const origin = visualPointToPdf(geometry, Math.max(24, (width - footerWidth) / 2), height - 18);
      await textFont.draw(page, footer, { x: origin.x, y: origin.y, size: fontSize, color, rotation: geometry.rotation });
    }
  }

  textFont.finish();
  return pdfDoc.save();
};

/** A share of ink this small is scanner dust; a one-word line at 8 pt is several times more. */
const DEFAULT_BLANK_INK_THRESHOLD = 0.0003;
/** Large enough that small type still leaves dark pixels after anti-aliasing. */
const BLANK_CHECK_SCALE = 0.4;

const isPageBlank = async (pdfDoc: any, pageIndex: number, threshold: number) => {
  const page = await pdfDoc.getPage(pageIndex + 1);
  // Each page's canvas and PDF.js page data are let go once it is checked, so a long file does not
  // hold every page's pixels until the run ends (review N-17).
  const canvas = document.createElement('canvas');
  try {
    // Any word on the page means it is not blank, however small it is drawn.
    const text = await page.getTextContent();
    if (text.items.some((item: { str?: unknown }) => typeof item.str === 'string' && item.str.trim() !== '')) return false;
    const viewport = page.getViewport({ scale: BLANK_CHECK_SCALE });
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
  } finally {
    releaseCanvas(canvas);
    page.cleanup?.();
  }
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
  writePdfOutline(outputPdf, placePdfOutline(sourcePdf, keptIndices, copiedPages));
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
  /** See PageTextBlocks.strokedText. */
  strokedText?: StrokedTextScale[];
  runEdits: Array<{
    sourceText: string;
    sourcePdfRect: PdfSpaceRect;
    replacementText: string;
    anchor?: 'center' | 'right';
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
  /** See PageTextBlocks.strokedText. */
  strokedText?: StrokedTextScale[];
  /** Paragraph box as fractions of the visual page. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** A simple suffix deletion can keep the remaining glyphs in the source stream. */
  keepPrefix?: boolean;
  keepSpacing?: boolean;
  /** Only the stream writer can distinguish clipped or coincident passes. */
  verifiedRedraw?: boolean;
  linked?: import('./pdfLinkedFlow').LinkedFlow;
  runDeletions: Array<{ sourceText: string; sourcePdfRect: PdfSpaceRect }>;
  /** Other paragraphs' text on the page, which clearing this one must leave alone. */
  keepOut?: PdfSpaceRect[];
  /** Quarter turns of the paragraph's writing direction in page space. */
  turn?: 0 | 1 | 2 | 3;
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
  usedPixels?: boolean;
}

/**
 * One typeface a redrawn paragraph needs.
 *
 * Latin redraws reuse usable original fonts, falling back to PDF standard faces. Devanagari uses
 * a shaped TrueType face, taking the original font stream when usable and a bundled face otherwise. PDF.js's
 * browser copy of a font is never used as an export font because its metrics can differ.
 */
export interface ParagraphFace {
  legacy?: import('./pdfDevanagariLegacy').LegacyPageFont;
  /** Stable key so the same face is embedded once per document. */
  key: string;
  family: 'Helvetica' | 'TimesRoman' | 'Courier' | DevanagariFontId;
  bold: boolean;
  italic: boolean;
  /** Original font program used by a Latin redraw when it covers the edited text. */
  embeddedFontId?: EmbeddedPdfFontId;
  /**
   * Extra space after each character, in ems, that the original text was set with. Designers
   * track text tighter or looser than the font's own spacing, and a redraw without it looks a
   * size larger and breaks its lines in different places.
   */
  tracking?: number;
  /** The original text's slant and horizontal scale (see PdfTextRun.skew), kept by a redraw. */
  skew?: number;
  hScale?: number;
}

export type ParagraphSaveEdit = ParagraphDirectEdit | ParagraphReflowEdit;

// PDF.js reports null for both signed and empty signature widgets.
// A signing tool can reserve a zero-filled /Contents before signing.
function hasSignedFields(pdf: PDFDocument): boolean {
  const signed = (value: unknown) => {
    const contents = value instanceof PDFDict && value.lookup(PDFName.of('Contents'));
    return (contents instanceof PDFString || contents instanceof PDFHexString) && contents.asBytes().some(byte => byte !== 0);
  };
  // pdf-lib throws on a damaged /Fields entry (a dangling or non-dictionary reference). Such a form
  // must not stop a text edit from saving: its signatures are still found from the page widgets below.
  let fields: Array<[unknown, unknown]> = [];
  try {
    fields = pdf.catalog.getAcroForm()?.getAllFields() ?? [];
  } catch {
    fields = [];
  }
  if (fields.some(([field]) => field instanceof PDFAcroSignature && signed(field.V()))) return true;
  // Some widgets are only reachable from the page, outside /Fields.
  return pdf.getPages().some(page => page.node.Annots()?.asArray().some(ref => {
    const widget = pdf.context.lookup(ref);
    if (!(widget instanceof PDFDict) || widget.lookup(PDFName.of('Subtype')) !== PDFName.of('Widget')) return false;
    const seen = new Set<PDFDict>();
    let field: unknown = widget, type, value;
    while (field instanceof PDFDict && !seen.has(field)) {
      seen.add(field);
      type ??= field.lookup(PDFName.of('FT'));
      value ??= field.lookup(PDFName.of('V'));
      field = field.lookup(PDFName.of('Parent'));
    }
    return type === PDFName.of('Sig') && signed(value);
  }));
}

// Check the original before any writer runs. The first save reuses
// the parse for colour checks or for writing annotations and fields.
export async function preparePdfEdit(file: File) {
  const bytes = await readEditableBytes(file);
  const pdf = await loadPdfLib(bytes);
  return {
    signed: hasSignedFields(pdf),
    save: (elements: EditorElement[], values: Record<string, PdfFormFieldValue>, edits: ParagraphSaveEdit[]) =>
      saveAnnotations(file, elements, values, edits, true, { bytes, pdf }),
  };
}

/** The row a list box starts at so that its chosen rows show, as PDF.js scrolls it. */
const firstRowShown = (chosen: readonly number[], rows: number) => (
  chosen.length ? Math.max(0, Math.min(chosen[chosen.length - 1] - rows + 1, chosen[0])) : 0
);

/**
 * The appearance of a field whose text its font cannot show: each widget gets the text drawn by the
 * device's fonts, in the field's own size, colour and alignment, wrapped when the field is
 * multi-line. A list box gives its rows, one per line, and the numbers of the chosen ones.
 */
const drawFormFieldText = async (
  pdfDoc: PDFDocument, field: PDFTextField | PDFDropdown | PDFOptionList, text: string, chosen: readonly number[] = [],
) => {
  const appearance = field.acroField.getDefaultAppearance() ?? '';
  const size = Number(/(\d+(?:\.\d+)?)\s+Tf/.exec(appearance)?.[1] ?? 0);
  const rgbMatch = /([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+rg/.exec(appearance);
  const grayMatch = /([\d.]+)\s+g(?:\s|$)/.exec(appearance);
  const color = rgbMatch ? rgb(Number(rgbMatch[1]), Number(rgbMatch[2]), Number(rgbMatch[3]))
    : grayMatch ? rgb(Number(grayMatch[1]), Number(grayMatch[1]), Number(grayMatch[1])) : rgb(0, 0, 0);
  const list = field instanceof PDFOptionList;
  const multiline = list || (field instanceof PDFTextField && field.isMultiline());
  const align = (field instanceof PDFTextField ? field.getAlignment() as number : 0) as 0 | 1 | 2;
  for (const widget of field.acroField.getWidgets()) {
    const { width, height } = widget.getRectangle();
    if (!(width > 0 && height > 0)) continue;
    const fontSize = size > 0 ? size : Math.max(4, Math.min(multiline ? 10 : 12, height * 0.7));
    const lines: string[] = [];
    for (const paragraph of text.split(/\r\n|\r|\n/)) {
      if (!multiline || list) { lines.push(paragraph); continue; }
      let current = '';
      for (const word of paragraph.split(/(\s+)/)) {
        if (current && measureDrawnText(current + word, fontSize) > width - 4) {
          lines.push(current.trimEnd());
          current = word.trimStart();
        } else current += word;
      }
      lines.push(current);
    }
    const first = firstRowShown(chosen, Math.max(1, Math.floor((height - 4) / (fontSize * 1.15))));
    const ref = await drawnTextAppearance(pdfDoc, multiline ? lines.slice(first) : [lines.join(' ')], {
      width, height, size: fontSize, color, align, multiline, highlighted: chosen.map((row) => row - first),
    });
    widget.setNormalAppearance(ref);
  }
};

/**
 * Saves the chosen options of a drop-down or list box. An option can be stored under another value
 * than the label a reader sees ("IN" for "India"). pdf-lib's own select() takes labels only: it
 * refused such a value in a list box, and in a drop-down made the field free text and drew the code.
 */
const writeChoice = async (pdfDoc: PDFDocument, field: PDFDropdown | PDFOptionList, values: readonly string[], font: PDFFont) => {
  const options = field.acroField.getOptions();
  const chosen = values.map((value) => options.findIndex((option) => option.value.decodeText() === value)).sort((a, b) => a - b);
  if (chosen.includes(-1)) throw new Error('The value is not one of the field\'s options');
  const stored = chosen.map((row) => options[row].value);
  const { dict } = field.acroField;
  if (stored.length) dict.set(PDFName.of('V'), stored.length === 1 ? stored[0] : pdfDoc.context.obj(stored));
  else dict.delete(PDFName.of('V'));
  if (stored.length > 1) dict.set(PDFName.of('I'), pdfDoc.context.obj(chosen));
  else dict.delete(PDFName.of('I'));

  const labels = options.map((option) => option.display.decodeText());
  const chosenLabels = chosen.map((row) => labels[row]);
  if (field instanceof PDFDropdown) {
    const label = chosenLabels[0] ?? '';
    if (!fontCanEncode(font, label)) return drawFormFieldText(pdfDoc, field, label);
    // pdf-lib draws what getSelected() says, so it is given the label for the drawing alone.
    const shown: PDFDropdown = Object.create(field, { getSelected: { value: () => [label] } });
    return field.updateAppearances(font, (_, widget, drawnWith) => defaultDropdownAppearanceProvider(shown, widget, drawnWith));
  }
  if (!fontCanEncode(font, labels.join(''))) {
    return drawFormFieldText(pdfDoc, field, labels.map((label) => label.replace(/[\r\n]+/g, ' ')).join('\n'), chosen);
  }
  field.updateAppearances(font, (_, widget, drawnWith) => {
    const size = Number(/(\d+(?:\.\d+)?)\s+Tf/.exec(widget.getDefaultAppearance() ?? field.acroField.getDefaultAppearance() ?? '')?.[1] ?? 0);
    // Size 0 fits every row in the box, so there is nothing to scroll.
    const rows = size > 0 ? Math.max(1, Math.floor((widget.getRectangle().height - 4) / (drawnWith.heightAtSize(size) * 1.2))) : labels.length;
    const first = firstRowShown(chosen, rows);
    const shown: PDFOptionList = Object.create(field, {
      getOptions: { value: () => labels.slice(first) },
      getSelected: { value: () => chosenLabels },
      isSorted: { value: () => false },
    });
    return defaultOptionListAppearanceProvider(shown, widget, drawnWith);
  });
};

/** What each box of a check box field stands for, as PDF.js names it. */
const boxAnswers = (field: PDFCheckBox) => {
  const exportValues = field.acroField.getExportValues();
  return field.acroField.getWidgets().map((widget, index) => (exportValues?.[index] ?? widget.getOnValue())?.decodeText());
};

/** Ticks the one box, of several that share a name, that stands for `value`; '' ticks none. */
const tickBoxFor = (field: PDFCheckBox, value: string) => {
  const widgets = field.acroField.getWidgets();
  const state = (value && widgets[boxAnswers(field).indexOf(value)]?.getOnValue()) || PDFName.of('Off');
  field.acroField.dict.set(PDFName.of('V'), state);
  widgets.forEach((widget) => widget.setAppearanceState(widget.getOnValue() === state ? state : PDFName.of('Off')));
};

export const savePDFWithAnnotations = async (
  file: File,
  elements: EditorElement[],
  formValues: Record<string, PdfFormFieldValue> = {},
  paragraphEdits: ParagraphSaveEdit[] = [],
): Promise<Uint8Array> => saveAnnotations(file, elements, formValues, paragraphEdits, true);

// Check before loading the form or running an in-place rewrite. Even
// a readable owner-protected document cannot be saved by pdf-lib.
async function readEditableBytes(file: File) {
  const sourceBytes = new Uint8Array(await readFileAsArrayBuffer(file));
  if (namesEncryption(sourceBytes)) throw new LocalizedError("error.pdfEditPermission");
  return sourceBytes;
}

const saveAnnotations = async (
  file: File, elements: EditorElement[], formValues: Record<string, PdfFormFieldValue>,
  paragraphEdits: ParagraphSaveEdit[], preferStreams: boolean, prepared?: { bytes: Uint8Array; pdf: PDFDocument },
): Promise<Uint8Array> => {
  if (paragraphEdits.length) (await import('./pdfStreamText')).releaseStreamPreview(file);
  const directParagraphEdits = paragraphEdits.filter(
    (edit): edit is ParagraphDirectEdit => edit.mode === 'direct',
  );
  const reflowParagraphEdits = paragraphEdits.filter(
    (edit): edit is ParagraphReflowEdit => edit.mode === 'reflow',
  );
  let sourceBytes = prepared?.bytes ?? await readEditableBytes(file);
  const nativeEdits = [
    ...directParagraphEdits.flatMap((edit) => edit.runEdits.map((run) => ({
      pageIndex: edit.pageIndex,
      sourceText: run.sourceText,
      replacementText: run.replacementText,
      pdfRect: run.sourcePdfRect,
      ...(run.anchor ? { anchor: run.anchor } : {}),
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
  // One area per line, not per run: a single run's rectangle is the box PDF.js reports for that
  // run's advance, and a glyph's real ink routinely reaches past it. `paragraphClearances` says how
  // far each line's area reaches.
  const clearedEdits: ParagraphReflowEdit[] = [];
  const retained = new Set<ParagraphReflowEdit>();
  const clearances = reflowParagraphEdits.flatMap((edit) => paragraphClearances(edit).map((clearance) => {
    clearedEdits.push(edit);
    return clearance;
  }));
  let verifyStreams: Awaited<ReturnType<typeof import('./pdfStreamText').prepareStreamText>>['verifyOutput'] | undefined;
  const optionalPages = new Set<number>();
  const originalGlyphs = new Map<ParagraphReflowEdit, import('./pdfTextBlocks').DrawnGlyph[]>();
  const streamFills = new Map<ParagraphReflowEdit, InkRun[]>();
  const nativeAlphas = new Map<ParagraphReflowEdit, Set<number>>();
  const removedInks = new Map<ParagraphReflowEdit, string[]>();
  const removedTags = new Map<ParagraphReflowEdit, { tag: string; mcid: number }>();
  // Shared by both rewrites: a page's stroke widths are corrected once, by whichever writes it first.
  const strokeScales = new Map(paragraphEdits.flatMap((edit) => (
    edit.strokedText ? [[edit.pageIndex, edit.strokedText] as [number, StrokedTextScale[]]] : []
  )));
  if (nativeEdits.length > 0 || clearances.length > 0) {
    const {
      applyNativePdfTextEdits,
      clearNativePdfTextInAreas,
      releaseNativePdfTextDocument,
    } = await import('./pdfNativeTextEditor');
    await releaseNativePdfTextDocument(file);
    const { printColourPages, prepareStreamText, readNativeFills } = await import('./pdfStreamText');
    const exactPages = new Set<number>();
    const printPages = await printColourPages(prepared?.pdf ?? sourceBytes, [...new Set(paragraphEdits.map(edit => edit.pageIndex))],
      clearances.length ? exactPages : undefined);
    if (nativeEdits.some(edit => printPages.has(edit.pageIndex))) {
      throw new LocalizedError('pdf-native-text-editor.direct.text.edit.failed.a.serialized.pdf.f899d6');
    }
    if (nativeEdits.length > 0) {
      try {
        sourceBytes = await applyNativePdfTextEdits(sourceBytes, nativeEdits, strokeScales);
      } catch (error) {
        // Text rewritten in place that would run off the page can still be redrawn, wrapped, so it
        // goes back to the editor as that paragraph's refusal rather than failing the whole save.
        if (error instanceof Error && error.message === english['error.pdfTextOverflow']) {
          throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.the.saved.text.e2f09e");
        }
        throw error;
      }
    }
    if (clearances.length > 0) {
      const destinations = reflowParagraphEdits.flatMap(edit => edit.linked ? [edit.linked.pageIndex] : []);
      const strictPages = new Set([...printPages, ...destinations,
        ...reflowParagraphEdits.filter(edit => edit.linked || edit.verifiedRedraw).map(edit => edit.pageIndex)]);
      // PDFium regenerates an entire page. Clear ordinary pages first, so they
      // never enter a linked page's proof or inherit its stricter requirements.
      // PDFium returns independent sets of colours and opacities. Only
      // stream removal preserves which ink and opacity belong together.
      const preferred = new Set(preferStreams ? reflowParagraphEdits.filter(edit => exactPages.has(edit.pageIndex) || edit.keepPrefix ||
        (edit.colorsSampled && new Set(edit.lines.flatMap(line => line.map(piece => piece.color ?? edit.color))).size > 1) ||
        (edit.keepSpacing && edit.lines[0]?.some(piece => piece.face.tracking))).map(edit => edit.pageIndex) : []);
      const indexes = clearances.map((_, i) => i);
      const stream = indexes.filter(i => strictPages.has(clearances[i].pageIndex) || preferred.has(clearances[i].pageIndex));
      const record = (group: number[], result: Awaited<ReturnType<typeof clearNativePdfTextInAreas>>) => {
        if (result.uncleared > 0) throw new LocalizedError('pdf-document.direct.text.edit.failed.some.original.text.0b7352');
        sourceBytes = result.bytes;
        result.inks.forEach((inks, i) => {
          const edit = clearedEdits[group[i]];
          nativeAlphas.set(edit, new Set([...(nativeAlphas.get(edit) ?? []), ...result.alphas[i]]));
          removedInks.set(edit, [...new Set([...(removedInks.get(edit) ?? []), ...inks])]);
          const tag = result.tags[i];
          if (tag && !removedTags.has(edit)) removedTags.set(edit, tag);
        });
      };
      const native = async (group: number[]) => {
        if (!group.length) return;
        const exact = group.filter(i => exactPages.has(clearances[i].pageIndex));
        if (exact.length) {
          try {
            const rows = reflowParagraphEdits.flatMap(edit => paragraphClearances(edit, true));
            const fills = await readNativeFills(sourceBytes, exact.map(i => rows[i]));
            fills.forEach((runs, i) => {
              // PDFium can rename colour resources. Only device spaces
              // can be copied without looking up the regenerated names.
              if (runs.some(run => !['/DeviceGray', '/DeviceRGB', '/DeviceCMYK'].includes(run.fill.space))) return;
              const edit = clearedEdits[exact[i]];
              streamFills.set(edit, [...(streamFills.get(edit) ?? []), ...runs]);
            });
          } catch { /* The native colour check still governs unmatched text. */ }
        }
        record(group, await clearNativePdfTextInAreas(sourceBytes, group.map(i => clearances[i]), strokeScales));
      };
      const ordinary = indexes.filter(i => !stream.includes(i));
      try { await native(ordinary); }
      catch (error) {
        // PDFium may put a re-ordered mark over the edge of the line.
        // Retry only under the stream writer's independent text and ink checks.
        const crossedEdge = error instanceof LocalizedError
          && error.translationKey === 'pdf-document.direct.text.edit.failed.some.original.text.0b7352'
          && ordinary.every(i => clearedEdits[i].script === 'devanagari');
        if (!crossedEdge && (!(error instanceof Error) || error.message !== english['pdf-native-text-editor.direct.text.edit.failed.a.serialized.pdf.f899d6'])) throw error;
        stream.push(...ordinary);
      }
      if (stream.length) {
        const areas = reflowParagraphEdits.flatMap((edit, paragraph) => {
          const rows = paragraphClearances(edit, true).map(row => ({ ...row, paragraph, verifiedRedraw: edit.verifiedRedraw }));
          if (rows.length !== 1 || (!edit.keepPrefix && !edit.keepSpacing)) return rows;
          return [{ ...rows[0], prefix: edit.keepPrefix ? edit.lines[0].map(segment => segment.text).join('') : undefined,
            capture: (glyphs: import('./pdfTextBlocks').DrawnGlyph[]) => originalGlyphs.set(edit, glyphs) }];
        });
        const prepare = (group: number[]) => prepareStreamText(sourceBytes, group.map(i => areas[i]), destinations);
        let group = stream;
        let result: Awaited<ReturnType<typeof prepare>> | undefined;
        try { result = await prepare(group); }
        catch (error) {
          const optional = stream.filter(i => preferred.has(clearances[i].pageIndex) && !strictPages.has(clearances[i].pageIndex));
          if (!optional.length) throw error;
          await native(optional);
          group = stream.filter(i => !optional.includes(i));
          if (group.length) result = await prepare(group);
        }
        if (result) {
          for (const i of group) {
            const index = clearances[i].pageIndex;
            if (preferred.has(index) && !strictPages.has(index)) optionalPages.add(index);
          }
          sourceBytes = result.bytes;
          result.fills.forEach((fills, i) => {
            const edit = clearedEdits[group[i]];
            const tag = result.tags[i];
            if (tag) removedTags.set(edit, tag);
            streamFills.set(edit, [...(streamFills.get(edit) ?? []), ...fills]);
          });
          for (const i of result.retained) retained.add(clearedEdits[group[i]]);
          verifyStreams = result.verifyOutput;
        }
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
    pdfDoc = prepared?.bytes === sourceBytes ? prepared.pdf : await loadPdfLib(sourceBytes);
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

  const hexToRgb = parseHexColor;

  if (Object.keys(formValues).length) {
    const form = pdfDoc.getForm();
    // A value the form's Helvetica cannot show (Marathi, Tamil, Arabic, Chinese, ₹) is drawn by the
    // device's fonts into the field's appearance; the field keeps the typed text as its value. Only
    // where nothing can draw it is the field named and the save refused, as before.
    if (!canDrawText()) assertFormValuesDrawable(form, formValues, fonts.Helvetica);
    const unsaved = new Set(Object.keys(formValues));
    for (const field of form.getFields()) {
      const fieldName = field.getName();
      if (!Object.hasOwn(formValues, fieldName)) continue;
      const value = formValues[fieldName];
      // Two fields can share one name, each with some of the answers. The one without the chosen
      // answer is switched off, and does not count as holding it.
      const answers = field instanceof PDFRadioGroup ? field.getOptions()
        : field instanceof PDFCheckBox && typeof value === 'string' ? boxAnswers(field) : null;
      const holdsValue = !answers || !value || answers.includes(value as string);
      if (holdsValue) unsaved.delete(fieldName);
      try {
        if (field instanceof PDFTextField) {
          const text = typeof value === 'string' ? value : '';
          if (text === formFieldText(field)) continue;
          field.setText(text);
          if (!fontCanEncode(fonts.Helvetica, text)) {
            await drawFormFieldText(pdfDoc, field, text);
            continue;
          }
        } else if (field instanceof PDFCheckBox) {
          if (typeof value === 'string') tickBoxFor(field, holdsValue ? value : '');
          else if (field.isChecked() === Boolean(value)) continue;
          else value ? field.check() : field.uncheck();
        } else if (field instanceof PDFRadioGroup) {
          const selected = typeof value === 'string' && holdsValue ? value : '';
          if ((field.getSelected() ?? '') === selected) continue;
          if (selected) field.select(selected);
          else field.clear();
        } else if (field instanceof PDFDropdown || field instanceof PDFOptionList) {
          const choices = Array.isArray(value) ? value : typeof value === 'string' && value ? [value] : [];
          const selected = field.isMultiselect() ? choices : choices.slice(0, 1);
          const original = field.getSelected();
          if (selected.length === original.length && selected.every((v, i) => original[i] === v)) continue;
          await writeChoice(pdfDoc, field, selected, fonts.Helvetica);
          continue;
        } else continue;
        // A global refresh also synthesises missing appearances on fields
        // that nobody edited. Leave their original /AP and /V alone.
        // A button selects an existing drawing by name. Keep the form's
        // artwork unless the selected state has no drawing.
        if (field instanceof PDFCheckBox || field instanceof PDFRadioGroup) {
          // Acrobat often supplies no /Off stream. The empty state
          // needs no paint, even on another widget of this radio group.
          const missing = field.acroField.getWidgets().some(widget => {
            const state = widget.getAppearanceState();
            if (!state || state === PDFName.of('Off')) return false;
            const normal = widget.getAppearances()?.normal;
            return !(normal instanceof PDFDict && normal.lookup(state) instanceof PDFStream);
          });
          if (missing) field.defaultUpdateAppearances();
        } else if (field.needsAppearancesUpdate()) field.defaultUpdateAppearances(fonts.Helvetica);
      } catch (error) {
        // The person typed or chose this: a save that left it out must not look complete.
        const refused = new PdfFormFieldError(fieldName);
        refused.cause = error;
        throw refused;
      }
    }
    // A field the page shows but the file's form does not list cannot be written.
    for (const fieldName of unsaved) throw new PdfFormFieldError(fieldName);
  }

  const visualTextRuns: Array<{ pageIndex: number; text: string; x: number; y: number; width: number; size: number }> = [];
  // Shaped glyphs have separate logical text. PDFium's one-object-per-run
  // placement check does not apply to those, but the stream proof needs both.
  const highlightRects: Array<{ pageIndex: number; x: number; y: number; width: number; height: number }> = [];
  const streamRuns: Array<(typeof visualTextRuns)[number] & { shaped?: boolean }> = [];
  const embeddedParagraphFonts = new Map<EmbeddedPdfFontId, Awaited<ReturnType<typeof pdfDoc.embedFont>>>();
  if (reflowParagraphEdits.length > 0) {
    const usedMarkedContent = new Map<number, Set<number>>();
    for (const edit of reflowParagraphEdits) {
      if (retained.has(edit)) continue;
      if (edit.pageIndex < 0 || edit.pageIndex >= pages.length) continue;
      const page = pages[edit.pageIndex];
      const geometry = getPdfPageVisualGeometry(page);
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
      const fills = streamFills.get(edit);
      const alphas = nativeAlphas.get(edit);
      const inks = removedInks.get(edit);
      const styleFor = (piece: { text: string; color?: string }, allowNamed = false) => {
        const sampled = piece.color ?? edit.color;
        const fill = edit.colorsSampled ? originalFill(fills, piece.text, sampled, edit.usedPixels) : undefined;
        if (fill?.values.length) {
          const [a, b, c, d] = fill.values;
          const { opacity, boldStroke } = fill;
          if (fill.operator && allowNamed) return { color: hexToRgb(sampled), opacity, fill, boldStroke };
          if (fill.space === '/DeviceGray') return { color: grayscale(a), opacity, boldStroke };
          if (fill.space === '/DeviceRGB') return { color: rgb(a, b, c), opacity, boldStroke };
          if (fill.space === '/DeviceCMYK') return { color: cmyk(a, b, c, d), opacity, boldStroke };
        }
        // A screen sample already includes the original fading. Only a
        // recovered source colour needs that opacity applied again.
        // PDFium reports straight RGB and alpha separately. When only one
        // ink was removed, match each piece to its own faded appearance.
        if (edit.colorsSampled && inks?.length === 1 && alphas && alphas.size > 1) {
          const alpha = nearestInk(sampled, [...alphas], value => inks[0].replace(/[a-f0-9]{2}/gi, channel =>
            Math.round(255 * (1 - value) + parseInt(channel, 16) * value).toString(16).padStart(2, '0')));
          if (alpha !== undefined) return { color: hexToRgb(inks[0]), opacity: alpha };
          return { color: hexToRgb(sampled), opacity: 1 };
        }
        const ink = redrawInk(sampled, inks, edit.colorsSampled);
        const opacity = edit.colorsSampled && inks?.includes(ink) && alphas?.size === 1 ? [...alphas][0] : 1;
        return { color: hexToRgb(ink), opacity };
      };
      const lines = edit.verifiedRedraw && edit.colorsSampled ? withStrokeWidths(edit.lines, fills) : edit.lines;
      const positioned = layoutParagraphLines(lines, {
        width,
        fontSize: edit.fontSize,
        lineHeight: edit.lineHeight,
        align: edit.align,
        lineOrigins: edit.lineOrigins,
        measure: edit.script === 'devanagari'
          ? (text, face, size) => measureDevanagariText(text, face.family as DevanagariFontId, size, face.legacy)
          : undefined,
        normalizeText: edit.script === 'devanagari' ? (text) => text.replace(/\t/g, '    ') : undefined,
      });
      if (edit.highlight) {
        for (const box of highlightPatches(edit.highlight, positioned)) {
          const rect = visualRectangleToPdf(geometry, visualX + box.left, visualY + box.top, box.right - box.left, box.bottom - box.top);
          highlightRects.push({ pageIndex: edit.pageIndex, ...rect });
          page.drawRectangle({ ...rect, color: hexToRgb(edit.highlight.color) });
        }
      }
      // A tagged PDF keeps the redrawn paragraph in its structure tree: the new text goes inside the
      // removed text's tag and marked-content id. An id may be used once per page.
      const tag = removedTags.get(edit);
      const layer = fills?.[0]?.fill.layer;
      if ((layer && edit.linked) || fills?.some(run => run.fill.layer !== layer)) {
        throw new LocalizedError('pdf-native-text-editor.direct.text.edit.failed.a.serialized.pdf.f899d6');
      }
      if (layer) page.pushOperators(PDFOperator.of('BDC' as never, [PDFName.of('OC'), PDFName.of(layer.slice(1))]));
      const usedIds = usedMarkedContent.get(edit.pageIndex) ?? new Set<number>();
      usedMarkedContent.set(edit.pageIndex, usedIds);
      const linked = edit.linked;
      // Moving a marked span to another page would need a new structure-tree parent.
      if (linked && (!pages[linked.pageIndex] || !edit.runDeletions.length ||
          !positioned.some(piece => piece.lineIndex >= linked.firstLine && piece.text.trim()))) {
        throw new LocalizedError('pdf-native-text-editor.direct.text.edit.failed.a.serialized.pdf.f899d6');
      }
      if (verifyStreams && tag && usedIds.has(tag.mcid)) throw new LocalizedError('pdf-native-text-editor.direct.text.edit.failed.a.serialized.pdf.f899d6');
      let marked = tag && !usedIds.has(tag.mcid) ? tag : null;
      if (marked) {
        usedIds.add(marked.mcid);
        page.pushOperators(PDFOperator.of('BDC' as never, [PDFName.of(marked.tag), `<< /MCID ${marked.mcid} >>`]));
      }
      if (edit.script === 'devanagari' && devanagariWriter) {
        for (let lineIndex = 0; lineIndex < edit.lines.length; lineIndex += 1) {
          const pieces = positioned.filter((piece) => piece.lineIndex === lineIndex).map((piece) => {
            const point = visualPointToPdf(geometry, visualX + piece.x, visualY + piece.y);
            if (visualX + piece.x < -0.5 || visualX + piece.x + piece.width > visualSize.width + 0.5 ||
              visualY + piece.y > visualSize.height || visualY + piece.y < 0) {
              throw new LocalizedError('pdf-native-text-editor.direct.text.edit.failed.the.saved.text.e2f09e');
            }
            streamRuns.push({ shaped: true, pageIndex: edit.pageIndex, text: piece.text, x: point.x, y: point.y, width: piece.width, size: piece.fontSize });
            return {
              text: piece.text, fontId: piece.face.family as DevanagariFontId, legacy: piece.face.legacy,
              italic: piece.face.italic,
              x: point.x, y: point.y, width: piece.width, fontSize: piece.fontSize,
              ...styleFor(piece),
              ...(piece.sourceStroke !== undefined && { boldStroke: piece.sourceStroke ?? undefined }),
            };
          });
          await devanagariWriter.drawLine(page, pieces, edit.fontSize, hexToRgb(edit.color), geometry.rotation);
        }
        if (marked) page.pushOperators(PDFOperator.of('EMC' as never));
        if (layer) page.pushOperators(PDFOperator.of('EMC' as never));
        continue;
      }
      for (const piece of positioned) {
        // Space advances are already in the layout; empty ink needs no PDF text object.
        if (!piece.text.trim()) continue;
        const overflow = linked && piece.lineIndex >= linked.firstLine ? linked : null;
        // Keep the source rows in the structure tree. The continuation
        // has no parent on the destination page and must not reuse its id.
        if (overflow && marked) {
          page.pushOperators(PDFOperator.of('EMC' as never));
          marked = null;
        }
        const pageIndex = overflow?.pageIndex ?? edit.pageIndex;
        const target = pages[pageIndex];
        const point = overflow
          ? visualPointToPdf(getPdfPageVisualGeometry(target), overflow.left + piece.x, overflow.top + piece.y + overflow.offsetY)
          : visualPointToPdf(geometry, visualX + piece.x, visualY + piece.y);
        // Check the saved text only when the original objects were removed; overlapping old
        // objects can otherwise make PDF extraction report duplicates instead of the drawn text.
        if (edit.runDeletions.length > 0 && piece.text.trim()) {
          const run = { pageIndex, text: piece.text, x: point.x, y: point.y, width: piece.width, size: piece.fontSize };
          visualTextRuns.push(run);
          streamRuns.push(run);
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
            // A rebuilt font is saved under the document font's own name, not a random variant of it.
            const customName = original.rebuilt ? (original.face as { postscriptName?: string }).postscriptName : undefined;
            originalFont = await pdfDoc.embedFont(original.bytes, { subset: true, customName });
            embeddedParagraphFonts.set(id, originalFont);
          }
          font = originalFont;
        }
        const characterSpacing = (piece.face.tracking ?? 0) * piece.fontSize;
        // A slanted or condensed original stays slanted or condensed: the text matrix's shear and
        // the horizontal scale (Tz) are written back as they were read.
        const squeeze = piece.face.hScale && Math.abs(piece.face.hScale - 1) > 0.005 ? piece.face.hScale * 100 : 0;
        const { color, opacity, fill, boldStroke: sampledStroke } = styleFor(piece, !overflow);
        const boldStroke = piece.sourceStroke === undefined ? sampledStroke : piece.sourceStroke ?? undefined;
        const pen = piece.strokeStyle;
        const strokeAlpha = pen?.opacity ?? opacity;
        const textState = characterSpacing || squeeze || opacity < 1 || strokeAlpha < 1;
        if (textState) target.pushOperators(pushGraphicsState());
        if (opacity < 1 || strokeAlpha < 1) {
          target.pushOperators(setGraphicsState(textAlphaKey(target, opacity, strokeAlpha)));
        }
        if (characterSpacing) target.pushOperators(setCharacterSpacing(characterSpacing));
        if (squeeze) target.pushOperators(setCharacterSqueeze(squeeze));
        const options = {
          x: point.x,
          y: point.y,
          size: piece.fontSize,
          font,
          color,
          rotate: degrees(overflow ? 0 : geometry.rotation),
          ...(piece.face.skew ? { ySkew: degrees(Math.atan(piece.face.skew) * 180 / Math.PI) } : {}),
        };
        const named = fill?.operator;
        const glyphs = originalGlyphs.get(edit);
        const adjusted = glyphs && edit.keepSpacing && positioned.length === 1 && !geometry.rotation && !squeeze && !piece.face.skew
          ? spacedText(glyphs, font, piece.text, piece.fontSize, characterSpacing) : null;
        if (adjusted || named || boldStroke !== undefined) {
          const ops = drawText(font.encodeText(piece.text), {
            xSkew: degrees(0), ySkew: degrees(0), ...options, font: target.node.newFontDictionary(font.name, font.ref),
          });
          target.pushOperators(...ops.flatMap(op => {
            if (boldStroke !== undefined && op.toString() === 'BT') {
              const stroke = named ? [
                PDFOperator.of('CS' as never, [PDFName.of(fill.space.slice(1))]),
                PDFOperator.of(named.toUpperCase() as never, fill.values.map(v => PDFNumber.of(v))),
              ] : [setStrokingColor(color)];
              const shape = [];
              if (pen?.dash.length) shape.push(setDashPattern(pen.dash, pen.phase));
              if (pen?.join) shape.push(setLineJoin(pen.join));
              if (pen?.cap) shape.push(setLineCap(pen.cap));
              if (pen && pen.miter !== 10) shape.push(PDFOperator.of('M' as never, [PDFNumber.of(pen.miter)]));
              return [setLineWidth(boldStroke), ...shape, ...stroke, op, setTextRenderingMode(2)];
            }
            if (adjusted && op.toString().endsWith(' Tj')) return [adjusted];
            if (named && / (g|rg|k)$/.test(op.toString())) return [
              PDFOperator.of('cs' as never, [PDFName.of(fill.space.slice(1))]),
              PDFOperator.of(fill.operator as never, fill.values.map(v => PDFNumber.of(v))),
            ];
            return [op];
          }));
        } else target.drawText(piece.text, options);
        if (textState) target.pushOperators(popGraphicsState());
      }
      if (marked) page.pushOperators(PDFOperator.of('EMC' as never));
      if (layer) page.pushOperators(PDFOperator.of('EMC' as never));
    }
  }

  // Verify paragraphs before adding text boxes, images or shapes. pdf-lib caches
  // compressed streams on save, so append those on a fresh load of the verified bytes.
  /** Hindi or Marathi in an added text box, written as real text in the bundled face. */
  let boxDevanagariWriter: DevanagariPdfWriter | null = null;
  for (const element of elements) {
    if (verifyStreams) break;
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
    // Hindi or Marathi is written in the bundled face: loaded first, as the editor's preview did.
    if (/[ऀ-ॿ₹]/u.test(element.content)) await loadDevanagariFonts().catch(() => undefined);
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
    const writing = layout.writing;
    if (writing.mode !== 'standard') {
      const color = element.color ? hexToRgb(element.color) : rgb(0, 0, 0);
      for (const line of layout.lines) {
        if (!line.text.trim()) continue;
        const baseline = visualPointToPdf(geometry, visualX + line.x, visualY + line.baseline);
        const origin = rotatePointAroundCenter(baseline.x, baseline.y, center.x, center.y, rotation);
        if (writing.mode === 'shaped') {
          boxDevanagariWriter ??= new DevanagariPdfWriter(pdfDoc);
          await boxDevanagariWriter.drawLine(page, [{
            text: line.text, fontId: writing.fontId, x: origin.x, y: origin.y, width: line.width,
          }], layout.fontSize, color, geometry.rotation + rotation);
        } else {
          await drawTextAsImage(page, line.text, {
            x: origin.x, y: origin.y, size: layout.fontSize, color, rotation: geometry.rotation + rotation,
          }, writing.style);
        }
      }
      continue;
    }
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
  boxDevanagariWriter?.finish();
  let output: Uint8Array;
  try {
    output = await pdfDoc.save({ updateFieldAppearances: false });
  } catch (error) {
    // pdf-lib embeds a document font only now, inside save(). A program it cannot describe throws
    // a TypeError here; reported as a direct-edit failure, the editor finds the paragraph that used
    // it and keeps that one unsaved instead of losing every edit in the file.
    if (embeddedParagraphFonts.size > 0 && error instanceof TypeError) {
      throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.the.saved.text.e2f09e");
    }
    throw error;
  }
  try {
    await verifyStreams?.(output, streamRuns, highlightRects);
  } catch (error) {
    // Retry at most once, with all optional pages on the native path.
    // Print and linked pages still require the same proof.
    const failed = error instanceof LocalizedError && 'pageIndex' in error ? error.pageIndex : undefined;
    if (typeof failed !== 'number' || !optionalPages.has(failed)) throw error;
    return saveAnnotations(file, elements, formValues, paragraphEdits, false);
  }
  if (verifyStreams && elements.length) {
    output = await savePDFWithAnnotations(new File([output as BlobPart], file.name), elements);
  }
  if (visualTextRuns.length > 0) {
    const { verifyPdfTextRunsFitWithinPage } = await import('./pdfNativeTextEditor');
    try {
      await verifyPdfTextRunsFitWithinPage(output, visualTextRuns);
    } catch (error) {
      // A redrawn paragraph that runs off the page or does not read back is that paragraph's
      // problem, not the whole file's. Reported as a direct-edit refusal, the editor finds which
      // paragraph it was, keeps that one unsaved and saves the rest.
      const message = error instanceof Error ? error.message : '';
      if (message === english['error.pdfTextOverflow'] || message.startsWith('Visual fallback failed:')) {
        throw new LocalizedError("pdf-native-text-editor.direct.text.edit.failed.the.saved.text.e2f09e");
      }
      throw error;
    }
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

  // Devanagari (Hindi, Marathi) is shaped with the same bundled bold face Edit PDF and Invoice use,
  // and written as real text (research r2, mobile-01).
  const textFont = await createLineTextFont(pdfDoc, [sanitizeWatermarkText(options.text)],
    StandardFonts.HelveticaBold, WATERMARK_DEVANAGARI_FONT, "watermark-pdf.failed.to.add.watermark.dade5d");
  const opacity = Math.max(0.05, Math.min(1, Number.isFinite(options.opacity) ? options.opacity : 0.3));
  const rotation = Math.max(
    WATERMARK_MIN_ROTATION_DEGREES,
    Math.min(
      WATERMARK_MAX_ROTATION_DEGREES,
      Number.isFinite(options.rotation) ? options.rotation : DEFAULT_WATERMARK_ROTATION_DEGREES,
    ),
  );
  const color = parseHexColor(options.color || DEFAULT_WATERMARK_COLOR_HEX);
  const measureTextWidth = textFont.measure;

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
    await textFont.draw(page, layout.text, {
      x: origin.x,
      y: origin.y,
      size: layout.fontSize,
      color,
      opacity,
      rotation: geometry.rotation + layout.rotationDegrees,
    });
  }

  textFont.finish();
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
 * `PageNumbersToolProcessor` in the Android app: Helvetica (Devanagari in the bundled Mukta) at 30% grey, placed by the shared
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

  const textFont = await createLineTextFont(pdfDoc, [buildPageNumberText(options.format, 1, totalPages)],
    StandardFonts.Helvetica, 'MuktaRegular', "page-numbers-pdf.failed.to.add.page.numbers.57d338");
  const measureTextWidth = textFont.measure;
  const color = rgb(0.3, 0.3, 0.3);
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

  for (const [index, page] of pages.entries()) {
    const pageNumber = index + 1;
    if (pageNumber < startPage || pageNumber > endPage) continue;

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
    if (!layout) continue;

    const origin = visualPointToPdf(geometry, layout.baselineX, height - layout.baselineY);
    await textFont.draw(page, layout.text, { x: origin.x, y: origin.y, size: layout.fontSize, color, rotation: geometry.rotation });
  }

  textFont.finish();
  return pdfDoc.save();
};
