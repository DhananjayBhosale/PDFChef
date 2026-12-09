/**
 * Whether a qpdf failure is worth one more run on pdf-lib's clean copy. qpdf stopping on a damaged
 * file arrives as QPDF_EXEC_FAILED. A timeout (QPDF_TIMEOUT), a worker that does not start
 * (QPDF_INIT_FAILED) or bad input would only fail again, twice as slowly and with more copies in
 * memory (review pdfchef-correctness-1, finding 2). qpdf running out of memory ("Aborted(OOM)",
 * an undamaged 4 MB IRS file, review pdfchef-followups-2) is not damage either: the repair would
 * hold more copies and then call the file unreadable, so the tool's own failure message is shown.
 * Any other crash inside the worker also arrives as QPDF_EXEC_FAILED and is retried once.
 */
export const qpdfStoppedOnFile = (error: unknown): boolean => {
  if (typeof error !== 'object' || error === null) return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  if (code !== 'QPDF_EXEC_FAILED') return false;
  return !/\bOOM\b|out of memory|Cannot enlarge memory|allocation failed/i.test(typeof message === 'string' ? message : '');
};
