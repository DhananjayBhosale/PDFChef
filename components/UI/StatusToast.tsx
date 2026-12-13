import { t, formatPercent } from '../../services/i18n/core.ts';
import { useI18n } from '../../services/i18n/react';
import React, { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ErrorText } from './ErrorText';
import { createPortal } from 'react-dom';
import { AlertTriangle, Loader2, X } from 'lucide-react';
import { ProcessingStatus } from '../../types';
import { OUTPUT_EVENT } from '../../services/workspace';
import { outputScreen, type OutputReadyRecord } from '../../services/pdfShared';
import { replacedOnItsTool } from '../../services/toolScreenSession';
import { announceOutputNote } from './outputNote';
import { dropZoneShown, setDropZoneError } from './dropZone';
import { useAlertSlotTarget } from './alertSlot';

/**
 * Job status while it is running, and failures that need attention.
 *
 * A routine success is not shown here when a result strip appears with it: two
 * overlays stacked in the same corner was the repeated popup people rejected. The
 * success message goes to the strip instead, as its notice line under "PDF exported"
 * (owner decision 2), so a tool's own line ("Test every field before sharing.") is
 * still read. A success with no result clears itself quickly. A failure stays until
 * it is read: on a tool screen it is drawn above the tool's sentence (fix round 2 Dec 2026,
 * item 2), and it goes when it is swiped aside or its Dismiss button is pressed.
 */

const SUCCESS_CLEAR_MS = 3500;
/** A result strip appearing within this window after the message takes it over. */
const OUTPUT_HANDOFF_MS = 1500;
/** A message set this long before its result (set, then saved) is also handed over. */
const MESSAGE_BEFORE_OUTPUT_MS = 5000;
/** A sideways swipe this long removes a failure. */
const SWIPE_DISMISS_PX = 64;
/** What keeps a floating message above it: a foot bar, the phone's foot sheet, the desktop band. */
const FOOT_BARS = '.tk-footbar, .tk-tool > .tk-sheet, .tk-tool > .tk-band';

/**
 * The bottom offset that keeps the toast above a tool's foot (B-032): the foot holds the
 * sentence and the main action, which the toast must not cover. Null when no foot is on screen.
 */
const useFootbarInset = (active: boolean) => {
  const [inset, setInset] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!active) {
      setInset(null);
      return undefined;
    }
    const bars = () => Array.from(document.querySelectorAll<HTMLElement>(FOOT_BARS)).filter((bar) => bar.getClientRects().length > 0);
    const measure = () => {
      const shown = bars();
      const top = Math.min(...shown.map((bar) => bar.getBoundingClientRect().top));
      setInset(shown.length && top < window.innerHeight ? Math.round(window.innerHeight - top + 8) : null);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    bars().forEach((bar) => observer?.observe(bar));
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [active]);
  return inset;
};

/** Moves focus to the first control after `box` in reading order, so closing a message does not
 *  send a keyboard or screen-reader user back to the top of the page. */
const focusNextAfter = (box: HTMLElement) => {
  const controls = document.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])');
  for (const control of controls) {
    if (box.contains(control) || !(box.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
    if (control.getClientRects().length === 0) continue;
    control.focus();
    return;
  }
};

/**
 * A sideways swipe on a failure removes it (owner, 2 Dec 2026). The box follows the finger; a
 * swipe shorter than `SWIPE_DISMISS_PX` springs back. Touch and pen only: a mouse drag selects
 * the text, and the Dismiss button is there for a mouse, a keyboard and a screen reader.
 */
const useSwipeAway = (onDismiss: () => void) => {
  const drag = useRef<{ id: number; x: number; y: number; dx: number; swiping: boolean } | null>(null);
  const reset = (box: HTMLElement) => {
    box.style.transition = '';
    box.style.transform = '';
    box.style.opacity = '';
  };
  const end = (event: React.PointerEvent<HTMLElement>, cancelled: boolean) => {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    drag.current = null;
    if (!current.swiping) return;
    const box = event.currentTarget;
    if (cancelled || Math.abs(current.dx) < SWIPE_DISMISS_PX) {
      reset(box);
      return;
    }
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      onDismiss();
      return;
    }
    box.style.transition = '';
    box.style.transform = `translateX(${current.dx < 0 ? '-' : ''}110%)`;
    box.style.opacity = '0';
    window.setTimeout(onDismiss, 160);
  };
  return {
    onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
      if (event.pointerType === 'mouse' || (event.target as Element).closest('button')) return;
      drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, swiping: false };
    },
    onPointerMove: (event: React.PointerEvent<HTMLElement>) => {
      const current = drag.current;
      if (!current || current.id !== event.pointerId) return;
      const dx = event.clientX - current.x;
      const dy = event.clientY - current.y;
      if (!current.swiping) {
        // A mostly vertical move is a scroll of the sheet: let it go.
        if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) { drag.current = null; return; }
        if (Math.abs(dx) < 10) return;
        current.swiping = true;
        // Keep the moves when the finger leaves the box. A pointer the browser no longer tracks throws.
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* moves still arrive while over the box */ }
      }
      current.dx = dx;
      const box = event.currentTarget;
      box.style.transition = 'none';
      box.style.transform = `translateX(${dx}px)`;
      box.style.opacity = String(Math.max(0.35, 1 - Math.abs(dx) / 240));
    },
    onPointerUp: (event: React.PointerEvent<HTMLElement>) => end(event, false),
    onPointerCancel: (event: React.PointerEvent<HTMLElement>) => end(event, true),
  };
};

/**
 * True inside a tool screen that draws its own progress line while it works; the
 * floating "working" card then stays away, so there is one progress bar, not two.
 */
export const ToolProgressShownContext = createContext(false);

export const StatusToast: React.FC<{ status: ProcessingStatus }> = ({ status }) => {
  useI18n();
  const toolShowsProgress = useContext(ToolProgressShownContext);
  const alertSlot = useAlertSlotTarget();
  const [dismissedSuccess, setDismissedSuccess] = useState(false);
  /** The status whose failure was swiped aside or dismissed; a new status shows again. */
  const [dismissedStatus, setDismissedStatus] = useState<ProcessingStatus | null>(null);
  const swipe = useSwipeAway(() => setDismissedStatus(status));
  const boxRef = useRef<HTMLDivElement | null>(null);
  // A new message starts in place: a swipe-out leaves the box moved and see-through for a moment.
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    box.style.transition = '';
    box.style.transform = '';
    box.style.opacity = '';
  }, [status]);
  const outputAt = useRef(0);
  /** The success message a result strip took over stays hidden on later renders. */
  const handedOff = useRef<string | null>(null);
  /** The current success message and when it was set. */
  const success = useRef<{ message: string; at: number }>({ message: '', at: 0 });

  const message = status.error || status.message;
  const failed = Boolean(status.error);
  const successMessage = !status.isProcessing && !failed && message ? message : '';
  const footInset = useFootbarInset(Boolean(status.isProcessing || message));
  const handToDropZone = failed && !status.isProcessing && dropZoneShown();
  useEffect(() => {
    if (!handToDropZone || !status.error) return undefined;
    setDropZoneError(status.error);
    return () => setDropZoneError('');
  }, [handToDropZone, status.error]);
  const footStyle = footInset !== null ? { bottom: footInset } : undefined;

  useEffect(() => {
    const onOutput = (event: Event) => {
      // A result from a screen this tool has since replaced is the earlier file's: this screen's
      // message is not handed to it.
      if (replacedOnItsTool(outputScreen((event as CustomEvent<OutputReadyRecord>).detail))) return;
      const now = Date.now();
      outputAt.current = now;
      setDismissedSuccess(true);
      // The message came first (set, then saved): it belongs to this result.
      const current = success.current;
      if (current.message && now - current.at < MESSAGE_BEFORE_OUTPUT_MS) {
        handedOff.current = current.message;
        announceOutputNote(current.message);
      }
    };
    window.addEventListener(OUTPUT_EVENT, onOutput);
    return () => window.removeEventListener(OUTPUT_EVENT, onOutput);
  }, []);

  useEffect(() => {
    const now = Date.now();
    success.current = { message: successMessage, at: now };
    // The result came first (saved, then the message): the strip shows it.
    if (successMessage && now - outputAt.current < OUTPUT_HANDOFF_MS && handedOff.current !== successMessage) {
      handedOff.current = successMessage;
      announceOutputNote(successMessage);
    }
  }, [successMessage]);

  useEffect(() => {
    setDismissedSuccess(false);
    if (status.isProcessing || failed || !message) return undefined;
    const timer = window.setTimeout(() => setDismissedSuccess(true), SUCCESS_CLEAR_MS);
    return () => window.clearTimeout(timer);
  }, [failed, message, status.isProcessing]);

  if (status.isProcessing) {
    if (toolShowsProgress) return null;
    const progress = Math.max(0, Math.min(100, Number.isFinite(status.progress) ? status.progress : 0));
    const determinate = progress > 0;

    return createPortal(
      <div
        role="status"
        aria-live="polite"
        aria-busy="true"
        className="chef-enter chef-safe-x fixed inset-x-2 bottom-[calc(var(--size-tab-bar-readable)+env(safe-area-inset-bottom)+0.5rem)] z-40 sm:inset-x-auto sm:end-4 sm:w-80 md:bottom-4"
        style={footStyle}
      >
        <div className="rounded-[var(--radius-field)] border border-[var(--border-strong)] bg-[var(--surface-raised)] px-3 py-2.5 shadow-[var(--elevation-panel)]">
          <div className="flex items-center gap-2 text-sm font-medium text-[var(--text-primary)]">
            <Loader2 aria-hidden size={16} className="shrink-0 animate-spin text-[var(--accent-text)]" />
            <span className="min-w-0 flex-1 truncate">{status.message || t("status-toast.working.on.this.device.b4ed58")}</span>
            {determinate && <span className="tabular shrink-0 text-[var(--text-secondary)]">{formatPercent(progress)}</span>}
          </div>
          <div
            role="progressbar"
            aria-label={t("status-toast.processing.progress.8a3009")}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={determinate ? Math.round(progress) : undefined}
            className="mt-1.5 h-1 overflow-hidden rounded-[var(--radius-pill)] bg-[var(--surface-sunken)]"
          >
            <span
              aria-hidden
              className={
                determinate
                  ? 'block h-full bg-[var(--accent-rest)] transition-[width] duration-transition ease-settle'
                  : 'chef-progress-indeterminate block h-full w-1/2 bg-[var(--accent-rest)]'
              }
              style={determinate ? { width: `${progress}%` } : undefined}
            />
          </div>
        </div>
      </div>,
      document.body,
    );
  }

  if (!message) return null;
  // A file that did not open: its reason goes inside the drop zone on screen (T-09).
  if (failed && handToDropZone) return null;
  if (failed && dismissedStatus === status) return null;
  // A result strip has just claimed this corner; do not stack a second one.
  if (!failed && Date.now() - outputAt.current < OUTPUT_HANDOFF_MS) {
    handedOff.current = message;
    return null;
  }
  if (!failed && handedOff.current === message) return null;
  if (!failed && dismissedSuccess) return null;

  // On a tool screen a failure is drawn above the sentence, in the flow (fix round 2 Dec 2026,
  // item 2): floating at the tab bar's height, it covered the sentence and the main action.
  const inSlot = failed && alertSlot !== null;
  const box = (
    <div
      ref={boxRef}
      className={`tk-alert-box flex items-start rounded-[var(--radius-field)] border text-sm font-medium${inSlot ? '' : ' shadow-[var(--elevation-panel)]'}`}
      style={{
        borderColor: failed ? 'var(--status-danger-text)' : 'var(--border-strong)',
        background: failed ? 'var(--status-danger-quiet)' : 'var(--surface-raised)',
        color: failed ? 'var(--status-danger-text)' : 'var(--text-primary)',
      }}
      {...(failed ? swipe : {})}
    >
      <p role="status" aria-live="polite" className={`m-0 flex min-w-0 flex-1 items-start gap-2 py-2.5 ps-3 ${failed ? 'pe-1' : 'pe-3'}`}>
        {failed && <AlertTriangle aria-hidden size={16} className="mt-0.5 shrink-0" />}
        <span className="chef-filename">{failed ? <ErrorText text={message} /> : message}</span>
      </p>
      {failed && (
        <button
          type="button"
          onClick={() => {
            if (boxRef.current) focusNextAfter(boxRef.current);
            setDismissedStatus(status);
          }}
          aria-label={t('output-center.dismiss.48845b')}
          className="tk-alert-close chef-pressable"
        >
          <X aria-hidden size={16} />
        </button>
      )}
    </div>
  );
  if (inSlot) return createPortal(box, alertSlot);

  return createPortal(
    <div
      className="chef-enter chef-safe-x fixed inset-x-2 bottom-[calc(var(--size-tab-bar-readable)+env(safe-area-inset-bottom)+0.5rem)] z-40 sm:inset-x-auto sm:end-4 sm:max-w-sm md:bottom-4"
      style={footStyle}
    >
      {box}
    </div>,
    document.body,
  );
};
