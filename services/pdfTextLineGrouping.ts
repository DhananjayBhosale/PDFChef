export interface PositionedPdfTextItem {
  text: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
  height: number;
  centerY: number;
  /** Viewport-space text quad vectors used for rotated or skewed runs. */
  quad?: {
    x: number;
    y: number;
    advanceX: number;
    advanceY: number;
    riseX: number;
    riseY: number;
  };
  /** Unrotated PDF page-space bounds for this exact source item. */
  sourcePdfRect?: [number, number, number, number];
  /** The item's own quarter turn on screen, set by [sortForReading]; absent when upright. */
  readingTurn?: 90 | 180 | 270;
}

export interface PageSelectableTextLine {
  text: string;
  left: number;
  top: number;
  width: number;
  height: number;
  /** Unrotated PDF page-space bounds: left, bottom, right, top. */
  pdfRect?: [number, number, number, number];
  /**
   * Which way this word's text runs on screen, in clockwise quarter turns from upright: 90 when it
   * runs downwards (a page turned with /Rotate 90, or a sideways table). Absent when upright.
   */
  readingTurn?: 90 | 180 | 270;
  /** PDF.js source run metadata used to preview unchanged text after the edited word. */
  sourceRun?: {
    text: string;
    start: number;
    end: number;
    left: number;
    top: number;
    width: number;
    height: number;
    /** Upright, left-to-right text in the displayed page coordinate system. */
    isHorizontal?: boolean;
    /** Unrotated PDF page-space bounds for the complete PDF.js text item. */
    pdfRect?: [number, number, number, number];
  };
}

const horizontalRunGap = (previous: PositionedPdfTextItem, next: PositionedPdfTextItem) =>
  Math.max(12, Math.max(previous.height, next.height) * 1.5);

const splitHorizontalRuns = (items: PositionedPdfTextItem[]) => {
  const orderedItems = [...items].sort((a, b) => a.left - b.left);
  const runs: PositionedPdfTextItem[][] = [];

  orderedItems.forEach((item) => {
    const currentRun = runs[runs.length - 1];
    const previous = currentRun?.[currentRun.length - 1];
    if (!currentRun || (previous && item.left - previous.right > horizontalRunGap(previous, item))) {
      runs.push([item]);
      return;
    }
    currentRun.push(item);
  });

  return runs;
};

const toSelectableLine = (items: PositionedPdfTextItem[]): PageSelectableTextLine => {
  const left = Math.min(...items.map((item) => item.left));
  const top = Math.min(...items.map((item) => item.top));
  const right = Math.max(...items.map((item) => item.right));
  const bottom = Math.max(...items.map((item) => item.bottom));
  let text = '';
  let lastRight = items[0]?.left ?? 0;

  items.forEach((item) => {
    const gap = item.left - lastRight;
    if (text && gap > Math.max(item.height * 0.25, 3)) text += ' ';
    text += item.text;
    lastRight = Math.max(lastRight, item.right);
  });

  return {
    text: text.replace(/\s+/g, ' ').trim(),
    left,
    top,
    width: Math.max(1, right - left),
    height: Math.max(1, bottom - top),
  };
};

export const groupPositionedTextItems = (
  items: PositionedPdfTextItem[],
): PageSelectableTextLine[] => {
  const lines: Array<{
    items: PositionedPdfTextItem[];
    centerY: number;
    height: number;
  }> = [];

  items.forEach((item) => {
    const currentLine = lines[lines.length - 1];
    const threshold = currentLine ? Math.max(currentLine.height, item.height) * 0.6 : 0;

    if (!currentLine || Math.abs(item.centerY - currentLine.centerY) > threshold) {
      lines.push({ items: [item], centerY: item.centerY, height: item.height });
      return;
    }

    currentLine.items.push(item);
    currentLine.centerY = (currentLine.centerY * (currentLine.items.length - 1) + item.centerY)
      / currentLine.items.length;
    currentLine.height = Math.max(currentLine.height, item.height);
  });

  return lines
    .flatMap((line) => splitHorizontalRuns(line.items).map(toSelectableLine))
    .filter((line) => line.text);
};

/** A slant further than this from a quarter turn (a diagonal watermark) is read as upright, on screen. */
const QUARTER_TURN_SLACK_DEGREES = 15;

/**
 * The quarter turn an item's text runs at on screen, clockwise from upright; 0 when upright, slanted,
 * or mirrored (its rise is on the wrong side of its advance, so it is not upside down text).
 */
export const itemReadingTurn = (item: PositionedPdfTextItem): 0 | 90 | 180 | 270 => {
  if (!item.quad || (item.quad.advanceX === 0 && item.quad.advanceY === 0)) return 0;
  if (item.quad.advanceX * item.quad.riseY - item.quad.advanceY * item.quad.riseX > 0) return 0;
  const degrees = Math.atan2(item.quad.advanceY, item.quad.advanceX) * 180 / Math.PI;
  const quarter = Math.round(degrees / 90) * 90;
  if (Math.abs(degrees - quarter) > QUARTER_TURN_SLACK_DEGREES) return 0;
  return (((quarter % 360) + 360) % 360) as 0 | 90 | 180 | 270;
};

/** A screen box seen from text turned [turn] degrees: put upright, so its lines run left to right. */
export const uprightBox = (box: { left: number; top: number; width: number; height: number }, turn: number) => {
  if (!turn) return box;
  const radians = (turn * Math.PI) / 180;
  const along = [Math.cos(radians), Math.sin(radians)];
  const across = [-Math.sin(radians), Math.cos(radians)];
  const corners = [[box.left, box.top], [box.left + box.width, box.top], [box.left, box.top + box.height], [box.left + box.width, box.top + box.height]];
  const xs = corners.map(([x, y]) => x * along[0] + y * along[1]);
  const ys = corners.map(([x, y]) => x * across[0] + y * across[1]);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
};

const readingOrder = (a: { top: number; left: number; height: number }, b: { top: number; left: number; height: number }) => {
  const verticalDelta = a.top - b.top;
  return Math.abs(verticalDelta) <= Math.max(a.height, b.height) * 0.5 ? a.left - b.left : verticalDelta;
};

/**
 * The page's text items in reading order. Each item reads in its own direction: a page turned with
 * /Rotate draws its text sideways or upside down on screen, and a page may hold a sideways table or a
 * stamp upright on a turned page. Items of the direction with the most characters come first, then
 * each other direction; within a direction, top to bottom and left to right as that text reads. An
 * all-upright page is ordered exactly as before. Items get their turn in [readingTurn].
 */
export const sortForReading = (items: PositionedPdfTextItem[]): PositionedPdfTextItem[] => {
  const turned = items.map((item) => {
    const turn = itemReadingTurn(item);
    const box = uprightBox({ left: item.left, top: item.top, width: item.right - item.left, height: item.bottom - item.top }, turn);
    return { item: turn ? { ...item, readingTurn: turn as 90 | 180 | 270 } : item, turn, box: { ...box, height: turn ? box.height : item.height } };
  });
  const weight = new Map<number, number>();
  turned.forEach(({ item, turn }) => weight.set(turn, (weight.get(turn) ?? 0) + item.text.trim().length));
  // The main direction first (upright on a tie), then the others in the order they were drawn.
  const order = [...weight.keys()].sort((a, b) => (weight.get(b)! - weight.get(a)!) || (a === 0 ? -1 : b === 0 ? 1 : 0));
  const rank = new Map(order.map((turn, index) => [turn, index]));
  return turned
    .sort((a, b) => (rank.get(a.turn)! - rank.get(b.turn)!) || readingOrder(a.box, b.box))
    .map(({ item }) => item);
};

export const positionedTextItemsToWordTargets = (
  items: PositionedPdfTextItem[],
): PageSelectableTextLine[] => {
  return items.flatMap((item) => {
  const sourceText = item.text;
  const sourceLength = Math.max(1, sourceText.length);
  const sourceWidth = Math.max(1, item.right - item.left);
  const words = Array.from(sourceText.matchAll(/\S+/g));

  return words.map((word) => {
    const start = word.index ?? 0;
    const end = start + word[0].length;
    const startFraction = start / sourceLength;
    const endFraction = end / sourceLength;
    const wordCorners = item.quad ? [
      [
        item.quad.x + item.quad.advanceX * startFraction,
        item.quad.y + item.quad.advanceY * startFraction,
      ],
      [
        item.quad.x + item.quad.advanceX * endFraction,
        item.quad.y + item.quad.advanceY * endFraction,
      ],
      [
        item.quad.x + item.quad.advanceX * startFraction + item.quad.riseX,
        item.quad.y + item.quad.advanceY * startFraction + item.quad.riseY,
      ],
      [
        item.quad.x + item.quad.advanceX * endFraction + item.quad.riseX,
        item.quad.y + item.quad.advanceY * endFraction + item.quad.riseY,
      ],
    ] : undefined;
    const wordXValues = wordCorners?.map(([x]) => x);
    const wordYValues = wordCorners?.map(([, y]) => y);
    const left = wordXValues ? Math.min(...wordXValues) : item.left + sourceWidth * startFraction;
    const right = wordXValues ? Math.max(...wordXValues) : item.left + sourceWidth * endFraction;
    const top = wordYValues ? Math.min(...wordYValues) : item.top;
    const bottom = wordYValues ? Math.max(...wordYValues) : item.bottom;

    return {
      text: word[0],
      left,
      top,
      width: Math.max(1, right - left),
      height: Math.max(1, bottom - top),
      ...(item.readingTurn ? { readingTurn: item.readingTurn } : {}),
      sourceRun: {
        text: sourceText,
        start,
        end,
        left: item.left,
        top: item.top,
        width: sourceWidth,
        height: Math.max(1, item.bottom - item.top),
        isHorizontal: Boolean(item.quad
          && item.quad.advanceX > 0 && item.quad.riseY < 0
          && Math.abs(item.quad.advanceY) <= Math.abs(item.quad.advanceX) * 0.0001
          && Math.abs(item.quad.riseX) <= Math.abs(item.quad.riseY) * 0.0001),
        ...(item.sourcePdfRect ? { pdfRect: item.sourcePdfRect } : {}),
      },
    };
  });
  });
};
