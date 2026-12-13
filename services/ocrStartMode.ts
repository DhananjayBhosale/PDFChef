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

/** PDF.js's drawing operation ids this file reads (`pdfjs.OPS`), passed in so it needs no PDF.js. */
export interface DrawingOps {
  save: number; restore: number; transform: number;
  paintFormXObjectBegin: number; paintFormXObjectEnd: number;
  paintImageXObject: number; paintImageXObjectRepeat: number;
  paintInlineImageXObject: number; paintInlineImageXObjectGroup: number;
  paintImageMaskXObject: number; paintImageMaskXObjectGroup: number; paintImageMaskXObjectRepeat: number;
}

/** A scanned page's picture covers the page: at least half of it. A logo or a photo in a slide does not. */
export const PAGE_SIZED_PICTURE = 0.5;

/**
 * How much of the page its pictures cover (0 to 1), from the page's operator list. A picture is
 * drawn into a unit square under the current transform, so its area is that transform's
 * determinant; the transform's other parts do not change the area. One-bit scans (CCITT, JBIG2)
 * are image masks and count too. PDF.js folds a run of small pictures (strips of a scan) into one
 * repeat or group operation that carries each picture's own scale; those are summed. Matrices
 * arrive as arrays or Float32Arrays.
 */
export const pictureShareOfPage = (
  fnArray: ArrayLike<number>,
  argsArray: ArrayLike<unknown>,
  ops: DrawingOps,
  view: readonly number[],
): number => {
  const pictures = new Set([
    ops.paintImageXObject, ops.paintImageXObjectRepeat, ops.paintInlineImageXObject, ops.paintInlineImageXObjectGroup,
    ops.paintImageMaskXObject, ops.paintImageMaskXObjectGroup, ops.paintImageMaskXObjectRepeat,
  ]);
  const determinant = (m: unknown) => {
    const matrix = m as ArrayLike<number> | null | undefined;
    return matrix && typeof matrix === 'object' && matrix.length >= 4 ? matrix[0] * matrix[3] - matrix[1] * matrix[2] : 1;
  };
  const count = (positions: unknown) => ((positions as ArrayLike<number> | undefined)?.length ?? 0) / 2;
  const ownAreas = (fn: number, args: unknown[] | null): number => {
    if (fn === ops.paintImageXObjectRepeat) return Math.abs(Number(args?.[1]) * Number(args?.[2])) * count(args?.[3]);
    if (fn === ops.paintImageMaskXObjectRepeat) return Math.abs(determinant(args?.slice(1, 5))) * count(args?.[5]);
    if (fn === ops.paintImageMaskXObjectGroup) {
      return ((args?.[0] as { transform?: unknown }[] | undefined) ?? []).reduce((sum, image) => sum + Math.abs(determinant(image.transform)), 0);
    }
    if (fn === ops.paintInlineImageXObjectGroup) {
      return ((args?.[1] as { transform?: unknown }[] | undefined) ?? []).reduce((sum, image) => sum + Math.abs(determinant(image.transform)), 0);
    }
    return 1;
  };
  let scale = 1;
  const saved: number[] = [];
  let area = 0;
  for (let index = 0; index < fnArray.length; index += 1) {
    const fn = fnArray[index];
    const args = argsArray[index] as unknown[] | null;
    if (fn === ops.save) saved.push(scale);
    else if (fn === ops.restore) scale = saved.pop() ?? scale;
    else if (fn === ops.transform) scale *= determinant(args);
    else if (fn === ops.paintFormXObjectBegin) { saved.push(scale); scale *= determinant(args?.[0]); }
    else if (fn === ops.paintFormXObjectEnd) scale = saved.pop() ?? scale;
    else if (pictures.has(fn)) area += Math.abs(scale) * ownAreas(fn, args);
  }
  const pageArea = Math.abs((view[2] - view[0]) * (view[3] - view[1]));
  return pageArea > 0 ? Math.min(1, area / pageArea) : 0;
};

/** Up to `most` items spread evenly through `items`, first and last included. */
export const spreadSample = <T>(items: readonly T[], most: number): T[] => {
  if (items.length <= most) return [...items];
  return Array.from({ length: most }, (_, index) => items[Math.round((index * (items.length - 1)) / (most - 1))]);
};

/**
 * Whether at least half the pages read as "Normal PDF" look like a stamped scan: a page-sized
 * picture with at most a line of words on it (page numbers, a Bates number, a fax header). Those
 * words are all Normal PDF finds, so Extract Text offers OCR as it does for a scan with no words at
 * all. A short page without a page-sized picture (a one-page note, a slide with a title or a logo)
 * is not a scan, so it never asks. `text` is a page's words ('' for none); `picture` whether the
 * page is covered by a picture.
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
