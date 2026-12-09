/**
 * Whether a qpdf failure is worth one more run on pdf-lib's clean copy. qpdf stopping on a damaged
 * file arrives as QPDF_EXEC_FAILED. A timeout (QPDF_TIMEOUT), a worker that does not start
 * (QPDF_INIT_FAILED) or bad input would only fail again, twice as slowly and with more copies in
 * memory (review pdfchef-correctness-1, finding 2). A crash inside the worker also arrives as
 * QPDF_EXEC_FAILED and cannot be told apart, so it is retried once.
 */
export const qpdfStoppedOnFile = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'QPDF_EXEC_FAILED';
