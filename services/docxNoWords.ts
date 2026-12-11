import { PDFArray, PDFRawStream, decodePDFRawStream, type PDFPage } from 'pdf-lib';
import { LocalizedError } from './i18n/errors.ts';
import { loadPdfLib } from './pdfPageTree.ts';

/** What PDF.js drew on a page that gave no words: how many drawing steps, and whether one was a picture. */
export interface WordlessPage {
  operators: number;
  picture: boolean;
}

const WHITESPACE = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);

/** Whether the page's own content streams hold anything to draw (true when one cannot be decoded). */
const pageHasContent = (page: PDFPage): boolean => {
  const contents = page.node.Contents();
  const streams = contents instanceof PDFArray
    ? contents.asArray().map((entry) => page.doc.context.lookup(entry))
    : [contents];
  return streams.some((stream) => {
    if (!(stream instanceof PDFRawStream)) return false;
    try {
      return decodePDFRawStream(stream).decode().some((byte) => !WHITESPACE.has(byte));
    } catch {
      return true;
    }
  });
};

/**
 * Why PDF to Word found no words. A page that draws a picture makes the PDF a scan. With no
 * picture anywhere, a file whose pages PDF.js could not read is damaged: the shared loader refuses
 * it, finds another number of pages, or finds drawing on a page where PDF.js drew nothing (corpus
 * run, Dec 2026: such files were called scans). Anything else simply has no words.
 */
export const noWordsReason = async (bytes: Uint8Array, pages: readonly WordlessPage[]): Promise<LocalizedError> => {
  if (pages.some((page) => page.picture)) return new LocalizedError('pdfto-word.scanned');
  const unreadable = new LocalizedError('error.pdfUnreadable');
  let doc;
  try {
    doc = await loadPdfLib(bytes, { ignoreEncryption: true, updateMetadata: false });
  } catch {
    return unreadable;
  }
  let read: PDFPage[];
  try {
    read = doc.getPages();
  } catch {
    // An encrypted file's page tree can sit in an encrypted object stream pdf-lib cannot read (PDF 1.5
    // and later writers). PDF.js opened it, so there is nothing to tell damage by.
    return doc.isEncrypted ? new LocalizedError('pdfto-word.noWords') : unreadable;
  }
  if (read.length !== pages.length) return unreadable;
  // An encrypted file's streams are ciphertext to pdf-lib, so only the page count is compared.
  if (!doc.isEncrypted && pages.some((page, index) => page.operators === 0 && pageHasContent(read[index]))) return unreadable;
  return new LocalizedError('pdfto-word.noWords');
};
