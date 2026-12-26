import english from './en-US.ts';
import { formatMessage, t, type TranslationKey } from './core.ts';
/** Keep diagnostic text stable for existing processing guards; translate only at the UI boundary. */
export class LocalizedError extends Error {
  readonly translationKey: TranslationKey;
  readonly values: Record<string, string | number>;
  readonly translatedValues: Partial<Record<string, TranslationKey>>;
  constructor(key: TranslationKey, values: Record<string, string | number> = {}, translatedValues: Partial<Record<string, TranslationKey>> = {}) {
    super(formatMessage(english[key], values, 'en-US'));
    this.translationKey = key;
    this.values = values;
    this.translatedValues = translatedValues;
  }
}
/** Whether this is one of these known failures: told by its key, never by its words, which are translated. */
export const isKnownError = (error: unknown, keys: readonly TranslationKey[]): boolean =>
  error instanceof LocalizedError && keys.includes(error.translationKey);

export function localizeError(error: Error): string {
  if (!(error instanceof LocalizedError)) {
    const native = nativeDocumentMessage(error);
    if (native) return translateError(native, {});
    return pdfProblemMessage(error) ?? error.message;
  }
  const values = { ...error.values };
  for (const [name, key] of Object.entries(error.translatedValues)) {
    if (key) values[name] = translateError(key, {});
  }
  return translateError(error.translationKey, values);
}

/**
 * The Android and iOS document plugins reject with a fixed code beside an internal English
 * message ("There is not enough storage.", "Invalid argument."). That message reached the
 * screen as it was, in every language. The code picks a translated line instead.
 */
const NATIVE_DOCUMENT_CODE = /^(?:DOCUMENT|PRESENTATION)_[A-Z_]+$|^INVALID_(?:ARGUMENT|REFERENCE|SESSION|OFFSET)$|^CHUNK_TOO_LARGE$/;
const nativeDocumentKeys: Partial<Record<string, TranslationKey>> = {
  DOCUMENT_STORAGE_FULL: 'native-document.storage-full',
  // DOCUMENT_LIMIT_EXCEEDED is not mapped: Android also sends it for a share already in
  // progress and for count limits, where "too large" would be wrong advice.
  DOCUMENT_DURABILITY_UNCERTAIN: 'native-document.maybe-saved',
  DOCUMENT_NOT_FOUND: 'use-workspace-runtime.that.file.is.no.longer.stored.on.a99d6c',
};

/** The translated line for a native document plugin's rejection, or null for any other error. */
export function nativeDocumentMessage(error: unknown): TranslationKey | null {
  if (!error || typeof error !== 'object' || error instanceof LocalizedError) return null;
  const code = (error as { code?: unknown }).code;
  if (typeof code !== 'string' || !NATIVE_DOCUMENT_CODE.test(code)) return null;
  return nativeDocumentKeys[code] ?? 'native-document.failed';
}

/** A PDF problem the reader can fix: a password, a file that is not a PDF, or a file that cannot be read. */
export type PdfProblem = 'locked' | 'notPdf' | 'unreadable';
// Each problem has a message, and a message that names the file for screens that take several.
const problemKeys: Record<PdfProblem, readonly [TranslationKey, TranslationKey]> = {
  locked: ['error.pdfLocked', 'error.pdfLockedNamed'],
  notPdf: ['error.pdfNotPdf', 'error.pdfNotPdfNamed'],
  unreadable: ['error.pdfUnreadable', 'error.pdfUnreadableNamed'],
};

/**
 * pdf.js keeps its exception name across the worker. pdf-lib's errors carry only a message, and
 * it says "is encrypted" for any encrypted file, including one that opens without a password.
 */
export function classifyPdfError(error: unknown): PdfProblem | null {
  if (error instanceof LocalizedError) {
    for (const problem of Object.keys(problemKeys) as PdfProblem[]) {
      if (problemKeys[problem].includes(error.translationKey)) return problem;
    }
    return null;
  }
  if (!error || typeof error !== 'object') return null;
  const { name, message } = error as { name?: unknown; message?: unknown };
  const text = typeof message === 'string' ? message : '';
  if (name === 'PasswordException' || /\bis encrypted\b|No password given|Incorrect Password/i.test(text)) return 'locked';
  if (/No PDF header found|PDF file is empty/.test(text)) return 'notPdf';
  // pdf.js names a damaged page stream by its codec (corpus run, Dec 2026).
  if (name === 'InvalidPDFException' || /Failed to parse PDF document|Invalid PDF structure|(Unknown|Invalid) block type in flate stream|Bad FCHECK in flate stream/.test(text)) return 'unreadable';
  // Damage met after the file opened: pdf-lib's parser and object checks (class names are minified in
  // the built app), and pdf.js's page tree checks.
  if (/^Failed to parse (number|PDF object|invalid PDF object|PDF stream|PDF literal string)\b|^Expected instance of \w+, but got instance of \w+$|^Parser stalled$|^Did not find expected keyword|^Expected next byte to be|^Missing catalog \(ref=|due to corrupt page tree|Page dictionary kid reference points to wrong type of object|Pages tree contains circular reference/.test(text)) return 'unreadable';
  // pdf.js's parser on a damaged object or cross-reference table, and on a file locked by a security
  // handler other than the standard password one, which no password opens (corpus run, Dec 2026).
  if (/^Illegal character: \d+$|^Bad \(uncompressed\) XRef entry|^unknown encryption method$/.test(text)) return 'unreadable';
  return null;
}

/** The message for a PDF problem the reader can fix, or null when the cause is something else. */
export function pdfProblemMessage(error: unknown): string | null {
  const problem = classifyPdfError(error);
  if (!problem) return null;
  return error instanceof LocalizedError ? localizeError(error) : translateError(problemKeys[problem][0], {});
}

/** What a failed PDF job tells the reader: a cause they can fix, this app's own message, or the screen's fallback. */
export function pdfFailureMessage(error: unknown, fallback: string): string {
  return pdfProblemMessage(error) ?? (error instanceof LocalizedError ? localizeError(error) : fallback);
}

/**
 * A screen's own failure title with the error below it. A PDF problem the reader can fix replaces
 * both, so a locked file is not also told to run Repair PDF.
 */
export function pdfFailureNotice(error: unknown, title: string): { title: string; detail?: string } {
  const problem = pdfProblemMessage(error);
  if (problem) return { title: problem };
  return { title, detail: error instanceof Error && error.message ? localizeError(error) : undefined };
}

/** Names the file a PDF problem belongs to, for a job that works through several files. */
export function namedPdfError(error: unknown, fileName: string): unknown {
  const problem = classifyPdfError(error);
  if (!problem) return error;
  const named = new LocalizedError(problemKeys[problem][1], { v0: fileName });
  named.cause = error;
  return named;
}

/** Whether a chosen file starts like a PDF: read on choose, so a tool says "not a PDF" before its run. */
export async function fileHasPdfHeader(file: Blob): Promise<boolean> {
  return hasPdfHeader(new Uint8Array(await file.slice(0, 1024).arrayBuffer()));
}

/** Whether a chosen .docx or .pptx starts like one (a zip archive): read on choose (ui14 PDF-F-206). */
export async function fileHasZipHeader(file: Blob): Promise<boolean> {
  const bytes = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  return bytes.length === 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

/** pdf.js accepts a header anywhere in the first kilobyte. A file with none there was never a PDF. */
export function hasPdfHeader(bytes: Uint8Array): boolean {
  const last = Math.min(bytes.length, 1024) - 5;
  for (let index = 0; index <= last; index += 1) {
    if (bytes[index] === 0x25 && bytes[index + 1] === 0x50 && bytes[index + 2] === 0x44
      && bytes[index + 3] === 0x46 && bytes[index + 4] === 0x2d) return true;
  }
  return false;
}

// Planning diagnostics stay unchanged; only the displayed reason uses a catalog key.
const textPlanningReasons = [
  'error.textPlan.emptySource', 'error.textPlan.invalidCoordinates',
  'error.textPlan.missingSourceRun', 'error.textPlan.changedSourceRun',
  'error.textPlan.unmatchedObject', 'error.textPlan.ambiguousObject',
  'error.textPlan.overlappingEdits', 'error.textPlan.needsShaping',
] as const;
export function nativeTextPlanningError(reason: string): LocalizedError {
  const key = textPlanningReasons.find(key => english[key] === reason);
  return new LocalizedError('pdf-native-text-editor.direct.text.edit.failed.c3332b', { v0: reason }, key ? { v0: key } : {});
}
// The constructor already retains a checked catalog key; variables are validated by catalog checks.
const translateError = (key: TranslationKey, values: Record<string, string | number>) =>
  (t as (key: TranslationKey, values: Record<string, string | number>) => string)(key, values);

/** Why Edit PDF could not open a file, when it is one the reader can do something about. */
export const editorOpenProblem = (error: unknown): 'locked' | 'damaged' | null => {
  const reason = error instanceof Error ? error.message : '';
  const name = (error as { name?: string })?.name ?? '';
  if (name === 'PasswordException' || /password|encrypt/i.test(reason)) return 'locked';
  if (name === 'InvalidPDFException' || /invalid pdf|structure|corrupt/i.test(reason)) return 'damaged';
  return null;
};
