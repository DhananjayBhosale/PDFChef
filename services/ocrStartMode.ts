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
 * Characters (not counting spaces) a page needs to count as carrying text. A page of running text has
 * hundreds; a stamp typed onto a scan has a line at most: "Page 3 of 6", a Bates number, an e-sign
 * envelope ID, a fax header (independent review FE-MB-3). A sparse text page (a slide, a title page)
 * can fall below it too; when most of the first pages do, the kept OCR mode stays (see below).
 */
const WORDED_PAGE_CHARACTERS = 100;

/** Chinese, Japanese and Korean characters: one carries about a word, so each counts as three. */
const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]/g;

const textCharacters = (value: string) => {
  const text = value.replace(/\s+/g, '');
  return text.length + 2 * (text.match(CJK)?.length ?? 0);
};

const pageCharacters = (items: ReadonlyArray<{ str?: unknown }>) => items.reduce(
  (count, item) => count + (typeof item.str === 'string' ? textCharacters(item.str) : 0), 0);

/** Fewer words than a page of text carries: at most a stamp, a title or a line. */
export const nearlyWordless = (text: string) => textCharacters(text) < WORDED_PAGE_CHARACTERS;

/**
 * Whether at least half the pages read as "Normal PDF" look like a stamped scan: a picture with at
 * most a line of words on it (page numbers, a Bates number, a fax header). Those words are all
 * Normal PDF finds, so Extract Text offers OCR as it does for a scan with no words at all. A short
 * page without a picture (a one-page note, a slide with a title) is not a scan, so it never asks.
 * `text` is a page's words ('' for none); `picture` whether the page draws an image.
 */
export const mostPagesLookScanned = (pages: ReadonlyArray<{ text: string; picture: boolean }>): boolean => {
  if (pages.length === 0) return false;
  const scanned = pages.filter((page) => page.picture && nearlyWordless(page.text)).length;
  return scanned * 2 >= pages.length;
};

/**
 * Whether most of the PDF's first pages carry text. A text PDF has text on nearly every page; a scan
 * has none, a scan behind a typed cover sheet has it on the cover only, and a scan stamped on every
 * page ("Page n of 6", Bates numbers) has only the stamp, so these are still read as scans
 * (otherwise their scanned pages came out with only the stamp and no way to OCR them). When in
 * doubt this says no: OCR still reads a text page, but reading a scan as text reads nothing.
 */
export const pdfHasTextLayer = async (pdfDoc: WordsSource): Promise<boolean> => {
  const pages = Math.min(pdfDoc.numPages || 0, PAGES_TO_CHECK);
  let withWords = 0;
  for (let pageNumber = 1; pageNumber <= pages; pageNumber += 1) {
    const { items } = await (await pdfDoc.getPage(pageNumber)).getTextContent();
    if (pageCharacters(items) >= WORDED_PAGE_CHARACTERS) withWords += 1;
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
