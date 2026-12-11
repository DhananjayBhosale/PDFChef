import type { OpenedPdfRouteState } from '../hooks/useOpenedPdf';

/**
 * The key of the screen a route renders. A screen starts afresh when its path changes, and also when
 * a different opened PDF is handed to the same path: the share sheet / Open with reader (iPhone and
 * Android), Recent and a tool's error link all hand a file over with `navigate(path, { state:
 * { useOpenedPdf, openedPdfId } })`. When that path was already the screen under the native reader
 * (Extract Text open on file A, then file B shared in and Extract Text chosen), the tool kept file A,
 * because only its empty upload zone takes a handed-over file (iPhone 18 Pro Max, 12 Dec 2026).
 * The id stays in the route state after the zone takes the file (`useOpenedPdf: false`), so taking
 * it does not start the screen again.
 */
export const toolScreenKey = (pathname: string, state: unknown): string => {
  const openedPdfId = (state as OpenedPdfRouteState | null)?.openedPdfId;
  return typeof openedPdfId === 'string' && openedPdfId ? `${pathname}#${openedPdfId}` : pathname;
};
