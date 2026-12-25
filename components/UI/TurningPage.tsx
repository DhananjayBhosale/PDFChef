import { t } from '../../services/i18n/core.ts';
import { useI18n } from '../../services/i18n/react';

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Move } from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { PDFLoadingProgress } from './PDFLoadingProgress';
import { lessMotion, motionMs } from '../../lib/motion';
import { followPull } from '../../lib/pointer';
import { canTurnPages, playPageTurn, type LeavingPage } from './pageTurn';
import { PageCurl } from './pageCurl';
import { PagePictures, type PagePicture } from './pagePictures';
import { pageForKey, stepForTap, WheelSteps } from './pageSteps';
import { ZOOM_GLIDE, type usePanZoom } from '../../hooks/usePanZoom';
import { SharpPageLayer, type SharpPdfDocument } from '../Tool/SharpPageLayer';

/** A page that takes longer than this to draw says so, over the page still in view. */
const SLOW_PAGE_MS = 200;
/** The size a page is drawn at while it is seen whole. */
const PAGE_SCALE = 2;
/** The neighbours of a page that took longer than this are drawn only when asked for. */
const QUICK_PAGE_MS = 400;
/** Presses closer together than this leaf through the file: the sheets turn in half the time. */
const LEAFING_MS = 700;
/** The longest a press waits for the graphics chip to have the page; then the page turns flat. */
const SHEET_WAIT_MS = 150;

const sameShape = (a: PagePicture, b: PagePicture) => Math.abs(a.shape / b.shape - 1) < 0.02;

interface TurningPageProps {
  pdfDoc: PDFDocumentProxy | null;
  /** A picture of the one page to show instead of a page of `pdfDoc`. */
  image?: string;
  /** The page asked for, 0-based. */
  pageIndex: number;
  totalPages: number;
  onPage: (pageIndex: number) => void;
  /** Pinch, wheel and buttons zoom the page, and a finger moves one larger than its frame. */
  pan: ReturnType<typeof usePanZoom>;
  alt: string;
  /** Why there is no page: the file did not open. */
  problem?: string | null;
  /** The small page is growing into the frame: "Opening…" waits, most files are open by then. */
  grows?: boolean;
  /** The picture on screen, and the page it shows. */
  pictureRef?: React.MutableRefObject<HTMLImageElement | null>;
  shownRef?: React.MutableRefObject<PagePicture | null>;
  /** A page's picture is in the frame. */
  onPicture?: (picture: HTMLImageElement) => void;
  onProblem?: () => void;
  /** The wheel and a tap at the side turn the page too (Read PDF). */
  reads?: boolean;
  /** A tap in the middle of the page. */
  onTap?: () => void;
}

/**
 * One page at a time, whole in its frame, that turns like a sheet of paper to the next: the large
 * preview and Read PDF's "Page by page".
 */
export const TurningPage: React.FC<TurningPageProps> = ({
  pdfDoc, image, pageIndex: currentPageIndex, totalPages, onPage, pan, alt, problem, grows, onPicture, onProblem, reads, onTap, ...refs
}) => {
  useI18n();
  const { zoom, reset: resetZoom, panning: isPanning, movable, moving, gestureRef, onPointerDown, transform, touchAction } = pan;
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState<string | null>(null);
  const error = problem ?? failed;
  const picturesRef = useRef<PagePictures | null>(null);
  const ownShownRef = useRef<PagePicture | null>(null);
  /** The page the picture on screen shows. */
  const shownRef = refs.shownRef ?? ownShownRef;
  /** The sheets of paper that turn over the page (pageCurl.ts), once there is a page to turn. Null where they cannot be drawn. */
  const curlRef = useRef<PageCurl | null | undefined>(undefined);
  const curlHostRef = useRef<HTMLDivElement>(null);
  /** The page a finger has just turned to: it does not turn once more. */
  const pulledRef = useRef<number | null>(null);
  const stopPullRef = useRef<(() => void) | null>(null);
  const pressedAtRef = useRef(-Infinity);
  /** The page asked for, as the keys, the wheel and a tap count on from it. */
  const pageRef = useRef(currentPageIndex);
  pageRef.current = currentPageIndex;
  /** The page asked for, and whether the page in view was then zoomed: a zoomed page does not turn. */
  const askedRef = useRef<{ page: number; zoomed: boolean }>({ page: currentPageIndex, zoomed: false });
  /** The page the picture in view shows: while the next one is drawn, that is not the page asked for. */
  const [shownPage, setShownPage] = useState(currentPageIndex);
  const [slow, setSlow] = useState(false);
  const [leaving, setLeaving] = useState<LeavingPage | null>(null);
  const ownPictureRef = useRef<HTMLImageElement | null>(null);
  const pictureRef = refs.pictureRef ?? ownPictureRef;
  const leavingRef = useRef<HTMLDivElement>(null);
  const leavingPicture = useRef<PagePicture | null>(null);
  const renderScale = zoom >= 2 ? 2.6 : PAGE_SCALE;
  const heldRef = useRef(false);
  heldRef.current = zoom !== 1 || isPanning;

  // A page is seen through its picture: another file starts with none.
  useEffect(() => {
    shownRef.current = null;
    setFailed(null);
    setLoading(!image);
    setImageUrl(image ?? null);
    const pictures = pdfDoc && !image ? new PagePictures(pdfDoc) : null;
    picturesRef.current = pictures;
    return () => {
      picturesRef.current = null;
      pictures?.close();
    };
  }, [pdfDoc, image, shownRef]);
  useLayoutEffect(() => {
    if (imageUrl && !loading && pictureRef.current) onPicture?.(pictureRef.current);
    // Told once for each picture.
  }, [imageUrl, loading]);
  useEffect(() => { if (error) onProblem?.(); }, [error]);

  // Another page starts whole again, and what the last press started is over. The sheets in the air go on.
  useEffect(() => {
    resetZoom();
    setLeaving(null);
    setSlow(false);
  }, [currentPageIndex, pdfDoc, image, resetZoom]);

  /** The page in the preview's room, in CSS px: where its sheet turns. */
  const pagePlace = () => {
    // Its own size, whatever zoom is still gliding back; it lies in the middle of the room.
    const { width: w, height: h } = getComputedStyle(pictureRef.current!);
    const [width, height] = [parseFloat(w), parseFloat(h)];
    const room = curlHostRef.current!;
    return { x: (room.clientWidth - width) / 2, y: (room.clientHeight - height) / 2, width, height };
  };
  /** Gives the graphics chip a page's picture; the ones next to the page in view stay with it. */
  const prepareSheet = useCallback((picture: PagePicture): Promise<boolean> => {
    if (curlRef.current === undefined && curlHostRef.current) curlRef.current = lessMotion() ? null : PageCurl.on(curlHostRef.current);
    const shown = shownRef.current;
    if (!curlRef.current || !shown || !pictureRef.current) return Promise.resolve(false);
    const { offsetWidth, offsetHeight } = pictureRef.current;
    const near = [shown.page - 1, shown.page, shown.page + 1, picture.page - 1, picture.page + 1].map((page) => picturesRef.current?.at(page)?.url ?? '');
    return curlRef.current.prepare(picture.url, offsetWidth, offsetHeight, near);
  }, []);

  /** Puts a page in the frame. Another page than the one there turns: as a sheet of paper, flat where that cannot be drawn, or in a fade. */
  const show = useCallback((picture: PagePicture) => {
    const old = shownRef.current;
    const pulled = pulledRef.current === picture.page;
    pulledRef.current = null;
    shownRef.current = picture;
    setImageUrl(picture.url);
    setShownPage(picture.page);
    if (!old || old.page === picture.page || pulled || askedRef.current.zoomed || heldRef.current || !canTurnPages()) return;
    const forward = picture.page > old.page;
    const turns = sameShape(picture, old);
    const sheet = forward ? old : picture;
    if (turns && curlHostRef.current && pictureRef.current && curlRef.current?.has(sheet.url) && !lessMotion()) {
      const now = performance.now();
      const whole = motionMs('page');
      curlRef.current.turn({
        url: sheet.url,
        forward,
        mirror: getComputedStyle(curlHostRef.current).direction === 'rtl',
        box: pagePlace(),
        // Coming back, the page being left lies in the frame until the sheet has covered it.
        under: forward ? undefined : old.node,
      }, now - pressedAtRef.current < LEAFING_MS ? whole / 2 : whole);
      pressedAtRef.current = now;
    } else {
      curlRef.current?.finish();
      leavingPicture.current = old;
      setLeaving({ url: old.url, forward, turns });
    }
  }, []);

  // Load active page. The picture on screen stays until the next one is ready: a sharper one of the
  // same page takes its place, so the page never leaves the frame in the middle of a pinch
  // (overnight 2026-11-24), and another page turns.
  useEffect(() => {
    let active = true;
    const pictures = picturesRef.current;
    if (!pdfDoc || !pictures) return undefined;
    if (askedRef.current.page !== currentPageIndex) askedRef.current = { page: currentPageIndex, zoomed: zoom !== 1 };
    pictures.around(currentPageIndex, [shownRef.current, leavingPicture.current]);
    let slowTimer = 0;
    const done = () => { window.clearTimeout(slowTimer); setLoading(false); setSlow(false); };
    /** Waits, for a moment at most, until the sheet that is about to turn can be drawn. */
    const sheetReady = (picture: PagePicture): Promise<unknown> | null => {
      const old = shownRef.current;
      if (curlRef.current?.tooSlow) { curlRef.current.destroy(); curlRef.current = null; }
      if (!old || old.page === picture.page || pulledRef.current === picture.page || curlRef.current === null || !sameShape(old, picture)) return null;
      const sheet = picture.page > old.page ? old : picture;
      return curlRef.current?.has(sheet.url) ? null : Promise.race([prepareSheet(sheet), new Promise((resolve) => { window.setTimeout(resolve, SHEET_WAIT_MS); })]);
    };
    const bring = async (picture: PagePicture) => {
      const wait = sheetReady(picture);
      if (wait) await wait;
      if (!active) return;
      const now = shownRef.current;
      if (now?.page !== picture.page || now.scale < picture.scale) show(picture);
      done();
    };
    const held = pictures.at(currentPageIndex);
    if (held) void bring(held);
    if (!held || held.scale < renderScale) {
      (async () => {
        try {
          if (!shownRef.current) setLoading(true);
          else if (!held) slowTimer = window.setTimeout(() => setSlow(true), SLOW_PAGE_MS);
          setFailed(null);
          const picture = await pictures.draw(currentPageIndex, renderScale);
          if (active && picture) await bring(picture);
        } catch (err) {
          console.error(err);
          if (active) {
            setFailed(t("pdfpreview-modal.failed.to.render.preview.aeade0"));
            done();
          }
        }
      })();
    }
    return () => {
      active = false;
      window.clearTimeout(slowTimer);
    };
    // `zoom` is read at the moment of the page change only.
  }, [pdfDoc, currentPageIndex, renderScale, prepareSheet, show]);

  // The pages next to the one in view are drawn while nothing moves, so a press or a finger finds them ready.
  useEffect(() => {
    if (!pdfDoc || totalPages < 2 || loading || zoom !== 1 || shownPage !== currentPageIndex) return undefined;
    let active = true;
    const timer = window.setTimeout(async () => {
      const pictures = picturesRef.current;
      const quick = pictures && pictures.took < QUICK_PAGE_MS;
      for (const page of [shownPage, shownPage + 1, shownPage - 1]) {
        if (!active || !pictures || page < 0 || page >= totalPages) continue;
        const picture = pictures.at(page) ?? (quick ? await pictures.draw(page, PAGE_SCALE).catch(() => null) : null);
        if (active && picture && shownRef.current && sameShape(picture, shownRef.current)) await prepareSheet(picture);
      }
    }, curlRef.current ? motionMs('page') + 60 : 120);
    return () => { active = false; window.clearTimeout(timer); };
  }, [pdfDoc, totalPages, loading, zoom, shownPage, currentPageIndex, prepareSheet]);

  // The flat page turn. The next press, a zoom or a pan ends it at once.
  useLayoutEffect(() => {
    if (!leaving) { leavingPicture.current = null; return undefined; }
    const stop = pictureRef.current && leavingRef.current
      ? playPageTurn(pictureRef.current, leavingRef.current, leaving, () => setLeaving(null))
      : null;
    return () => stop?.();
  }, [leaving]);
  useEffect(() => {
    if (zoom === 1 && !isPanning) return;
    setLeaving(null);
    curlRef.current?.finish();
  }, [zoom, isPanning]);

  // Sheets lie where the frame was when they took off.
  useEffect(() => {
    const host = curlHostRef.current;
    const observer = host && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => curlRef.current?.finish()) : null;
    if (host) observer?.observe(host);
    return () => {
      observer?.disconnect();
      stopPullRef.current?.();
      curlRef.current?.destroy();
      curlRef.current = undefined;
    };
  }, []);

  /** The page under a finger is pulled over like paper, and falls back when let go early. */
  const pullPage = (event: React.PointerEvent<HTMLElement>) => {
    if (!event.isPrimary || event.button !== 0 || totalPages < 2 || zoom !== 1 || movable) return;
    stopPullRef.current?.();
    stopPullRef.current = followPull(event.nativeEvent, 'x', (way) => {
      const here = shownRef.current;
      const host = curlHostRef.current;
      if (!here || !host || !pictureRef.current || here.page !== askedRef.current.page) return null;
      const mirror = getComputedStyle(host).direction === 'rtl';
      const forward = (way < 0) !== mirror;
      const page = here.page + (forward ? 1 : -1);
      if (page < 0 || page >= totalPages) return null;
      const next = picturesRef.current?.at(page);
      const sheet = forward ? here : next;
      const curl = curlRef.current;
      setLeaving(null);
      if (!next || !sheet || !sameShape(here, next) || !curl?.has(sheet.url) || lessMotion()) {
        // Nothing to hold: a swipe still turns the page, as a press does.
        let gone = 0;
        return {
          move: (travel) => { gone = travel; },
          end: (speed) => { if (speed > 0.3 || (speed > -0.1 && gone > 60)) onPage(page); },
          cancel: () => undefined,
        };
      }
      const box = pagePlace();
      const top = host.getBoundingClientRect().top + box.y;
      const held = curl.pull({ url: sheet.url, forward, mirror, box, under: forward ? next.node : here.node });
      return {
        move: (travel, _x, y) => held.move(travel, y - top),
        end: (speed) => {
          if (!held.release(speed)) return;
          pulledRef.current = page;
          onPage(page);
        },
        cancel: () => { held.release(-1); },
      };
    });
  };

  // The keys turn the page, but not while something is typed or a dialog lies over the page.
  useEffect(() => {
    if (totalPages < 2) return undefined;
    const onKey = (event: KeyboardEvent) => {
      const host = curlHostRef.current;
      if (!host || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const at = event.target instanceof Element ? event.target : null;
      const dialog = document.querySelector('[aria-modal="true"]');
      if (at?.closest('input, textarea, select, [contenteditable="true"], [role="radiogroup"]') || (dialog && !dialog.contains(host))) return;
      const space = event.key === ' ' && reads && !at?.closest('button, a, summary');
      const page = pageForKey(space ? 'PageDown' : event.key, pageRef.current, totalPages, getComputedStyle(host).direction === 'rtl');
      if (page === null) return;
      event.preventDefault();
      onPage(page);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onPage, reads, totalPages]);

  const turnBy = (step: -1 | 1) => {
    const page = pageRef.current + step;
    if (page >= 0 && page < totalPages) onPage(page);
  };
  const turnByRef = useRef(turnBy);
  turnByRef.current = turnBy;
  // One push of the wheel, or two fingers on a trackpad, turns one page. A page larger than its frame is moved instead (usePanZoom.ts).
  const larger = zoom !== 1 || movable;
  useEffect(() => {
    const room = curlHostRef.current?.parentElement;
    if (!room || !reads || larger || totalPages < 2) return undefined;
    const steps = new WheelSteps();
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? 800 : 1;
      const across = Math.abs(event.deltaX) > Math.abs(event.deltaY);
      const way = across && getComputedStyle(room).direction === 'rtl' ? -1 : 1;
      const step = steps.step((across ? event.deltaX : event.deltaY) * unit * way, event.timeStamp);
      if (step) turnByRef.current(step);
    };
    room.addEventListener('wheel', onWheel, { passive: false });
    return () => room.removeEventListener('wheel', onWheel);
  }, [larger, reads, totalPages]);
  const tapPage = (event: React.MouseEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const step = larger || totalPages < 2 ? 0 : stepForTap((event.clientX - box.left) / box.width, getComputedStyle(event.currentTarget).direction === 'rtl');
    if (step) turnBy(step);
    else onTap?.();
  };

  return (
    <>
    {/* The page being left, outside the frame that measures and moves the page in view. */}
    {leaving && (
      <div ref={leavingRef} aria-hidden className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden p-4">
        <img src={leaving.url} alt="" decoding="sync" className="block max-h-full max-w-full rounded-sm bg-white object-contain shadow-2xl" />
      </div>
    )}
    <div
      ref={gestureRef}
      data-preview-zoom={zoom}
      className={`relative flex min-h-0 flex-1 items-center justify-center overflow-hidden z-[1] min-w-0 select-none p-4 ${movable ? 'cursor-grab active:cursor-grabbing' : ''}`}
      // A finger across the page turns it, once there is another page to turn to.
      style={{ touchAction: totalPages > 1 && touchAction !== 'none' ? 'pan-y' : touchAction }}
      onPointerDownCapture={pullPage}
      onPointerDown={onPointerDown}
        onClick={reads ? tapPage : undefined}
    >
      {loading && !error ? (
        // Over the small page that has grown into the frame, it waits: most files are open by then.
        <div className={grows ? 'chef-late w-full' : 'contents'}><PDFLoadingProgress pageNumber={pdfDoc ? currentPageIndex + 1 : undefined} /></div>
      ) : error ? (
        <div className="text-danger-300 font-medium bg-rose-900/20 px-6 py-4 rounded-xl border border-danger-500">
          {error}
        </div>
      ) : imageUrl ? (
        <div 
          style={{ 
            transform,
            transformOrigin: 'center',
            // The box the sharp layer is placed in.
            position: 'relative',
            // No easing while fingers or the mouse move the page: it must stay under them.
            transition: moving || lessMotion() ? 'none' : ZOOM_GLIDE
          }}
          // The frame's own size, so the page inside fits it whole at 100% (fable-2 item 1).
          className="flex h-full w-full items-center justify-center"
        >
          <img
            ref={pictureRef}
            src={imageUrl}
            alt={alt}
            decoding="sync"
            className="block max-h-full max-w-full object-contain bg-white rounded-sm shadow-2xl"
            draggable={false}
          />
          {/* The part in sight, drawn again at the screen's resolution once the zoom rests. */}
          <SharpPageLayer source={{ pdfDoc: image ? null : (pdfDoc as unknown as SharpPdfDocument | null) }} pageIndex={shownPage} zoom={zoom > 1 ? zoom : undefined} transform={transform} fitted />
        </div>
      ) : null}
      {slow && !loading && !error && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center p-4"><PDFLoadingProgress pageNumber={currentPageIndex + 1} /></div>
      )}
      {isPanning && (
        <div className="absolute start-4 top-4 flex items-center gap-1 rounded-full bg-slate-950/80 px-2 py-1 text-xs text-white">
          <Move size={12} />{t("pdfpreview-modal.dragging.26d17c")}</div>
      )}
    </div>
    {/* Sheets of paper turn here, over the page. */}
    <div ref={curlHostRef} aria-hidden className="pointer-events-none absolute inset-0 z-[2] overflow-hidden" />
    </>
  );
};
