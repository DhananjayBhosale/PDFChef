import type { OpenedPdfRouteState } from '../hooks/useOpenedPdf';

/**
 * The key of the screen a route renders. A screen starts afresh when its path changes, and also when
 * a different opened PDF is handed to the same path: the share sheet / Open with reader (iPhone and
 * Android), Recent and a tool's error link all hand a file over with `navigate(path, { state:
 * { useOpenedPdf, openedPdfId } })`. When that path was already the screen under the native reader
 * (Extract Text open on file A, then file B shared in and Extract Text chosen), the tool kept file A,
 * because only its empty upload zone takes a handed-over file (iPhone 18 Pro Max, 12 Dec 2026).
 * The id stays in the route state after the zone takes the file (`takenOpenedPdfState`), so taking
 * it does not start the screen again. Only a handoff counts (`useOpenedPdf` set): the reader's own
 * `openedPdfId` (Open PDF from a result) keeps swapping its file in place.
 */
export const toolScreenKey = (pathname: string, state: unknown): string => {
  const handed = state as OpenedPdfRouteState | null | undefined;
  const openedPdfId = handed && typeof handed === 'object' && typeof handed.useOpenedPdf === 'boolean'
    ? handed.openedPdfId
    : undefined;
  return typeof openedPdfId === 'string' && openedPdfId ? `${pathname}#${openedPdfId}` : pathname;
};

/** True when two locations show the same screen (same path and the same handed-over file). */
export const sameToolScreen = (
  a: { pathname: string; state?: unknown },
  b: { pathname: string; state?: unknown },
): boolean => toolScreenKey(a.pathname, a.state) === toolScreenKey(b.pathname, b.state);

/** The route state once the upload zone has taken the handed-over file: same screen key. */
export const takenOpenedPdfState = <S extends object>(state: S) => ({ ...state, useOpenedPdf: false as const });

/**
 * How a share / Open with handler hands `openedPdfId` to `path`. When that tool is already the
 * screen (the native reader sat over it), the new file replaces the entry: Back then leaves the
 * tool instead of landing on an emptied copy of it, which would drop work on the new file
 * without asking.
 */
export const handOverOpenedPdf = (currentPathname: string, path: string, openedPdfId: string) => ({
  replace: currentPathname === path,
  state: { useOpenedPdf: true, openedPdfId },
});

/**
 * True when a navigation hands a PDF to the screen it opens: the share sheet and Open with (iPhone
 * and Android, `handOverOpenedPdf`), Recent, Read PDF and a tool's own link, and a PDF opened in
 * Read PDF from outside (`OPENED_IN_READER`). Taking the file on that screen
 * (`takenOpenedPdfState`) is not a handoff.
 */
export const handsOverPdf = (state: unknown): boolean => {
  const handed = state as (OpenedPdfRouteState & { handsOverPdf?: boolean }) | null | undefined;
  if (!handed || typeof handed !== 'object') return false;
  return handed.handsOverPdf === true || (handed.useOpenedPdf === true && Boolean(handed.openedPdfId));
};

/**
 * The route state of a PDF opened in Read PDF from outside the screen: the installed web app's Open
 * with, the iPhone app's reader fallback and a PDF dropped where no tool takes it. It marks the
 * handoff only; Read PDF shows the opened PDF as before, and the screen key does not change.
 */
export const OPENED_IN_READER = { handsOverPdf: true } as const;

/**
 * Whether a navigation must first ask "Stop the current job and open the new PDF?" (owner, 14 Dec
 * 2026, item 4): a PDF is handed over while this screen's job runs, to this tool (a new screen on
 * the same path) or to another tool (Back would then come back to an emptied screen). Only while a
 * job runs: a loaded file with nothing running gives way without a question, as before. Back and
 * Forward keep the leave question. Should the job finish after the person chose the new PDF, its
 * result still reaches only its own screen (toolScreenSession.ts, item 5).
 */
export const handoffAsks = (
  current: { pathname: string; state?: unknown },
  next: { pathname: string; state?: unknown },
  historyAction: string,
  running: boolean,
): boolean => running
  // Back or Forward to an entry that once handed a file over is a way out, asked as one.
  && historyAction !== 'POP'
  && handsOverPdf(next.state)
  && !sameToolScreen(current, next);

/** The screen changed but the path did not: a new file was handed to the tool that was open. */
export const isNewFileOnSameTool = (
  before: { key: string; path: string },
  after: { key: string; path: string },
): boolean => before.path === after.path && before.key !== after.key;
