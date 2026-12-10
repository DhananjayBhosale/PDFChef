/**
 * Comparing two drawings of a PDF page, for the Protect and Unlock repair guard
 * (services/pdfDocument.ts, showSamePages).
 *
 * Drawings are compared exactly. A tolerance cannot tell pdf.js's noise from a real change: a
 * changed character on a scanned page moved pixels by as little as 3 levels in 255, the same as
 * the noise on issue12337.pdf, while the noise on the IRS i1040gi.pdf reached 46 levels (review
 * pdfchef-followups-3). pdf.js's noise comes in two kinds, and each has its own answer:
 * - it changes from one drawing to the next (the IRS file): the page is drawn again;
 * - it is fixed for one load of the file and changes with the next (issue12337.pdf page 7): both
 *   documents are loaded again and the page is compared again.
 * The guard also opens both documents with text drawn as paths (services/pdfBrowser.ts,
 * glyphsAsPaths), which makes that second kind rarer: on issue12337.pdf page 7, under load on the
 * Mac Studio, about 1 load in 16 instead of 1 in 4.
 */

/** More drawings of a page whose first ones differ, for each document, before it counts as changed. */
export const SHOWN_PAGE_REDRAWS = 5;
/** Loads of both documents, the first included, in which a page may match before it counts as changed. */
export const SHOWN_DOCUMENT_LOADS = 3;

/** Two drawings match when every colour of every pixel is the same. */
export const drawingsMatch = (one: Uint8ClampedArray, other: Uint8ClampedArray) => {
  if (one.length !== other.length) return false;
  for (let index = 0; index < one.length; index += 1) {
    if (one[index] !== other[index]) return false;
  }
  return true;
};

/**
 * Whether two drawings of a page match, drawing it again in both documents (up to `redraws` more
 * times each) while they do not: any drawing of one matching any drawing of the other is enough.
 * `ones` and `others` hold the drawings already made, from earlier loads; the new drawings are
 * added to them.
 */
export const pageDrawingsMatch = async (
  drawOne: () => Promise<Uint8ClampedArray>,
  drawOther: () => Promise<Uint8ClampedArray>,
  redraws = SHOWN_PAGE_REDRAWS,
  ones: Uint8ClampedArray[] = [],
  others: Uint8ClampedArray[] = [],
): Promise<boolean> => {
  for (let round = 0; round <= redraws; round += 1) {
    const [one, other] = [await drawOne(), await drawOther()];
    if (others.some((earlier) => drawingsMatch(one, earlier)) || ones.some((earlier) => drawingsMatch(earlier, other))
      || drawingsMatch(one, other)) return true;
    ones.push(one);
    others.push(other);
  }
  return false;
};

/** A page of each document, ready to draw, from one load of both documents. */
export interface LoadedPageDrawers {
  drawOne: () => Promise<Uint8ClampedArray>;
  drawOther: () => Promise<Uint8ClampedArray>;
  /** Closes this load's documents. */
  close: () => Promise<void>;
}

/**
 * Whether a page matches (pageDrawingsMatch) in the documents already open or, while it does not,
 * in a fresh load of both documents, up to `loads` loads in all. A drawing of one document from
 * any load may match a drawing of the other from any load: the match is still exact. Each fresh
 * load is closed before the next one opens.
 */
export const pageDrawingsMatchInLoads = async (
  drawOne: () => Promise<Uint8ClampedArray>,
  drawOther: () => Promise<Uint8ClampedArray>,
  loadAgain: () => Promise<LoadedPageDrawers>,
  loads = SHOWN_DOCUMENT_LOADS,
): Promise<boolean> => {
  const ones: Uint8ClampedArray[] = [];
  const others: Uint8ClampedArray[] = [];
  if (await pageDrawingsMatch(drawOne, drawOther, SHOWN_PAGE_REDRAWS, ones, others)) return true;
  for (let load = 2; load <= loads; load += 1) {
    const fresh = await loadAgain();
    try {
      if (await pageDrawingsMatch(fresh.drawOne, fresh.drawOther, SHOWN_PAGE_REDRAWS, ones, others)) return true;
    } finally {
      await fresh.close();
    }
  }
  return false;
};
