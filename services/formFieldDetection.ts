/**
 * Make Fillable's "Detect fields", page by page: the form-field detector when it is on the device
 * (services/formFieldModel.ts), else the shape heuristic (findFormFieldShapes). Labels on the page
 * ("Name:", "Signature") only name the boxes found; they add no box of their own, which was most of
 * the heuristic's wrong suggestions. Every suggestion is still reviewed by the person.
 */
import { findFormFieldShapes, joinSuggestions, overlapsExistingField, type JoinedSuggestion, type LabelSuggestion, type PageRect } from './fillableForms.ts';
import { RENDER_LONG_SIDE, SUGGESTION_CAP, pageTurn, suggestionKind, type ModelBox, type Turn } from './formFieldModel.ts';

/** A word or line of text on the page, in page-view units at scale 1 (getPageSelectableTextLines). */
export interface TextLineLike { text: string; left: number; top: number; width: number; height: number; readingTurn?: number }
export interface PagePicture { pixels: Uint8ClampedArray; width: number; height: number }
export interface DetectionPage {
  width: number;
  height: number;
  lines: TextLineLike[];
  /** The PDF's own fields and the boxes already placed: nothing is suggested on them. */
  keepClear: PageRect[];
  /** The page drawn as shown, RGBA. */
  render(scale: number): Promise<PagePicture>;
}
export interface PageDetector { detect(picture: PagePicture, turn: Turn): Promise<ModelBox[]> }
export interface FieldSuggestion extends PageRect { pageIndex: number; kind: 'text' | 'checkbox'; name: string }

const LABEL = /\b(name|date|email|phone|address|city|state|country|signature|amount|company|title)\b/i;

/** Lines that read as a field's label, each with the box it would name. */
export const labelSuggestions = (lines: TextLineLike[], width: number, height: number): LabelSuggestion[] => lines
  .filter((line) => /[:?]\s*$/.test(line.text) || LABEL.test(line.text))
  .map((line) => {
    const left = Math.min(0.72, Math.max(0.03, (line.left + line.width + 10) / width));
    return {
      name: line.text.replace(/[:?]+$/, '').trim().replace(/\W+/g, '_').toLowerCase(),
      label: { x: line.left / width, y: line.top / height, width: line.width / width, height: line.height / height },
      box: {
        x: left,
        y: Math.max(0.02, (line.top - 2) / height),
        width: Math.max(0.16, Math.min(0.42, 0.96 - left)),
        height: Math.max(0.032, Math.min(0.07, line.height * 1.6 / height)),
      },
    };
  });

/** The page's lines with letters or digits, as page fractions: a box glyph alone ("☐") may still be a checkbox. */
const textRects = (lines: TextLineLike[], width: number, height: number): PageRect[] => lines
  .filter((line) => /[\p{L}\p{N}]/u.test(line.text))
  .map((line) => ({ x: line.left / width, y: line.top / height, width: line.width / width, height: line.height / height }));

/** One page's suggestions, named from its labels, top to bottom. */
export const pageSuggestions = async (page: DetectionPage, detector?: PageDetector | null): Promise<JoinedSuggestion[]> => {
  const labels = labelSuggestions(page.lines, page.width, page.height).filter((label) => !overlapsExistingField(label.box, page.keepClear));
  if (detector) {
    const picture = await page.render(RENDER_LONG_SIDE / Math.max(page.width, page.height));
    const boxes = await detector.detect(picture, pageTurn(page.lines));
    // A label's name wins; a signature box with no label is named "signature".
    const shapes = boxes
      .filter((box) => !overlapsExistingField(box, page.keepClear))
      .map((box) => ({ x: box.x, y: box.y, width: box.width, height: box.height, ...suggestionKind(box.cls) }));
    return joinSuggestions(labels, shapes);
  }
  // The heuristic's picture, about 1200 pixels wide: in the small preview a thin border is under one
  // pixel, and each browser softens it differently (fix round 2 Dec 2026, item 8).
  const picture = await page.render(Math.min(1200 / page.width, 1600 / page.height));
  const shapes = findFormFieldShapes(picture.pixels, picture.width, picture.height, { fields: page.keepClear, text: textRects(page.lines, page.width, page.height) });
  return joinSuggestions(labels, shapes);
};

/** A name the editor accepts (a letter first, then letters, digits, _ or -), unique among `taken` (lower case). */
export const uniqueFieldName = (raw: string | undefined, fallback: string, taken: Set<string>) => {
  const base = (raw ?? '').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^[^A-Za-z]+|[_-]+$/g, '').slice(0, 48) || fallback;
  let name = base;
  for (let suffix = 2; taken.has(name.toLowerCase()); suffix += 1) name = `${base}_${suffix}`;
  taken.add(name.toLowerCase());
  return name;
};

export interface DetectFieldsOptions {
  pageCount: number;
  page(index: number): Promise<DetectionPage>;
  detector?: PageDetector | null;
  /** Names already used in the editor. */
  taken?: Iterable<string>;
  onPage?(done: number, total: number): void;
  signal?: AbortSignal;
}

/** Every page in order, up to SUGGESTION_CAP suggestions in all. */
export const detectFields = async ({ pageCount, page, detector, taken = [], onPage, signal }: DetectFieldsOptions): Promise<FieldSuggestion[]> => {
  const names = new Set(Array.from(taken, (name) => name.toLowerCase()));
  const suggestions: FieldSuggestion[] = [];
  for (let index = 0; index < pageCount && suggestions.length < SUGGESTION_CAP; index += 1) {
    signal?.throwIfAborted();
    for (const candidate of await pageSuggestions(await page(index), detector)) {
      if (suggestions.length >= SUGGESTION_CAP) break;
      suggestions.push({
        pageIndex: index,
        x: candidate.x,
        y: candidate.y,
        width: candidate.width,
        height: candidate.height,
        kind: candidate.kind,
        name: uniqueFieldName(candidate.name, `${candidate.kind}_${suggestions.length + 1}`, names),
      });
    }
    onPage?.(index + 1, pageCount);
  }
  return suggestions;
};
