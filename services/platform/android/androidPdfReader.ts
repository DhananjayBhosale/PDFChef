import type { StoredDocument } from '../../domain/workspaceModels.ts';
import type { PdfReaderService } from '../contracts.ts';
import { nativeReaderName } from '../nativeDisplayName.ts';
import {
  AndroidDocumentsClient,
  isAndroidDocumentsAvailable,
  isAndroidReference,
} from './androidDocuments.ts';

const MAXIMUM_NATIVE_PDF_BYTES = 256 * 1024 * 1024;

const isEligibleDocument = (document: StoredDocument): boolean =>
  isAndroidReference(document.ref)
  && document.mimeType === 'application/pdf'
  && document.sizeBytes !== null
  && Number.isSafeInteger(document.sizeBytes)
  && document.sizeBytes > 0
  && document.sizeBytes <= MAXIMUM_NATIVE_PDF_BYTES;

/** The reader shares the strictly discovered AndroidDocuments native bridge. */
export const isAndroidNativePdfReaderAvailable = (): boolean =>
  isAndroidDocumentsAvailable();

/** Durable a1_/d1_ PDFs use native reader; transient File objects never enter this seam. */
export const createAndroidPdfReaderService = (
  documents: AndroidDocumentsClient = new AndroidDocumentsClient(),
): PdfReaderService => ({
  supportsSignatureVerification: true,
  isEligible: isEligibleDocument,
  async open(document, options) {
    if (!isEligibleDocument(document)) {
      throw new TypeError('The document is not eligible for the native PDF reader.');
    }
    if (options?.initialAction !== undefined
        && options.initialAction !== 'verify-signatures') {
      throw new TypeError('The native PDF reader action is invalid.');
    }
    return documents.openReader(document.ref, nativeReaderName(document.name), options?.initialAction);
  },
});
