import { formatPercent } from '../../services/i18n/core.ts';
import { fileHasPdfHeader, LocalizedError, localizeError, pdfProblemMessage } from '../../services/i18n/errors.ts';
import english from '../../services/i18n/en-US.ts';
import { t } from '../../services/i18n/core.ts';
import { useI18n } from '../../services/i18n/react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ErrorText } from '../UI/ErrorText';
import { useLocation } from 'react-router-dom';
import { v4 as uuidv4 } from 'uuid';
import { Copy, Download, FileText } from 'lucide-react';
import type { createWorker } from 'tesseract.js';
import { inOrder } from '../../services/mapWithConcurrency.ts';
import { ocrReadersFor, startOcrReaders, type OcrReaders } from '../../services/ocrReaders.ts';
import { FileUpload } from '../UI/FileUpload';
import { SegmentedControl } from '../UI/Primitives';
import { ToolScreen } from '../Tool/ToolScreen';
import { ChangeFile } from '../Tool/ToolTop';
import { ToggleValue } from '../Tool/ToggleValue';
import { Sentence, type SlotDef } from '../Tool/Sentence';
import { ocrPagesToMarkdown } from '../../services/ocrMarkdown';
import { Notice, ProgressLine, Stepper } from '../Tool/parts';
import { EnterCloses } from '../Tool/Popover';
import { SelectablePagePreview, type SelectableTextLine } from '../UI/SelectablePagePreview';
import { usePagePreview } from '../Tool/PagePeek';
import { PDFFile, ProcessingStatus } from '../../types';
import { getPageSelectableTextLines, loadPDFDocument, loadProtectedPDFDocument, pageIsPicture, renderPageAsImage } from '../../services/pdfLazy';
import { exportCanvasScale, getPdfRenderScale } from '../../services/pdfPageGeometry';
import { downloadBlob, isPdfFile, revokeObjectUrl } from '../../services/pdfShared';
import { textFromSelectionTargets } from '../../services/pdfToolResults';
import { useHeavyJobCheck } from '../../hooks/useHeavyJobCheck';
import { useOpenedPdf, type OpenedPdfRouteState } from '../../hooks/useOpenedPdf';
import { useMonetization, type JobAccessGrant } from '../../hooks/useMonetization';
import { useReleasePdfDocument } from '../../hooks/useReleasePdfDocument';
import { useToolScreen } from '../../hooks/useToolScreen';
import { formatBytes, toolOutputName } from '../UI/format';
import { useWide } from '../../hooks/useMediaQuery';
import { useRemembered } from '../Tool/useRemembered';
import { modeForNewFile, mostPagesLookScanned, nearlyWordless, spreadSample, type ExtractionMode } from '../../services/ocrStartMode.ts';

/**
 * Written by a page that found nothing. It is a placeholder for the on-screen preview only and
 * must never reach the exported .txt — see `EMPTY_PAGE_PLACEHOLDERS` below.
 */
const NO_TEXT_LAYER_PLACEHOLDER = english["ocrpdf.this.page.has.no.words.stored.in.e875a3"];
const NO_OCR_TEXT_PLACEHOLDER = english["ocrpdf.no.words.could.be.read.from.this.8ce507"];
const EMPTY_PAGE_PLACEHOLDERS = new Set<string>([NO_TEXT_LAYER_PLACEHOLDER, NO_OCR_TEXT_PLACEHOLDER]);

interface PreviewAsset {
  url: string;
  width: number;
  height: number;
}

interface OCRPageResult {
  pageNumber: number;
  text: string;
  previewUrl: string | null;
  previewWidth: number;
  previewHeight: number;
  /** The page's picture is drawn only once its card is on screen (Normal PDF). */
  previewPending?: boolean;
  /** Normal PDF only: the page carries at most a line of words, on a scan-like PDF (a page-sized picture). */
  stampedScan?: boolean;
  selectionLines: SelectableTextLine[];
}

interface OCRResultMeta {
  processedPages: number;
  totalPages: number;
}

const PAGE_PREVIEW_CONFIG = {
  format: 'image/jpeg' as const,
  quality: 0.82,
  scale: 0.95,
};

/** The size renderPageAsImage draws a page's preview at, known before it is drawn. */
const previewSize = (page: { getViewport: (options: { scale: number }) => { width: number; height: number } }) => {
  const viewport = page.getViewport({ scale: exportCanvasScale(page, getPdfRenderScale(page, PAGE_PREVIEW_CONFIG.scale)) });
  return { width: Math.floor(viewport.width), height: Math.floor(viewport.height) };
};

const OCR_RENDER_CONFIG = {
  format: 'image/png' as const,
  quality: 0.95,
  scale: 2.0,
};

const LOCAL_OCR_ROOT = '/vendor/tesseract';

// Page cards drawn at a time. Each card holds a preview image and one element per line of text, so
// drawing all 500 cards of a long PDF at once froze a phone's WebView for minutes. More are drawn
// as soon as the last one drawn comes into view.
const PAGE_CARD_BATCH = 12;

const revokePageResults = (results: OCRPageResult[]) => {
  results.forEach((result) => {
    if (result.previewUrl) revokeObjectUrl(result.previewUrl);
  });
};

type OCRWorker = Awaited<ReturnType<typeof createWorker>>;

const isAbortError = (error: unknown) => error instanceof Error && error.name === 'AbortError';

const pageHasExtractedText = (page: OCRPageResult) => {
  const text = page.text.trim();
  return text.length > 0 && !EMPTY_PAGE_PLACEHOLDERS.has(text);
};

const createSelectableLine = (
  id: string,
  text: string,
  left: number,
  top: number,
  width: number,
  height: number,
): SelectableTextLine => ({
  id,
  text,
  left,
  top,
  width: Math.max(1, width),
  height: Math.max(1, height),
  fontSize: Math.max(12, height * 0.82),
});

const buildPdfSelectionLines = (
  pageNumber: number,
  textLines: Array<{ text: string; left: number; top: number; width: number; height: number }>,
) =>
  textLines.map((line, index) =>
    createSelectableLine(
      `pdf-page-${pageNumber}-line-${index}`,
      line.text,
      line.left,
      line.top,
      line.width,
      line.height,
    ),
  );

const buildOcrSelectionLines = (
  pageNumber: number,
  ocrData: any,
  sourceWidth: number,
  sourceHeight: number,
): SelectableTextLine[] => {
  if (sourceWidth <= 0 || sourceHeight <= 0) return [];

  const detectedLines = ocrData?.lines ?? ocrData?.blocks?.flatMap((block: any) =>
    (block.paragraphs ?? []).flatMap((paragraph: any) => paragraph.lines ?? []));
  const entries = Array.isArray(detectedLines) && detectedLines.length > 0
    ? detectedLines.map((line: any, index: number) => ({
        id: `ocr-page-${pageNumber}-line-${index}`,
        text: typeof line?.text === 'string' ? line.text.trim() : '',
        bbox: line?.bbox,
      }))
    : Array.isArray(ocrData?.words) && ocrData.words.length > 0
      ? ocrData.words.map((word: any, index: number) => ({
          id: `ocr-page-${pageNumber}-word-${index}`,
          text: typeof word?.text === 'string' ? word.text.trim() : '',
          bbox: word?.bbox,
        }))
      : [];

  return entries
    .filter((entry) =>
      entry.text &&
      entry.bbox &&
      Number.isFinite(entry.bbox.x0) &&
      Number.isFinite(entry.bbox.y0) &&
      Number.isFinite(entry.bbox.x1) &&
      Number.isFinite(entry.bbox.y1),
    )
    .map((entry) =>
      createSelectableLine(
        entry.id,
        entry.text,
        entry.bbox.x0,
        entry.bbox.y0,
        entry.bbox.x1 - entry.bbox.x0,
        entry.bbox.y1 - entry.bbox.y0,
      ),
    );
};

type OcrLanguage = 'eng' | 'hin' | 'mar';
const OCR_LANGUAGES: OcrLanguage[] = ['eng', 'hin', 'mar'];
/** Hindi and Marathi pages often carry English words too (names, numbers, headings). */
const OCR_WORKER_LANGUAGES: Record<OcrLanguage, string> = { eng: 'eng', hin: 'hin+eng', mar: 'mar+eng' };
const OCR_LANGUAGE_NAMES = { eng: 'ocrpdf.language.eng', hin: 'ocrpdf.language.hin', mar: 'ocrpdf.language.mar' } as const;
const OCR_LANGUAGE_WORDS = { eng: 'sentence.ocr.language.eng', hin: 'sentence.ocr.language.hin', mar: 'sentence.ocr.language.mar' } as const;
/** The phone's own language when it is Hindi or Marathi; English otherwise. */
const defaultOcrLanguage = (): OcrLanguage => {
  const language = typeof navigator === 'undefined' ? '' : navigator.language.toLowerCase();
  return language.startsWith('mr') ? 'mar' : language.startsWith('hi') ? 'hin' : 'eng';
};

export const OCRPDF: React.FC = () => {
  useI18n();
  const screen = useToolScreen();
  const heavy = useHeavyJobCheck();
  const wide = useWide();
  const location = useLocation();
  const { openedPdf, takeProtectedPdfPassword } = useOpenedPdf();
  const [file, setFile] = useState<PDFFile | null>(null);
  // Each page card's page large (pass 5): its eye, or two fingers on it.
  const pagePreview = usePagePreview(file?.file, file?.name);
  useReleasePdfDocument(file?.file);
  const [pageResults, setPageResults] = useState<OCRPageResult[]>([]);
  const [resultMeta, setResultMeta] = useState<OCRResultMeta | null>(null);
  const extractionOperationIdRef = useRef<string | null>(null);
  const modeGroupRef = useRef<HTMLDivElement>(null);
  const extractionGrantRef = useRef<JobAccessGrant | null>(null);
  const { completeJob, runWithExportAccess } = useMonetization();
  const [pageFilter, setPageFilter] = useState('all');
  const [mode, setMode] = useRemembered<ExtractionMode>('mode', 'text-layer', (value) => value === 'text-layer' || value === 'ocr');
  const [ocrMaxPages, setOcrMaxPages] = useRemembered<string>('pagesToRead', '5');
  /** The language a scan is read in; Hindi and Marathi also read English words (16 Dec 2026 review, in Marathi). */
  const [ocrLanguage, setOcrLanguage] = useRemembered<OcrLanguage>('language', defaultOcrLanguage(), (value) => OCR_LANGUAGES.includes(value as OcrLanguage));
  /** A scan handed on from its result ("Extract text"): read as a scan, whatever was chosen before. */
  const handedMode = useRef<ExtractionMode | undefined>((location.state as { ocrMode?: string } | null)?.ocrMode === 'ocr' ? 'ocr' : undefined);
  // Whether the person set the mode (or the OCR page count) for the file they choose next. Until
  // they do, the mode kept from an earlier file follows the new file (see modeForNewFile).
  const modeChosenRef = useRef(false);
  const chooseMode = (next: ExtractionMode) => { modeChosenRef.current = true; setMode(next); };
  const choosePagesToRead: typeof setOcrMaxPages = (next) => { modeChosenRef.current = true; setOcrMaxPages(next); };
  const [status, setStatus] = useState<ProcessingStatus & { noticeKind?: 'cancelled' | 'copied' }>({ isProcessing: false, progress: 0, message: '' });
  const pageResultsRef = useRef<OCRPageResult[]>([]);
  const activeRunRef = useRef(0);
  const readersRef = useRef<OcrReaders<OCRWorker> | null>(null);
  const endReaders = () => {
    const readers = readersRef.current;
    readersRef.current = null;
    void readers?.end();
  };
  // Password opens are not in the File cache. Cancellation can leave a pending
  // recognize() promise, so release the document even if that promise never settles.
  const protectedDocRef = useRef<{ destroy(): Promise<void> } | null>(null);
  const closeProtectedDoc = () => {
    const doc = protectedDocRef.current;
    protectedDocRef.current = null;
    if (doc) void doc.destroy().catch(() => undefined);
  };
  const protectedPasswordRef = useRef<string | null>(null);
  // The document a Normal PDF read came from, kept open to draw its pages' pictures as their cards
  // come on screen. A password PDF stays open with it (protectedDocRef) until the next read,
  // Choose another file, or leaving the tool.
  const previewDocRef = useRef<{ doc: any; file: File; locked: boolean } | null>(null);
  // Bumped when the results are replaced, so drawing a picture does not start the cards again.
  const [resultsGeneration, setResultsGeneration] = useState(0);

  useEffect(() => {
    return () => {
      activeRunRef.current += 1;
      protectedPasswordRef.current = null;
      // Stops drawing pictures: a picture made after leaving would reopen the file's document.
      previewDocRef.current = null;
      closeProtectedDoc();
      endReaders();
      revokePageResults(pageResultsRef.current);
    };
  }, []);

  const replacePageResults = (nextResults: OCRPageResult[]) => {
    revokePageResults(pageResultsRef.current);
    pageResultsRef.current = nextResults;
    setPageResults(nextResults);
    setResultsGeneration((generation) => generation + 1);
  };

  const invalidateActiveRun = () => {
    activeRunRef.current += 1;
    previewDocRef.current = null;
    closeProtectedDoc();
    endReaders();
  };

  const clearExtraction = () => {
    invalidateActiveRun();
    extractionOperationIdRef.current = null;
    extractionGrantRef.current = null;
    replacePageResults([]);
    setResultMeta(null);
    setPageFilter('all');
    protectedPasswordRef.current = null;
    modeChosenRef.current = false;
    setFile(null);
    setStatus({ isProcessing: false, progress: 0, message: '' });
  };

  /**
   * The page has no text layer to export. Re-run the same file through OCR
   * rather than sending the reader back to the picker.
   */
  const switchToOcr = () => {
    if (!file) return;
    modeChosenRef.current = true;
    setMode('ocr');
    void runExtraction(file, 'ocr');
  };

  /** `unwanted` says the picture is no longer wanted (the tool was left): its cancelled render is not an error. */
  const createPagePreview = async (pdfDoc: any, pageIndex: number, unwanted?: () => boolean): Promise<PreviewAsset | null> => {
    try {
      const rendered = await renderPageAsImage(pdfDoc, pageIndex, PAGE_PREVIEW_CONFIG);
      return {
        url: rendered.objectUrl,
        width: rendered.width,
        height: rendered.height,
      };
    } catch (error) {
      if (!unwanted?.()) console.error('Preview generation failed', error);
      return null;
    }
  };

  const openPdf = (inputFile: File, protectedPassword: string | null) => (protectedPassword === null
    ? loadPDFDocument(inputFile)
    : loadProtectedPDFDocument(inputFile, protectedPassword));

  const extractTextLayer = async (pdfDoc: any, runId: number, inputFile: File, locked: boolean) => {
    if (activeRunRef.current !== runId) throw new DOMException(t("ocrpdf.operation.cancelled.386cf3"), 'AbortError');
    const totalPages = pdfDoc.numPages || 0;
    if (totalPages < 1) throw new Error(t("ocrpdf.selected.pdf.has.no.pages.3882f9"));
    const nextResults: OCRPageResult[] = [];

    for (let pageIndex = 0; pageIndex < totalPages; pageIndex += 1) {
      if (activeRunRef.current !== runId) throw new DOMException(t("ocrpdf.operation.cancelled.386cf3"), 'AbortError');
      setStatus({
        isProcessing: true,
        progress: Math.max(5, Math.round(5 + (pageIndex / totalPages) * 90)),
        message: t("ocrpdf.reading.page.of.71ef9b", { v0: pageIndex + 1, v1: totalPages }),
      });

      // Only the words here: a page's picture is drawn when its card comes on screen, so a
      // 500-page file draws the dozen on screen instead of 500 (12 Dec review, item 8).
      const [size, textLines] = await Promise.all([
        pdfDoc.getPage(pageIndex + 1).then(previewSize),
        getPageSelectableTextLines(pdfDoc, pageIndex, PAGE_PREVIEW_CONFIG.scale),
      ]);
      if (activeRunRef.current !== runId) throw new DOMException(t("ocrpdf.operation.cancelled.386cf3"), 'AbortError');

      const selectionLines = buildPdfSelectionLines(pageIndex + 1, textLines);
      // From the builder's own words: they carry the page's reading turn, so a page turned with
      // /Rotate is read along its lines (the selection lines keep only the on-screen boxes).
      const pageText = textFromSelectionTargets(textLines) || NO_TEXT_LAYER_PLACEHOLDER;

      nextResults.push({
        pageNumber: pageIndex + 1,
        text: pageText,
        previewUrl: null,
        previewWidth: size.width,
        previewHeight: size.height,
        previewPending: true,
        selectionLines,
      });
    }

    // A scan stamped with page numbers: some words, but at most a line on most pages. Up to 10 of
    // the nearly wordless pages are looked at for a page-sized picture, and their answer stands for
    // the rest. A PDF with no words at all already gets the scan notice, so it is not looked at.
    const wordsOf = (page: OCRPageResult) => (page.text === NO_TEXT_LAYER_PLACEHOLDER ? '' : page.text);
    const nearlyWordlessPages = nextResults.filter((page) => nearlyWordless(wordsOf(page)));
    let scanLike = false;
    // Only when such pages are at least half the PDF: otherwise the offer cannot show.
    if (nearlyWordlessPages.length * 2 >= nextResults.length && nextResults.some((page) => wordsOf(page) !== '')) {
      const sample = spreadSample(nearlyWordlessPages, 10);
      let pictured = 0;
      for (const page of sample) {
        if (await pageIsPicture(pdfDoc, page.pageNumber - 1).catch(() => false)) pictured += 1;
        if (activeRunRef.current !== runId) throw new DOMException(t("ocrpdf.operation.cancelled.386cf3"), 'AbortError');
      }
      scanLike = pictured * 2 >= sample.length;
    }
    for (const page of nextResults) page.stampedScan = scanLike && nearlyWordless(wordsOf(page));

    if (activeRunRef.current !== runId) throw new DOMException(t("ocrpdf.operation.cancelled.386cf3"), 'AbortError');
    previewDocRef.current = { doc: pdfDoc, file: inputFile, locked };
    replacePageResults(nextResults);
    setResultMeta({ processedPages: totalPages, totalPages });
  };

  const extractWithOCR = async (pdfDoc: any, runId: number) => {
    if (activeRunRef.current !== runId) throw new DOMException(t("ocrpdf.operation.cancelled.386cf3"), 'AbortError');
    const totalPages = pdfDoc.numPages || 0;
    if (totalPages < 1) throw new Error(t("ocrpdf.selected.pdf.has.no.pages.3882f9"));
    const limit = Math.max(1, Math.min(totalPages, Number(ocrMaxPages) || 1));
    const { createWorker, OEM } = await import('tesseract.js');
    const readers = await startOcrReaders(await ocrReadersFor(limit), async () => {
      const reader = await new Promise<OCRWorker>((resolve, reject) => {
        createWorker([], OEM.LSTM_ONLY, {
          workerPath: `${LOCAL_OCR_ROOT}/worker.min.js`,
          corePath: `${LOCAL_OCR_ROOT}/core`,
          langPath: `${LOCAL_OCR_ROOT}/lang`,
          // Android asset packaging strips .gz; use the same uncompressed URL everywhere.
          gzip: false,
          // Without this Tesseract never answers when its engine does not load.
          errorHandler: reject,
        }).then(resolve, reject);
      });
      // The language after the engine: when it does not load there is a reader to end.
      await reader.reinitialize(OCR_WORKER_LANGUAGES[ocrLanguage], OEM.LSTM_ONLY).catch((problem) => {
        void reader.terminate();
        throw problem;
      });
      return reader;
    });
    const stopIfCancelled = () => {
      if (activeRunRef.current !== runId) throw new DOMException(t("ocrpdf.operation.cancelled.386cf3"), 'AbortError');
    };
    if (activeRunRef.current !== runId) {
      await readers.end();
      stopIfCancelled();
    }
    readersRef.current = readers;
    const nextResults: OCRPageResult[] = [];
    /** The page being waited for: the ones after it are read at the same time. */
    const showPage = (pageIndex: number) => setStatus({
      isProcessing: true,
      progress: Math.max(5, Math.round(5 + (pageIndex / limit) * 90)),
      message: t("ocrpdf.running.ocr.on.page.of.108941", { v0: pageIndex + 1, v1: limit }),
    });
    const readPage = async (pageIndex: number): Promise<OCRPageResult> => {
      stopIfCancelled();
      const rendered = await renderPageAsImage(pdfDoc, pageIndex, OCR_RENDER_CONFIG);
      try {
        stopIfCancelled();
        const result = await readers.read((reader) => reader.recognize(rendered.objectUrl, {}, { text: true, blocks: true }));
        stopIfCancelled();
        const selectionLines = buildOcrSelectionLines(pageIndex + 1, result.data, rendered.width, rendered.height);
        return {
          pageNumber: pageIndex + 1,
          text: result.data.text?.trim() || textFromSelectionTargets(selectionLines) || NO_OCR_TEXT_PLACEHOLDER,
          previewUrl: rendered.objectUrl,
          previewWidth: rendered.width,
          previewHeight: rendered.height,
          selectionLines,
        };
      } catch (error) {
        revokeObjectUrl(rendered.objectUrl);
        throw error;
      }
    };

    const made: OCRPageResult[] = [];
    try {
      showPage(0);
      // One page more than there are readers is drawn ahead, so a reader never waits for a picture.
      const ahead = readers.count > 1 ? readers.count + 1 : 1;
      for await (const page of inOrder(limit, ahead, (index) => readPage(index).then((read) => { made.push(read); return read; }))) {
        stopIfCancelled();
        nextResults.push(page);
        if (nextResults.length < limit) showPage(nextResults.length);
      }
    } catch (error) {
      revokePageResults(made);
      throw error;
    } finally {
      if (readersRef.current === readers) readersRef.current = null;
      // Cancel may already have ended them.
      await readers.end();
    }

    if (activeRunRef.current !== runId) {
      revokePageResults(nextResults);
      throw new DOMException(t("ocrpdf.operation.cancelled.386cf3"), 'AbortError');
    }
    replacePageResults(nextResults);
    setResultMeta({ processedPages: limit, totalPages });
  };

  const runExtraction = async (
    selectedFile: PDFFile,
    modeOverride?: ExtractionMode,
    protectedPassword = protectedPasswordRef.current,
    followFile = false,
  ) => {
    const runId = activeRunRef.current + 1;
    activeRunRef.current = runId;
    // The last read's document was kept open for its pictures; this read opens its own.
    previewDocRef.current = null;
    closeProtectedDoc();
    let extractionMode = modeOverride ?? mode;
    const operationId = uuidv4();
    extractionOperationIdRef.current = operationId;
    extractionGrantRef.current = null;

    replacePageResults([]);
    setResultMeta(null);
    setPageFilter('all');
    setStatus({
      isProcessing: true,
      progress: 5,
      message: extractionMode === 'ocr' ? t("ocrpdf.getting.ready.to.read.the.pages.on.ceb774") : t("ocrpdf.opening.the.pdf.c4c2f5"),
    });

    let openedDoc: any;
    try {
      openedDoc = await openPdf(selectedFile.file, protectedPassword);
      if (activeRunRef.current !== runId) return;
      if (protectedPassword !== null) protectedDocRef.current = openedDoc;
      if (followFile && extractionMode === 'ocr') {
        extractionMode = await modeForNewFile(extractionMode, openedDoc);
        if (activeRunRef.current !== runId) return;
        setMode(extractionMode);
      }
      if (extractionMode === 'ocr') {
        await extractWithOCR(openedDoc, runId);
      } else {
        await extractTextLayer(openedDoc, runId, selectedFile.file, protectedPassword !== null);
      }
      if (activeRunRef.current !== runId) return;

      // The extraction result is already on screen at this point. If the native
      // bridge cannot answer, keep that result visible but treat every export as
      // a preview until access can be unlocked.
      const grant = await completeJob(operationId).catch(() => 'preview-only' as const);
      if (activeRunRef.current !== runId) return;
      extractionGrantRef.current = grant;

      setStatus({ isProcessing: false, progress: 100, message: t("ocrpdf.done.the.words.are.below.f67bb8") });
    } catch (error) {
      if (activeRunRef.current !== runId || isAbortError(error)) return;
      replacePageResults([]);
      setResultMeta(null);
      setStatus({
        isProcessing: false,
        progress: 0,
        message: '',
        // A locked or broken file is not fixed by switching modes, so that advice is kept for the rest.
        error: pdfProblemMessage(error) ?? (extractionMode === 'ocr'
          ? t("ocrpdf.the.words.could.not.be.read.from.1c2bd4")
          : error instanceof LocalizedError
            ? localizeError(error)
            : t("ocrpdf.the.words.could.not.be.read.from.f9fba8")),
      });
    } finally {
      // destroy is idempotent. An earlier cancelled run must not close its successor. A Normal PDF
      // read keeps its document open while its pages' pictures are still to be drawn.
      if (protectedPassword !== null && openedDoc && previewDocRef.current?.doc !== openedDoc) {
        if (protectedDocRef.current === openedDoc) protectedDocRef.current = null;
        await openedDoc.destroy().catch(() => undefined);
      }
    }
  };

  const handleFilesSelected = async (files: File[]) => {
    if (files.length === 0) return;
    const selected = files[0];
    if (!isPdfFile(selected)) {
      setStatus({ isProcessing: false, progress: 0, message: '', error: t("ocrpdf.choose.a.pdf.file.c2a7df") });
      return;
    }
    // A file that is not a PDF is refused in the drop zone, as Document Info does (ui14 PDF-F-257).
    if (!(await fileHasPdfHeader(selected).catch(() => true))) {
      setStatus({ isProcessing: false, progress: 0, message: '', error: t('error.pdfNotPdf') });
      return;
    }
    const routeState = location.state as OpenedPdfRouteState | null;
    const matchesOpenedPdfHandoff = Boolean(
      routeState?.useOpenedPdf
      && openedPdf
      && routeState.openedPdfId === openedPdf.id
      && selected === openedPdf.file,
    );
    const stagedPassword = matchesOpenedPdfHandoff && openedPdf
      ? takeProtectedPdfPassword(openedPdf.id)
      : null;

    // Reading starts as soon as the file is chosen, so the heavy-job question comes here (fix round 2, item 7).
    if (!(await heavy.confirm(selected.size, t("ocrpdf.this.is.a.large.pdf.and.may.848eab")))) {
      protectedPasswordRef.current = null;
      return;
    }

    if (matchesOpenedPdfHandoff && openedPdf) {
      if (stagedPassword !== null) protectedPasswordRef.current = stagedPassword;
    } else {
      protectedPasswordRef.current = null;
    }

    const nextFile = { id: uuidv4(), file: selected, name: selected.name, size: selected.size };
    setFile(nextFile);
    const handed = handedMode.current;
    handedMode.current = undefined;
    if (handed) { modeChosenRef.current = true; setMode(handed); }
    void runExtraction(nextFile, handed, protectedPasswordRef.current, !handed && !modeChosenRef.current);
  };

  const cancelExtraction = () => {
    invalidateActiveRun();
    extractionOperationIdRef.current = null;
    extractionGrantRef.current = null;
    replacePageResults([]);
    setResultMeta(null);
    setPageFilter('all');
    setStatus({ isProcessing: false, progress: 0, noticeKind: 'cancelled', message: t("ocrpdf.extraction.cancelled.nothing.was.saved.bacf02") });
  };

  const copyTextToClipboard = async (content: string, successMessage: string) => {
    const copy = async () => {
      try {
        await navigator.clipboard.writeText(content);
        setStatus({ isProcessing: false, progress: 100, noticeKind: 'copied', message: successMessage });
      } catch {
        setStatus({ isProcessing: false, progress: 0, message: '', error: t('ocr.clipboardFailed') });
      }
    };
    if (extractionGrantRef.current !== 'preview-only') {
      await copy();
      return;
    }
    try {
      const access = await runWithExportAccess(copy);
      if (access.status === 'blocked') {
        setStatus({ isProcessing: false, progress: 100, message: t("ocrpdf.preview.ready.unlock.to.copy.the.extracted.f9b7af") });
      }
    } catch {
      setStatus({ isProcessing: false, progress: 100, message: t("ocrpdf.preview.ready.unlock.to.copy.the.extracted.f9b7af") });
    }
  };

  const visiblePageResults = useMemo(() => {
    if (pageFilter === 'all') return pageResults;
    return pageResults.filter((page) => String(page.pageNumber) === pageFilter);
  }, [pageFilter, pageResults]);

  const [shownCards, setShownCards] = useState(PAGE_CARD_BATCH);
  const [moreCardsMarker, setMoreCardsMarker] = useState<HTMLElement | null>(null);
  const canDrawMoreLater = typeof IntersectionObserver !== 'undefined';
  const drawnPageResults = canDrawMoreLater ? visiblePageResults.slice(0, shownCards) : visiblePageResults;
  useEffect(() => { setShownCards(PAGE_CARD_BATCH); }, [pageFilter, resultsGeneration]);
  useEffect(() => {
    const marker = moreCardsMarker;
    if (!marker || !canDrawMoreLater || shownCards >= visiblePageResults.length) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setShownCards((count) => count + PAGE_CARD_BATCH);
    }, { rootMargin: '1500px 0px' });
    observer.observe(marker);
    return () => observer.disconnect();
  }, [canDrawMoreLater, moreCardsMarker, shownCards, visiblePageResults.length]);

  // Draws the pictures of the cards on screen, one page at a time, from the document the words came
  // from. A newer read, Choose another file or leaving the tool stops it (previewDocRef is cleared).
  const drawingPicturesRef = useRef(false);
  // The cards on screen now: a page that left the screen while others were drawn (Jump to page, a
  // filter) is skipped, and the pages now on screen are drawn next.
  const drawnPagesRef = useRef(new Set<number>());
  drawnPagesRef.current = new Set(drawnPageResults.map((page) => page.pageNumber));
  const [picturesDrawn, setPicturesDrawn] = useState(0);
  useEffect(() => {
    const source = previewDocRef.current;
    if (!source || drawingPicturesRef.current) return;
    const waiting = drawnPageResults.filter((page) => page.previewPending).map((page) => page.pageNumber);
    if (waiting.length === 0) return;
    drawingPicturesRef.current = true;
    void (async () => {
      try {
        for (const pageNumber of waiting) {
          if (previewDocRef.current !== source) return;
          if (!drawnPagesRef.current.has(pageNumber)) continue;
          const preview = await createPagePreview(source.doc, pageNumber - 1, () => previewDocRef.current !== source);
          if (previewDocRef.current !== source) {
            if (preview) revokeObjectUrl(preview.url);
            return;
          }
          const next = pageResultsRef.current.map((page) => (page.pageNumber !== pageNumber ? page : {
            ...page,
            previewUrl: preview?.url ?? null,
            previewWidth: preview?.width ?? page.previewWidth,
            previewHeight: preview?.height ?? page.previewHeight,
            previewPending: false,
          }));
          pageResultsRef.current = next;
          setPageResults(next);
        }
        // Every picture of a password PDF is drawn: close it, so the PDF worker can stop when idle.
        if (source.locked && previewDocRef.current === source && !pageResultsRef.current.some((page) => page.previewPending)) {
          previewDocRef.current = null;
          closeProtectedDoc();
        }
      } finally {
        drawingPicturesRef.current = false;
        // Cards drawn while these pictures were made are looked at again.
        setPicturesDrawn((count) => count + 1);
      }
    })();
  }, [drawnPageResults, picturesDrawn]);

  const exportText = useMemo(
    () => pageResults
      .map((page) => (pageHasExtractedText(page) ? page.text.trimEnd() : ''))
      .join('\n\n')
      .trim(),
    [pageResults],
  );

  // The Android tool's whole output is a .txt file, so the same export belongs here. It is only
  // offered when at least one page actually yielded text: a .txt whose entire content is
  // "nothing found" is a failure wearing a success screen, which is why the Android processor
  // fails outright in that case rather than writing the file.
  const hasExtractedText = useMemo(
    () => pageResults.some(pageHasExtractedText),
    [pageResults],
  );
  // Normal PDF found only a stamp on most pages of a scan (page numbers, Bates numbers): offer OCR
  // as for a scan with no words, and keep the words found. Only a Normal PDF read marks pages.
  const offerOcr = mode === 'text-layer' && pageResults.some((page) => page.stampedScan !== undefined)
    && mostPagesLookScanned(pageResults.map((page) => ({
      text: pageHasExtractedText(page) ? page.text : '',
      picture: Boolean(page.stampedScan),
    })));

  const downloadExtractedText = async (format: 'txt' | 'md' = 'txt') => {
    if (!file || !hasExtractedText) return;
    const outputName = toolOutputName(mode === 'ocr' ? 'ocr' : 'text', file.name, format);
    const operationId = extractionOperationIdRef.current;
    if (!operationId) return;
    // Markdown (review, Jul 2026: "converts Scanned Image PDF into .Md file directly"): a heading per
    // page, paragraphs joined, lists kept. The same words as the .txt.
    const content = format === 'md'
      ? ocrPagesToMarkdown(pageResults.map((page) => ({ pageNumber: page.pageNumber, text: pageHasExtractedText(page) ? page.text : '' })))
      : exportText;
    const download = async () => {
      downloadBlob(new Blob([content], { type: format === 'md' ? 'text/markdown;charset=utf-8' : 'text/plain;charset=utf-8' }), outputName, 'text/plain', { operationId, screen });
      setStatus({ isProcessing: false, progress: 100, message: t("ocrpdf.text.file.ready.8917e3") });
    };
    if (extractionGrantRef.current !== 'preview-only') {
      await download();
      return;
    }
    try {
      const access = await runWithExportAccess(download);
      if (access.status === 'blocked') {
        setStatus({ isProcessing: false, progress: 100, message: t("ocrpdf.preview.ready.unlock.to.save.the.extracted.e7b174") });
      }
    } catch {
      setStatus({ isProcessing: false, progress: 100, message: t("ocrpdf.preview.ready.unlock.to.save.the.extracted.e7b174") });
    }
  };

  const processedSummary = resultMeta
    ? resultMeta.processedPages < resultMeta.totalPages
      ? t("ocrpdf.showing.of.pages.increase.the.ocr.page.947d19", { v0: resultMeta.processedPages, v1: resultMeta.totalPages })
      : t("ocrpdf.showing.page.c19f4d", { count: resultMeta.processedPages })
    : '';

  const title = t("ocrpdf.extract.text.9ab592");
  // The file line has the same meta as Repair: page count (once read) · size. The reading mode is in
  // the sentence only (ui14 PDF-F-254).
  const fileMeta = <>{resultMeta && <>{t('format.pageCount', { count: resultMeta.totalPages })} · </>}{formatBytes(file?.size ?? 0)}</>;

  if (!file) {
    const modeText = mode === 'ocr' ? t('sentence.ocr.mode.scanned') : t('sentence.ocr.mode.normal');
    const limitCount = Number(ocrMaxPages);
    const limitValid = ocrMaxPages !== '' && Number.isSafeInteger(limitCount) && limitCount >= 1;
    const limitLabel = t("ocrpdf.how.many.pages.to.read.36331f");
    const stepLimit = (delta: 1 | -1) => choosePagesToRead((current) => String(Math.max(1, (Number(current) || 0) + delta)));

    // Settings exist before a file is chosen, so the sentence shows above the picker (plan 2.15).
    // The two modes are on the screen under the sentence (one tap, owner decision 1, B-016);
    // the slot reads the mode and moves focus to it, and the mode's caution is the notice line.
    const modeQuestion = t("ocrpdf.how.should.we.read.this.pdf.593a93");
    const modeChoice = (
      <div ref={modeGroupRef} className="tk-choice-seg">
        {/* The product's one segmented control: a raised chip on a sunken track. */}
        <SegmentedControl
          fit
          className="tk-seg"
          label={modeQuestion}
          value={mode}
          options={[
            { value: 'text-layer', label: t("ocrpdf.normal.pdf.d68bc0") },
            { value: 'ocr', label: t("ocrpdf.scanned.pages.5e7ba2") },
          ]}
          onChange={chooseMode}
        />
      </div>
    );
    // Phone: the words are the two modes, and a tap switches them (polish 2026-11-15, item 3), so
    // the mode shows once and needs no card.
    const modeSlot: SlotDef = {
      label: modeQuestion,
      text: modeText,
      ...(wide
        ? { focusTarget: () => modeGroupRef.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? null }
        : {
          inline: (
            <ToggleValue
              label={modeQuestion}
              value={mode}
              onChange={chooseMode}
              options={[
                { value: 'text-layer', label: t("ocrpdf.normal.pdf.d68bc0"), text: t('sentence.ocr.mode.normal') },
                { value: 'ocr', label: t("ocrpdf.scanned.pages.5e7ba2"), text: t('sentence.ocr.mode.scanned') },
              ]}
            />
          ),
        }),
    };
    const limitStepper = (
        <Stepper
          label={limitLabel}
          field={(
            <label htmlFor="ocr-page-limit" className="tk-field">
              <span className="sr-only">{limitLabel}</span>
              <input
                id="ocr-page-limit"
                value={ocrMaxPages}
                onChange={(event) => choosePagesToRead(event.target.value.replace(/[^\d]/g, ''))}
                inputMode="numeric"
                min={1}
                className="chef-field tk-num"
              />
            </label>
          )}
          onStep={stepLimit}
          decreaseDisabled={!limitValid || limitCount <= 1}
        />
    );
    // The page count's − / + are in the slot's card at every width (owner decision 2026-11-15,
    // item 1: on a phone a setting shows once).
    const languageLabel = t('ocrpdf.languageLabel');
    const languageSlot: SlotDef = {
      label: languageLabel,
      text: t(OCR_LANGUAGE_WORDS[ocrLanguage]),
      editor: (
        <SegmentedControl
          fit
          className="tk-seg"
          label={languageLabel}
          value={ocrLanguage}
          options={OCR_LANGUAGES.map((value) => ({ value, label: t(OCR_LANGUAGE_NAMES[value]) }))}
          onChange={(next) => { modeChosenRef.current = true; setOcrLanguage(next as OcrLanguage); }}
        />
      ),
    };
    const limitSlot: SlotDef = {
      label: limitLabel,
      text: limitValid ? t('sentence.ocr.limit', { count: limitCount }) : t('sentence.ocr.limit.unset'),
      tone: limitValid ? undefined : 'error' as const,
      editor: <EnterCloses valid={limitValid}>{limitStepper}</EnterCloses>,
    };

    return (
      <ToolScreen
        title={title}
        kind="file"
        extra={heavy.sheet}
        body={(
          <div className="tk-empty">
            <FileUpload
              onFilesSelected={(files) => void handleFilesSelected(files)}
              accept=".pdf,application/pdf"
              label={mode === 'ocr' ? t("ocrpdf.choose.a.scanned.pdf.cf38d5") : t("ocrpdf.choose.a.pdf.3ba70f")}
              error={status.error}
            />
          </div>
        )}
        sentence={(
          <Sentence
            template={mode === 'ocr' ? 'sentence.ocr.scanLanguage' : 'sentence.ocr.textLayer'}
            groupLabel={t('sentence.groupLabel', { tool: title })}
            slots={mode === 'ocr' ? { language: languageSlot, limit: limitSlot, mode: modeSlot } : { mode: modeSlot }}
          />
        )}
        chips={wide ? modeChoice : undefined}
        // Kept at rest (M-18): each mode fails in a way the label does not show. A file that did
        // not open says why inside the drop zone (T-09).
        // How each choice reads, not a problem: the default grey line (ui14 PDF-F-258).
        notice={<Notice>{mode === 'text-layer'
            ? t("ocrpdf.fast.works.when.the.pdf.already.carries.030add")
            // English, Hindi and Marathi now (the old line said "English only").
            : t('ocrpdf.scanNotice')}</Notice>}
      />
    );
  }

  const body = (
    <div className="tk-ocr">
      <h2 id="ocr-results-heading" className="sr-only">{title}</h2>
      {status.isProcessing ? null : (
        <div className="flex flex-col gap-3">
          {pageResults.length === 0 && (status.error || status.noticeKind === 'cancelled') && (
            <div
              role={status.error ? 'alert' : 'status'}
              className={`rounded-[var(--radius-panel)] border p-3 text-sm ${
                status.error
                  ? 'border-[var(--status-danger-text)] bg-[var(--status-danger-quiet)] text-[var(--status-danger-text)]'
                  : 'border-[var(--border-hairline)] bg-[var(--surface-sunken)] text-[var(--text-body)]'
              }`}
            >
              <p className="font-bold">{status.error ? t("ocrpdf.extraction.failed.ed874a") : t("ocrpdf.extraction.cancelled.ea6842")}</p>
              <p className="mt-1 leading-relaxed">{status.error ? <ErrorText text={status.error} /> : status.message}</p>
              <div className="mt-4 flex flex-wrap gap-2">
                {/* A file that failed to read: another file is the likely way on, so it leads (ui14 PDF-F-257). */}
                {status.error ? (
                  <>
                    <button type="button" onClick={clearExtraction} className="tk-primary tk-primary-inline chef-pressable">{t('tool.chooseAnotherFile')}</button>
                    <button type="button" onClick={() => void runExtraction(file, undefined, protectedPasswordRef.current, !modeChosenRef.current)} className="tk-btn chef-pressable">{t("ocrpdf.try.again.d8b839")}</button>
                  </>
                ) : (
                  <>
                    <button type="button" onClick={() => void runExtraction(file, undefined, protectedPasswordRef.current, !modeChosenRef.current)} className="tk-primary tk-primary-inline chef-pressable">{t("ocrpdf.try.again.d8b839")}</button>
                    <button type="button" onClick={clearExtraction} className="tk-btn chef-pressable">{t("ocrpdf.choose.another.8a2bca")}</button>
                  </>
                )}
              </div>
            </div>
          )}

          {pageResults.length > 1 && (
            <label className="tk-ocr-jump">
              <span>{t("ocrpdf.jump.to.page.d35c8c")}</span>
              <select value={pageFilter} onChange={(event) => setPageFilter(event.target.value)} className="chef-field">
                <option value="all">{t("ocrpdf.all.pages.903542")}</option>
                {pageResults.map((page) => (
                  <option key={page.pageNumber} value={String(page.pageNumber)}>{t("ocrpdf.message.c140ba4857", { v0: page.pageNumber })}</option>
                ))}
              </select>
            </label>
          )}

          {pageResults.length > 0 && (offerOcr || !hasExtractedText) && (
            <div className="rounded-[var(--radius-field)] border border-[var(--status-caution-text)] bg-[var(--status-caution-quiet)] px-3 py-2.5 text-sm font-medium text-[var(--status-caution-text)]">
              {mode === 'text-layer' ? (
                <div className="flex flex-col gap-3">
                  {/* Not PDF to Word's refusal ("Run Extract Text on it first"): this is Extract Text,
                      and the way on is the button below (round 6, desktop-04). */}
                  <p>{t('ocrpdf.scan.notice')}</p>
                  <button
                    type="button"
                    onClick={switchToOcr}
                    className="tk-primary tk-primary-inline chef-pressable"
                  >{t("ocrpdf.use.ocr.on.this.pdf.ae24db")}</button>
                </div>
              ) : (
                ocrLanguage === 'eng' ? t("ocrpdf.ocr.did.not.detect.readable.english.text.03435f") : t('ocrpdf.noTextRead')
              )}
            </div>
          )}

          {pagePreview.modal}
          <div ref={pagePreview.pinchRef} className="grid gap-3">
            {drawnPageResults.map((page, index) => (
              <article
                key={page.pageNumber}
                ref={index === drawnPageResults.length - 1 && drawnPageResults.length < visiblePageResults.length ? setMoreCardsMarker : undefined}
                className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 rounded-[var(--radius-panel)] border border-[var(--border-hairline)] bg-[var(--surface-raised)] p-3 xl:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)]"
              >
                {/* Below the desktop width the text comes first and the picture after it, capped at 240 px
                    tall; desktop keeps the two side by side (ui14 PDF-F-252). */}
                <div className="tk-peekbox max-h-[240px] overflow-hidden xl:max-h-none xl:overflow-visible" data-peek-page={page.pageNumber - 1}>
                  <SelectablePagePreview
                    imageUrl={page.previewUrl}
                    pageNumber={page.pageNumber}
                    previewWidth={page.previewWidth}
                    previewHeight={page.previewHeight}
                    pending={page.previewPending}
                    lines={page.selectionLines}
                  />
                  {page.previewUrl && pagePreview.peek(page.pageNumber - 1)}
                </div>

                <div className="order-first min-w-0 xl:order-none">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-lg font-semibold text-[var(--text-primary)]">{t("ocrpdf.message.c140ba4857", { v0: page.pageNumber })}</h3>

                    {pageHasExtractedText(page) && (
                      <button
                        type="button"
                        onClick={() => copyTextToClipboard(page.text, t("ocrpdf.copied.page.text.7fbe3c", { v0: page.pageNumber }))}
                        className="chef-target chef-pressable flex items-center gap-2 rounded-[var(--radius-control)] border border-[var(--border-strong)] px-3 text-sm font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-rest)]"
                      >
                        <Copy aria-hidden size={18} />{t("ocrpdf.copy.page.b89db0")}</button>
                    )}
                  </div>

                  <pre className="select-text chef-scroller xl:max-h-[420px] xl:overflow-auto whitespace-pre-wrap break-words rounded-[var(--radius-field)] bg-[var(--surface-sunken)] p-3 text-sm text-[var(--text-body)]">
                    {/* No "Switch to Scanned pages above": the result screen has no such control; the
                        scan notice above it carries "Use OCR on this PDF" (round 6, desktop-04). */}
                    {page.text === NO_TEXT_LAYER_PLACEHOLDER ? t('ocrpdf.page.no.words')
                      : page.text === NO_OCR_TEXT_PLACEHOLDER ? t("ocrpdf.no.words.could.be.read.from.this.8ce507") : page.text}
                  </pre>
                </div>
              </article>
            ))}
          </div>
        </div>
      )}

    </div>
  );

  // Results (T-02): the mode as the sentence, the summary (or "Copied") as the notice line, and
  // Copy all as the main action with Download .txt beside it, in the foot sheet on phones.
  const modeText = mode === 'ocr' ? t('sentence.ocr.mode.scanned') : t('sentence.ocr.mode.normal');
  const resultSentence = (
    <Sentence
      template={mode === 'ocr' ? 'sentence.ocr.scanLanguage' : 'sentence.ocr.textLayer'}
      groupLabel={t('sentence.groupLabel', { tool: title })}
      slots={mode === 'ocr'
        ? { language: { label: t('ocrpdf.languageLabel'), text: t(OCR_LANGUAGE_WORDS[ocrLanguage]), static: true }, limit: { label: t("ocrpdf.how.many.pages.to.read.36331f"), text: t('sentence.ocr.limit', { count: resultMeta?.processedPages ?? (Number(ocrMaxPages) || 1) }), static: true }, mode: { label: t("ocrpdf.how.should.we.read.this.pdf.593a93"), text: modeText, static: true } }
        : { mode: { label: t("ocrpdf.how.should.we.read.this.pdf.593a93"), text: modeText, static: true } }}
    />
  );
  const resultNotice = status.noticeKind === 'copied'
    ? <Notice role="status">{status.message}</Notice>
    : processedSummary ? <Notice>{processedSummary}</Notice> : undefined;
  const copyAll = hasExtractedText && !status.isProcessing ? (
    <button type="button" onClick={() => copyTextToClipboard(exportText, t("ocrpdf.copied.all.extracted.text.0c13a8"))} className="tk-primary chef-pressable">
      <Copy aria-hidden size={18} />{t("ocrpdf.copy.all.64f07c")}</button>
  ) : undefined;
  const downloadText = hasExtractedText && !status.isProcessing ? (
    <button type="button" onClick={() => void downloadExtractedText('txt')} className="tk-btn chef-pressable">
      <Download aria-hidden size={18} />{t("ocrpdf.download.txt.c300e5")}</button>
  ) : undefined;
  const downloadMarkdown = hasExtractedText && !status.isProcessing ? (
    <button type="button" onClick={() => void downloadExtractedText('md')} className="tk-chip chef-pressable">
      <FileText aria-hidden size={16} />{t('ocrpdf.saveMarkdown')}</button>
  ) : undefined;
  const progress = status.isProcessing ? (
    <ProgressLine
      label={status.message || t("ocrpdf.extracting.text.c3e98c")}
      percent={formatPercent(status.progress)}
      value={status.progress}
      cancel={(
        <button type="button" onClick={cancelExtraction} className="tk-btn chef-pressable">{t("ocrpdf.cancel.19766e")}</button>
      )}
    />
  ) : undefined;

  return (
    <ToolScreen
      title={title}
      file={{ name: file.name, meta: fileMeta }}
      change={(
        // While the text is read, Cancel is on the progress line only (U13); the header control
        // waits, as in the other tools.
        <ChangeFile label={t('tool.chooseAnotherFile')} onClick={clearExtraction} disabled={status.isProcessing} />
      )}
      kind="file"
      bodyLabelledBy="ocr-results-heading"
      body={body}
      sentence={pageResults.length > 0 || status.isProcessing ? resultSentence : undefined}
      notice={status.isProcessing ? undefined : resultNotice}
      chips={downloadMarkdown}
      action={copyAll}
      secondary={downloadText}
      progress={progress}
    />
  );
};
