import { LocalizedError } from './i18n/errors.ts';
import type { TranslationKey } from './i18n/core.ts';

/**
 * Kept apart from the converter so a screen can use them before the converter loads.
 *
 * A .docx whose only content is "no text found" is not a conversion, so both platforms fail
 * instead of handing back a junk file. The English text of `pdfto-word.scanned` mirrors
 * `NO_EXTRACTABLE_TEXT_MESSAGE` in the Android app (`data/repository/processors/OcrTextToolProcessor.kt`).
 */
const NO_WORDS_REFUSALS: readonly TranslationKey[] = ['pdfto-word.scanned', 'pdfto-word.noWords'];

/** Whether PDF to Word refused because the PDF has no words to convert (a scan, or none at all). */
export const isNoWordsRefusal = (error: unknown): boolean =>
  error instanceof LocalizedError && NO_WORDS_REFUSALS.includes(error.translationKey);

export const DOCX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
