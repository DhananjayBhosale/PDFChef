import { groupPositionedTextItems, uprightBox } from './pdfTextLineGrouping.ts';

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
  const line = (word: { text: string; left: number; top: number; width: number; height: number }) => ({
    text: `${word.text.trim()} `,
    left: word.left,
    top: word.top,
    right: word.left + word.width,
    bottom: word.top + word.height,
    height: word.height,
    centerY: word.top + word.height / 2,
  });
  if (!words.some((word) => word.readingTurn)) {
    return groupPositionedTextItems(words.map(line)).map((grouped) => grouped.text).join('\n');
  }
  // Text that runs sideways or upside down on screen (a page turned with /Rotate, a sideways table)
  // arrives in reading order, one direction after another (sortForReading). Each direction is put
  // upright and read on its own, so its lines are read along the text and not across it.
  const groups = new Map<number, Array<{ text: string; left: number; top: number; width: number; height: number }>>();
  words.forEach((word) => {
    const turn = word.readingTurn ?? 0;
    if (!groups.has(turn)) groups.set(turn, []);
    groups.get(turn)!.push({ text: word.text, ...uprightBox(word, turn) });
  });
  return [...groups.values()]
    .map((group) => groupPositionedTextItems(group.map(line)).map((grouped) => grouped.text).join('\n'))
    .filter(Boolean)
    .join('\n');
};
