import { t } from '../../services/i18n/core.ts';
import { useI18n } from '../../services/i18n/react';

import React, { useEffect, useId, useLayoutEffect, useState, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X, ArrowLeft, ArrowRight } from 'lucide-react';
import { loadDisposablePDFDocument } from '../../services/pdfLazy';
import { lastPressed } from '../../lib/pointer';
import { TurningPage } from './TurningPage';
import type { PagePicture } from './pagePictures';
import { growFrom, openedFrom, shrinkInto, smallPageOf, type Flight, type OpenedFrom } from './previewFlight';
import { Rolling } from './Rolling';
import { ZoomControls } from './ZoomControls';
import { usePanZoom } from '../../hooks/usePanZoom';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { LARGE_PREVIEW_MAX_ZOOM } from '../../hooks/useZoom';

/** A PDF.js document as `loadDisposablePDFDocument` hands it over: with the `destroy` the app adds. */
type OpenedPdf = PDFDocumentProxy & { destroy?: () => Promise<void> };

interface PDFPreviewModalProps {
  file: File;
  pageIndex: number; // 0-based index
  /** What the pages belong to: the file's name. The page itself is named after it. */
  pageLabel: string;
  onClose: () => void;
  /** A picture of the one page to show instead of reading `file` (PowerPoint's first slide). */
  image?: string;
}

export const PDFPreviewModal: React.FC<PDFPreviewModalProps> = ({ file, pageIndex, pageLabel, onClose, image }) => {
  useI18n();
  const [pdfDoc, setPdfDoc] = useState<OpenedPdf | null>(null);
  const [currentPageIndex, setCurrentPageIndex] = useState(pageIndex);
  const [totalPages, setTotalPages] = useState(0);
  // Pinch, Ctrl+wheel, − and + about the top of the page, and a drag or the wheel that moves a page
  // larger than the frame, never past its edges (pass 5; fable-2 item 1: 100% is the whole page).
  const pan = usePanZoom({ min: 0.5, max: LARGE_PREVIEW_MAX_ZOOM });
  const [error, setError] = useState<string | null>(null);
  /** The page the picture on screen shows. */
  const shownRef = useRef<PagePicture | null>(null);
  /** The small page the preview grows out of and goes back to. */
  const openedRef = useRef<OpenedFrom | null>(null);
  const flightRef = useRef<Flight | null>(null);
  const [grows, setGrows] = useState(false);
  const pictureRef = useRef<HTMLImageElement | null>(null);
  const pdfDocRef = useRef<OpenedPdf | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const roomRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  // Focus comes in, Tab stays inside, Escape (and Android Back, which arrives as Escape) closes,
  // and focus goes back to the thumbnail: the same as every full-screen dialog.
  useDialogFocus(panelRef, onClose);

  // The small page grows into the large one, and on close the page in view goes back to its small one.
  useLayoutEffect(() => {
    const frame = roomRef.current?.querySelector<HTMLElement>('[data-preview-zoom]');
    openedRef.current = openedFrom(pageIndex, lastPressed());
    flightRef.current = frame && openedRef.current ? growFrom(openedRef.current.small, frame) : null;
    setGrows(Boolean(flightRef.current));
    return () => {
      const picture = pictureRef.current;
      const page = flightRef.current?.now() ?? (picture && { box: picture.getBoundingClientRect(), node: picture });
      const dialog = panelRef.current?.parentElement;
      const shown = shownRef.current?.page ?? pageIndex;
      flightRef.current?.stop();
      if (dialog) shrinkInto(dialog, page, () => smallPageOf(shown, openedRef.current));
    };
    // Once for the life of the dialog.
  }, []);

  useEffect(() => {
    setCurrentPageIndex(pageIndex);
  }, [pageIndex]);

  // Load document once
  useEffect(() => {
    let active = true;
    if (image) {
      setTotalPages(1);
      return () => { active = false; };
    }
    setPdfDoc(null);
    setTotalPages(0);
    (async () => {
      try {
        setError(null);
        const doc: OpenedPdf = await loadDisposablePDFDocument(file);
        if (!active) {
          if (doc?.destroy) void doc.destroy();
          return;
        }
        pdfDocRef.current = doc;
        setPdfDoc(doc);
        setTotalPages(doc?.numPages ?? 0);
      } catch (err) {
        console.error(err);
        if (active) setError(t("pdfpreview-modal.failed.to.load.pdf.bc21e7"));
      }
    })();
    return () => {
      active = false;
      if (pdfDocRef.current?.destroy) {
        void pdfDocRef.current.destroy();
      }
      pdfDocRef.current = null;
    };
  }, [file, image]);

  return createPortal(
    <div
      className="chef-appear chef-safe-x fixed inset-0 z-[100] flex items-center justify-center bg-black/80 px-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] pt-[calc(0.5rem+env(safe-area-inset-top))] backdrop-blur-sm sm:px-4 sm:pb-[calc(1rem+env(safe-area-inset-bottom))] sm:pt-[calc(1rem+env(safe-area-inset-top))]"
      onClick={onClose}
    >
      <div 
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="relative flex h-[92dvh] max-h-full w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-paper-500 bg-slate-900 shadow-2xl sm:h-[90vh]"
        onClick={(e) => e.stopPropagation()} // Prevent closing when clicking content
      >
        {/* Header */}
        <div className="z-10 flex flex-col gap-2 border-b border-paper-600 bg-slate-900 px-3 py-2 sm:flex-row sm:items-center sm:justify-between sm:px-6 sm:py-4">
          <div className="flex items-start justify-between gap-2">
            <h3 id={titleId} className="min-w-0 text-base font-bold text-white sm:text-lg"><Rolling>{t("pdfpreview-modal.message.c6b830d338", { v0: pageLabel, v1: currentPageIndex + 1, v2: totalPages > 0 ? t("pdfpreview-modal.of.42f297", { v0: totalPages }) : '' })}</Rolling></h3>
            <button
              onClick={onClose}
              className="chef-pressable chef-target -me-1 grid shrink-0 place-items-center rounded-lg text-paper-300 hover:bg-slate-800 hover:text-white sm:hidden"
              aria-label={t("pdfpreview-modal.close.preview.7d8ab3")}
            >
              <X aria-hidden size={22} />
            </button>
          </div>
          <div className="flex items-center justify-between gap-1 sm:justify-end sm:gap-4">
            <button
              onClick={() => setCurrentPageIndex((value) => Math.max(0, value - 1))}
              disabled={currentPageIndex <= 0}
              className="chef-pressable chef-target grid place-items-center text-paper-300 hover:text-white hover:bg-slate-800 rounded-lg transition-colors disabled:opacity-55"
              aria-label={t("pdfpreview-modal.previous.page.1208ec")}
            >
              <ArrowLeft aria-hidden size={18} className="rtl:rotate-180" />
            </button>
            <button
              onClick={() => setCurrentPageIndex((value) => Math.min(Math.max(0, totalPages - 1), value + 1))}
              disabled={currentPageIndex >= Math.max(0, totalPages - 1)}
              className="chef-pressable chef-target grid place-items-center text-paper-300 hover:text-white hover:bg-slate-800 rounded-lg transition-colors disabled:opacity-55"
              aria-label={t("pdfpreview-modal.next.page.c08ac7")}
            >
              <ArrowRight aria-hidden size={18} className="rtl:rotate-180" />
            </button>
            <ZoomControls zoom={pan.zoom} onZoomIn={pan.zoomIn} onZoomOut={pan.zoomOut} onReset={pan.reset} max={LARGE_PREVIEW_MAX_ZOOM} />
            <div className="mx-2 hidden h-6 w-px bg-paper-600 sm:block" />
            <button
              onClick={onClose}
              className="chef-pressable chef-target hidden place-items-center rounded-lg text-paper-300 transition-colors hover:bg-slate-800 hover:text-white sm:grid"
              aria-label={t("pdfpreview-modal.close.preview.7d8ab3")}
            >
              <X aria-hidden size={24} />
            </button>
          </div>
        </div>

        {/* Content Area */}
        <div ref={roomRef} data-page-room="" className="relative flex min-h-0 flex-1 bg-black/50">
          <TurningPage
            pdfDoc={pdfDoc}
            image={image}
            pageIndex={currentPageIndex}
            totalPages={totalPages}
            onPage={setCurrentPageIndex}
            pan={pan}
            alt={totalPages > 1 ? t('view-pdf.page.of.477c22', { v0: currentPageIndex + 1, v1: totalPages }) : pageLabel}
            problem={error}
            grows={grows}
            pictureRef={pictureRef}
            shownRef={shownRef}
            onPicture={(picture) => flightRef.current?.handOver(picture)}
            onProblem={() => flightRef.current?.stop()}
          />
        </div>

      </div>
    </div>,
    document.body
  );
};
