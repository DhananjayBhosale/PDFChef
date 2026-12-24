import {
  PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNull, PDFNumber, PDFRef, PDFString,
} from 'pdf-lib';
import type { PDFObject, PDFPage } from 'pdf-lib';
import { readNamedDestinations } from './pdfPageCopy.ts';

/**
 * A PDF's bookmarks (its outline). Merge, Split and the page tools build their result from copied
 * pages, and the outline is not part of a page, so every one of them used to drop it. These
 * functions read the outline as plain values (title, page, view, open or closed, colour, style) and
 * write a new one whose entries point at the copied pages. Nothing else is carried over: an entry
 * that runs an action, opens another file or a website has no page here and is left out.
 */

/** A page view: the fit name ('XYZ', 'FitH', ...) and then its numbers, null where the PDF gives none. */
type OutlineView = Array<string | number | null>;

interface OutlineLook {
  title: string;
  view: OutlineView;
  /** Shown expanded when the bookmarks panel opens. */
  open: boolean;
  color?: [number, number, number];
  /** 1 italic, 2 bold, 3 both. */
  style?: number;
}

export interface PdfOutlineEntry extends OutlineLook {
  /** 0-based page in the source, or -1 when the entry does not lead to a page of this file. */
  pageIndex: number;
  children: PdfOutlineEntry[];
}

/** An entry whose page is in the result: `page` is the copied page. */
export interface PlacedOutlineEntry extends OutlineLook {
  page: PDFRef;
  children: PlacedOutlineEntry[];
}

/** A damaged or hostile outline can loop or run to millions of entries. Reading stops at these. */
export const MAX_OUTLINE_ENTRIES = 5000;
export const MAX_OUTLINE_DEPTH = 32;
const MAX_TITLE_LENGTH = 500;
/** A title is not decoded at all when its stored form is longer than 500 characters can need. */
const MAX_STORED_TITLE_LENGTH = 4096;
/**
 * Limits for one result. Merge joins the outlines of many files, so the limits per file are not
 * enough: 20 files could bring 100,000 entries. A result over either limit gets no outline (the
 * tool then works as it did before), because half an outline would mislead.
 */
export const MAX_RESULT_OUTLINE_ENTRIES = 20_000;
export const MAX_RESULT_TITLE_CHARACTERS = 400_000;

const name = PDFName.of;
const FIT_NAMES = new Set(['XYZ', 'Fit', 'FitH', 'FitV', 'FitR', 'FitB', 'FitBH', 'FitBV']);
const TOP_OF_PAGE: OutlineView = ['XYZ', null, null, null];

/** How many numbers follow each fit name (PDF 32000-1, table 151). */
const FIT_NUMBERS: Record<string, number> = { XYZ: 3, Fit: 0, FitB: 0, FitH: 1, FitV: 1, FitBH: 1, FitBV: 1, FitR: 4 };

/**
 * The view of a destination, always in a form a reader accepts: the right count of numbers for its
 * fit name, null where the PDF gives none. A view that cannot be put right (an unknown name, or
 * /FitR without its four numbers) becomes "top of the page", so the bookmark still works.
 */
const viewOf = (target: PDFArray): OutlineView => {
  const fit = target.size() > 1 ? target.lookup(1) : undefined;
  const fitName = fit instanceof PDFName ? fit.decodeText() : '';
  if (!FIT_NAMES.has(fitName)) return TOP_OF_PAGE;
  const view: OutlineView = [fitName];
  for (let index = 2; index < 2 + FIT_NUMBERS[fitName]; index += 1) {
    const value = index < target.size() ? target.lookup(index) : undefined;
    view.push(value instanceof PDFNumber && Number.isFinite(value.asNumber()) ? value.asNumber() : null);
  }
  return fitName === 'FitR' && view.includes(null) ? TOP_OF_PAGE : view;
};

const readEntries = (source: PDFDocument): PdfOutlineEntry[] => {
  const root = source.catalog.lookup(name('Outlines'));
  if (!(root instanceof PDFDict)) return [];

  const pageIndexOf = new Map<PDFRef, number>();
  source.getPages().forEach((page, index) => {
    if (!pageIndexOf.has(page.ref)) pageIndexOf.set(page.ref, index);
  });

  let named: Map<string, PDFObject> | undefined;
  const destinationOf = (item: PDFDict): { pageIndex: number; view: OutlineView } => {
    const nowhere = { pageIndex: -1, view: TOP_OF_PAGE };
    let target = item.lookup(name('Dest'));
    if (!target) {
      // Only "go to a place in this file". GoToR, URI, Launch and JavaScript actions have no page here.
      const action = item.lookup(name('A'));
      if (action instanceof PDFDict && action.lookup(name('S')) === name('GoTo')) target = action.lookup(name('D'));
    }
    if (target instanceof PDFName || target instanceof PDFString || target instanceof PDFHexString) {
      named ??= readNamedDestinations(source);
      const found = named.get(target.decodeText());
      target = found ? source.context.lookup(found) : undefined;
    }
    if (target instanceof PDFDict) target = target.lookup(name('D'));
    if (!(target instanceof PDFArray) || target.size() === 0) return nowhere;
    const page = target.get(0);
    const pageIndex = page instanceof PDFRef ? pageIndexOf.get(page) : undefined;
    return pageIndex === undefined ? nowhere : { pageIndex, view: viewOf(target) };
  };

  // One visited set for the whole walk: a loop through /Next, /First or both ends the walk.
  const visited = new Set<PDFDict>([root]);
  let count = 0;
  const walk = (first: PDFObject | undefined, depth: number): PdfOutlineEntry[] => {
    const entries: PdfOutlineEntry[] = [];
    let node = first;
    while (node instanceof PDFDict && !visited.has(node) && count < MAX_OUTLINE_ENTRIES) {
      visited.add(node);
      count += 1;
      const children = depth < MAX_OUTLINE_DEPTH ? walk(node.lookup(name('First')), depth + 1) : [];
      const rawTitle = node.lookup(name('Title'));
      // The stored length is checked first: many entries can share one huge string, and decoding
      // it for each of them is the cost a hostile file is after.
      const title = (rawTitle instanceof PDFString || rawTitle instanceof PDFHexString)
        && rawTitle.asString().length <= MAX_STORED_TITLE_LENGTH
        ? rawTitle.decodeText().replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, MAX_TITLE_LENGTH)
        : '';
      const openCount = node.lookup(name('Count'));
      const entry: PdfOutlineEntry = {
        title,
        // An entry without a title cannot be shown, so it is treated like one without a page.
        ...(title ? destinationOf(node) : { pageIndex: -1, view: TOP_OF_PAGE }),
        open: openCount instanceof PDFNumber && openCount.asNumber() > 0,
        children,
      };
      const color = node.lookup(name('C'));
      if (color instanceof PDFArray && color.size() === 3) {
        const rgb = [0, 1, 2].map((index) => {
          const value = color.lookup(index);
          return value instanceof PDFNumber ? value.asNumber() : NaN;
        });
        if (rgb.every((value) => value >= 0 && value <= 1) && rgb.some((value) => value > 0)) {
          entry.color = rgb as [number, number, number];
        }
      }
      const style = node.lookup(name('F'));
      if (style instanceof PDFNumber && (style.asNumber() & 3)) entry.style = style.asNumber() & 3;
      entries.push(entry);
      node = node.lookup(name('Next'));
    }
    return entries;
  };
  return walk(root.lookup(name('First')), 1);
};

const outlines = new WeakMap<PDFDocument, PdfOutlineEntry[]>();

/** The bookmarks of a loaded PDF. Read once per document; an outline that cannot be read is empty. */
export const readPdfOutline = (source: PDFDocument): PdfOutlineEntry[] => {
  let entries = outlines.get(source);
  if (!entries) {
    try {
      entries = readEntries(source);
    } catch {
      entries = [];
    }
    outlines.set(source, entries);
  }
  return entries;
};

/**
 * The bookmarks that still have their page after `indices` of `source` were copied as `pages`
 * (the arguments and result of copyPagesWithForms). An entry whose page was left out is dropped,
 * title included, and the sub-entries that kept their pages move up one level.
 */
export const placePdfOutline = (
  source: PDFDocument, indices: number[], pages: PDFPage[],
): PlacedOutlineEntry[] => {
  const entries = readPdfOutline(source);
  if (!entries.length) return [];
  const copied = new Map<number, PDFRef>();
  indices.forEach((pageIndex, position) => {
    if (!copied.has(pageIndex) && pages[position]) copied.set(pageIndex, pages[position].ref);
  });
  const place = (entry: PdfOutlineEntry): PlacedOutlineEntry[] => {
    const children = entry.children.flatMap(place);
    const page = copied.get(entry.pageIndex);
    if (!page) return children;
    const { title, view, open, color, style } = entry;
    return [{ title, view, open, color, style, page, children }];
  };
  return entries.flatMap(place);
};

/** How many entries under this one show when it is open (PDF 32000-1, 12.3.3, /Count). */
const shownUnder = (entry: PlacedOutlineEntry): number =>
  entry.children.reduce((sum, child) => sum + 1 + (child.open ? shownUnder(child) : 0), 0);

/** Entries and title characters of a whole outline, counted until `limit` entries are passed. */
const sizeOf = (entries: PlacedOutlineEntry[], limit: number): { count: number; characters: number } => {
  const size = { count: 0, characters: 0 };
  const pending = [...entries];
  while (pending.length && size.count <= limit) {
    const entry = pending.pop()!;
    size.count += 1;
    size.characters += entry.title.length;
    pending.push(...entry.children);
  }
  return size;
};

/**
 * Give `destination` these bookmarks. Call it after the pages are added and before
 * removeUnusedPdfObjects and save, so a measured file already holds them. With no entries the
 * document is left as it is. If writing fails the document gets no outline: the entries made so far
 * are not attached to anything and removeUnusedPdfObjects takes them out. An outline over the limits
 * for one result is not written at all.
 */
export const writePdfOutline = (destination: PDFDocument, entries: PlacedOutlineEntry[]): void => {
  if (!entries.length) return;
  const size = sizeOf(entries, MAX_RESULT_OUTLINE_ENTRIES);
  if (size.count > MAX_RESULT_OUTLINE_ENTRIES || size.characters > MAX_RESULT_TITLE_CHARACTERS) return;
  try {
    const { context } = destination;
    const writeLevel = (level: PlacedOutlineEntry[], parent: PDFRef): PDFRef[] => {
      const references = level.map(() => context.nextRef());
      level.forEach((entry, index) => {
        const item = context.obj({});
        item.set(name('Title'), PDFHexString.fromText(entry.title));
        item.set(name('Parent'), parent);
        if (index > 0) item.set(name('Prev'), references[index - 1]);
        if (index < level.length - 1) item.set(name('Next'), references[index + 1]);
        const [fit, ...numbers] = entry.view;
        item.set(name('Dest'), context.obj([
          entry.page, name(String(fit)), ...numbers.map((value) => (value === null ? PDFNull : PDFNumber.of(value as number))),
        ]));
        if (entry.color) item.set(name('C'), context.obj(entry.color));
        if (entry.style) item.set(name('F'), PDFNumber.of(entry.style));
        if (entry.children.length) {
          const children = writeLevel(entry.children, references[index]);
          item.set(name('First'), children[0]);
          item.set(name('Last'), children[children.length - 1]);
          item.set(name('Count'), PDFNumber.of(entry.open ? shownUnder(entry) : -shownUnder(entry)));
        }
        context.assign(references[index], item);
      });
      return references;
    };
    const rootReference = context.nextRef();
    const top = writeLevel(entries, rootReference);
    const root = context.obj({});
    root.set(name('Type'), name('Outlines'));
    root.set(name('First'), top[0]);
    root.set(name('Last'), top[top.length - 1]);
    root.set(name('Count'), PDFNumber.of(entries.reduce((sum, entry) => sum + 1 + (entry.open ? shownUnder(entry) : 0), 0)));
    context.assign(rootReference, root);
    destination.catalog.set(name('Outlines'), rootReference);
  } catch {
    destination.catalog.delete(name('Outlines'));
  }
};
