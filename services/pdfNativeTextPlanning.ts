export type PdfSpaceRect = [left: number, bottom: number, right: number, top: number];

export interface PdfTextObjectSnapshot {
  objectIndex: number;
  text: string;
  bounds: PdfSpaceRect;
  characters: PdfTextCharacterSnapshot[];
  appearance?: NativePdfTextAppearance;
  /** Engine-local font identity and baseline origin, used to match fragmented source runs. */
  fontId?: number;
  baseline?: [number, number];
  /**
   * Quarter turns of the text's writing direction, counter-clockwise from upright: 1 for text that
   * runs up the page, as a landscape table stored on a page turned with /Rotate 90 does.
   */
  turn?: 0 | 1 | 2 | 3;
  /** RGBA fill, so a word split across two colours is never merged into one of them. */
  fillColor?: [number, number, number, number];
}

export interface PdfTextCharacterSnapshot {
  pageCharacterIndex: number;
  text: string;
  start: number;
  end: number;
  bounds: PdfSpaceRect;
  /**
   * True when the PDF never stored this character and the extractor inferred it from the gap
   * between two glyphs.
   *
   * Documents that position every word separately — anything from TeX, and most typeset PDFs —
   * contain no space characters at all. The extractor supplies them so the text reads correctly,
   * and they have to be kept here or a run's characters no longer sit end to end and the run stops
   * matching its own text object. They are not ink, though: nothing may measure them, rewrite them,
   * or expect the same ones back after a save.
   */
  generated: boolean;
}

export interface NativePdfTextAppearance {
  fontFamily: 'Helvetica' | 'TimesRoman' | 'Courier';
  fontSize: number;
  color: string;
  fontWeight: number;
  fontStyle: 'normal' | 'italic';
}

export interface NativePdfTextTarget {
  sourceText: string;
  pdfRect: PdfSpaceRect;
  sourceRun?: {
    text: string;
    start: number;
    end: number;
    pdfRect: PdfSpaceRect;
  };
}

export interface ResolvedNativePdfTextTarget {
  objectIndex: number;
  objectText: string;
  start: number;
  end: number;
  score: number;
  pdfRect: PdfSpaceRect;
  objectPdfRect: PdfSpaceRect;
  appearance?: NativePdfTextAppearance;
}

export type NativePdfTextTargetResolution =
  | { supported: true; target: ResolvedNativePdfTextTarget }
  | { supported: false; reason: string };

export interface PlannedNativePdfTextEdit extends NativePdfTextTarget {
  replacementText: string;
  /** The edge the rewritten object keeps in place (see BlockRunEdit.anchor). */
  anchor?: 'center' | 'right';
}

export interface PlannedPdfTextObjectChange {
  objectIndex: number;
  originalText: string;
  replacementText: string;
  anchor?: 'center' | 'right';
}

/**
 * Whether a PDF engine's text object is the same run PDF.js reported.
 *
 * Engines synthesise a trailing space when the next object on the line starts after a gap, so a
 * run that stands alone — a bold lead-in, a column, a table cell — reads back one character longer
 * than it was written. Only trailing whitespace may differ: every character before it must be
 * identical, which keeps the character offsets used for the splice aligned.
 */
export const sameSourceRun = (objectText: string, sourceText: string) =>
  objectText === sourceText || objectText.replace(/\s+$/, '') === sourceText.replace(/\s+$/, '');

const normalizedRect = (rect: PdfSpaceRect): PdfSpaceRect => [
  Math.min(rect[0], rect[2]),
  Math.min(rect[1], rect[3]),
  Math.max(rect[0], rect[2]),
  Math.max(rect[1], rect[3]),
];

const rectArea = (rect: PdfSpaceRect) => Math.max(0, rect[2] - rect[0]) * Math.max(0, rect[3] - rect[1]);

const overlapArea = (first: PdfSpaceRect, second: PdfSpaceRect) => {
  const width = Math.min(first[2], second[2]) - Math.max(first[0], second[0]);
  const height = Math.min(first[3], second[3]) - Math.max(first[1], second[1]);
  return width > 0 && height > 0 ? width * height : 0;
};

const unionRects = (rects: PdfSpaceRect[]): PdfSpaceRect => [
  Math.min(...rects.map((rect) => rect[0])),
  Math.min(...rects.map((rect) => rect[1])),
  Math.max(...rects.map((rect) => rect[2])),
  Math.max(...rects.map((rect) => rect[3])),
];

/**
 * Resolve one PDF.js source item to one PDFium text object, then map the chosen
 * word through PDFium's real character boxes. The proportional PDF.js word box
 * is only a hit/ranking hint and never determines the string splice.
 */
export const resolveNativePdfTextTarget = (
  objects: PdfTextObjectSnapshot[],
  input: NativePdfTextTarget,
): NativePdfTextTargetResolution => {
  const sourceText = input.sourceText;
  if (!sourceText) return { supported: false, reason: 'Empty source text cannot be matched.' };
  if (!input.pdfRect.every(Number.isFinite)) {
    return { supported: false, reason: 'The selected word has invalid PDF coordinates.' };
  }
  const sourceRun = input.sourceRun;
  if (!sourceRun || !sourceRun.pdfRect.every(Number.isFinite)) {
    return { supported: false, reason: 'The selected word has no stable source text run.' };
  }
  if (
    sourceRun.start < 0
    || sourceRun.end <= sourceRun.start
    || sourceRun.end > sourceRun.text.length
    || sourceRun.text.slice(sourceRun.start, sourceRun.end) !== sourceText
  ) {
    return { supported: false, reason: 'The selected word no longer matches its source text run.' };
  }

  const sourceRunRect = normalizedRect(sourceRun.pdfRect);
  const sourceRunArea = Math.max(rectArea(sourceRunRect), 1e-6);
  const candidates: ResolvedNativePdfTextTarget[] = [];

  objects.forEach((object) => {
    const bounds = normalizedRect(object.bounds);
    if (!sameSourceRun(object.text, sourceRun.text)) return;
    const sharedArea = overlapArea(bounds, sourceRunRect);
    if (sharedArea <= 0) return;

    const selectedCharacters = object.characters.filter((character) => (
      character.start >= sourceRun.start && character.end <= sourceRun.end
    ));
    if (selectedCharacters.length === 0) return;
    // PDFium can attach an inferred space to the object's text without attaching a character
    // record to that object. Permit those whitespace-only holes; every visible glyph must match.
    let cursor = sourceRun.start;
    const exactCharacterRun = selectedCharacters.every((character) => {
      if (character.start < cursor || sourceRun.text.slice(cursor, character.start).trim()
        || sourceRun.text.slice(character.start, character.end) !== character.text) return false;
      cursor = character.end;
      return true;
    }) && !sourceRun.text.slice(cursor, sourceRun.end).trim();
    if (!exactCharacterRun) return;

    const objectArea = Math.max(rectArea(bounds), 1e-6);
    const score = sharedArea / sourceRunArea + sharedArea / objectArea;
    candidates.push({
      objectIndex: object.objectIndex,
      objectText: object.text,
      start: sourceRun.start,
      end: sourceRun.end,
      score,
      // Generated spacing carries no box worth trusting, so the run's own rectangle is measured
      // from the glyphs the PDF really stores.
      pdfRect: unionRects((selectedCharacters.some((character) => !character.generated)
        ? selectedCharacters.filter((character) => !character.generated)
        : selectedCharacters).map((character) => normalizedRect(character.bounds))),
      objectPdfRect: bounds,
      appearance: object.appearance,
    });
  });

  candidates.sort((first, second) => second.score - first.score);
  const best = candidates[0];
  if (!best) {
    return {
      supported: false,
      reason: 'This visible word could not be mapped to one editable PDF text object.',
    };
  }

  const runnerUp = candidates[1];
  if (runnerUp && best.score < runnerUp.score * 2) {
    return {
      supported: false,
      reason: 'This word maps to more than one PDF text object, so a direct edit would be unsafe.',
    };
  }

  return { supported: true, target: best };
};

const expandDeletionGroups = (
  originalText: string,
  edits: Array<{ start: number; end: number; replacementText: string; objectText: string }>,
) => {
  const ordered = [...edits].sort((first, second) => first.start - second.start);
  const grouped: typeof ordered = [];

  ordered.forEach((edit) => {
    const previous = grouped[grouped.length - 1];
    if (
      previous
      && previous.replacementText === ''
      && edit.replacementText === ''
      && /^\s*$/.test(originalText.slice(previous.end, edit.start))
    ) {
      previous.end = edit.end;
      return;
    }
    grouped.push({ ...edit });
  });

  return grouped.map((edit) => {
    if (edit.replacementText !== '') return edit;
    let { start, end } = edit;
    if (end < originalText.length && /\s/.test(originalText[end])) {
      while (end < originalText.length && /\s/.test(originalText[end])) end += 1;
    } else {
      while (start > 0 && /\s/.test(originalText[start - 1])) start -= 1;
    }
    return { ...edit, start, end };
  });
};

/**
 * PDF.js can join separately positioned words or glyphs into one source item. Keep a fitting
 * edit in those original objects instead of changing its font just because the engines disagree
 * about where an item ends. This path requires an exact, unambiguous run in one font, upright or
 * turned by a quarter.
 */
const expandFragmentedRunEdit = (
  objects: PdfTextObjectSnapshot[],
  edit: PlannedNativePdfTextEdit,
): PlannedNativePdfTextEdit[] | null => {
  const source = edit.sourceRun;
  if (!source || source.start !== 0 || source.end !== source.text.length
    || source.text !== edit.sourceText || !source.pdfRect.every(Number.isFinite)) return null;
  const rect = normalizedRect(source.pdfRect);
  const corners = [[rect[0], rect[1]], [rect[2], rect[1]], [rect[0], rect[3]], [rect[2], rect[3]]];
  // Measured along the writing direction and across it, so a run turned a quarter is matched the
  // same way as an upright one. Upright, "along" is x and "across" is y.
  const fragmentsFor = (turn: 0 | 1 | 2 | 3) => {
    const [dx, dy] = [[1, 0], [0, 1], [-1, 0], [0, -1]][turn];
    const along = (x: number, y: number) => x * dx + y * dy;
    const across = (x: number, y: number) => y * dx - x * dy;
    const from = Math.min(...corners.map(([x, y]) => along(x, y)));
    const to = Math.max(...corners.map(([x, y]) => along(x, y)));
    const baseline = Math.min(...corners.map(([x, y]) => across(x, y)));
    return objects.filter((object) => {
      if (!object.text.trim() || !object.baseline || object.fontId === undefined || (object.turn ?? 0) !== turn) return false;
      // PDF.js reports the advance box from the baseline upwards. Commas and other low ink can
      // sit entirely below it, so use the actual baseline to identify the row, not glyph centres.
      if (Math.abs(across(...object.baseline) - baseline) > 0.5) return false;
      const ink = object.characters.filter((character) => !character.generated && character.text.trim());
      return ink.length > 0 && ink.every(({ bounds }) => {
        const centre = along((bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2);
        return centre >= from && centre <= to;
      });
    }).map((object) => ({ object, along: along(...object.baseline!), across: across(...object.baseline!) }))
      .sort((a, b) => a.along - b.along);
  };
  const placed = ([0, 1, 2, 3] as const).map(fragmentsFor).find((candidates) => candidates.length >= 2);
  if (!placed || placed.some((fragment) => (
    fragment.object.fontId !== placed[0].object.fontId || Math.abs(fragment.across - placed[0].across) > 0.15
  ))) return null;
  const fragments = placed.map((fragment) => fragment.object);

  let offset = 0;
  const spans: Array<{ object: PdfTextObjectSnapshot; start: number; end: number }> = [];
  for (const object of fragments) {
    // Extractors can infer a trailing space as well as reporting a separate space object.
    // Skip only spacing; every visible character still has to match in its original order.
    while (/\s/.test(source.text[offset] ?? '') && offset < source.text.length) offset += 1;
    const text = object.text.trimEnd();
    if (!source.text.startsWith(text, offset)) return null;
    spans.push({ object, start: offset, end: offset + text.length });
    offset += text.length;
  }
  if (source.text.slice(offset).trim()) return null;

  let prefix = 0;
  while (prefix < source.text.length && source.text[prefix] === edit.replacementText[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < Math.min(source.text.length, edit.replacementText.length) - prefix
    && source.text.at(-suffix - 1) === edit.replacementText.at(-suffix - 1)) suffix += 1;
  let start = prefix;
  let end = source.text.length - suffix;
  // Rewrite an affected word together. Keeping a narrow replacement glyph in a wider glyph's
  // old slot creates a gap that extractors mistake for a new space ("note" -> "t one").
  // Other words and lines keep their own objects and positions.
  while (start > 0 && !/\s/.test(source.text[start - 1])) start -= 1;
  while (end < source.text.length && !/\s/.test(source.text[end])) end += 1;
  const touched = spans.filter((span) => span.start < end && span.end > start);
  if (!touched.length || start < touched[0].start || end > touched.at(-1)!.end) return null;
  // Every touched object's text moves into the first, which would give "Impor" + red "tant" one
  // colour. Leave those to the redraw, which keeps each stretch's own colour.
  const fill = (object: PdfTextObjectSnapshot) => object.fillColor?.join(',');
  if (touched.some(({ object }) => fill(object) !== fill(touched[0].object))) return null;
  const first = touched[0];
  const last = touched.at(-1)!;
  const rebuilt = source.text.slice(first.start, start)
    + edit.replacementText.slice(start, edit.replacementText.length - (source.text.length - end))
    + last.object.text.slice(end - last.start);

  return touched.flatMap(({ object }, index) => {
    const replacement = index === 0 ? rebuilt : '';
    if (replacement === object.text) return [];
    return [{
      sourceText: object.text, pdfRect: object.bounds, replacementText: replacement,
      sourceRun: { text: object.text, start: 0, end: object.text.length, pdfRect: object.bounds },
    }];
  });
};

/**
 * Text a direct rewrite must never touch. `FPDFText_SetText` maps each character to one glyph
 * through the font's cmap with no shaping, and the only check after it is a text read-back, which
 * passes even when every glyph is .notdef: Thai written in place showed as boxes yet extracted as
 * typed (round 03 #1). Any script that needs shaping, reordering or mark positioning goes to the
 * redraw (which has its own drawsSimply guard) or is refused: combining marks, Hebrew, Arabic,
 * Syriac, Thaana, N'Ko, every Indic block, Sinhala, Thai, Lao, Tibetan, Myanmar, Khmer, Mongolian.
 */
const DIRECT_EDIT_UNSAFE = /[\p{M}\u0590-\u08FF\u0900-\u0DFF\u0E00-\u0FFF\u1000-\u109F\u1780-\u18AF\u1A00-\u1AFF\u1B00-\u1CFF\uA800-\uABFF\uFB1D-\uFDFF\uFE70-\uFEFF]/u;

export const directEditUnsafe = (text: string): boolean => DIRECT_EDIT_UNSAFE.test(text);

/** Build one replacement string per text object and reject overlapping edits. */
export const planNativePdfTextEdits = (
  objects: PdfTextObjectSnapshot[],
  edits: PlannedNativePdfTextEdit[],
):
  | { supported: true; changes: PlannedPdfTextObjectChange[] }
  | { supported: false; reason: string } => {
  const resolved = edits.flatMap((edit) => {
    const resolution = resolveNativePdfTextTarget(objects, edit);
    if (resolution.supported) return [{ edit, resolution }];
    const fragments = expandFragmentedRunEdit(objects, edit);
    return fragments?.length
      ? fragments.map((fragment) => ({ edit: fragment, resolution: resolveNativePdfTextTarget(objects, fragment) }))
      : [{ edit, resolution }];
  });
  const unsupported = resolved.find(({ resolution }) => 'reason' in resolution);
  if (unsupported && 'reason' in unsupported.resolution) {
    return { supported: false, reason: unsupported.resolution.reason };
  }
  const unshaped = resolved.find(({ edit, resolution }) => directEditUnsafe(edit.replacementText)
    || (resolution.supported && directEditUnsafe(resolution.target.objectText)));
  if (unshaped) {
    return { supported: false, reason: 'This script needs shaping, so it cannot be rewritten in place.' };
  }

  const byObject = new Map<number, Array<{
    start: number;
    end: number;
    replacementText: string;
    objectText: string;
    anchor?: 'center' | 'right';
  }>>();

  resolved.forEach(({ edit, resolution }) => {
    if (!resolution.supported) return;
    const list = byObject.get(resolution.target.objectIndex) ?? [];
    list.push({
      start: resolution.target.start,
      end: resolution.target.end,
      replacementText: edit.replacementText,
      objectText: resolution.target.objectText,
      ...(edit.anchor ? { anchor: edit.anchor } : {}),
    });
    byObject.set(resolution.target.objectIndex, list);
  });

  const changes: PlannedPdfTextObjectChange[] = [];
  for (const [objectIndex, objectEdits] of byObject) {
    const originalText = objectEdits[0]?.objectText ?? '';
    const ordered = expandDeletionGroups(originalText, objectEdits)
      .sort((first, second) => second.start - first.start);
    let previousStart = originalText.length + 1;
    let replacementText = originalText;

    for (const edit of ordered) {
      if (edit.end > previousStart) {
        return {
          supported: false,
          reason: 'Two pending direct edits overlap inside the same PDF text object.',
        };
      }
      replacementText = `${replacementText.slice(0, edit.start)}${edit.replacementText}${replacementText.slice(edit.end)}`;
      previousStart = edit.start;
    }

    const anchor = objectEdits.find((edit) => edit.anchor)?.anchor;
    changes.push({ objectIndex, originalText, replacementText, ...(anchor ? { anchor } : {}) });
  }

  return { supported: true, changes };
};

export interface NativePdfTextClearance {
  pageIndex: number;
  pdfRect: PdfSpaceRect;
  /** Exact original runs can recover a wider native text box when PDF.js underreports its width. */
  sourceTexts?: string[];
  /** Horizontal ink allowance for this exact text object only. The area itself stays fixed. */
  overhang?: { text: string; points: number };
}

/**
 * The areas a redrawn paragraph's original text is cleared from: one per stretch of a line, each as
 * wide as that stretch's own runs. Within a line the area keeps the paragraph's allowances, which
 * carry an ascender, a descender or an italic overhang that pokes past a run's reported box.
 *
 * One box for the whole paragraph took whatever else lay inside it. A right-aligned Marathi
 * heading whose first line is short shares that line with another paragraph (", लोणेरे," set in a
 * second font), and that paragraph's words were erased along with the edited one's. `keepOut` is
 * the other paragraphs' text on the page: a line is split around any of it that sits between its
 * runs (a superscript "rd" set apart from "23 January"), and no area reaches into it.
 */
export const paragraphClearances = (
  edit: {
    pageIndex: number;
    script?: 'devanagari';
    runDeletions: Array<{ sourceText: string; sourcePdfRect: PdfSpaceRect }>;
    keepOut?: PdfSpaceRect[];
    /** Quarter turns of the paragraph's writing direction in page space (see PdfTextRun.sourceTurn). */
    turn?: 0 | 1 | 2 | 3;
  },
  verifySource = false,
): NativePdfTextClearance[] => {
  if (edit.turn) {
    // Worked out in the text's own frame, where it runs left to right, then turned back: a line's
    // descenders hang across the writing direction, whichever way the page holds it.
    const [dx, dy] = [[1, 0], [0, 1], [-1, 0], [0, -1]][edit.turn];
    const turnRect = (rect: PdfSpaceRect, map: (x: number, y: number) => [number, number]): PdfSpaceRect => {
      const points = [map(rect[0], rect[1]), map(rect[2], rect[1]), map(rect[0], rect[3]), map(rect[2], rect[3])];
      return [Math.min(...points.map(([x]) => x)), Math.min(...points.map(([, y]) => y)), Math.max(...points.map(([x]) => x)), Math.max(...points.map(([, y]) => y))];
    };
    const toFrame = (rect: PdfSpaceRect) => turnRect(rect, (x, y) => [x * dx + y * dy, y * dx - x * dy]);
    const toPage = (rect: PdfSpaceRect) => turnRect(rect, (u, v) => [u * dx - v * dy, u * dy + v * dx]);
    return paragraphClearances({
      ...edit,
      turn: 0,
      runDeletions: edit.runDeletions.map((run) => ({ ...run, sourcePdfRect: toFrame(run.sourcePdfRect) })),
      keepOut: edit.keepOut?.map(toFrame),
    }, verifySource).map(({ pageIndex, pdfRect, sourceTexts }) => ({ pageIndex, pdfRect: toPage(pdfRect), sourceTexts }));
  }
  const box = ([x0, y0, x1, y1]: PdfSpaceRect) => ({ left: Math.min(x0, x1), right: Math.max(x0, x1), bottom: Math.min(y0, y1), top: Math.max(y0, y1) });
  const runs = edit.runDeletions.map((run) => ({ sourceText: run.sourceText, ...box(run.sourcePdfRect) }));
  if (runs.length === 0) return [];
  const devanagari = edit.script === 'devanagari';
  // A run's rectangle is measured from its baseline upwards, so every descender in the paragraph
  // hangs below it. Without room for them a line ending in "g" or "y" reads as reaching outside
  // the paragraph and is left in the file. One third of a line is the usual depth of a descender
  // and stays well clear of the next paragraph's ink.
  const lineHeight = Math.max(...runs.map((run) => run.top - run.bottom));
  const descender = Math.max(1, lineHeight * (devanagari ? 0.5 : 0.34));
  const above = devanagari ? Math.max(1, lineHeight * 0.15) : 0;
  const paragraphLeft = Math.min(...runs.map((run) => run.left)) - (devanagari ? 1 : 0);
  const paragraphRight = Math.max(...runs.map((run) => run.right)) + (devanagari ? 1 : 0);
  const overhang = devanagari ? 1 : Math.min(1.5, Math.max(0.4, lineHeight * 0.06));
  type Box = ReturnType<typeof box>;
  // Two boxes share a line when they overlap by half the shorter one's height.
  const sameLine = (a: Box, b: Box) => (
    Math.min(a.top, b.top) - Math.max(a.bottom, b.bottom) >= 0.5 * Math.min(a.top - a.bottom, b.top - b.bottom)
  );
  const rows: Array<typeof runs> = [];
  for (const run of [...runs].sort((a, b) => b.top - a.top)) {
    const row = rows.find((candidate) => candidate.some((other) => sameLine(other, run)));
    if (row) row.push(run);
    else rows.push([run]);
  }
  const keepOut = (edit.keepOut ?? []).map(box)
    .filter((keep) => keep.right > paragraphLeft && keep.left < paragraphRight && keep.right - keep.left > 0.01);
  return rows.flatMap((row) => {
    const beside = keepOut.filter((keep) => row.some((run) => sameLine(run, keep)));
    const ordered = [...row].sort((a, b) => a.left - b.left);
    const stretches: Array<typeof runs> = [];
    for (const run of ordered) {
      const current = stretches.at(-1);
      const end = current ? Math.max(...current.map((other) => other.right)) : -Infinity;
      if (current && !beside.some((keep) => (keep.left + keep.right) / 2 > end && (keep.left + keep.right) / 2 < run.left + 0.5)) current.push(run);
      else stretches.push([run]);
    }
    return stretches.map((stretch) => {
      const left = Math.min(...stretch.map((run) => run.left));
      const right = Math.max(...stretch.map((run) => run.right));
      const limitLeft = Math.max(paragraphLeft, left - overhang, ...beside.filter((keep) => keep.right <= left + 0.5).map((keep) => keep.right));
      const limitRight = Math.min(paragraphRight, right + overhang, ...beside.filter((keep) => keep.left >= right - 0.5).map((keep) => keep.left));
      return {
        pageIndex: edit.pageIndex,
        pdfRect: [
          Math.min(left, limitLeft),
          Math.min(...stretch.map((run) => run.bottom)) - descender,
          Math.max(right, limitRight),
          Math.max(...stretch.map((run) => run.top)) + above,
        ] as PdfSpaceRect,
        sourceTexts: devanagari || verifySource ? stretch.map((run) => run.sourceText) : undefined,
        overhang: !devanagari && !verifySource && runs.length === 1
          ? { text: runs[0].sourceText, points: overhang } : undefined,
      };
    });
  });
};
