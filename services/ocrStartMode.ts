/** How Extract Text reads a PDF: its stored words, or OCR on page pictures ("Scanned pages"). */
export type ExtractionMode = 'text-layer' | 'ocr';

/** The part of a PDF.js document this needs. */
interface WordsSource {
  numPages: number;
  getPage(pageNumber: number): Promise<{ getTextContent(): Promise<{ items: ReadonlyArray<{ str?: unknown }> }> }>;
}

/** Pages looked at for stored words: enough that a typed cover sheet does not outvote the scan behind it. */
const PAGES_TO_CHECK = 10;

/**
 * Whether most of the PDF's first pages carry stored words. A text PDF has words on nearly every
 * page; a scan has none, and a scan behind a typed cover sheet has them on the cover only, so it is
 * still read as a scan (otherwise its scanned pages came out empty with no way to OCR them). When
 * in doubt this says no: OCR still reads a text page, but reading a scan as text reads nothing.
 */
export const pdfHasTextLayer = async (pdfDoc: WordsSource): Promise<boolean> => {
  const pages = Math.min(pdfDoc.numPages || 0, PAGES_TO_CHECK);
  let withWords = 0;
  for (let pageNumber = 1; pageNumber <= pages; pageNumber += 1) {
    const { items } = await (await pdfDoc.getPage(pageNumber)).getTextContent();
    if (items.some((item) => typeof item.str === 'string' && item.str.trim().length > 0)) withWords += 1;
    if (withWords * 2 > pages) return true;
    if ((withWords + pages - pageNumber) * 2 <= pages) return false;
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
