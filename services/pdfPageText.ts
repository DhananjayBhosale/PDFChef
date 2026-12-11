type TextItem = { str?: unknown; dir?: unknown; hasEOL?: unknown; transform?: unknown; width?: unknown; height?: unknown };

/**
 * Whether two items PDF.js gave one after the other on a line need a space between them: the pen
 * went back (an amount drawn before its label, a table drawn right cell first, right-to-left words
 * placed one by one), or jumped to another baseline. Text running on from where the last piece
 * ended is one word and gets none, even on another baseline: a bold amount, a font change inside a
 * word, a superscript or subscript ("E=mc2", "H2O"). Where the writing direction changes (a
 * Hebrew or Arabic run next to a Latin one), PDF.js gives each run in reading order, so pieces that
 * touch on the page are not neighbours in the text and are kept apart.
 */
const needsSpace = (previous: TextItem, next: TextItem): boolean => {
  if ((previous.dir === 'rtl') !== (next.dir === 'rtl') && previous.dir !== undefined && next.dir !== undefined) return true;
  const [a, b, c, d, x, y] = Array.isArray(previous.transform) ? previous.transform as number[] : [];
  const nextAt = Array.isArray(next.transform) ? next.transform as number[] : [];
  if (![a, b, x, y, nextAt[4], nextAt[5]].every(Number.isFinite)) return false;
  const length = Math.hypot(a, b) || 1;
  const along = [a / length, b / length];
  const width = Number(previous.width) || 0;
  const height = Number(previous.height) || Math.hypot(c || 0, d || 0) || 1;
  const gapX = nextAt[4] - (x + along[0] * width);
  const gapY = nextAt[5] - (y + along[1] * width);
  const forward = gapX * along[0] + gapY * along[1];
  const sideways = -gapX * along[1] + gapY * along[0];
  const tolerance = Math.max(1, height * 0.2);
  return forward < -tolerance || (Math.abs(sideways) > height * 0.3 && forward > tolerance);
};

/**
 * A page's words as plain text, from PDF.js text content items in the order the page draws them.
 * PDF.js puts the spaces between words into the items and marks the last item of a line with
 * `hasEOL`, so pieces of one word or number are joined as they are ("1,250" and ".00" drawn in two
 * fonts); a space was put between every item, which split them ("1,250 .00", "Un believable").
 */
export const pageTextFromItems = (items: ReadonlyArray<TextItem>): string => {
  let text = '';
  let previous: TextItem | null = null;
  for (const item of items) {
    if (typeof item.str !== 'string') continue;
    if (previous && !previous.hasEOL && item.str && !/\s$/.test(text) && !/^\s/.test(item.str) && needsSpace(previous, item)) {
      text += ' ';
    }
    text += item.str;
    if (item.hasEOL) text += '\n';
    if (item.str || item.hasEOL) previous = item;
  }
  return text.replace(/[ \t]+$/gm, '');
};
