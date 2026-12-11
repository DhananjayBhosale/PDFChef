/** How Extract Text reads a PDF: its stored words, or OCR on page pictures ("Scanned pages"). */
export type ExtractionMode = 'text-layer' | 'ocr';

/** The part of a PDF.js document this needs. */
interface WordsSource {
  numPages: number;
  getPage(pageNumber: number): Promise<{ getTextContent(): Promise<{ items: ReadonlyArray<{ str?: unknown }> }> }>;
}

/** Pages looked at for stored words. A scan has none on any page; a text PDF has some on its first pages. */
const PAGES_TO_CHECK = 3;

/** Whether any of the PDF's first pages carries stored words. */
export const pdfHasTextLayer = async (pdfDoc: WordsSource): Promise<boolean> => {
  const pages = Math.min(pdfDoc.numPages || 0, PAGES_TO_CHECK);
  for (let pageNumber = 1; pageNumber <= pages; pageNumber += 1) {
    const { items } = await (await pdfDoc.getPage(pageNumber)).getTextContent();
    if (items.some((item) => typeof item.str === 'string' && item.str.trim().length > 0)) return true;
  }
  return false;
};

/**
 * The mode for a newly chosen file when the person did not choose one for it: the kept mode is
 * from an earlier file. "Scanned pages" kept from a scan gives way to a PDF that has stored words,
 * which are read on every page (iPhone, Dec 2026: a 500-page text PDF was OCR'd on 5 pages after
 * one scan). A kept "Normal PDF" is left alone: a scan read that way already offers OCR.
 */
export const modeForNewFile = async (kept: ExtractionMode, pdfDoc: WordsSource): Promise<ExtractionMode> => {
  if (kept !== 'ocr') return kept;
  try {
    return await pdfHasTextLayer(pdfDoc) ? 'text-layer' : kept;
  } catch {
    // Pages whose words cannot be read are read by OCR, as before.
    return kept;
  }
};
