/**
 * Comparing two drawings of a PDF page, for the Protect and Unlock repair guard
 * (services/pdfDocument.ts, showSamePages).
 */

/**
 * pdf.js does not always draw a page the same way twice: a few pixels can differ by a few levels
 * (seen: up to 9 pixels by 3 levels in 255, on IRS and pdf.js test files; review
 * pdfchef-followups-2). A changed drawing, such as a box or a mark, moves pixels by far more.
 */
export const SHOWN_PIXEL_SLACK = 16;
/** More drawings of a page whose first ones differ, for each document, before it counts as changed. */
export const SHOWN_PAGE_REDRAWS = 5;

/** Two drawings match when no colour of any pixel differs by more than the slack. */
export const drawingsMatch = (one: Uint8ClampedArray, other: Uint8ClampedArray, slack = SHOWN_PIXEL_SLACK) => {
  if (one.length !== other.length) return false;
  for (let index = 0; index < one.length; index += 1) {
    if (Math.abs(one[index] - other[index]) > slack) return false;
  }
  return true;
};

/**
 * Whether two drawings of a page match, drawing it again in both documents (up to `redraws` more
 * times each) while they do not: any drawing of one matching any drawing of the other is enough.
 */
export const pageDrawingsMatch = async (
  drawOne: () => Promise<Uint8ClampedArray>,
  drawOther: () => Promise<Uint8ClampedArray>,
  redraws = SHOWN_PAGE_REDRAWS,
): Promise<boolean> => {
  const ones = [await drawOne()];
  const others = [await drawOther()];
  for (let round = 0; ; round += 1) {
    if (ones.some((one) => others.some((other) => drawingsMatch(one, other)))) return true;
    if (round >= redraws) return false;
    ones.push(await drawOne());
    others.push(await drawOther());
  }
};
