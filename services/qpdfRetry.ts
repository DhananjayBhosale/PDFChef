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
  const { code } = error as { code?: unknown };
  return code === 'QPDF_EXEC_FAILED' && !qpdfRanOutOfMemory(error);
};

/**
 * qpdf's WebAssembly build has a fixed 16 MB heap that cannot grow, so a PDF with very many objects
 * (thousands of pages, or some large forms) stops it with "Aborted(OOM)". That is the file's size,
 * not its password or damage, and the screen says so (fuzz corpus, Dec 2026).
 */
export const qpdfRanOutOfMemory = (error: unknown): boolean => {
  if (typeof error !== 'object' || error === null) return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return code === 'QPDF_EXEC_FAILED'
    && /\bOOM\b|out of memory|Cannot enlarge memory|allocation failed/i.test(typeof message === 'string' ? message : '');
};

/**
 * The second qpdf run, on pdf-lib's copy. pdf-lib keeps an object it cannot parse as the bytes it
 * read, so a stream that lost its /Length key stops qpdf on the copy too: that is the file's damage,
 * and `unreadable` names it. Unlock said "Check password" for such a file with no password at all
 * (fuzz corpus, Dec 2026).
 */
export const runQpdfOnCopy = <T>(run: (bytes: Uint8Array) => Promise<T>, copy: Uint8Array, unreadable: () => unknown): Promise<T> =>
  run(copy).catch((again: unknown) => {
    throw qpdfStoppedOnFile(again) ? unreadable() : again;
  });
