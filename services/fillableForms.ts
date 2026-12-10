import { LocalizedError } from './i18n/errors.ts';
import { t } from './i18n/core.ts';
import { StandardFonts, degrees, rgb } from 'pdf-lib';
import { loadPdfLib } from './pdfPageTree.ts';
import { readFileAsArrayBuffer } from './pdfShared.ts';
import { getPdfPageVisualGeometry } from './pdfPageGeometry.ts';
import { getVisualPageSize, visualPointToPdf } from './pdfEditorGeometry.ts';

export type FillableFieldKind = 'text' | 'multiline' | 'checkbox' | 'radio' | 'dropdown';

export interface FillableFieldPlacement {
  id: string;
  name: string;
  kind: FillableFieldKind;
  pageIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  required: boolean;
  options?: string[];
  radioGroup?: string;
}

export interface VisualFormFieldSuggestion {
  x: number;
  y: number;
  width: number;
  height: number;
  kind: 'text' | 'checkbox';
}

/** A rectangle as fractions of the page, measured from its top-left corner. */
export interface PageRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const sharedArea = (left: PageRect, right: PageRect) =>
  Math.max(0, Math.min(left.x + left.width, right.x + right.width) - Math.max(left.x, right.x))
  * Math.max(0, Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y));

const overlaps = (left: PageRect, right: PageRect) =>
  sharedArea(left, right) > Math.min(left.width * left.height, right.width * right.height) * 0.55;

/** True when the box lies on any part of a field the PDF already has, so it is never suggested twice. */
export const overlapsExistingField = (box: PageRect, fields: PageRect[]) =>
  fields.some((field) => sharedArea(box, field) > Math.min(box.width * box.height, field.width * field.height) * 0.1);

/** What a suggestion must keep clear of: the fields the PDF already has, and its lines of text. */
export interface KeepClear {
  fields?: PageRect[];
  text?: PageRect[];
}

/**
 * Finds empty field outlines and writing lines in a page picture's pixels (RGBA, row by row).
 * It prefers fewer, stronger candidates; the editor always asks a person to review each one.
 * Nothing is suggested on a field the PDF already has, nor mostly inside a line of text (a
 * letter's bowl, "D" or "O", is a small closed shape too).
 */
export const findFormFieldShapes = (
  pixels: ArrayLike<number>,
  width: number,
  height: number,
  { fields = [], text = [] }: KeepClear = {},
): VisualFormFieldSuggestion[] => {
  const dark = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return false;
    const index = (y * width + x) * 4;
    return pixels[index + 3] > 80 && (pixels[index] * 0.299 + pixels[index + 1] * 0.587 + pixels[index + 2] * 0.114) < 118;
  };

  // Every row is read: a thin border can fall on any row, odd or even.
  const horizontalRuns: Array<{ y: number; start: number; end: number }> = [];
  for (let y = 2; y < height - 2; y += 1) {
    let start = -1;
    let gaps = 0;
    for (let x = 2; x <= width - 2; x += 1) {
      const ink = x < width - 2 && dark(x, y);
      if (ink) {
        if (start < 0) start = x;
        gaps = 0;
      } else if (start >= 0 && gaps < 2 && x < width - 2) {
        gaps += 1;
      } else if (start >= 0) {
        // `end` is the first column after the run.
        const end = x - gaps;
        if (end - start >= 12) horizontalRuns.push({ y, start, end });
        start = -1;
        gaps = 0;
      }
    }
  }

  // The runs of each row, so a search looks only at the rows it needs: a scanned or ruled page
  // has thousands of runs, and comparing each with every other froze the screen.
  const runsByRow = new Map<number, Array<{ y: number; start: number; end: number }>>();
  for (const run of horizontalRuns) {
    const row = runsByRow.get(run.y);
    if (row) row.push(run);
    else runsByRow.set(run.y, [run]);
  }

  // How far ink runs straight up or down from a point, a column either side allowed.
  const strokeLength = (x: number, y: number, step: 1 | -1, limit: number) => {
    let length = 0;
    for (let row = y + step; length < limit; row += step) {
      if (!dark(x - 1, row) && !dark(x, row) && !dark(x + 1, row)) break;
      length += 1;
    }
    return length;
  };

  const suggestions: VisualFormFieldSuggestion[] = [];
  const add = (candidate: VisualFormFieldSuggestion) => {
    // A checkbox is a closed square, a strong shape, so a small one counts (a 10 pt box is 1.6% of
    // a Letter page's width). A text field needs more room.
    const [minimumWidth, minimumHeight] = candidate.kind === 'checkbox' ? [0.012, 0.008] : [0.025, 0.012];
    if (candidate.width < minimumWidth || candidate.height < minimumHeight) return;
    if (overlapsExistingField(candidate, fields)) return;
    if (text.some((line) => sharedArea(candidate, line) > candidate.width * candidate.height * 0.3)) return;
    if (suggestions.some((existing) => overlaps(existing, candidate))) return;
    suggestions.push(candidate);
  };

  // Closed small boxes are treated as checkbox candidates. Larger outlines become text fields.
  const maximumBoxHeight = Math.min(Math.round(width * 0.09), Math.round(height * 0.12));
  for (const top of horizontalRuns) {
    const runWidth = top.end - top.start;
    if (runWidth < 10 || runWidth > width * 0.75) continue;
    let bottom: { y: number; start: number; end: number } | undefined;
    for (let y = top.y + 8; y <= top.y + maximumBoxHeight && !bottom; y += 1) {
      bottom = runsByRow.get(y)?.find((candidate) => Math.abs(candidate.start - top.start) <= 4 && Math.abs(candidate.end - top.end) <= 4);
    }
    if (!bottom) continue;
    const boxHeight = bottom.y - top.y;
    const right = top.end - 1;
    const sideInk = (x: number) => Array.from({ length: boxHeight + 1 }, (_, offset) =>
      dark(x - 1, top.y + offset) || dark(x, top.y + offset) || dark(x + 1, top.y + offset)).filter(Boolean).length / (boxHeight + 1);
    if (sideInk(top.start) < 0.55 || sideInk(right) < 0.55) continue;
    const nearSquare = runWidth / boxHeight > 0.68 && runWidth / boxHeight < 1.45 && runWidth < width * 0.075;
    // An empty field is a thin outline with (almost) nothing inside; a checkbox's sides are also
    // straight. A bold letter's bowl ("D", "O") is none of these.
    if (nearSquare && (sideInk(top.start) < 0.85 || sideInk(right) < 0.85)) continue;
    // The top border's thickness, the thinnest of three columns: a divider between two boxes that
    // share a border can sit on the middle column.
    const thickness = (x: number) => {
      let rows = 0;
      while (rows < boxHeight && dark(x, top.y + rows)) rows += 1;
      return rows;
    };
    const border = Math.min(...[0.25, 0.5, 0.75].map((share) => thickness(Math.round(top.start + (right - top.start) * share))));
    if (border > Math.max(4, Math.round(boxHeight * 0.2))) continue;
    let inside = 0;
    let area = 0;
    for (let y = top.y + border + 1; y < bottom.y - 1; y += 1) {
      for (let x = top.start + border + 1; x < right - border; x += 1) {
        area += 1;
        if (dark(x, y)) inside += 1;
      }
    }
    if (inside > area * 0.05) continue;
    add({
      x: top.start / width,
      y: top.y / height,
      width: runWidth / width,
      height: boxHeight / height,
      kind: nearSquare ? 'checkbox' : 'text',
    });
  }

  // Long writing lines become text fields in the clear space just above the line. A line is
  // skipped when it is the edge of a box (ink runs up or down from both ends), and when ink (a
  // heading or a label) leaves too little room to write above it (fix round 2 Dec 2026, item 8).
  const edgeLength = Math.max(6, Math.round(width * 0.006));
  const boxHeight = Math.round(Math.max(18, height * 0.035));
  // About 10 pt on a Letter page: room for one line of handwriting.
  const minimumClear = Math.max(10, Math.round(height * 0.0125));
  for (const run of horizontalRuns) {
    const runWidth = run.end - run.start;
    if (runWidth < width * 0.11 || runWidth > width * 0.72) continue;
    const right = run.end - 1;
    const down = strokeLength(run.start, run.y, 1, edgeLength) >= edgeLength && strokeLength(right, run.y, 1, edgeLength) >= edgeLength;
    const up = strokeLength(run.start, run.y, -1, edgeLength) >= edgeLength && strokeLength(right, run.y, -1, edgeLength) >= edgeLength;
    if (down || up) continue;
    const top = Math.max(0, run.y - boxHeight);
    // The line's own rows (a thick line spans several) are not the space above it.
    let clearBottom = run.y;
    while (clearBottom > top && runsByRow.get(clearBottom - 1)?.some((other) => other.start <= run.start + 4 && other.end >= run.end - 4)) clearBottom -= 1;
    clearBottom = Math.max(top, clearBottom - 2);
    // Up from the line to the first row with ink across it: a label close above ("Full name"
    // over its line) leaves a shorter field, not none.
    let clearTop = clearBottom;
    while (clearTop > top) {
      let rowInk = 0;
      for (let x = run.start; x < run.end; x += 1) if (dark(x, clearTop - 1)) rowInk += 1;
      if (rowInk > Math.max(2, runWidth * 0.02)) break;
      clearTop -= 1;
    }
    const fieldTop = clearTop > top ? Math.min(clearBottom, clearTop + 2) : top;
    if (run.y - fieldTop < minimumClear) continue;
    add({
      x: run.start / width,
      y: fieldTop / height,
      width: runWidth / width,
      height: (run.y - fieldTop) / height,
      kind: 'text',
    });
    if (suggestions.length >= 80) break;
  }

  return suggestions.slice(0, 80);
};

/** A label on the page ("Name:", "Signature") and the box it suggests to its right. */
export interface LabelSuggestion {
  name: string;
  label: PageRect;
  box: PageRect;
}

export type JoinedSuggestion = PageRect & { kind: VisualFormFieldSuggestion['kind']; name?: string };

/**
 * Joins the two kinds of suggestion on one page. A shape found just right of a label or just under
 * it is that label's field: it takes the label's name, and the label suggests no box of its own
 * (which would sit beside "Signature" while the line is under it). Top to bottom, then left to right.
 */
export const joinSuggestions = (labels: LabelSuggestion[], shapes: VisualFormFieldSuggestion[]): JoinedSuggestion[] => {
  const used = new Set<LabelSuggestion>();
  const across = (left: PageRect, right: PageRect) => Math.min(left.x + left.width, right.x + right.width) - Math.max(left.x, right.x);
  const down = (left: PageRect, right: PageRect) => Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y);
  const belongsTo = (shape: PageRect, { label, box }: LabelSuggestion) => {
    if (sharedArea(shape, box) > 0) return true;
    const labelEnd = label.x + label.width;
    const labelBottom = label.y + label.height;
    const rightOfLabel = down(shape, label) > 0 && shape.x >= labelEnd - 0.01 && shape.x - labelEnd < 0.08;
    const underLabel = across(shape, label) > 0 && shape.y >= labelBottom - 0.005 && shape.y - labelBottom < label.height * 2.5;
    return rightOfLabel || underLabel;
  };
  const joined: JoinedSuggestion[] = shapes.map((shape) => {
    const owner = labels.find((label) => !used.has(label) && belongsTo(shape, label));
    if (!owner) return { ...shape };
    used.add(owner);
    return { ...shape, name: owner.name };
  });
  labels.forEach((label) => {
    if (used.has(label) || joined.some((shape) => sharedArea(shape, label.box) > 0)) return;
    joined.push({ ...label.box, kind: 'text', name: label.name });
  });
  return joined.sort((left, right) => (Math.abs(left.y - right.y) > 0.01 ? left.y - right.y : left.x - right.x));
};


const fieldName = (raw: string, index: number, used: Set<string>) => {
  const base = raw.trim().replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^[_\-.]+|[_\-.]+$/g, '') || `field_${index + 1}`;
  let name = base;
  let suffix = 2;
  while (used.has(name)) {
    name = `${base}_${suffix}`;
    suffix += 1;
  }
  used.add(name);
  return name;
};

export const createFillablePdf = async (file: File, placements: FillableFieldPlacement[]): Promise<Uint8Array> => {
  if (!placements.length) throw new LocalizedError("fillable-forms.add.at.least.one.form.field.before.74ff59");
  const pdf = await loadPdfLib(await readFileAsArrayBuffer(file));
  const pages = pdf.getPages();
  if (!pages.length) throw new LocalizedError("fillable-forms.selected.pdf.has.no.pages.3882f9");
  const form = pdf.getForm();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const used = new Set(form.getFields().map((field) => field.getName()));
  const radioGroups = new Map<string, ReturnType<typeof form.createRadioGroup>>();

  placements.forEach((placement, index) => {
    const page = pages[placement.pageIndex];
    if (!page) return;
    const geometry = getPdfPageVisualGeometry(page);
    const size = getVisualPageSize(geometry);
    const name = fieldName(placement.name, index, used);
    const left = Math.max(0, Math.min(0.98, placement.x));
    const top = Math.max(0, Math.min(0.985, placement.y));
    const width = Math.min(1 - left, Math.max(0.02, placement.width)) * size.width;
    const height = Math.min(1 - top, Math.max(0.015, placement.height)) * size.height;
    const origin = visualPointToPdf(geometry, left * size.width, top * size.height + height);
    const appearance = {
      x: origin.x,
      y: origin.y,
      width,
      height,
      rotate: degrees(geometry.rotation),
      borderWidth: 1,
      borderColor: rgb(0.25, 0.45, 0.8),
      backgroundColor: rgb(0.97, 0.98, 1),
      textColor: rgb(0.05, 0.08, 0.14),
      font,
    };

    if (placement.kind === 'checkbox') {
      const field = form.createCheckBox(name);
      if (placement.required) field.enableRequired();
      field.addToPage(page, appearance);
      return;
    }

    if (placement.kind === 'radio') {
      const groupName = placement.radioGroup?.trim() || 'choice';
      let group = radioGroups.get(groupName);
      if (!group) {
        const uniqueGroupName = fieldName(groupName, index, used);
        group = form.createRadioGroup(uniqueGroupName);
        radioGroups.set(groupName, group);
      }
      if (placement.required) group.enableRequired();
      group.addOptionToPage(name, page, appearance);
      return;
    }

    if (placement.kind === 'dropdown') {
      const field = form.createDropdown(name);
      const options = (placement.options || []).map((option) => option.trim()).filter(Boolean);
      field.addOptions(options.length ? options : ['Choose…']);
      if (placement.required) field.enableRequired();
      field.addToPage(page, appearance);
      // The same size rule as a text field: without one a filled value was drawn to the box's
      // full height, about 24 pt beside 10 pt text (round 6, desktop-09).
      field.setFontSize(Math.max(8, Math.min(16, height * 0.45)));
      field.updateAppearances(font);
      return;
    }

    const field = form.createTextField(name);
    if (placement.kind === 'multiline') field.enableMultiline();
    if (placement.required) field.enableRequired();
    field.addToPage(page, appearance);
    field.setFontSize(Math.max(8, Math.min(16, height * 0.45)));
    field.updateAppearances(font);
  });

  return pdf.save();
};
