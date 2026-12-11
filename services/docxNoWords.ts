import { PDFArray, PDFRawStream, decodePDFRawStream, type PDFPage } from 'pdf-lib';
import { LocalizedError, classifyPdfError } from './i18n/errors.ts';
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
 * run, Dec 2026: such files were called scans). Anything else simply has no words, and so has an
 * encrypted file, whose damage pdf-lib cannot tell.
 */
export const noWordsReason = async (bytes: Uint8Array, pages: readonly WordlessPage[]): Promise<LocalizedError> => {
  if (pages.some((page) => page.picture)) return new LocalizedError('pdfto-word.scanned');
  const unreadable = new LocalizedError('error.pdfUnreadable');
  const noWords = () => new LocalizedError('pdfto-word.noWords');
  let doc;
  try {
    doc = await loadPdfLib(bytes, { ignoreEncryption: true, updateMetadata: false });
  } catch (error) {
    // Refused as locked: an encrypted file whose page tree pdf-lib cannot read (see loadPdfLib).
    return classifyPdfError(error) === 'locked' ? noWords() : unreadable;
  }
  // An encrypted file's objects can sit in encrypted object streams pdf-lib cannot read (fresh-eyes
  // review PC-3, Dec 2026) and its streams are ciphertext to pdf-lib, so nothing in it tells damage
  // apart: PDF.js opened it and found no words.
  if (doc.isEncrypted) return noWords();
  const read = doc.getPages();
  if (read.length !== pages.length) return unreadable;
  if (pages.some((page, index) => page.operators === 0 && pageHasContent(read[index]))) return unreadable;
  return noWords();
};
