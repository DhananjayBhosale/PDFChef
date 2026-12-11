/**
 * A page's words as plain text, from PDF.js text content items in the order the page draws them.
 * PDF.js already puts the spaces between words into the items and marks the last item of a line
 * with `hasEOL`, so the items are joined as they are: joining them with a space split a word or a
 * number drawn in two pieces ("1,250 .00", "Un believable" where a bold part begins).
 */
export const pageTextFromItems = (items: ReadonlyArray<{ str?: unknown; hasEOL?: unknown }>): string => {
  let text = '';
  for (const item of items) {
    if (typeof item.str !== 'string') continue;
    text += item.str;
    if (item.hasEOL) text += '\n';
  }
  return text.replace(/[ \t]+$/gm, '');
};
