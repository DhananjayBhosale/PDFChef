import { groupPositionedTextItems } from './pdfTextLineGrouping.ts';

/** Reserve names before writing to an archive: JSZip replaces an existing entry silently. */
export const reserveArchiveName = (filename: string, used: Set<string>): string => {
  const dot = filename.lastIndexOf('.');
  const stem = dot > 0 ? filename.slice(0, dot) : filename;
  const extension = dot > 0 ? filename.slice(dot) : '';
  let candidate = filename;
  let suffix = 2;
  while (used.has(candidate.toLowerCase())) candidate = `${stem} (${suffix++})${extension}`;
  used.add(candidate.toLowerCase());
  return candidate;
};

export const compareExtractedPageText = (left: string, right: string): 'matches' | 'differs' | 'unavailable' => {
  if (!left.trim() || !right.trim()) return 'unavailable';
  return left.trim() === right.trim() ? 'matches' : 'differs';
};

/** Selection targets are words, not lines. Reassemble nearby words before copying/exporting. */
export const textFromSelectionTargets = (
  words: ReadonlyArray<{ text: string; left: number; top: number; width: number; height: number; readingTurn?: number }>,
): string => {
  // On a page whose text runs sideways or upside down on screen (/Rotate), the words are put back
  // upright first, so lines are read along the text and not across it.
  const turn = words.find((word) => word.readingTurn)?.readingTurn ?? 0;
  const radians = (turn * Math.PI) / 180;
  const along = [Math.cos(radians), Math.sin(radians)];
  const across = [-Math.sin(radians), Math.cos(radians)];
  const upright = words.map((word) => {
    if (!turn) return word;
    const corners = [[word.left, word.top], [word.left + word.width, word.top], [word.left, word.top + word.height], [word.left + word.width, word.top + word.height]];
    const xs = corners.map(([x, y]) => x * along[0] + y * along[1]);
    const ys = corners.map(([x, y]) => x * across[0] + y * across[1]);
    const left = Math.min(...xs);
    const top = Math.min(...ys);
    return { text: word.text, left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
  });
  // Upright words arrive in reading order already; turned ones are ordered the same way here.
  if (turn) {
    upright.sort((a, b) => {
      const verticalDelta = a.top - b.top;
      return Math.abs(verticalDelta) <= Math.max(a.height, b.height) * 0.5 ? a.left - b.left : verticalDelta;
    });
  }
  return groupPositionedTextItems(upright.map((word) => ({
    text: `${word.text.trim()} `,
    left: word.left,
    top: word.top,
    right: word.left + word.width,
    bottom: word.top + word.height,
    height: word.height,
    centerY: word.top + word.height / 2,
  }))).map((line) => line.text).join('\n');
};
