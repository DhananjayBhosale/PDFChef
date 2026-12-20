import type { PdfSpaceRect } from './pdfNativeTextPlanning';

/**
 * Paragraph reconstruction for the inline PDF text editor.
 *
 * PDF files store text as isolated drawing calls, so a sentence usually arrives as a dozen
 * unrelated runs and a paragraph has no representation at all. Everything here rebuilds that
 * missing structure geometrically so the editor can offer paragraph-level editing instead of
 * the word-at-a-time targets the previous editor exposed.
 *
 * All grouping happens in reading space (u, v): u runs along the baseline, v runs across it.
 * Working in that space keeps rotated and skewed pages on the same code path as upright ones.
 */

/** Same-orientation grouping tolerance, radians. */
const ANGLE_TOLERANCE = 0.02;
/** Same visual line, as a multiple of font size. */
const LINE_V_TOLERANCE = 0.42;
/** Horizontal gap that implies a missing space character. */
const SPACE_GAP = 0.17;
/** Horizontal gap that implies a column or tab break rather than a space. */
const SPLIT_GAP = 1.9;
/** Maximum font-size drift inside one paragraph. */
const PARA_FONT_SIZE_TOLERANCE = 0.12;
/** Line pitch bounds for lines of the same paragraph, as multiples of font size. */
const PARA_LEADING_MIN = 0.55;
const PARA_LEADING_MAX = 2.45;
/** Horizontal alignment tolerance between consecutive paragraph lines. */
const PARA_X_TOLERANCE = 2.2;
/** Allowed drift of one line's pitch from the paragraph's median pitch. */
const LEADING_CONSISTENCY = 0.34;
/** Typical ascent/descent as a fraction of font size, used for the block box only. */
const BLOCK_ASCENT = 0.82;
const BLOCK_DESCENT = 0.26;

/**
 * A gap wide enough to be worth considering a column boundary. Well above a word space, well below
 * the gap that splits a line on its own, so it only matters when the boundary also recurs.
 */
const COLUMN_CANDIDATE_GAP = 0.55;
/** Points, in reading space: how far two rows' column edges may drift and still be the same edge. */
const COLUMN_EDGE_TOLERANCE = 2.5;
/** A boundary has to appear on at least this many rows before it counts as a column. */
const COLUMN_MIN_ROWS = 2;
/** Font-size ratio between neighbours on a line that marks them as different page elements. */
const SIZE_CHANGE_SPLIT = 1.6;

/**
 * Characters that mark a list item: bullets, dashes, arrows, ticks, boxes, and any private-use
 * glyph, which is how Symbol and Wingdings bullets (U+F0B7, U+F0A7…) reach the text layer.
 */
const MARKER_CHARACTERS = '•●○◦■□▪▫◆◇❖‣⁃∙·►▸▶➢➤→✓✔☐☑★*\u2013\u2014\u2212\\-\ue000-\uf8ff';
const NUMBER_MARKER = '\\d{1,3}[.)]|\\(?[a-z]{1,2}[.)]|[ivxIVX]{1,4}[.)]';
/** A line that is nothing but a list marker: the bullet column of a properly set list. */
const BULLET_ONLY_PATTERN = new RegExp(`^\\s*(?:[${MARKER_CHARACTERS}]|${NUMBER_MARKER})\\s*$`);
/** A marker standing alone at the start of a line, before the item's text. */
const LEADING_MARKER_PATTERN = new RegExp(`^(?:[${MARKER_CHARACTERS}]|${NUMBER_MARKER})$`);
/**
 * How far past its marker an item's text has to start, in ems, for the marker to be its own
 * column. Wider than a word space, so prose that happens to start with a dash stays whole.
 */
const MARKER_GAP = 0.4;
/** How far left of its text a marker may sit and still belong to it, as a multiple of font size. */
const MARKER_REACH = 6;

/** At least one character a reader could recognise; C0 controls and U+FFFD do not count. */
const READABLE_TEXT = /[^\u0000-\u001f\u007f\ufffd]/;

/** Rough advance for a run whose own width the file did not report. */
const estimatedAdvance = (text: string, fontSize: number) => text.length * fontSize * 0.5;

const BULLET_PATTERN = new RegExp(`^\\s*(?:${NUMBER_MARKER}|[${MARKER_CHARACTERS}])\\s`);

export interface PdfTextRun {
  /** Repainting this line could expose clipped text or leave a second copy. */
  overprinted?: boolean;
  singleLineClip?: 'tight' | 'wide';
  /** Removing text must preserve clipped shows and erase both passes of simulated bold. */
  verifiedRedraw?: boolean;
  /** PDF.js fill samples in source-text order. Empty slots are spaces. */
  sourceInks?: string[];
  text: string;
  fontKey: string;
  fontSize: number;
  u0: number;
  u1: number;
  /** Index into the page's `getTextContent().items`, or -1 for a synthesised space. */
  itemIndex: number;
  /** Character range this run occupies inside its source item's `str`. */
  charStart: number;
  charEnd: number;
  /** Unrotated PDF page-space bounds of the complete source item. */
  sourcePdfRect?: PdfSpaceRect;
  /**
   * Quarter turns of the source item's writing direction in PDF page space, counter-clockwise
   * from upright; absent when upright. A page kept as /Rotate 90 with upright-looking text has 1.
   */
  sourceTurn?: 0 | 1 | 2 | 3;
  /** Complete text of the source item, needed to rewrite it in place on save. */
  sourceText?: string;
  /**
   * Letter spacing the PDF set this run with, in ems of `fontSize`, measured from its drawing
   * operations. Set only where that spacing made PDF.js report a space after every letter and
   * `text` was rebuilt with the real word gaps alone ("B L I S T E R" became "BLISTER").
   */
  tracking?: number;
  /** The run is not visible: drawn invisibly, or covered by an opaque picture drawn later. */
  hidden?: PdfHiddenText;
  /**
   * The slant of the text matrix, as the tangent of its lean to the right (a synthetic italic
   * set as `1 0 0.2 1 Tm` has 0.2), and its horizontal scale against the font size (a heading
   * condensed with `14.2 0 0 15 Tm`, or Tz). Absent when upright and unscaled.
   */
  skew?: number;
  hScale?: number;
  /**
   * Devanagari whose letters were read from the font program rather than the PDF's own text map
   * (see pdfDevanagariRecovery): 'recovered' when every word was proven by shaping it again,
   * 'unproven' when a word could not be.
   */
  devanagariGlyphs?: 'recovered' | 'unproven';
}

/** Why a run cannot be seen: invisible text (render mode 3 or 7), or text under a picture. */
export type PdfHiddenText = 'invisible' | 'covered';

export interface PdfTextLine {
  fixedColumn?: boolean;
  v: number;
  u0: number;
  u1: number;
  fontSize: number;
  runs: PdfTextRun[];
  text: string;
  /** True when a bullet or number sits in its own column to the left of this line. */
  startsListItem?: boolean;
  /** Where the marker of a list item that starts on this line sits. */
  markerU0?: number;
}

export type PdfTextAlign = 'left' | 'center' | 'right' | 'justify';

/**
 * Whether a paragraph reads right to left.
 *
 * PDF.js hands back characters in logical order, so an Arabic or Hebrew paragraph looks like any
 * other string — but an overlay laid out left to right would put the caret at the wrong end of it
 * and reverse what the user sees while typing. Counting strong directional characters is enough:
 * a paragraph is right-to-left when more of them are.
 */
const RTL_STRONG = /[\u0590-\u05ff\u0600-\u06ff\u0700-\u074f\u0780-\u07bf\u08a0-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;
const LTR_STRONG = /[A-Za-z\u00c0-\u024f\u0370-\u058f\u0900-\u109f\u1e00-\u1fff]/;

export const detectTextDirection = (text: string): 'ltr' | 'rtl' => {
  let rtl = 0;
  let ltr = 0;
  for (const character of text) {
    if (RTL_STRONG.test(character)) rtl += 1;
    else if (LTR_STRONG.test(character)) ltr += 1;
  }
  return rtl > ltr ? 'rtl' : 'ltr';
};

export interface PdfTextBlock {
  id: string;
  pageIndex: number;
  angle: number;
  lines: PdfTextLine[];
  /** Lines joined with newlines: exactly what the editable overlay shows. */
  text: string;
  /** Axis-aligned position of the block's first baseline box, in viewport pixels. */
  left: number;
  top: number;
  width: number;
  height: number;
  fontSize: number;
  fontKey: string;
  align: PdfTextAlign;
  /** Reading direction, so the overlay puts the caret at the end the reader expects. */
  direction: 'ltr' | 'rtl';
  /** Median baseline-to-baseline distance in pixels. */
  leading: number;
  ascent: number;
  /** Widest line, in pixels: the width the edited text should keep. */
  measure: number;
  /** Extra left inset when the paragraph's later lines are indented past the first. */
  padLeft: number;
  textIndent: number;
  /**
   * Most of the paragraph cannot be seen: the hidden text layer of a scan (OCR text drawn
   * invisibly, or under the scanned picture). Redrawing it would put visible letters over the
   * picture's own, so the editor must not.
   */
  hiddenText?: PdfHiddenText;
}

export interface PositionedTextSource {
  overprinted?: boolean;
  singleLineClip?: 'tight' | 'wide';
  /** Removing text must preserve clipped shows and erase both passes of simulated bold. */
  verifiedRedraw?: boolean;
  sourceInks?: string[];
  itemIndex: number;
  text: string;
  /** Viewport-space origin of the run's baseline start. */
  x: number;
  y: number;
  /** Rendered advance width in viewport pixels. */
  width: number;
  fontSize: number;
  angle: number;
  fontKey: string;
  blank: boolean;
  /** The PDF ends a line after this run. */
  endsLine: boolean;
  sourcePdfRect?: PdfSpaceRect;
  /** See PdfTextRun.sourceTurn. */
  sourceTurn?: 0 | 1 | 2 | 3;
  /** See PdfTextRun.tracking. */
  tracking?: number;
  /** See PdfTextRun.hidden. */
  hidden?: PdfHiddenText;
  /** See PdfTextRun.skew and PdfTextRun.hScale. */
  skew?: number;
  hScale?: number;
  /** The text as the PDF's own map reads it, where `text` was recovered from the glyphs. */
  sourceText?: string;
  /** See PdfTextRun.devanagariGlyphs. */
  devanagariGlyphs?: 'recovered' | 'unproven';
}

const clamp = (value: number, minimum: number, maximum: number) =>
  Math.max(minimum, Math.min(maximum, value));

const median = (values: number[]) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((first, second) => first - second);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

const toReadingSpace = (x: number, y: number, cos: number, sin: number) => ({
  u: x * cos + y * sin,
  v: -x * sin + y * cos,
});

const toPageSpace = (u: number, v: number, cos: number, sin: number) => ({
  x: u * cos - v * sin,
  y: u * sin + v * cos,
});

const stableId = (parts: Array<string | number>) => {
  let hash = 2166136261;
  const value = parts.join(':');
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
};

/** Quarter turns of a text matrix's writing direction, or undefined when it is not a quarter. */
const quarterTurn = (matrix: number[] | undefined): 0 | 1 | 2 | 3 | undefined => {
  const [a = 0, b = 0] = matrix ?? [];
  if (!(Math.hypot(a, b) > 0)) return undefined;
  const turns = Math.atan2(b, a) / (Math.PI / 2);
  const nearest = Math.round(turns);
  return Math.abs(turns - nearest) < 0.01 ? (((nearest % 4) + 4) % 4) as 0 | 1 | 2 | 3 : undefined;
};

/**
 * Read PDF.js text items into viewport space. `fontSize` comes from the transform's rise vector
 * rather than `item.height`, because only the transform survives scaling and rotation.
 */
export const positionTextItems = (
  items: any[],
  viewportTransform: number[],
  transform: (a: number[], b: number[]) => number[],
  viewportScale: number,
  toPdfRect?: (itemTransform: number[], width: number, height: number) => PdfSpaceRect | undefined,
): PositionedTextSource[] => {
  const positioned: PositionedTextSource[] = [];

  items.forEach((item, itemIndex) => {
    if (typeof item?.str !== 'string') return;
    const matrix = transform(viewportTransform, item.transform);
    const shape = textMatrixShape(item.transform);
    // A slanted text matrix leans its vertical axis; the size is the height across the baseline.
    const fontSize = Math.hypot(matrix[2], matrix[3]) / Math.sqrt(1 + (shape.skew ?? 0) ** 2);
    if (!(fontSize > 0)) return;
    const width = (item.width || 0) * viewportScale;
    const blank = item.str.trim() === '';
    if (blank && width <= 0) return;

    // Some producers put the line break inside the run's own text. It is a line ending, not a
    // character to lay out, so it is taken off here and remembered instead.
    const text = item.str.replace(/[\r\n]+$/, '').replace(/[\r\n]+/g, ' ');

    // Some producers write a text layer that decodes to control characters — a Type 3 font with no
    // usable mapping is the usual cause. Those are not words, and treating them as words fills the
    // page with invisible paragraphs over glyphs nobody can read.
    if (text && !READABLE_TEXT.test(text)) return;

    positioned.push({
      itemIndex,
      text,
      endsLine: Boolean(item.hasEOL) || /[\r\n]$/.test(item.str),
      x: matrix[4],
      y: matrix[5],
      // A reported advance of zero is missing information, not a run of no width. Left as zero it
      // makes every gap look like a column break and shatters the page into one block per glyph.
      width: width > 0 ? width : estimatedAdvance(text, fontSize),
      fontSize,
      angle: Math.atan2(matrix[1], matrix[0]),
      fontKey: item.fontName || '',
      blank,
      sourcePdfRect: toPdfRect?.(item.transform, item.width || 0, item.height || 0),
      // Upright is the default and is left unsaid.
      ...(quarterTurn(item.transform) ? { sourceTurn: quarterTurn(item.transform) } : {}),
      ...shape,
    });
  });

  return positioned;
};

/**
 * The slant and horizontal scale of a text item's matrix (see PdfTextRun.skew). The baseline is
 * the matrix's first axis; the second axis splits into a part across it (the font size) and a part
 * along it (the slant).
 */
export const textMatrixShape = (itemTransform: number[] | undefined): { skew?: number; hScale?: number } => {
  const [a = 0, b = 0, c = 0, d = 0] = itemTransform || [];
  const along = Math.hypot(a, b);
  if (!(along > 0)) return {};
  const across = (a * d - b * c) / along;
  if (!(Math.abs(across) > 0)) return {};
  const skew = ((a * c + b * d) / along) / across;
  const hScale = along / Math.abs(across);
  return {
    ...(Math.abs(skew) > 0.03 && Math.abs(skew) < 1 ? { skew: Math.round(skew * 1000) / 1000 } : {}),
    ...(Math.abs(hScale - 1) > 0.02 && hScale > 0.3 && hScale < 3 ? { hScale: Math.round(hScale * 1000) / 1000 } : {}),
  };
};

interface ProjectedItem {
  source: PositionedTextSource;
  u0: number;
  u1: number;
  v: number;
  fontSize: number;
}

/**
 * Cluster runs onto shared baselines, then walk each baseline left to right inserting the space
 * characters that PDF generators routinely omit and splitting where the gap is wide enough to be
 * a column rather than a word break.
 */
export const assembleLines = (
  items: PositionedTextSource[],
  cos: number,
  sin: number,
): PdfTextLine[] => {
  const projected: ProjectedItem[] = items.map((source) => {
    const point = toReadingSpace(source.x, source.y, cos, sin);
    return {
      source,
      u0: point.u,
      u1: point.u + source.width,
      v: point.v,
      fontSize: source.fontSize,
    };
  });

  projected.sort((first, second) => first.v - second.v || first.u0 - second.u0);

  const clusters: Array<{ v: number; fontSize: number; parts: ProjectedItem[] }> = [];
  projected.forEach((item) => {
    const current = clusters[clusters.length - 1];
    // Measured against the smaller of the two: a 24 pt logotype beside 7 pt text would otherwise
    // open a 10 pt window and pull the whole page header onto one line.
    if (current && Math.abs(item.v - current.v) <= LINE_V_TOLERANCE * Math.min(item.fontSize, current.fontSize)) {
      current.parts.push(item);
      if (item.fontSize > current.fontSize) {
        current.fontSize = item.fontSize;
        current.v = item.v;
      }
      return;
    }
    clusters.push({ v: item.v, fontSize: item.fontSize, parts: [item] });
  });

  const lines: PdfTextLine[] = [];

  clusters.forEach((cluster) => {
    cluster.parts.sort((first, second) => first.u0 - second.u0);
    // Fall back to comparing text items when a pass could not be traced.
    const copies = new Set<ProjectedItem>();
    const repeated = new Set<ProjectedItem>();
    for (let i = 0; i < cluster.parts.length; i++) {
      const first = cluster.parts[i], prior = first.source.text.trim();
      if (!prior || copies.has(first)) continue;
      for (let j = i + 1; j < cluster.parts.length; j++) {
        const part = cluster.parts[j];
        if (part.u0 >= first.u1) break;
        const text = part.source.text.trim();
        if (!text || !(text.startsWith(prior) || prior.startsWith(text))) continue;
        if (Math.abs(first.v - part.v) > COPY_BASELINE * Math.min(first.fontSize, part.fontSize) ||
            Math.min(first.u1, part.u1) - part.u0 <= COPY_OVERLAP * Math.min(first.source.width, part.source.width)) continue;
        const longer = text.length > prior.length ? part : first;
        copies.add(longer === first ? part : first);
        repeated.add(longer);
        if (longer !== first) break;
      }
    }
    let current: PdfTextLine | null = null;
    let previous: ProjectedItem | null = null;
    // Gaps are measured from the last run that actually drew glyphs. PDF.js reports the space
    // between two columns as a single wide blank item, so comparing against the immediately
    // previous run would see no gap at all and weld the columns into one line.
    let lastVisible: ProjectedItem | null = null;

    const flush = () => {
      lastVisible = null;
      if (!current) return;
      while (current.runs.length && current.runs[current.runs.length - 1].text.trim() === '') {
        current.runs.pop();
      }
      if (current.runs.length === 0) {
        current = null;
        return;
      }
      current.text = current.runs.map((run) => run.text).join('');
      current.u1 = Math.max(...current.runs.map((run) => run.u1));
      if (current.text.trim()) lines.push(current);
      current = null;
    };

    cluster.parts.forEach((part) => {
      if (copies.has(part)) return;
      const fontSize = part.fontSize || cluster.fontSize;
      const separation = lastVisible ? part.u0 - lastVisible.u1 : 0;
      // Measured against the smaller face, so one display-size word cannot raise the bar for the
      // ordinary text beside it.
      const gapReference = lastVisible ? Math.min(fontSize, lastVisible.fontSize) : fontSize;
      // Text that changes size mid-line, with any real gap, is a different element on the page
      // rather than the rest of the sentence — a logotype beside a title, a heading beside its
      // body. Size alone is not enough: superscripts and small caps sit flush against their text.
      const sizeRatio = lastVisible
        ? Math.max(fontSize, lastVisible.fontSize) / Math.max(1e-6, Math.min(fontSize, lastVisible.fontSize))
        : 1;
      const changesSize = sizeRatio >= SIZE_CHANGE_SPLIT && separation >= 0.25 * gapReference;

      const cutCell = lastVisible?.source.singleLineClip && lastVisible.source.overprinted;
      if (!current || (lastVisible && !part.source.blank && (cutCell || separation > SPLIT_GAP * gapReference || changesSize))) {
        // flush() drops the blank run that spanned the gap, so the new line starts at real text.
        flush();
        current = { v: cluster.v, u0: part.u0, u1: part.u1, fontSize, runs: [], text: '' };
      }

      const line = current!;
      const lastRun = line.runs[line.runs.length - 1];

      if (previous && !previous.source.blank && separation > SPACE_GAP * gapReference) {
        if (lastRun && !/\s$/.test(lastRun.text) && !/^\s/.test(part.source.text)) {
          line.runs.push({
            text: ' ',
            fontKey: part.source.fontKey,
            fontSize,
            u0: previous.u1,
            u1: part.u0,
            itemIndex: -1,
            charStart: 0,
            charEnd: 0,
          });
        }
      }

      const mergeTarget = line.runs[line.runs.length - 1];
      if (
        mergeTarget
        && mergeTarget.itemIndex === part.source.itemIndex
        && mergeTarget.fontKey === part.source.fontKey
      ) {
        mergeTarget.text += part.source.text;
        mergeTarget.u1 = Math.max(mergeTarget.u1, part.u1);
        mergeTarget.charEnd += part.source.text.length;
      } else {
        line.runs.push({
          text: part.source.text,
          ...(part.source.singleLineClip ? { singleLineClip: part.source.singleLineClip } : {}),
          ...(part.source.verifiedRedraw ? { verifiedRedraw: true } : {}),
          ...(repeated.has(part) || part.source.overprinted ? { overprinted: true } : {}),
          fontKey: part.source.fontKey,
          fontSize,
          u0: part.u0,
          u1: part.u1,
          itemIndex: part.source.itemIndex,
          charStart: 0,
          charEnd: part.source.text.length,
          sourcePdfRect: part.source.sourcePdfRect,
          ...(part.source.sourceInks ? { sourceInks: part.source.sourceInks } : {}),
          ...(part.source.sourceTurn !== undefined ? { sourceTurn: part.source.sourceTurn } : {}),
          // What the PDF's own map reads, which is what the save finds the text object by.
          sourceText: part.source.sourceText ?? part.source.text,
          ...(part.source.tracking !== undefined ? { tracking: part.source.tracking } : {}),
          ...(part.source.hidden ? { hidden: part.source.hidden } : {}),
          ...(part.source.skew !== undefined ? { skew: part.source.skew } : {}),
          ...(part.source.hScale !== undefined ? { hScale: part.source.hScale } : {}),
          ...(part.source.devanagariGlyphs ? { devanagariGlyphs: part.source.devanagariGlyphs } : {}),
        });
      }

      line.u1 = Math.max(line.u1, part.u1);
      previous = part;
      if (!part.source.blank) lastVisible = part;
      // The PDF said the line ends here, which is better evidence than any gap measurement.
      if (part.source.endsLine) {
        flush();
        previous = null;
      }
    });

    flush();
  });

  return lines;
};

/**
 * Split a page's lines into columns before looking for paragraphs.
 *
 * Lines arrive sorted top to bottom, so in a two-column layout they alternate between the columns
 * and a straight sequential walk sees every line as a new paragraph. Each line is therefore chained
 * to the column it actually continues: the one whose last line it sits under and shares horizontal
 * space with. Comparing against that column's most recent line rather than its whole extent is what
 * stops a full-width heading above the columns from welding them back together.
 */
const COLUMN_OVERLAP_RATIO = 0.5;

const groupLinesIntoColumns = (lines: PdfTextLine[]): PdfTextLine[][] => {
  const columns: Array<{ lines: PdfTextLine[]; last: PdfTextLine }> = [];

  lines.forEach((line) => {
    let best: { column: (typeof columns)[number]; ratio: number; gap: number } | null = null;

    columns.forEach((column) => {
      const overlap = Math.min(line.u1, column.last.u1) - Math.max(line.u0, column.last.u0);
      if (overlap <= 0) return;
      const narrower = Math.min(line.u1 - line.u0, column.last.u1 - column.last.u0);
      const ratio = narrower > 0 ? overlap / narrower : 0;
      if (ratio < COLUMN_OVERLAP_RATIO) return;
      const gap = line.v - column.last.v;
      if (gap < 0) return;
      if (!best || ratio > best.ratio + 1e-9 || (Math.abs(ratio - best.ratio) <= 1e-9 && gap < best.gap)) {
        best = { column, ratio, gap };
      }
    });

    if (best) {
      best.column.lines.push(line);
      best.column.last = line;
      return;
    }
    columns.push({ lines: [line], last: line });
  });

  return columns.map((column) => column.lines);
};

/**
 * Split table rows into cells.
 *
 * Columns in a real table are often set only a fraction of an em apart — closer than a wide space
 * in justified prose — so no gap threshold can tell them apart on one line alone. What does give
 * them away is that the same edge comes back on the next row, and the row after that. Boundaries
 * are therefore collected across the whole orientation and only acted on where they recur, which
 * leaves ordinary paragraphs, with their one-off wide spaces, untouched.
 */
const splitLinesAtColumns = (lines: PdfTextLine[]): PdfTextLine[] => {
  const fixedRows = new Set<PdfTextLine>();
  const candidates: Array<{ u: number; line: PdfTextLine; strong: boolean }> = [];

  lines.forEach((line) => {
    const prose = !/_{2,}|\.{3,}|\d.*\s+\d|^\.?\d+\s/.test(line.text)
      && (line.text.match(/\p{L}+/gu)?.length ?? 0) >= 3
      && line.u1 - line.u0 >= 11 * line.fontSize;
    // A single Courier space is wide enough to mimic a column. Two cells
    // or more remain candidates, including in a table made only of words.
    const pitch = line.fontSize * 0.6;
    const fixedPitch = line.runs.length >= 3 && line.runs.every(run =>
      Math.abs(run.u1 - run.u0 - run.text.length * pitch) < 0.05 * pitch);
    line.runs.forEach((run, index) => {
      const next = line.runs[index + 1];
      if (!next || run.text.trim() !== '') return;
      const fontSize = Math.max(run.fontSize, next.fontSize) || line.fontSize;
      // PDF.js may report a nominal space of 0.8 or even 270 pt in a nine-point
      // gap. The painted words on either side are the reliable edges.
      if (!index) return;
      const before = line.runs[index - 1];
      const gap = (next.u0 - before.u1) / fontSize;
      if (gap < (fixedPitch ? 1.15 : COLUMN_CANDIDATE_GAP)) return;
      const cellGap = gap >= 1.19 && /\S\s+\S/.test(before.text) && /\S\s+\S/.test(next.text);
      if (fixedPitch) fixedRows.add(line);
      candidates.push({ u: next.u0, line, strong: !prose || fixedPitch || gap >= 1.6 || cellGap });
    });
  });
  if (candidates.length === 0) return lines;

  // Grouped from the left, each group no wider than the tolerance: not chained, because a form has
  // edges every few points and growing a cluster from its neighbour walks the whole row into one
  // boundary; and not in fixed buckets, which split two edges a point apart when a bucket line
  // fell between them (review N-19).
  const buckets: Array<{ start: number; total: number; count: number; rows: Set<PdfTextLine>; strong: Set<PdfTextLine> }> = [];
  [...candidates].sort((left, right) => left.u - right.u).forEach((candidate) => {
    let bucket = buckets[buckets.length - 1];
    if (!bucket || candidate.u - bucket.start > COLUMN_EDGE_TOLERANCE) {
      bucket = { start: candidate.u, total: 0, count: 0, rows: new Set<PdfTextLine>(), strong: new Set<PdfTextLine>() };
      buckets.push(bucket);
    }
    bucket.total += candidate.u;
    bucket.count += 1;
    bucket.rows.add(candidate.line);
    if (candidate.strong) bucket.strong.add(candidate.line);
  });

  const boundaries = buckets
    // Judge a recurring edge once. A table header and its rows must not
    // disagree just because one row looks more like a sentence.
    .filter((bucket) => bucket.strong.size >= COLUMN_MIN_ROWS)
    .map((bucket) => ({ edge: bucket.total / bucket.count, rows: bucket.rows }));
  if (boundaries.length === 0) return lines;

  return lines.flatMap((line) => {
    const parts: PdfTextLine[] = [];
    let current: PdfTextRun[] = [];

    const flush = () => {
      while (current.length && current[current.length - 1].text.trim() === '') current.pop();
      while (current.length && current[0].text.trim() === '') current.shift();
      if (current.length === 0) return;
      parts.push({
        v: line.v,
        u0: current[0].u0,
        u1: Math.max(...current.map((run) => run.u1)),
        fontSize: line.fontSize,
        runs: current,
        text: current.map((run) => run.text).join(''),
      });
      current = [];
    };

    line.runs.forEach((run, index) => {
      const space = line.runs[index - 1];
      // A boundary found elsewhere must never cut through this row's ink.
      if (space && !space.text.trim() && run.text.trim()
        && index > 1 && run.u0 - line.runs[index - 2].u1 >= COLUMN_CANDIDATE_GAP * Math.max(space.fontSize, run.fontSize)
        && boundaries.some(({ edge, rows }) => rows.has(line) && Math.abs(run.u0 - edge) <= COLUMN_EDGE_TOLERANCE)) flush();
      current.push(run);
    });
    flush();

    if (parts.length > 1 && fixedRows.has(line)) parts.forEach(part => { part.fixedColumn = true; });
    return parts.length > 0 ? parts : [line];
  });
};

/**
 * Give a list item's marker a line of its own.
 *
 * Google Docs draws a bullet in its own font and starts the item's text almost an em later, with
 * only a hairline space between them. Left together, every item of a list read as one paragraph
 * that contained its bullets, and any edit that moved a line then had to redraw a bullet no
 * standard font can draw. Split off, the marker is left alone and each item is its own paragraph.
 */
const splitLeadingMarkers = (lines: PdfTextLine[]): PdfTextLine[] => lines.flatMap((line) => {
  const first = line.runs.findIndex((run) => run.text.trim() !== '');
  if (first < 0 || !LEADING_MARKER_PATTERN.test(line.runs[first].text.trim())) return [line];
  const rest = line.runs.findIndex((run, index) => index > first && run.text.trim() !== '');
  if (rest < 0) return [line];
  const marker = line.runs[first];
  const fontSize = line.runs[rest].fontSize || line.fontSize;
  if (line.runs[rest].u0 - marker.u1 < MARKER_GAP * fontSize) return [line];
  const toLine = (runs: PdfTextRun[]): PdfTextLine => ({
    v: line.v,
    u0: runs[0].u0,
    u1: Math.max(...runs.map((run) => run.u1)),
    fontSize: line.fontSize,
    runs,
    text: runs.map((run) => run.text).join(''),
  });
  return [toLine([marker]), toLine(line.runs.slice(rest))];
});

/**
 * Mark the lines that begin a list item.
 *
 * A properly set list puts its bullets in their own column, so the marker is a separate run and the
 * line's own text starts at the words. Six such items share a left edge and a line pitch, which is
 * exactly what a six-line paragraph looks like — the marker beside them is the only thing that says
 * otherwise, so it is what gets used.
 */
const markListItems = (lines: PdfTextLine[]) => {
  const markers = lines.filter((line) => BULLET_ONLY_PATTERN.test(line.text));
  if (markers.length === 0) return lines;

  // A marker that belongs to an item is not a paragraph of its own: nothing to edit, nothing to
  // find, and never redrawn, so the item's own text is all an edit touches.
  const used = new Set<PdfTextLine>();
  const marked = lines.map((line) => {
    if (BULLET_ONLY_PATTERN.test(line.text)) return line;
    const marker = markers.find((candidate) => (
      Math.abs(candidate.v - line.v) <= 0.42 * Math.max(candidate.fontSize, line.fontSize)
      && candidate.u1 <= line.u0 + 1
      && line.u0 - candidate.u1 <= MARKER_REACH * line.fontSize
    ));
    if (!marker) return line;
    used.add(marker);
    return { ...line, startsListItem: true, markerU0: marker.u0 };
  });
  return marked.filter((line) => !used.has(line));
};

/** Letter spacing, in ems, that sets two lines apart as different elements of the page. */
const LINE_TRACKING_SPLIT = 0.05;

/** The letter spacing of a line's widest tracked run, or 0. */
const lineTracking = (line: PdfTextLine) => line.runs.reduce(
  (best, run) => (run.tracking !== undefined && run.text.length > best.length ? { length: run.text.length, tracking: run.tracking } : best),
  { length: 0, tracking: 0 },
).tracking;

// Stacked amounts and dotted contents entries are independent rows even when the
// baselines and the right edges look exactly like justified text.
const amountRow = /^[-+−(\p{Sc}\s]*\d[\d.,\s]*[%\p{Sc})]?$/u;
const leaderRow = /\.{4,}/;

const linesShareParagraph = (
  previous: PdfTextLine,
  next: PdfTextLine,
  medianLeading: number,
) => {
  const maxFontSize = Math.max(previous.fontSize, next.fontSize);
  if (maxFontSize <= 0) return false;
  if (Math.abs(previous.fontSize - next.fontSize) / maxFontSize > PARA_FONT_SIZE_TOLERANCE) return false;

  const leading = next.v - previous.v;
  if (leading < PARA_LEADING_MIN * maxFontSize || leading > PARA_LEADING_MAX * maxFontSize) return false;

  // A paragraph keeps a steady line pitch. A sudden change of pitch is a new block, even when the
  // absolute pitch is still inside the permitted range.
  if (medianLeading > 0 && Math.abs(leading - medianLeading) > LEADING_CONSISTENCY * medianLeading) return false;

  if (next.u0 > previous.u1 || next.u1 < previous.u0) return false;
  if (BULLET_PATTERN.test(next.text) || next.startsListItem) return false;
  if (leaderRow.test(previous.text) && leaderRow.test(next.text)) return false;
  // Short form prompts have their own rows. Two full-width lines of
  // running text may also end with question marks.
  if (previous.text.trim().endsWith('?') && next.text.trim().endsWith('?')
    && Math.max(previous.u1 - previous.u0, next.u1 - next.u0) < 20 * maxFontSize) return false;
  if (/^\.\d+$/.test(previous.text) && /^\.\d+$/.test(next.text)) return false;
  if (!(previous.fixedColumn && next.fixedColumn) && amountRow.test(previous.text.trim()) && amountRow.test(next.text.trim())
    && /[.,%\p{Sc}]/u.test(previous.text + next.text)) return false;

  // A line set with wide letter spacing is a heading or a label, not the first line of the
  // ordinary text under it: "BLISTERED TOMATO" over its menu description. One paragraph would
  // also have to be redrawn with one letter spacing, which suits neither.
  if (Math.abs(lineTracking(previous) - lineTracking(next)) > LINE_TRACKING_SPLIT) return false;

  // A list item that wraps is indented past its own marker. A line that starts back at the marker's
  // own margin is the next thing on the page, not the rest of the bullet.
  const markerU0 = previous.markerU0 ?? (BULLET_PATTERN.test(previous.text) ? previous.u0 : null);
  if (markerU0 !== null && next.u0 < markerU0 + maxFontSize * 0.5) return false;

  const tolerance = PARA_X_TOLERANCE * maxFontSize;
  const leftAligned = Math.abs(next.u0 - previous.u0) <= tolerance;
  const centreAligned = Math.abs((next.u0 + next.u1) / 2 - (previous.u0 + previous.u1) / 2) <= tolerance;
  const rightAligned = Math.abs(next.u1 - previous.u1) <= tolerance;

  return leftAligned || centreAligned || rightAligned;
};

/**
 * A table border between two lines: a rule below the first line's descenders and above the second
 * line's capitals, reaching across most of where both lines are. Upright text only; `rules` share
 * the lines' viewport space, where y grows downwards.
 */
const ruleBetween = (rules: PageRule[], previous: PdfTextLine, next: PdfTextLine) => {
  if (rules.length === 0) return false;
  // Below descenders and below an underline, which sits a little under the baseline.
  const top = previous.v + previous.fontSize * 0.28;
  const bottom = next.v - next.fontSize * 0.7;
  if (bottom <= top) return false;
  const u0 = Math.max(previous.u0, next.u0);
  const u1 = Math.min(previous.u1, next.u1);
  const span = Math.max(1, u1 - u0);
  return rules.some((rule) => rule.y > top && rule.y < bottom
    && Math.min(rule.x1, u1) - Math.max(rule.x0, u0) >= span * 0.5);
};

/** A gap this wide, in ems, between items drawn apart is not a word space. */
const ROW_ITEM_GAP = 1.2;

/**
 * A row of separate items set one line on its own, a navigation bar ("Overview   Features
 * Control") or a table row whose cells sit close: each item is drawn apart from the next, with a gap
 * no word space reaches. Below the column split, one such gap could be a loose word space; two or
 * more on a line with nothing above or below it to make a paragraph are a row. Each item becomes
 * a paragraph of its own, so an edit to one does not reflow the others into a sentence.
 */
const splitWideRow = (line: PdfTextLine): PdfTextLine[] => {
  // A gap is measured between the inked runs on either side of it: a producer may write one real
  // space and then move the pen, so the space run itself is narrow.
  const breaks = new Set<number>();
  let previousInk = -1;
  line.runs.forEach((run, index) => {
    if (!run.text.trim()) return;
    if (previousInk >= 0 && run.u0 - line.runs[previousInk].u1 >= ROW_ITEM_GAP * (run.fontSize || line.fontSize)) breaks.add(index);
    previousInk = index;
  });
  if (breaks.size < 2) return [line];
  const pieces: PdfTextLine[] = [];
  let runs: PdfTextRun[] = [];
  const finish = () => {
    while (runs.length && !runs[runs.length - 1].text.trim()) runs.pop();
    if (!runs.some((run) => run.text.trim())) return;
    pieces.push({
      ...line,
      ...(pieces.length > 0 ? { startsListItem: undefined, markerU0: undefined } : {}),
      runs,
      u0: runs[0].u0,
      u1: Math.max(...runs.map((run) => run.u1)),
      text: runs.map((run) => run.text).join(''),
    });
  };
  line.runs.forEach((run, index) => {
    if (breaks.has(index)) {
      finish();
      runs = [];
    }
    if (runs.length === 0 && !run.text.trim()) return;
    runs.push(run);
  });
  finish();
  return pieces;
};

/**
 * Text set round a picture keeps one left edge beside it and another below it, while its right
 * edge stays put (or, with the picture on the right, one right edge beside it and a wider one below). Those are two shapes, and one paragraph would be redrawn on one of them: the
 * lines beside the picture moved onto it. Once a paragraph has settled on a left edge, a line that
 * starts somewhere else, and is not centred with the line above, starts a paragraph of its own.
 * A first-line indent or a hanging indent changes the edge only after the first line, which is
 * why a body needs two lines on its edge before a jump counts.
 */
const leftEdgeJumps = (current: PdfTextLine[], next: PdfTextLine) => {
  const body = current.length >= 3 ? current.slice(1) : current;
  if (body.length < 2) return false;
  const size = Math.max(next.fontSize, ...body.map((line) => line.fontSize));
  const edges = body.map((line) => line.u0);
  if (Math.max(...edges) - Math.min(...edges) > size * 0.35) return false;
  // The same picture on the right: justified lines beside it end on one edge, and the first line
  // below it reaches well past that edge. (A paragraph's short last line ends before it instead.)
  const rights = body.map((line) => line.u1);
  // Three lines on one right edge: two ragged lines can end together by chance.
  if (rights.length >= 3 && Math.max(...rights) - Math.min(...rights) <= size * 0.35
    && next.u1 > Math.max(...rights) + size * 2 && Math.abs(next.u0 - body[0].u0) <= size * 0.35) return true;
  if (Math.abs(next.u0 - body[0].u0) <= size * 2) return false;
  if (next.markerU0 !== undefined || next.startsListItem) return false;
  const previous = current[current.length - 1];
  return Math.abs((next.u0 + next.u1) / 2 - (previous.u0 + previous.u1) / 2) > size * 0.6;
};

const detectAlignment = (lines: PdfTextLine[]): PdfTextAlign => {
  if (lines.length < 2) return 'left';
  const fontSize = median(lines.map((line) => line.fontSize)) || 1;
  const spread = (values: number[]) => Math.max(...values) - Math.min(...values);
  const leftSpread = spread(lines.map((line) => line.u0));
  const rightSpread = spread(lines.map((line) => line.u1));
  const centreSpread = spread(lines.map((line) => (line.u0 + line.u1) / 2));
  const tolerance = fontSize * 0.35;
  // A justified paragraph's last line ends where its words do; only the lines before it fill.
  const filledRightSpread = spread(lines.slice(0, -1).map((line) => line.u1));

  // Justified text pins both edges. Every other alignment pins exactly one.
  if (leftSpread <= tolerance && filledRightSpread <= tolerance && lines.length > 2
    && lines[lines.length - 1].u1 <= Math.max(...lines.map((line) => line.u1)) + tolerance) return 'justify';
  if (leftSpread <= tolerance && leftSpread <= centreSpread && leftSpread <= rightSpread) return 'left';
  if (rightSpread <= tolerance && rightSpread < leftSpread) return 'right';
  if (centreSpread <= tolerance && centreSpread < leftSpread) return 'center';
  return 'left';
};

const dominantFontKey = (lines: PdfTextLine[]) => {
  const weights = new Map<string, number>();
  lines.forEach((line) => line.runs.forEach((run) => {
    if (run.itemIndex < 0) return;
    weights.set(run.fontKey, (weights.get(run.fontKey) || 0) + run.text.length);
  }));
  let best = '';
  let bestWeight = -1;
  weights.forEach((weight, key) => {
    if (weight > bestWeight) {
      bestWeight = weight;
      best = key;
    }
  });
  return best;
};

/**
 * Some PDFs draw list markers as paths, leaving only a narrow column of short labels in the text
 * layer. A repeated run of those rows is stronger evidence than any single short line (which may
 * simply end a paragraph). Require contrasting nearby geometry as well, so narrow prose and short
 * final lines do not become lists merely because of their word count.
 */
const shortRowParagraphBoundaries = (lines: PdfTextLine[]): Set<PdfTextLine> => {
  const boundaries = new Set<PdfTextLine>();
  const isShortRow = (line: PdfTextLine) => (
    line.text.trim().split(/\s+/).length <= 2
    && line.u1 - line.u0 <= line.fontSize * 3
  );

  let start = 0;
  while (start < lines.length) {
    const first = lines[start];
    if (!isShortRow(first)) {
      start += 1;
      continue;
    }
    const fontKey = dominantFontKey([first]);
    let end = start + 1;
    while (end < lines.length) {
      const next = lines[end];
      if (
        !isShortRow(next)
        || Math.abs(next.u0 - first.u0) > first.fontSize * 0.35
        || dominantFontKey([next]) !== fontKey
        || !linesShareParagraph(lines[end - 1], next, end > start + 1 ? lines[start + 1].v - first.v : 0)
      ) break;
      end += 1;
    }

    if (end - start >= 3) {
      const rowWidth = Math.max(...lines.slice(start, end).map(line => line.u1 - line.u0));
      const widerNeighbor = (neighbor: PdfTextLine | undefined, row: PdfTextLine) => (
        neighbor
        && neighbor.u1 - neighbor.u0 >= rowWidth * 2.5
        && Math.abs(neighbor.v - row.v) <= PARA_LEADING_MAX * Math.max(row.fontSize, neighbor.fontSize)
      );
      const before = lines[start - 1];
      const after = lines[end];
      const wideBefore = widerNeighbor(before, first);
      const wideAfter = widerNeighbor(after, lines[end - 1]);
      const changesColumnOrFont = (neighbor: PdfTextLine) => (
        Math.abs(neighbor.u0 - first.u0) > first.fontSize * 0.5
        || dominantFontKey([neighbor]) !== fontKey
      );
      if (
        (wideBefore && wideAfter)
        || (wideBefore && changesColumnOrFont(before))
        || (wideAfter && changesColumnOrFont(after))
      ) {
        // Start each label independently, and keep the following prose out of the last label.
        lines.slice(start, Math.min(end + 1, lines.length)).forEach(line => boundaries.add(line));
      }
    }
    start = end;
  }
  return boundaries;
};

const createBlock = (
  lines: PdfTextLine[],
  pageIndex: number,
  angle: number,
  cos: number,
  sin: number,
): PdfTextBlock => {
  const uMin = Math.min(...lines.map((line) => line.u0));
  const uMax = Math.max(...lines.map((line) => line.u1));
  const fontSize = median(lines.map((line) => line.fontSize)) || lines[0].fontSize;
  const ascent = fontSize * BLOCK_ASCENT;
  const leadingValues = lines.slice(1).map((line, index) => line.v - lines[index].v);
  const leading = leadingValues.length ? median(leadingValues) : fontSize * 1.2;
  const vTop = lines[0].v - ascent;
  const vBottom = lines[lines.length - 1].v + lines[lines.length - 1].fontSize * BLOCK_DESCENT;
  const topLeft = toPageSpace(uMin, vTop, cos, sin);
  const firstLineIndent = lines[0].u0 - uMin;
  // Only lines after the first define the paragraph's own left edge, so a hanging or first-line
  // indent survives editing instead of collapsing to the widest line's margin.
  const bodyIndent = lines.length > 1 ? Math.min(...lines.slice(1).map((line) => line.u0)) - uMin : 0;
  const hiddenText = dominantHiddenText(lines);

  return {
    ...(hiddenText ? { hiddenText } : {}),
    id: `block-${pageIndex}-${stableId([
      Math.round(uMin * 100),
      Math.round(vTop * 100),
      Math.round(uMax * 100),
      lines.length,
      lines[0].text,
    ])}`,
    pageIndex,
    angle,
    lines,
    text: lines.map((line) => line.text).join('\n'),
    left: topLeft.x,
    top: topLeft.y,
    width: Math.max(1, uMax - uMin),
    height: Math.max(1, vBottom - vTop),
    fontSize,
    fontKey: dominantFontKey(lines),
    align: detectAlignment(lines),
    direction: detectTextDirection(lines.map((line) => line.text).join(' ')),
    leading,
    ascent,
    measure: Math.max(1, uMax - uMin),
    padLeft: Math.max(0, bodyIndent),
    // Clamped to the paragraph's own measure. Reading space runs backwards for a rotated block, so
    // clamping against a raw coordinate would floor the indent at the block's width instead.
    textIndent: clamp(firstLineIndent - Math.max(0, bodyIndent), -(uMax - uMin), uMax - uMin),
  };
};

/** Manual boundaries only rearrange original lines. A source run must never be
 * duplicated across two editable blocks or reconstructed from the displayed string. */
export const paragraphBoundaryOptions = (blocks: PdfTextBlock[], current: PdfTextBlock) => {
  if (current.angle !== 0 || current.hiddenText || current.direction !== 'ltr') return {};
  const rebuild = (lines: PdfTextLine[]) => {
    const block = createBlock(lines, current.pageIndex, 0, 1, 0);
    if (lines.length === 1 && (current.align === 'center' || current.align === 'right')) block.align = current.align;
    return block;
  };
  const split = current.lines.length > 1
    ? [rebuild(current.lines.slice(0, -1)), rebuild(current.lines.slice(-1))] : undefined;
  const bottom = current.lines.at(-1)!.v;
  const below = blocks.filter(block => block !== current && block.pageIndex === current.pageIndex
    && block.lines[0].v > bottom && block.left < current.left + current.width
    && block.left + block.width > current.left).sort((a, b) => a.top - b.top)[0];
  if (!below || below.hiddenText || below.angle !== 0 || below.direction !== 'ltr'
    || Math.abs(below.left - current.left) > current.fontSize
    || Math.abs(below.fontSize - current.fontSize) > 0.15 * current.fontSize
    || below.lines[0].v - bottom > 3 * current.fontSize || below.lines[0].v - bottom < 0.8 * current.fontSize
    || below.lines[0].startsListItem) return { split };
  const merged = rebuild([...current.lines, ...below.lines]);
  const overlaps = blocks.some(b => b !== current && b !== below && b.pageIndex === current.pageIndex
    && b.left < merged.left + merged.width && b.left + b.width > merged.left
    && b.top + b.height > merged.top && b.top < merged.top + merged.height);
  return { split, join: overlaps ? undefined : { below, merged } };
};

/**
 * Group same-orientation runs into paragraphs. Items are bucketed by baseline angle first so a
 * rotated caption never merges with the body text that happens to sit beside it.
 */
export const buildTextBlocks = (
  items: PositionedTextSource[],
  pageIndex: number,
  /** Horizontal rules in the items' own (viewport) space, which no paragraph crosses. */
  rules: PageRule[] = [],
  /** The page's width in the same space, so a title centred on the page reads as centred. */
  pageWidth?: number,
): PdfTextBlock[] => {
  const usable = items.filter((item) => item.text.trim() !== '' || item.width > 0);
  if (usable.length === 0) return [];

  const orientationGroups: Array<{ angle: number; items: PositionedTextSource[] }> = [];
  usable.forEach((item) => {
    const group = orientationGroups.find(
      (candidate) => Math.abs(candidate.angle - item.angle) <= ANGLE_TOLERANCE,
    );
    if (group) {
      group.items.push(item);
      return;
    }
    orientationGroups.push({ angle: item.angle, items: [item] });
  });

  const blocks: PdfTextBlock[] = [];

  orientationGroups.forEach((group) => {
    const angle = group.items.reduce((total, item) => total + item.angle, 0) / group.items.length;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const lines = markListItems(splitLeadingMarkers(splitLinesAtColumns(assembleLines(group.items, cos, sin))));
    if (lines.length === 0) return;

    lines.sort((first, second) => first.v - second.v || first.u0 - second.u0);
    const groupStart = blocks.length;

    groupLinesIntoColumns(lines).forEach((columnLines) => {
      const shortRowBoundaries = shortRowParagraphBoundaries(columnLines);
      let current: PdfTextLine[] = [];
      let currentLeading = 0;

      const flush = () => {
        if (current.length === 0) return;
        // A column of table cells, one line each with a rule under every one, is that many cells.
        // Where only some gaps are ruled (a cell whose text wraps) the rows stay one paragraph,
        // whose uneven pitch already keeps them from being reflowed.
        const everyRowRuled = current.length > 1 && Math.abs(angle) <= ANGLE_TOLERANCE
          && current.slice(1).every((line, index) => ruleBetween(rules, current[index], line));
        const pieces = current.length === 1 ? splitWideRow(current[0]) : everyRowRuled ? current : [current[0]];
        if (pieces.length > 1) pieces.forEach((piece) => blocks.push(createBlock([piece], pageIndex, angle, cos, sin)));
        else blocks.push(createBlock(current, pageIndex, angle, cos, sin));
        current = [];
        currentLeading = 0;
      };

      columnLines.forEach((line) => {
        if (current.length === 0) {
          current = [line];
          return;
        }
        const previous = current[current.length - 1];
        // A protected line must not disable the editable lines beside it.
        const protectedLine = (row: PdfTextLine) => row.runs.some(run => run.overprinted);
        // Separate one-line clips can be separate cells, even when
        // both lines fill the same column. Never reflow across them.
        // A tight clip alone can also mean a truncated line. A wide
        // clip beside normal prose may just be a highlighted phrase.
        const clipped = (row: PdfTextLine) => row.runs.some(run => run.singleLineClip);
        const tight = (row: PdfTextLine) => row.runs.some(run => run.singleLineClip === 'tight');
        if ((clipped(previous) && clipped(line)) || tight(previous) || tight(line)
          || protectedLine(previous) !== protectedLine(line)) {
          flush();
          current = [line];
          return;
        }
        if (shortRowBoundaries.has(line) || !linesShareParagraph(previous, line, currentLeading)
          || leftEdgeJumps(current, line)) {
          // A block's first gap sets its pitch, so a heading set a little apart would keep the
          // first line of the paragraph under it and cut that line off from the rest. When a
          // two-line block breaks on pitch alone and the new gap is the tighter one, the first
          // gap was the boundary.
          if (current.length === 2 && !shortRowBoundaries.has(line)
            && line.v - previous.v < currentLeading && linesShareParagraph(previous, line, 0)) {
            current = [current[0]];
            flush();
            current = [previous, line];
            currentLeading = line.v - previous.v;
            return;
          }
          flush();
          current = [line];
          return;
        }
        current.push(line);
        const leadings = current.slice(1).map((entry, index) => entry.v - current[index].v);
        currentLeading = median(leadings);
      });

      flush();
    });
    inferSingleLineAlignment(blocks.slice(groupStart), Math.abs(angle) <= ANGLE_TOLERANCE ? pageWidth : undefined);
  });

  return blocks.sort((first, second) => first.top - second.top || first.left - second.left);
};

/**
 * One line cannot show its own alignment: its left, centre and right edges all agree with
 * themselves. A heading, a title or a menu item is still set centred or flush right, and an edit
 * that makes it longer has to grow from the right edge. The page tells: a line whose centre sits
 * on the centre of the text around it (the column, or the page's whole text area) is centred; one
 * whose right edge sits on that text's right edge, well in from its left, is flush right. Lines of
 * other paragraphs stacked on the same centre or right edge say the same.
 *
 * Exported for tests; `buildTextBlocks` applies it to every orientation group.
 */
export const inferSingleLineAlignment = (blocks: PdfTextBlock[], pageWidth?: number) => {
  const allLines = blocks.flatMap((block) => block.lines);
  if (allLines.length < 2) return;
  // Only the alignments the lines themselves showed count as evidence; decisions made here wait.
  const areaU0 = Math.min(...allLines.map((line) => line.u0));
  const areaU1 = Math.max(...allLines.map((line) => line.u1));
  const decided = new Map<PdfTextBlock, PdfTextAlign>();

  blocks.forEach((block) => {
    // Two lines cannot show justification either: the first line fills the measure, as a left
    // aligned one may. A justified paragraph nearby with the same two edges settles it.
    if (block.lines.length === 2 && block.align === 'left' && block.direction !== 'rtl') {
      const [first, last] = block.lines;
      const size = first.fontSize || 1;
      const tolerance = size * 0.35;
      const justifiedBeside = last.u1 < first.u1 - size && blocks.some((other) => other !== block
        && other.align === 'justify'
        && Math.abs(other.lines[0].v - first.v) <= size * 40
        && Math.abs(Math.min(...other.lines.map((line) => line.u0)) - Math.min(first.u0, last.u0)) <= tolerance
        && Math.abs(Math.max(...other.lines.map((line) => line.u1)) - first.u1) <= tolerance);
      if (justifiedBeside) decided.set(block, 'justify');
      return;
    }
    if (block.lines.length !== 1 || block.direction === 'rtl') return;
    const line = block.lines[0];
    const size = line.fontSize || 1;
    // A line that starts on the page's left text margin is aligned on it, whatever else lines up.
    if (line.u0 - areaU0 <= size * 0.5) return;
    const width = line.u1 - line.u0;
    const centre = (line.u0 + line.u1) / 2;
    const tolerance = Math.max(size * 0.6, 2);
    // A line about as wide as its reference fills it: left, centre and right all fit, and the
    // left edge is the one a reader anchors to.
    const fits = (u0: number, u1: number) => u1 - u0 >= width + 2 * size;
    const centredIn = (u0: number, u1: number) => fits(u0, u1)
      && Math.abs(centre - (u0 + u1) / 2) <= tolerance && line.u0 - u0 >= size;
    const rightIn = (u0: number, u1: number) => fits(u0, u1)
      && Math.abs(line.u1 - u1) <= tolerance && line.u0 - u0 >= 2 * size;

    // The column: other text under or over this line, within a screenful of it.
    const column = allLines.filter((other) => other !== line
      && Math.abs(other.v - line.v) <= size * 20
      && other.u0 < line.u1 && other.u1 > line.u0);
    const columnU0 = column.length >= 2 ? Math.min(...column.map((other) => other.u0)) : NaN;
    const columnU1 = column.length >= 2 ? Math.max(...column.map((other) => other.u1)) : NaN;

    // Paragraphs next to this one that share its centre or its right edge while starting
    // somewhere else: a centred menu or a stack of right-aligned address lines.
    const near = blocks.filter((other) => other !== block && other.lines.some((otherLine) => (
      Math.abs(otherLine.v - line.v) <= Math.max(size, otherLine.fontSize) * 4
    )));
    const sharesCentre = near.some((other) => other.lines.some((otherLine) => (
      (other.align === 'center' || other.lines.length === 1)
      && Math.abs((otherLine.u0 + otherLine.u1) / 2 - centre) <= tolerance
      && Math.abs(otherLine.u0 - line.u0) > size && Math.abs(otherLine.u1 - line.u1) > size
      && Math.abs(otherLine.v - line.v) <= Math.max(size, otherLine.fontSize) * 4
    )));
    const sharesRight = near.some((other) => other.lines.some((otherLine) => (
      (other.align === 'right' || other.lines.length === 1)
      && Math.abs(otherLine.u1 - line.u1) <= tolerance
      && Math.abs(otherLine.u0 - line.u0) > 2 * size
      && Math.abs(otherLine.v - line.v) <= Math.max(size, otherLine.fontSize) * 4
    )));

    // The page itself, for a cover or a title page whose other text is off to one side.
    const onPage = pageWidth !== undefined && pageWidth > 0 && centredIn(0, pageWidth);
    if (centredIn(columnU0, columnU1) || centredIn(areaU0, areaU1) || onPage || sharesCentre) decided.set(block, 'center');
    // A solitary label can be the rightmost text on a cover. It cannot be evidence
    // for its own right alignment. Look for a shared or mirrored margin.
    else if (rightIn(columnU0, columnU1) || sharesRight || (rightIn(areaU0, areaU1)
      && ((pageWidth && Math.abs(pageWidth - line.u1 - areaU0) <= tolerance)
        || allLines.some(other => other !== line && Math.abs(other.u1 - line.u1) <= tolerance)))) decided.set(block, 'right');
  });
  decided.forEach((align, block) => { block.align = align; });
};

/** The reason most of a paragraph's characters are hidden for, when more than half are. */
const dominantHiddenText = (lines: PdfTextLine[]): PdfHiddenText | undefined => {
  let total = 0;
  const hidden = new Map<PdfHiddenText, number>();
  lines.forEach((line) => line.runs.forEach((run) => {
    const length = run.text.replace(/\s+/g, '').length;
    total += length;
    if (run.hidden) hidden.set(run.hidden, (hidden.get(run.hidden) ?? 0) + length);
  }));
  const [reason, count] = [...hidden.entries()].sort((first, second) => second[1] - first[1])[0] ?? [];
  return reason && count * 2 > total ? reason : undefined;
};

/*
 * What a page's drawing operations say about its text.
 *
 * PDF.js's text layer loses two facts the editor needs. It writes a space wherever two letters sit
 * more than about a tenth of an em apart, so a heading set with wide letter spacing arrives as
 * "B L I S T E R E D T O M A T O", its real word gap no different from the gaps between letters.
 * And it reports text whether or not anyone can see it, so the hidden text layer of a scan looks
 * like any paragraph, and redrawing it puts new letters over the scanned ones.
 *
 * Both are recovered from PDF.js's operator list (`page.getOperatorList()`), which keeps every
 * glyph with its own advance, the real space characters and the spacing operators, the render
 * mode, and every picture in drawing order. Everything below is pure so it can be tested without
 * a browser; pdfBlockExtraction supplies the operator list.
 */

type Matrix = [number, number, number, number, number, number];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** The matrix that applies `inner` first and then `outer`, as PDF.js's Util.transform does. */
const multiply = (outer: Matrix, inner: Matrix): Matrix => [
  outer[0] * inner[0] + outer[2] * inner[1],
  outer[1] * inner[0] + outer[3] * inner[1],
  outer[0] * inner[2] + outer[2] * inner[3],
  outer[1] * inner[2] + outer[3] * inner[3],
  outer[0] * inner[4] + outer[2] * inner[5] + outer[4],
  outer[1] * inner[4] + outer[3] * inner[5] + outer[5],
];

const applyMatrix = (matrix: Matrix, x: number, y: number): [number, number] => [
  matrix[0] * x + matrix[2] * y + matrix[4],
  matrix[1] * x + matrix[3] * y + matrix[5],
];

const asMatrix = (value: unknown): Matrix | null => {
  const source = value as ArrayLike<number> | null | undefined;
  if (!source || typeof source.length !== 'number' || source.length < 6) return null;
  const matrix = Array.from({ length: 6 }, (_, index) => Number(source[index])) as Matrix;
  return matrix.every(Number.isFinite) ? matrix : null;
};

export interface TextStroke {
  opacity: number;
  cap: number;
  join: number;
  miter: number;
  dash: number[];
  phase: number;
}

/** One glyph as the page draws it, in PDF user space (the space of `sourcePdfRect`). */
export interface DrawnGlyph {
  /** PDF.js fill, composited on the cell or white for matching inks on save. */
  ink?: string;
  unicode: string;
  /** A space character the PDF really contains, as opposed to a gap made by positioning. */
  space: boolean;
  /** Index of the drawing operation, which orders it against pictures. */
  op: number;
  /** Baseline start, and where its own advance alone would end. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** The font size in user space, and the baseline direction. */
  em: number;
  dx: number;
  dy: number;
  invisible: boolean;
  /** The code the PDF draws it with (a CID for a composite font), its font, and its width in thousandths of an em. */
  code?: number;
  font?: string;
  width?: number;
  /** Only requested by the content-stream editor. */
  advance?: number;
  unsupported?: boolean;
  renderMode?: number;
  clipping?: 'mask' | 'masked' | 'edge';
  inLayer?: boolean;
  singleLineClip?: 'tight' | 'wide';
  /** Keep the reason so covered text and an edge cut can be handled separately. */
  clipped?: 'outside' | 'panel' | 'layer';
  partner?: number;
  pass?: 'copy' | 'base' | 'unsafe';
  stroke?: string;
  strokeWidth?: number;
  rawFill?: string;
  strokeStyle?: TextStroke;
  boldStroke?: number;
}

/**
 * An opaque picture, axis-aligned on the page: no soft mask or mask of its own, painted with
 * normal compositing at full opacity.
 */
export interface DrawnImage {
  op: number;
  rect: PdfSpaceRect;
}

// PDF.js DrawOPS encodes a path as commands followed by coordinates.
// Accept both an explicit close and a fourth edge back to the origin.
function rectangularPath(path?: ArrayLike<number>) {
  if (!path || path[0] !== 0 || path[3] !== 1 || path[6] !== 1 || path[9] !== 1) return false;
  if (path.length !== 12 && !(path.length === 13 && path[12] === 4) &&
    !((path.length === 15 || path.length === 16) && path[12] === 1 && path[13] === path[1] && path[14] === path[2])) return false;
  return (path[1] === path[4] && path[5] === path[8] && path[7] === path[10] && path[11] === path[2])
    || (path[2] === path[5] && path[4] === path[7] && path[8] === path[11] && path[10] === path[1]);
}

// A clip only needs one winding test when no edge crosses the letter.
// Subdivide Bézier curves. A short piece's control box bounds the
// error of using its chord for the winding test. Refuse along that edge.
const MAX_CLIP_COORDINATES = 12_000;
const MAX_CLIP_EDGES = 4096;
const CLIP_SEGMENT_PT = 3;
const MAX_CURVE_DEPTH = 9;
function clipTest(path: ArrayLike<number> | undefined, matrix: Matrix, evenOdd: boolean) {
  const uncertain = () => 'edge' as const;
  if (!path?.length || path.length > MAX_CLIP_COORDINATES) return uncertain;
  type Point = [number, number];
  const edges: { a: Point; b: Point; bounds: PdfSpaceRect; curve: boolean }[] = [];
  let first: Point | undefined, last: Point | undefined;
  const line = (end: Point, controls: Point[] = []) => {
    if (last) {
      const xs = [last[0], end[0], ...controls.map(p => p[0])];
      const ys = [last[1], end[1], ...controls.map(p => p[1])];
      edges.push({ a: last, b: end, curve: !!controls.length, bounds: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] });
    }
    last = end;
  };
  const curve = (points: Point[], depth: number) => {
    if (edges.length > MAX_CLIP_EDGES) return;
    const [x, y] = points[0];
    if (depth >= MAX_CURVE_DEPTH || points.every(([u, v]) => Math.max(Math.abs(x - u), Math.abs(y - v)) <= CLIP_SEGMENT_PT)) {
      line(points.at(-1)!, points.slice(1, -1));
      return;
    }
    // De Casteljau subdivision works for quadratic and cubic curves.
    const left = [points[0]], right = [points.at(-1)!];
    while (points.length > 1) {
      points = points.slice(1).map(([u, v], n) => [(u + points[n][0]) / 2, (v + points[n][1]) / 2]);
      left.push(points[0]);
      right.unshift(points.at(-1)!);
    }
    curve(left, depth + 1);
    curve(right, depth + 1);
  };
  let i = 0;
  const point = () => applyMatrix(matrix, path[i++], path[i++]);
  while (i < path.length) {
    const command = path[i++];
    if (command === 0 || command === 4) {
      if (first) line(first);
      first = last = command === 0 ? point() : undefined;
    } else if (last && command >= 1 && command <= 3) {
      const controls = command === 2 ? [point(), point()] : command === 3 ? [point()] : [];
      if (controls.length) curve([last, ...controls, point()], 0);
      else line(point());
      if (edges.length > MAX_CLIP_EDGES) return uncertain;
    } else return uncertain;
  }
  if (first) line(first);
  if (!edges.length || edges.some(e => !e.bounds.every(Number.isFinite))) return uncertain;
  return ([l, b, r, t]: PdfSpaceRect) => {
    let winding = 0;
    for (const { a: [x, y], b: [u, v], bounds, curve } of edges) {
      if (bounds[2] < l || bounds[3] < b || bounds[1] > t) continue;
      if (bounds[0] <= r) {
        // A sloping straight edge can have a large bounding box. Only
        // stop if its segment actually passes through the letter box.
        if (curve) return 'edge' as const;
        const side = (a: number, b: number) => (a - x) * (v - y) - (b - y) * (u - x);
        const signs = [side(l, b), side(l, t), side(r, b), side(r, t)];
        if (Math.min(...signs) <= 0 && Math.max(...signs) >= 0) return 'edge' as const;
      }
      if ((y > b) !== (v > b) && x + (b - y) * (u - x) / (v - y) > l) winding += v > y ? 1 : -1;
    }
    return (evenOdd ? winding % 2 : winding) ? 'inside' as const : 'outside' as const;
  };
}

// Keep each outline separate. One PDF fill can contain several lines of
// lettering, a checkbox ring, or a whole table of independent rectangles.
function collectContours(out: PaintedContour[], path: ArrayLike<number>, matrix: Matrix, op: number, stroke: boolean) {
  for (let i = 0; i < path.length;) {
    if (path[i++] !== 0) return;
    const start = i - 1;
    let [l, b] = applyMatrix(matrix, path[i++], path[i++]);
    let r = l, t = b, edges = 0;
    while (i < path.length && path[i] !== 0 && path[i] !== 4) {
      const command = path[i++];
      const count = command === 1 ? 1 : command === 2 ? 3 : command === 3 ? 2 : 0;
      if (!count) return;
      for (let point = 0; point < count; point++) {
        const [x, y] = applyMatrix(matrix, path[i++], path[i++]);
        l = Math.min(l, x); b = Math.min(b, y);
        r = Math.max(r, x); t = Math.max(t, y);
      }
      edges++;
    }
    if (path[i] === 4) i++;
    const curved = i - start > 4 + edges * 3;
    if (edges >= 5 || (curved && edges >= 3)) out.push({ rect: [l, b, r, t], op, edges, stroke });
  }
}

// Horizontal and vertical distances are in ems. At larger offsets these are
// normally independent labels. Only a very small nudge simulates weight.
const ROW_HEIGHT = 8; // Spatial index bucket, in page points.
const SAME_ORIGIN = 0.01; // Rounding of coincident PDF coordinates, in points.
const SIZE_TOLERANCE = 0.1; // Fractional difference in size for a shadow.
const ADJACENT_ADVANCE = 0.8; // Beyond this, repeated narrow letters are neighbours.
const EXACT_STRIKE = 0.001; // Smaller offsets must not add a hairline.
const SHADOW_REACH = 0.33;
const DOUBLE_STRIKE_REACH = 0.03;
const COPY_OVERLAP = 0.75; // Minimum shared width for two untraced text items.
const COPY_BASELINE = 0.25; // Maximum baseline difference for that fallback.
export const INK_CENTRE = 0.32; // Fraction of one em above the baseline, inside the x-height.

// Compare actual painted letters, including a stroke split into its own
// text show. Keep both passes in the operator list for verified removal.
function identifyPasses(glyphs: DrawnGlyph[]) {
  const rows = new Map<number, number[]>();
  const counts = new Map<number, number>();
  const candidates = new Map<number, [number, number][]>();
  for (const [index, g] of glyphs.entries()) {
    if (g.space || g.clipped || g.invisible || !READABLE_TEXT.test(g.unicode) ||
        !(g.em > 0 && g.em <= 10000) || !(Math.abs(g.y0) < 1e8)) continue;
    if (g.renderMode === 2 && g.ink && g.rawFill === g.stroke) g.boldStroke = g.strokeWidth;
    counts.set(g.op, (counts.get(g.op) ?? 0) + 1);
    const row = Math.floor(g.y0 / ROW_HEIGHT);
    const reach = g.em * SHADOW_REACH;
    let found = 0;
    for (let j = Math.floor((g.y0 - reach) / ROW_HEIGHT); j <= Math.floor((g.y0 + reach) / ROW_HEIGHT); j++) {
      for (const previous of rows.get(j) ?? []) {
        const h = glyphs[previous];
        if (h.op === g.op || Math.abs(g.x0 - h.x0) > reach || Math.abs(g.y0 - h.y0) > reach ||
            Math.abs(g.em - h.em) > g.em * SIZE_TOLERANCE || g.unicode.toLowerCase() !== h.unicode.toLowerCase()) continue;
        // Two narrow letters on a normal baseline can be close together.
        if (Math.abs(g.y0 - h.y0) < SAME_ORIGIN && Math.abs(g.x0 - h.x0) >=
            ADJACENT_ADVANCE * Math.min(Math.abs(g.x1 - g.x0), Math.abs(h.x1 - h.x0))) continue;
        if (!candidates.has(g.op)) candidates.set(g.op, []);
        candidates.get(g.op)!.push([previous, index]);
        // Two earlier copies already prove an ambiguous stack.
        if (++found === 2) break;
      }
      if (found === 2) break;
    }
    if (!rows.has(row)) rows.set(row, []);
    rows.get(row)!.push(index);
  }
  for (const matches of candidates.values()) {
    for (const [i, j] of matches) {
      const a = glyphs[i], b = glyphs[j];
      const first = counts.get(a.op)!, second = counts.get(b.op)!;
      if (matches.length < 2 && first > 1 && second > 1) continue;
      const [base, copy] = a.renderMode === 1 ? [b, a] : [a, b];
      const distance = Math.hypot(a.x0 - b.x0, a.y0 - b.y0);
      const stroke = copy.renderMode === 1 && copy.stroke === base.rawFill && distance < SAME_ORIGIN
        ? copy.strokeWidth : undefined;
      const double = copy.renderMode === 0 && copy.ink === base.ink && first === second &&
        matches.length === second && distance <= base.em * DOUBLE_STRIKE_REACH;
      if (base.renderMode === 0 && base.ink && !a.pass && !b.pass && a.font === b.font &&
          a.unicode === b.unicode && Math.abs(a.em - b.em) < SAME_ORIGIN && (stroke !== undefined || double)) {
        base.pass = 'base';
        copy.pass = 'copy';
        a.partner = j;
        b.partner = i;
        // A zero-width PDF stroke is a visible hairline. Exact repeats need fill only.
        if (stroke !== undefined) base.strokeStyle = copy.strokeStyle;
        base.boldStroke = stroke ?? (distance > EXACT_STRIKE ? distance : undefined);
      } else a.pass = b.pass = 'unsafe';
    }
  }
}

interface PaintedContour { rect: PdfSpaceRect; op: number; edges: number; stroke?: boolean }
const MIN_OUTLINE_HEIGHT = 0.18; // Ignore underlines and fine rules.
const MAX_LETTER_HEIGHT = 1.6; // Allow a larger shadow behind a letter.

// Relative to type size, except for edge and glyph counts.
const CENTRE_MARGIN = 0.05, CENTRE_OFFSET = 1 / 3;
const TRACE_TOLERANCE = 0.1, MIN_CAP = 0.55, MAX_CAP = 0.9;
const MIN_CORNER_EDGES = 5, MAX_CORNER_EDGES = 6, CORNER_WIDTH = 0.8; // A single outlined L.
const CONNECTED_EDGES = 9, DESCENDER = 0.16, MIN_CONNECTED = 3;

// A background is weak evidence. Require outlines centred on separate
// letters, or a connected silhouette tightly following the printed line.
export function outlinedLetters(contours: PaintedContour[], letters: DrawnGlyph[]) {
  const hits = new Set<DrawnGlyph>();
  const visible = letters.filter(g => !g.space && !g.clipped && !g.invisible && g.pass !== 'copy');
  for (const { rect: [l, b, r, t], edges, op, stroke } of contours) {
    let covered = 0;
    for (const g of visible) {
      const x = (g.x0 + g.x1) / 2, y = g.y0 + g.em * INK_CENTRE;
      if (x < l - CENTRE_MARGIN * g.em || x > r + CENTRE_MARGIN * g.em || y < b || y > t || t - b < g.em * MIN_OUTLINE_HEIGHT ||
          t - b > g.em * MAX_LETTER_HEIGHT) continue;
      if (r - l <= g.em && Math.abs(x - (l + r) / 2) <= g.em * CENTRE_OFFSET) {
        // A single stroked contour can trace just one letter. Require
        // close agreement with both sides, the baseline and cap height.
        if (stroke && Math.abs(l - g.x0) < g.em * TRACE_TOLERANCE && Math.abs(r - g.x1) < g.em * TRACE_TOLERANCE &&
            Math.abs(b - g.y0) < g.em * TRACE_TOLERANCE && t - g.y0 >= MIN_CAP * g.em && t - g.y0 <= MAX_CAP * g.em) return true;
        if (visible.length === 1 && edges >= MIN_CORNER_EDGES && edges <= MAX_CORNER_EDGES && r - l <= g.em * CORNER_WIDTH) return true;
        hits.add(g);
        if (hits.size >= 2) return true;
        break;
      }
      // A padded chip, arrow or highlight extends well below the baseline.
      if (edges >= CONNECTED_EDGES && b >= g.y0 - DESCENDER * g.em && t <= g.y0 + g.em &&
          (op > g.op || t - b <= MAX_CAP * g.em) && ++covered >= MIN_CONNECTED) return true;
    }
  }
  return false;
}

export interface PageDrawing {
  glyphs: DrawnGlyph[];
  images: DrawnImage[];
  /**
   * Where the page itself, outside any form, strokes text (render modes 1, 2, 5 and 6, as fake
   * bold is drawn): the font size, the scale of the text matrix with the CTM, and the CTM's own
   * scale (square roots of determinants). See PageTextBlocks.strokedText for why the save needs it.
   */
  strokedText?: StrokedTextScale[];
  /**
   * Horizontal rules in PDF user space: thin lines and bars, and the top and bottom edges of
   * stroked boxes, as table borders are drawn. Text on either side of one is in different cells.
   */
  rules?: PageRule[];
  /** A native rewrite can also clear text the page clips away. */
  clippedText?: DrawnGlyph[];
  preserveStreams?: boolean;
  /** Complex painted contours, collected only for checking an edit against outlined lettering. */
  contours?: PaintedContour[];
}

/** See PageDrawing.strokedText. */
export interface StrokedTextScale { fontSize: number; matrixScale: number; ctmScale: number }

/** A horizontal rule from x0 to x1 at height y (see PageDrawing.rules). */
export interface PageRule { x0: number; x1: number; y: number }

/** The PDF.js `OPS` codes this reader needs, by name. */
export type DrawingOps = Record<string, number>;

/**
 * Walk a PDF.js operator list, tracking the graphics and text state, and record every glyph's
 * position and every opaque picture. `fontMatrixOf` gives a font's FontMatrix where PDF.js has
 * published it (Type 3 fonts need it); others use the standard thousandths of an em.
 *
 * Whether a picture has transparency of its own is read from the list too: PDF.js wraps every
 * image with an /SMask or /Mask in `save, setGState [["SMask", false]], paint, restore`
 * (OperatorList.addImageOps), and draws everything else as solid pixels.
 */
export const readPageDrawing = (
  operatorList: { fnArray: ArrayLike<number>; argsArray: ArrayLike<unknown> },
  OPS: DrawingOps,
  fontMatrixOf: (fontName: string) => number[] | undefined = () => undefined,
  recordAdvances = false,
  inheritsFill?: (font: string, glyph: string) => boolean,
  layerVisible?: (properties: unknown) => boolean,
): PageDrawing => {
  interface State {
    ctm: Matrix;
    clip?: PdfSpaceRect;
    outlines?: ReturnType<typeof clipTest>[];
    textClip?: boolean;
    fillAlpha: number;
    strokeAlpha: number;
    stroke?: string;
    lineWidth: number;
    line: Omit<TextStroke, 'opacity'>;
    fill?: string;
    blend: string;
    softMask: boolean;
    charSpacing: number;
    wordSpacing: number;
    hScale: number;
    leading: number;
    fontName: string;
    fontSize: number;
    fontDirection: number;
    renderMode: number;
  }
  let state: State = {
    line: { cap: 0, join: 0, miter: 10, dash: [], phase: 0 },
    ctm: IDENTITY, strokeAlpha: 1, stroke: '#000000', lineWidth: 1, fillAlpha: 1, fill: '#000000', blend: 'source-over', softMask: false,
    charSpacing: 0, wordSpacing: 0, hScale: 1, leading: 0,
    fontName: '', fontSize: 0, fontDirection: 1, renderMode: 0,
  };
  const stack: State[] = [];
  const formStack: State[] = [];
  const groupMasks: boolean[] = [];
  let annotationDepth = 0;
  let textMatrix: Matrix = IDENTITY;
  let lineMatrix: Matrix = IDENTITY;
  const glyphs: DrawnGlyph[] = [];
  const images: DrawnImage[] = [];
  const strokedText = new Map<string, StrokedTextScale>();
  const rules: PageRule[] = [];
  const contours: PaintedContour[] = [];

  let pendingClip: number | undefined;
  let preserveStreams = false, textClips = false;
  const marks: Array<'off' | 'on' | undefined> = [];
  const intersectClip = (box: ArrayLike<number>, path: ArrayLike<number> | undefined, evenOdd = false) => {
    const [a, b, c, d] = state.ctm;
    if (!rectangularPath(path) || !((!a && !d) || (!b && !c))) {
      state.outlines = [...(state.outlines ?? []), clipTest(path, state.ctm, evenOdd)];
    }
    const corners = [applyMatrix(state.ctm, box[0], box[1]), applyMatrix(state.ctm, box[2], box[3]),
      applyMatrix(state.ctm, box[0], box[3]), applyMatrix(state.ctm, box[2], box[1])];
    const xs = corners.map(p => p[0]), ys = corners.map(p => p[1]);
    const [l, bottom, r, top] = state.clip ?? [-Infinity, -Infinity, Infinity, Infinity];
    state.clip = [Math.max(l, Math.min(...xs)), Math.max(bottom, Math.min(...ys)),
      Math.min(r, Math.max(...xs)), Math.min(top, Math.max(...ys))];
  };
  const moveLine = (tx: number, ty: number) => {
    lineMatrix = multiply(lineMatrix, [1, 0, 0, 1, tx, ty]);
    textMatrix = lineMatrix;
  };

  // A solid cell painted before faded text supplies the backdrop. Ignore
  // patterns, images and complex paths rather than guessing their colour.
  let cell: { rect: PdfSpaceRect; color: string } | undefined;
  // A second version of a page sometimes starts with a solid rectangle.
  // Only a fully opaque sheet can hide the earlier table. Avoid scanning
  // the entire text history for each of a long sequence of small cells.
  const MIN_SHEET_SIDE = 200; // Points. A large opaque page panel, not a label or table cell.
  const PATCH_HISTORY = 256; // Prior glyphs to consider for a correction.
  const PATCH_START = 0.15, PATCH_END = 0.06; // Allow for kerning, in em.
  const ASCENT = 0.8, DESCENT = 0.2, PATCH_DESCENT = 0.25;
  const EDGE_ROUNDING = 0.08, SINGLE_LINE_HEIGHT = 1.5, LINE_END = 2;
  let lastSheet = 0;
  // A small white patch can also be the background of a table cell.
  // Require a replacement at the old baseline before hiding an old word.
  let patch: { rect: PdfSpaceRect; end: number } | undefined;
  const showGlyphs = (items: unknown, op: number) => {
    if (!Array.isArray(items) || !(state.fontSize > 0)) return;
    const scale = fontMatrixOf(state.fontName)?.[0];
    const widthScale = state.fontSize * (Number.isFinite(scale) && scale ? scale! : 0.001);
    const invisible = state.renderMode === 3 || state.renderMode === 7;
    const [x, y] = applyMatrix(multiply(state.ctm, textMatrix), 0, 0);
    if (patch && !marks.includes('off') && !groupMasks.length && !state.textClip && !state.outlines) {
      const { rect: [l, b, r, t], end } = patch;
      patch = undefined;
      // PDF.js stores path bounds as Float32 but text origins as doubles.
      if (x >= l - SAME_ORIGIN && x < r && y >= b && y < t && state.renderMode === 0 && state.fillAlpha === 1) {
        // A rounded or kerned edge can touch the next letter. Only
        // consider it covered once the patch crosses its midpoint.
        const candidates = glyphs.slice(Math.max(0, end - PATCH_HISTORY), end).filter(g => !g.clipped && !g.space &&
          g.dx === 1 && Math.abs(g.y0 - y) < SAME_ORIGIN && g.x0 >= l - SAME_ORIGIN && (g.x0 + g.x1) / 2 < r &&
          g.y0 - g.em * PATCH_DESCENT >= b && g.y0 + g.em * ASCENT <= t);
        const first = candidates[0];
        if (first && Math.abs(first.x0 - x) < first.em * PATCH_START) {
          // The patch may have been positioned using kerned widths, while
          // the old show used plain advances. Compare widths from the two
          // starts, so covering "12" never hides just the "1".
          for (const g of candidates) {
            if (g.x1 <= r + g.em * PATCH_END || Math.abs(g.x1 - first.x0 - (r - x)) <= SAME_ORIGIN) g.clipped = 'panel';
            else g.clipping = 'edge';
          }
        }
      }
    }
    const paper = cell && cell.rect[0] <= x && cell.rect[2] >= x && cell.rect[1] <= y && cell.rect[3] >= y
      ? cell.color : '#ffffff';
    const ink = (state.renderMode !== 0 && state.renderMode !== 2) || state.softMask || groupMasks.some(Boolean) || state.blend !== 'source-over'
      ? undefined : state.fillAlpha === 1 ? state.fill : state.fill?.replace(/[a-f0-9]{2}/gi, (channel, offset) =>
        Math.round(parseInt(paper.slice(offset, offset + 2), 16) * (1 - state.fillAlpha) + parseInt(channel, 16) * state.fillAlpha).toString(16).padStart(2, '0'));
    const scaleFactor = Math.sqrt(Math.abs(state.ctm[0] * state.ctm[3] - state.ctm[1] * state.ctm[2]));
    const strokeStyle = (state.renderMode === 1 || state.renderMode === 2) && state.lineWidth >= 0
      ? { ...state.line, dash: state.line.dash.map(v => v * scaleFactor), phase: state.line.phase * scaleFactor,
        opacity: state.strokeAlpha } : undefined;
    const advance = (distance: number) => {
      textMatrix = multiply(textMatrix, [1, 0, 0, 1, distance * state.hScale, 0]);
    };
    items.forEach((glyph) => {
      if (typeof glyph === 'number') {
        // A TJ adjustment, in thousandths of an em; positive moves the next glyph back.
        advance(-glyph * state.fontSize / 1000);
        return;
      }
      if (glyph === null) {
        advance(state.fontDirection * state.wordSpacing);
        return;
      }
      const entry = glyph as { unicode?: string; isSpace?: boolean; width?: number; vmetric?: unknown; originalCharCode?: unknown };
      const width = Number(entry.width) || 0;
      const unicode = typeof entry.unicode === 'string' ? entry.unicode : '';
      const spacing = state.charSpacing + (entry.isSpace ? state.wordSpacing : 0);
      if (annotationDepth === 0) {
        const matrix = multiply(state.ctm, textMatrix);
        const [x0, y0] = applyMatrix(matrix, 0, 0);
        const [x1, y1] = applyMatrix(matrix, width * widthScale * state.hScale, 0);
        const baseline = Math.hypot(matrix[0], matrix[1]) || 1;
        const em = entry.vmetric ? Number.NaN : state.fontSize * Math.hypot(matrix[2], matrix[3]);
        // Keep the operator in the trace even when it paints nothing. Dropping
        // it here would pair later PDF.js items with the wrong text shows.
        const clip = state.clip;
        const horizontal = Math.abs(matrix[1]) < 0.001;
        const outside = clip && (clip[0] >= clip[2] || clip[1] >= clip[3] ||
          (Math.abs(matrix[1]) < 0.001 && (Math.max(x0, x1) <= clip[0] || Math.min(x0, x1) >= clip[2] ||
            y0 + em <= clip[1] || y0 - em * 0.3 >= clip[3])));
        let clipped: DrawnGlyph['clipped'] = marks.includes('off') ? 'layer' : outside ? 'outside' : undefined;
        // A partial final letter (Chrome overflow:hidden) must not flow
        // into the paragraph below. Allow for tiny advance rounding.
        let edge = horizontal && clip && (Math.max(x0, x1) > clip[2] + em * EDGE_ROUNDING || Math.min(x0, x1) < clip[0] - em * EDGE_ROUNDING);
        for (const test of state.outlines ?? []) {
          const result = horizontal ? test([Math.min(x0, x1), y0 - em * DESCENT, Math.max(x0, x1), y0 + em * ASCENT]) : 'edge';
          if (result === 'outside') clipped = 'outside';
          if (result === 'edge') edge = true;
        }
        if (state.renderMode >= 4) preserveStreams = textClips = true;
        glyphs.push({
          unicode, ink: 'operatorListId' in entry && entry.operatorListId &&
            !inheritsFill?.(state.fontName, String(entry.operatorListId)) ? undefined : ink,
          clipping: state.renderMode >= 4 ? 'mask' : state.textClip ? 'masked' : edge ? 'edge' : undefined,
          ...(marks.includes('on') ? { inLayer: true } : {}),
          ...(clipped ? { clipped } : {}),
          // Chrome may omit the tail altogether. A clip only one line tall
          // cannot contain the next paragraph, even if no glyph straddles it.
          ...(clip && horizontal && clip[3] - clip[1] <= SINGLE_LINE_HEIGHT * em
            ? { singleLineClip: clip[2] - x1 < LINE_END * em ? 'tight' : 'wide' } : {}),
          space: Boolean(entry.isSpace) || (unicode !== '' && unicode.trim() === ''),
          op,
          x0, y0, x1, y1,
          // Vertical writing advances down the page; its gaps are not measured here.
          em,
          dx: matrix[0] / baseline,
          dy: matrix[1] / baseline,
          invisible,
          ...(typeof entry.originalCharCode === 'number' ? { code: entry.originalCharCode } : {}),
          font: state.fontName,
          width,
          renderMode: state.renderMode,
          ...(recordAdvances ? { advance: (width * widthScale + spacing * state.fontDirection) * 1000 / state.fontSize } : {}),
          rawFill: state.fill,
          ...(strokeStyle ? {
            stroke: state.stroke, strokeStyle,
            strokeWidth: state.lineWidth * scaleFactor,
          } : {}),
        });
      }
      advance(width * widthScale + spacing * state.fontDirection);
    });
  };

  const hasOwnMask = (op: number) => {
    let previous = op - 1;
    if (operatorList.fnArray[previous] === OPS.beginMarkedContentProps) previous -= 1;
    const entries = (operatorList.argsArray[previous] as any[] | null)?.[0];
    return operatorList.fnArray[previous] === OPS.setGState
      && operatorList.fnArray[previous - 1] === OPS.save
      && Array.isArray(entries) && entries.length === 1
      && entries[0]?.[0] === 'SMask' && entries[0]?.[1] === false;
  };

  const paintImage = (op: number) => {
    cell = undefined;
    if (marks.includes('off') || annotationDepth > 0 || state.fillAlpha < 0.999 || state.softMask || groupMasks.some(Boolean)
      || (state.blend !== 'source-over' && state.blend !== 'normal') || hasOwnMask(op)) return;
    const { ctm } = state;
    const scale = Math.max(Math.abs(ctm[0]) + Math.abs(ctm[1]), Math.abs(ctm[2]) + Math.abs(ctm[3]));
    const skew = Math.min(Math.abs(ctm[1]) + Math.abs(ctm[2]), Math.abs(ctm[0]) + Math.abs(ctm[3]));
    if (!(scale > 0) || skew > scale * 0.001) return;
    const corners = [applyMatrix(ctm, 0, 0), applyMatrix(ctm, 1, 1)];
    images.push({
      op,
      rect: [
        Math.min(corners[0][0], corners[1][0]), Math.min(corners[0][1], corners[1][1]),
        Math.max(corners[0][0], corners[1][0]), Math.max(corners[0][1], corners[1][1]),
      ],
    });
  };

  for (let op = 0; op < operatorList.fnArray.length; op += 1) {
    const fn = operatorList.fnArray[op];
    const args = (operatorList.argsArray[op] ?? []) as any[];
    switch (fn) {
      case OPS.beginMarkedContent: marks.push(undefined); break;
      case OPS.beginMarkedContentProps:
        if (args[0] === 'OC') {
          preserveStreams = true;
          marks.push(layerVisible?.(args[1]) === false ? 'off' : 'on');
        } else marks.push(undefined);
        break;
      case OPS.endMarkedContent: marks.pop(); break;
      case OPS.save: stack.push({ ...state }); break;
      case OPS.restore: state = stack.pop() ?? state; break;
      case OPS.transform: {
        const matrix = asMatrix(args.length >= 6 ? args : args[0]);
        if (matrix) state.ctm = multiply(state.ctm, matrix);
        break;
      }
      case OPS.paintFormXObjectBegin: {
        formStack.push({ ...state });
        const matrix = asMatrix(args[0]);
        if (matrix) state.ctm = multiply(state.ctm, matrix);
        if (args[1]?.length === 4) {
          const [l, b, r, t] = args[1];
          intersectClip(args[1], [0, l, b, 1, l, t, 1, r, t, 1, r, b, 4]);
        }
        break;
      }
      case OPS.paintFormXObjectEnd: state = formStack.pop() ?? state; break;
      case OPS.clip:
      case OPS.eoClip: pendingClip = fn; break;
      case OPS.constructPath: {
        const box = args[2] as ArrayLike<number> | undefined;
        if (pendingClip || args[0] === OPS.clip || args[0] === OPS.eoClip) {
          if (box?.length === 4) intersectClip(box, args[1]?.[0], (pendingClip ?? args[0]) === OPS.eoClip);
          else state.textClip = true;
          pendingClip = undefined;
        }
        if (marks.includes('off') || annotationDepth > 0 || (!recordAdvances && rules.length > 4000)) break;
        if (!box || box.length < 4) break;
        const corners = [applyMatrix(state.ctm, box[0], box[1]), applyMatrix(state.ctm, box[2], box[3]),
          applyMatrix(state.ctm, box[0], box[3]), applyMatrix(state.ctm, box[2], box[1])];
        const xs = corners.map(([x]) => x);
        const ys = corners.map(([, y]) => y);
        const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
        if (![x0, x1, y0, y1].every(Number.isFinite)) break;
        if (args[0] !== OPS.endPath) patch = undefined;
        if (args[0] !== OPS.endPath && cell && x0 < cell.rect[2] && x1 > cell.rect[0] &&
            y0 < cell.rect[3] && y1 > cell.rect[1]) cell = undefined;
        if ((args[0] === OPS.fill || args[0] === OPS.eoFill) && state.fill && state.fillAlpha === 1 &&
          !state.softMask && !groupMasks.some(Boolean) && (state.blend === 'normal' || state.blend === 'source-over')
          && rectangularPath(args[1]?.[0]) && !state.outlines && !state.textClip && !state.ctm[1] && !state.ctm[2]) {
          const [l, b, r, t] = state.clip ?? [x0, y0, x1, y1];
          cell = { rect: [Math.max(l, x0), Math.max(b, y0), Math.min(r, x1), Math.min(t, y1)], color: state.fill };
          const [left, bottom, right, top] = cell.rect;
          const opaquePanel = !groupMasks.length && state.fill === '#ffffff';
          if (opaquePanel && right - left > MIN_SHEET_SIDE && top - bottom > MIN_SHEET_SIDE) {
            for (let i = lastSheet; i < glyphs.length; i++) {
              const g = glyphs[i];
              if (Math.abs(g.dy) < 0.001 && Math.min(g.x0, g.x1) >= left && Math.max(g.x0, g.x1) <= right &&
                  g.y0 - g.em * 0.3 >= bottom && g.y0 + g.em <= top) g.clipped = 'panel';
            }
            lastSheet = glyphs.length;
          } else if (opaquePanel) patch = { rect: cell.rect, end: glyphs.length };
        }
        const stroked = [OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]
          .includes(Number(args[0]));
        if ((recordAdvances || contours.length < 4000) && args[1]?.[0]?.length > 15 && args[0] !== OPS.endPath) {
          const path = args[1][0];
          // A single open wave across the sheet is a decorative rule.
          let wave = x1 - x0 > 80 * (y1 - y0) && path.length % 7 === 3;
          for (let i = 3; wave && i < path.length; i += 7) wave = path[i] === 2;
          if (!wave) {
            collectContours(contours, path, state.ctm, op, stroked);
          }
        }
        if (x1 - x0 < 8 || rules.length > 4000) break;
        if (y1 - y0 <= 2.5) rules.push({ x0, x1, y: (y0 + y1) / 2 });
        else if (stroked && y1 - y0 < 400) rules.push({ x0, x1, y: y0 }, { x0, x1, y: y1 });
        break;
      }
      case OPS.beginGroup: groupMasks.push(Boolean(args[0]?.smask)); break;
      case OPS.endGroup: groupMasks.pop(); break;
      case OPS.beginAnnotation: annotationDepth += 1; break;
      case OPS.endAnnotation: annotationDepth = Math.max(0, annotationDepth - 1); break;
      case OPS.setLineCap: state.line = { ...state.line, cap: args[0] }; break;
      case OPS.setLineJoin: state.line = { ...state.line, join: args[0] }; break;
      case OPS.setMiterLimit: state.line = { ...state.line, miter: args[0] }; break;
      case OPS.setDash: state.line = { ...state.line, dash: args[0], phase: args[1] }; break;
      case OPS.setLineWidth: state.lineWidth = Number(args[0]); break;
      case OPS.setStrokeRGBColor:
        state.stroke = typeof args[0] === 'string' ? args[0].toLowerCase() : undefined;
        break;
      case OPS.setStrokeColorN:
      case OPS.setStrokeTransparent:
        state.stroke = undefined;
        break;
      case OPS.setFillRGBColor:
        state.fill = typeof args[0] === 'string' ? args[0].toLowerCase() : undefined;
        break;
      case OPS.setFillColorN:
      case OPS.setFillTransparent:
        state.fill = undefined;
        break;
      case OPS.setGState: {
        const entries = Array.isArray(args[0]) ? args[0] : [];
        entries.forEach((entry: unknown) => {
          if (!Array.isArray(entry)) return;
          const [key, value] = entry;
          if (key === 'ca' && Number.isFinite(value)) state.fillAlpha = value;
          else if (key === 'CA' && Number.isFinite(value)) state.strokeAlpha = value;
          else if (key === 'LW' && Number.isFinite(value)) state.lineWidth = value;
          else if (key === 'LC') state.line = { ...state.line, cap: value };
          else if (key === 'LJ') state.line = { ...state.line, join: value };
          else if (key === 'ML') state.line = { ...state.line, miter: value };
          else if (key === 'D') state.line = { ...state.line, dash: value[0], phase: value[1] };
          else if (key === 'BM' && typeof value === 'string') state.blend = value;
          else if (key === 'SMask') state.softMask = Boolean(value);
          else if (key === 'Font' && Array.isArray(value)) {
            state.fontName = String(value[0] ?? '');
            state.fontDirection = Number(value[1]) < 0 ? -1 : 1;
            state.fontSize = Math.abs(Number(value[1]) || 0);
          }
        });
        break;
      }
      case OPS.endText:
        if (textClips) state.textClip = true;
        textClips = false;
        break;
      case OPS.beginText: textMatrix = IDENTITY; lineMatrix = IDENTITY; break;
      case OPS.setTextMatrix: {
        const matrix = asMatrix(args.length >= 6 ? args : args[0]);
        if (matrix) textMatrix = lineMatrix = matrix;
        break;
      }
      case OPS.moveText: moveLine(Number(args[0]) || 0, Number(args[1]) || 0); break;
      case OPS.setLeadingMoveText:
        state.leading = -(Number(args[1]) || 0);
        moveLine(Number(args[0]) || 0, Number(args[1]) || 0);
        break;
      case OPS.nextLine: moveLine(0, -state.leading); break;
      case OPS.setLeading: state.leading = Number(args[0]) || 0; break;
      case OPS.setCharSpacing: state.charSpacing = Number(args[0]) || 0; break;
      case OPS.setWordSpacing: state.wordSpacing = Number(args[0]) || 0; break;
      case OPS.setHScale: state.hScale = (Number(args[0]) || 100) / 100; break;
      case OPS.setTextRenderingMode: state.renderMode = Number(args[0]) || 0; break;
      case OPS.setFont:
        state.fontName = String(args[0] ?? '');
        state.fontDirection = Number(args[1]) < 0 ? -1 : 1;
        state.fontSize = Math.abs(Number(args[1]) || 0);
        break;
      case OPS.showText:
      case OPS.showSpacedText:
        if ([1, 2, 5, 6].includes(state.renderMode) && formStack.length === 0 && annotationDepth === 0) {
          const { ctm } = state;
          const round = (value: number) => Math.round(value * 10000) / 10000;
          const ctmScale = round(Math.sqrt(Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2])));
          const matrixScale = round(ctmScale * Math.sqrt(Math.abs(textMatrix[0] * textMatrix[3] - textMatrix[1] * textMatrix[2])));
          const fontSize = round(state.fontSize);
          strokedText.set(`${fontSize}|${matrixScale}|${ctmScale}`, { fontSize, matrixScale, ctmScale });
        }
        showGlyphs(args[0], op);
        break;
      case OPS.nextLineShowText:
        moveLine(0, -state.leading);
        showGlyphs(args[0], op);
        break;
      case OPS.nextLineSetSpacingShowText:
        state.wordSpacing = Number(args[0]) || 0;
        state.charSpacing = Number(args[1]) || 0;
        moveLine(0, -state.leading);
        showGlyphs(args[2], op);
        break;
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject:
        paintImage(op);
        break;
      default:
        break;
    }
  }

  identifyPasses(glyphs);
  const clippedText = glyphs.filter(g => g.clipped && !g.space);
  return {
    glyphs, images, preserveStreams,
    ...(clippedText.length ? { clippedText } : {}),
    ...(contours.length ? { contours } : {}),
    ...(strokedText.size ? { strokedText: [...strokedText.values()] } : {}),
    ...(rules.length ? { rules } : {}),
  };
};

/** How one text item lines up with the glyphs that draw it. */
export interface TextItemTrace {
  itemIndex: number;
  /** First and last drawing operation of its glyphs. */
  firstOp: number;
  lastOp: number;
  /** Every glyph of the item is drawn invisibly. */
  invisible: boolean;
  /** Present when letter spacing put a false space between letters; see PdfTextRun.tracking. */
  rebuilt?: { text: string; tracking: number };
  /**
   * The item's text with the spaces the page really draws, where PDF.js reported one space for
   * two or more ("RAMSEY  COUNTY"). A rewrite from the single-space text closed the gap up.
   */
  respaced?: string;
  /**
   * Each visible character of the item: where it is in the item's text, and the first and last
   * of the glyphs (indexes into PageDrawing.glyphs) that carry its letters.
   */
  characters: Array<{ start: number; end: number; first: number; last: number }>;
}

/** Han, kana and their punctuation: scripts written without word spaces. */
const UNSPACED_SCRIPT = /[　-ヿ㐀-鿿豈-﫿＀-￯]/u;
const WORD_CHARACTER = /[\p{L}\p{N}]/u;
/**
 * Below this, in ems, a gap without a space character is letter spacing; above it, a word gap
 * made by positioning (TeX sets every word apart this way, at about a third of an em).
 */
const LETTER_GAP_MAX = 0.25;
/** Text written without word spaces keeps any gap under an em as letter spacing. */
const UNSPACED_LETTER_GAP_MAX = 1;
/** How far a word gap stands above the letter spacing when the text also has real spaces. */
const WORD_GAP_MARGIN = 0.2;
/** Letter spacing too slight for PDF.js to mistake for a space is left alone. */
const TRACKING_MIN = 0.05;

/**
 * Find each item's glyphs and decide whether its spaces are real.
 *
 * Items are matched in drawing order by their visible characters (spaces aside, compared in NFKC
 * form, as PDF.js normalises the text layer). An item that cannot be matched — right-to-left text,
 * which PDF.js reorders, or a font without a usable character map — simply gets no trace, which
 * leaves it exactly as PDF.js reported it.
 */
export const traceTextItems = (
  items: Array<Pick<PositionedTextSource, 'itemIndex' | 'text'>>,
  drawing: PageDrawing,
): Map<number, TextItemTrace> => {
  const letters: string[] = [];
  const letterGlyph: number[] = [];
  const spaceBefore: boolean[] = [];
  let pendingSpace = false;
  drawing.glyphs.forEach((glyph, index) => {
    if (glyph.space) {
      pendingSpace = true;
      return;
    }
    const key = glyph.unicode.normalize('NFKC').replace(/\s+/g, '');
    for (let unit = 0; unit < key.length; unit += 1) {
      letters.push(key[unit]);
      letterGlyph.push(index);
      spaceBefore.push(unit === 0 && pendingSpace);
    }
    if (key.length) pendingSpace = false;
  });
  const stream = letters.join('');

  const traces = new Map<number, TextItemTrace>();
  let cursor = 0;
  items.forEach((item) => {
    const characters = [...item.text].map((character, position) => ({
      character, position, key: character.normalize('NFKC').replace(/\s+/g, ''),
    }));
    const key = characters.map((entry) => entry.key).join('');
    if (!key) return;
    const start = stream.indexOf(key, cursor);
    // Short items are only trusted close by, where a stray "1" cannot jump the cursor ahead.
    if (start < 0 || start - cursor > (key.length >= 4 ? 4000 : 300)) return;
    cursor = start + key.length;

    let offset = start;
    const visible = characters.filter((entry) => entry.key).map((entry) => {
      const first = offset;
      offset += entry.key.length;
      return { ...entry, first, last: offset - 1 };
    });
    const itemGlyphs = drawing.glyphs.slice(letterGlyph[start], letterGlyph[cursor - 1] + 1);
    const trace: TextItemTrace = {
      itemIndex: item.itemIndex,
      firstOp: itemGlyphs[0].op,
      lastOp: Math.max(...itemGlyphs.map((glyph) => glyph.op)),
      invisible: itemGlyphs.every((glyph) => glyph.space || glyph.invisible),
      characters: visible.map((entry) => ({
        start: entry.position,
        end: entry.position + entry.character.length,
        first: letterGlyph[entry.first],
        last: letterGlyph[entry.last],
      })),
    };
    traces.set(item.itemIndex, trace);

    const rebuilt = rebuildTrackedText(item.text, visible, letterGlyph, spaceBefore, drawing.glyphs);
    if (rebuilt) trace.rebuilt = rebuilt;
    else {
      const respaced = restoreRepeatedSpaces(item.text, visible, letterGlyph, drawing.glyphs);
      if (respaced) trace.respaced = respaced;
    }
  });
  return traces;
};

/** See TextItemTrace.respaced. Latin text only, whose character positions nothing else maps. */
const restoreRepeatedSpaces = (
  text: string,
  visible: Array<{ character: string; position: number; first: number; last: number }>,
  letterGlyph: number[],
  glyphs: DrawnGlyph[],
): string | undefined => {
  if (!/^[\u0020-\u024f\u2000-\u206f]*$/.test(text) || !text.includes(' ')) return undefined;
  let result = '';
  let position = 0;
  let changed = false;
  visible.forEach((entry, index) => {
    const previous = visible[index - 1];
    const between = text.slice(position, entry.position);
    if (previous && between === ' ') {
      let spaces = 0;
      for (let glyph = letterGlyph[previous.last] + 1; glyph < letterGlyph[entry.first]; glyph += 1) {
        if (glyphs[glyph]?.space) spaces += 1;
      }
      if (spaces >= 2 && spaces <= 8) {
        result += ' '.repeat(spaces);
        changed = true;
      } else result += between;
    } else result += between;
    result += entry.character;
    position = entry.position + entry.character.length;
  });
  result += text.slice(position);
  return changed ? result : undefined;
};

const rebuildTrackedText = (
  text: string,
  visible: Array<{ character: string; position: number; first: number; last: number }>,
  letterGlyph: number[],
  spaceBefore: boolean[],
  glyphs: DrawnGlyph[],
): TextItemTrace['rebuilt'] | undefined => {
  if (visible.length < 3) return undefined;
  if (visible.filter((entry) => WORD_CHARACTER.test(entry.character)).length < visible.length * 0.75) return undefined;

  const gaps = visible.slice(1).flatMap((entry, index) => {
    const previous = visible[index];
    const before = glyphs[letterGlyph[previous.last]];
    const after = glyphs[letterGlyph[entry.first]];
    // Two characters of one glyph (a ligature PDF.js spelled out) have no gap between them.
    if (before === after) return [];
    const size = before.em;
    const em = size > 0
      ? ((after.x0 - before.x1) * before.dx + (after.y0 - before.y1) * before.dy) / size
      : Number.NaN;
    const between = text.slice(previous.position + previous.character.length, entry.position);
    return [{ entry, real: spaceBefore[entry.first], em, spaced: /\s/u.test(between) }];
  });
  if (gaps.some((gap) => !gap.real && !Number.isFinite(gap.em))) return undefined;

  const unspaced = visible.filter((entry) => UNSPACED_SCRIPT.test(entry.character)).length * 2 >= visible.length;
  const positioned = gaps.filter((gap) => !gap.real).map((gap) => gap.em);
  // Real space characters say how this PDF marks words, so every other gap is letter spacing
  // unless it is clearly wider than the rest. Without them, only a narrow gap can be.
  const limit = gaps.some((gap) => gap.real)
    ? median(positioned) + WORD_GAP_MARGIN
    : unspaced ? UNSPACED_LETTER_GAP_MAX : LETTER_GAP_MAX;
  const letterGaps = gaps.filter((gap) => !gap.real && gap.em < limit);
  if (letterGaps.length < 2 || !letterGaps.some((gap) => gap.spaced)) return undefined;
  const tracking = median(letterGaps.map((gap) => gap.em));
  if (tracking < TRACKING_MIN) return undefined;

  // Only the false spaces go; every other character, and every real gap, stays as it was.
  const falseSpaces = new Set(letterGaps.filter((gap) => gap.spaced).map((gap) => gap.entry.position));
  let rebuilt = '';
  let index = 0;
  [...text].forEach((character) => {
    const position = index;
    index += character.length;
    if (/\s/u.test(character)) {
      const next = visible.find((entry) => entry.position >= position);
      const previous = [...visible].reverse().find((entry) => entry.position < position);
      if (next && previous && falseSpaces.has(next.position)) return;
    }
    rebuilt += character;
  });
  return rebuilt === text ? undefined : { text: rebuilt, tracking: Math.round(tracking * 10000) / 10000 };
};

/** Opaque pictures drawn after an item over its whole box, which hide it from the reader. */
export const imagesCoveringItem = (
  item: Pick<PositionedTextSource, 'sourcePdfRect'>,
  trace: TextItemTrace,
  drawing: PageDrawing,
): DrawnImage[] => {
  const rect = item.sourcePdfRect;
  if (!rect) return [];
  const tolerance = 1;
  return drawing.images.filter((image) => image.op > trace.lastOp
    && image.rect[0] <= Math.min(rect[0], rect[2]) + tolerance
    && image.rect[1] <= Math.min(rect[1], rect[3]) + tolerance
    && image.rect[2] >= Math.max(rect[0], rect[2]) - tolerance
    && image.rect[3] >= Math.max(rect[1], rect[3]) - tolerance);
};

/**
 * Apply what the drawing says to the text items, before they are grouped into paragraphs.
 *
 * The rebuilt text keeps every other invariant: an item's width and position are unchanged, and
 * the text matches what PDFium reads from the same text object ("BLISTERED TOMATO"), which is
 * what an in-place rewrite matches against.
 */
export const applyPageDrawing = (
  items: PositionedTextSource[],
  traces: Map<number, TextItemTrace>,
  drawing: PageDrawing,
): PositionedTextSource[] => items.map((item) => {
  const trace = traces.get(item.itemIndex);
  if (!trace || item.blank) return item;
  // Invisible text is a scan's OCR layer only where a picture lies under or over it. Without
  // one it is the searchable copy of words drawn some other way, such as the logical text this
  // app writes under shaped Devanagari glyphs, and that stays editable.
  const hidden: PdfHiddenText | undefined = trace.invisible
    ? imagesCoveringItem(item, { ...trace, lastOp: -Infinity }, drawing).length > 0 ? 'invisible' : undefined
    : imagesCoveringItem(item, trace, drawing).length > 0 ? 'covered' : undefined;
  // Spacing repairs only insert or remove blanks. Trace visible code points
  // in order and expand to UTF-16 offsets for the editor, even after emoji.
  let sourceInks: string[] | undefined;
  if (!hidden && !trace.invisible) {
    const text = trace.rebuilt?.text ?? trace.respaced ?? item.text;
    let visible = 0;
    const colors = [...text].flatMap(char => {
      const span = char.trim() ? trace.characters[visible++] : undefined;
      const ink = span && span.first === span.last ? drawing.glyphs[span.first]?.ink : undefined;
      return Array<string>(char.length).fill(ink ?? '');
    });
    if (visible === trace.characters.length && colors.some(Boolean)) sourceInks = colors;
  }
  const letters = trace.characters.map(span => drawing.glyphs[span.first]);
  if (letters.length && letters.every(g => g.clipped || g.pass === 'copy')) return null;
  // The PDF can show "Total 1200 rupees" in one operation and paint
  // "1500" later. Return the two visible spans at their own positions
  // so the replacement sorts between them. Retain the covered bytes.
  // PDF.js can also combine a truncated cell and its neighbour in
  // one item. Split only at the end of the clipped text operation.
  const cellEnd = letters.findIndex((g, i) => g.singleLineClip === 'tight' && g.clipping === 'edge' &&
    i + 1 < letters.length && letters[i + 1].op !== g.op && !letters[i + 1].clipping);
  if ((cellEnd >= 0 || letters.some(g => g.clipped === 'panel')) && item.angle === 0 && item.sourcePdfRect &&
      !hidden && !trace.invisible && letters.every((g, i) => g.dx === 1 && !g.pass &&
        (!g.clipping || i === cellEnd) && (!g.clipped || g.clipped === 'panel')) &&
      letters.map(g => g.unicode).join('') === item.text.replace(/\s/g, '')) {
    const parts: PositionedTextSource[] = [];
    const [, b, , t] = item.sourcePdfRect;
    const positions = [...item.text.matchAll(/\S/gu)];
    for (let i = 0; i < letters.length; i++) {
      if (letters[i].clipped) continue;
      const start = i;
      while (i !== cellEnd && i + 1 < letters.length && !letters[i + 1].clipped) i++;
      const x = letters[start].x0, end = letters[i].x1;
      const after = positions[i].index! + positions[i][0].length;
      const text = item.text.slice(positions[start].index, after) + (/^\s/.test(item.text.slice(after)) ? ' ' : '');
      parts.push({ ...item, text, x: item.x + x - letters[0].x0, width: end - x,
        // The retained trailing space is logical. Its width is absent
        // from this span, so it must not be measured as tight tracking.
        ...(text.endsWith(' ') && i !== cellEnd ? { tracking: item.tracking ?? 0 } : {}),
        ...(i === cellEnd ? { overprinted: true, singleLineClip: 'tight' } : {}),
        ...(sourceInks ? { sourceInks: sourceInks.slice(positions[start].index, positions[start].index + text.length) } : {}),
        sourcePdfRect: [x, b, end, t], verifiedRedraw: true, endsLine: i === letters.length - 1 && item.endsLine });
    }
    return parts;
  }
  const tail = letters.findIndex(g => g.clipped === 'outside');
  if (tail > 0 && letters.slice(tail).every(g => g.clipped === 'outside') &&
      [...item.text].filter(c => c.trim()).length === letters.length) {
    let n = 0;
    const text = [...item.text].filter(c => n < tail && (!c.trim() || n++ < tail)).join('').trimEnd();
    return { ...item, text, overprinted: true, endsLine: true };
  }
  // Printer marks outside the page cannot compete with the selected text.
  // Require stream removal only where the two sets of glyphs can overlap.
  const overlap = item.sourcePdfRect && drawing.clippedText?.some(g => {
    const [l, b, r, t] = item.sourcePdfRect!;
    return Math.max(g.x0, g.x1) >= l && Math.min(g.x0, g.x1) <= r &&
      g.y0 + g.em * INK_CENTRE >= b && g.y0 + g.em * INK_CENTRE <= t;
  });
  const verifiedRedraw = drawing.preserveStreams || overlap || letters.some(g => g.pass === 'base' || g.boldStroke !== undefined);
  const overprinted = letters.some(g => g.clipping || g.clipped || g.pass === 'copy' || g.pass === 'unsafe' ||
    g.renderMode === 1 || (g.renderMode === 2 && g.boldStroke === undefined)) ||
    (drawing.contours && outlinedLetters(drawing.contours, letters));
  const singleLineClip = letters.some(g => g.singleLineClip === 'tight') ? 'tight'
    : letters.some(g => g.singleLineClip) ? 'wide' : undefined;
  if (!singleLineClip && !hidden && !trace.rebuilt && !trace.respaced && !sourceInks && !overprinted && !verifiedRedraw) return item;
  return {
    ...item,
    ...(overprinted ? { overprinted: true } : {}),
    ...(singleLineClip ? { singleLineClip } : {}),
    ...(verifiedRedraw ? { verifiedRedraw: true } : {}),
    ...(sourceInks ? { sourceInks } : {}),
    ...(trace.rebuilt ? { text: trace.rebuilt.text, tracking: trace.rebuilt.tracking } : {}),
    ...(trace.respaced ? { text: trace.respaced } : {}),
    ...(hidden ? { hidden } : {}),
  };
}).flat().filter((item): item is PositionedTextSource => item !== null);
