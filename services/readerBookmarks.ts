/**
 * The reader's "Go to" sheet: the PDF's bookmarks as a flat list with the page each one leads to,
 * and the page number a person types. Bookmarks are read with PDF.js from the open document.
 */

export interface ReaderBookmark {
  title: string;
  /** 1-based page. */
  page: number;
  /** 0 for a top-level entry. */
  level: number;
}

/** What the sheet needs from a PDF.js document. */
export interface BookmarkSource {
  numPages: number;
  getOutline(): Promise<OutlineNode[] | null | undefined>;
  getDestination(id: string): Promise<unknown[] | null>;
  getPageIndex(ref: unknown): Promise<number>;
}

interface OutlineNode { title?: string; dest?: string | unknown[] | null; items?: OutlineNode[] }

/** A list longer than this is cut: the sheet is a way to jump, not a second document. */
export const MAX_READER_BOOKMARKS = 2000;
/**
 * Entries looked at, shown or not. Without this limit a file with 100,000 entries that lead nowhere
 * would be walked to the end, one question to PDF.js for each.
 */
export const MAX_READER_ENTRIES_READ = 10_000;
const MAX_DEPTH = 32;
const MAX_LEVEL = 12;
const MAX_TITLE_LENGTH = 300;

/**
 * Bookmarks that lead to a page of this file, in the PDF's order. An entry that opens a website or
 * another file is left out, and its sub-entries take its level. Never rejects: a PDF whose outline
 * cannot be read has no bookmarks here. Reading stops when `stillWanted` says no (another file was
 * opened); the list is then whatever was read.
 */
export const readReaderBookmarks = async (
  source: BookmarkSource, stillWanted: () => boolean = () => true,
): Promise<ReaderBookmark[]> => {
  const bookmarks: ReaderBookmark[] = [];
  const pageOfRef = new Map<string, Promise<number | null>>();
  const namedDestination = new Map<string, Promise<unknown[] | null>>();
  const pageOf = async (dest: OutlineNode['dest']): Promise<number | null> => {
    let explicit = dest;
    if (typeof dest === 'string') {
      // Many entries often share one named destination: it is asked for once.
      if (!namedDestination.has(dest)) namedDestination.set(dest, source.getDestination(dest).catch(() => null));
      explicit = await namedDestination.get(dest)!;
    }
    if (!Array.isArray(explicit) || explicit.length === 0) return null;
    const target = explicit[0] as { num?: unknown; gen?: unknown } | number | null;
    let page: number | null = null;
    if (typeof target === 'number') {
      page = target + 1;
    } else if (target && typeof target.num === 'number') {
      const key = `${target.num}:${String(target.gen ?? 0)}`;
      if (!pageOfRef.has(key)) pageOfRef.set(key, source.getPageIndex(target).then((index) => index + 1, () => null));
      page = await pageOfRef.get(key)!;
    }
    return page !== null && Number.isInteger(page) && page >= 1 && page <= source.numPages ? page : null;
  };
  const seen = new Set<OutlineNode>();
  const full = () => bookmarks.length >= MAX_READER_BOOKMARKS || seen.size >= MAX_READER_ENTRIES_READ || !stillWanted();
  // `level` is where the entry is shown; `depth` is how deep it really is. An entry that is left
  // out does not move its sub-entries in, but it still counts as a step down.
  const walk = async (nodes: OutlineNode[] | null | undefined, level: number, depth: number): Promise<void> => {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      if (full()) return;
      if (!node || typeof node !== 'object' || seen.has(node)) continue;
      seen.add(node);
      const title = typeof node.title === 'string' ? node.title.slice(0, MAX_TITLE_LENGTH * 4).replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_LENGTH) : '';
      const page = title ? await pageOf(node.dest) : null;
      if (page !== null) bookmarks.push({ title, page, level });
      if (depth < MAX_DEPTH) await walk(node.items, Math.min(MAX_LEVEL, page === null ? level : level + 1), depth + 1);
    }
  };
  try {
    await walk(await source.getOutline(), 0, 1);
  } catch {
    // The entries read so far still lead to their pages.
  }
  return bookmarks;
};

/** The bookmark the reader is in: the one that starts latest at or before `page`; -1 before the first. */
export const currentBookmarkIndex = (bookmarks: readonly ReaderBookmark[], page: number): number => {
  let current = -1;
  bookmarks.forEach((bookmark, index) => {
    if (bookmark.page <= page && (current === -1 || bookmark.page >= bookmarks[current].page)) current = index;
  });
  return current;
};

/**
 * The page being read, from the pages that cross the reading band of the screen: the last of them,
 * so the answer depends on where the pages are and not on the order they arrived in. Null when no
 * page is in the band (between two pages): the reader keeps the page it had.
 */
export const pageBeingRead = (pagesInBand: Iterable<number>): number | null => {
  let last: number | null = null;
  for (const page of pagesInBand) if (last === null || page > last) last = page;
  return last;
};

const DECIMAL_DIGIT = /\p{Nd}/u;

/**
 * The page a person typed, or null when it is not a page of this file. Digits of any script count
 * (a Hindi or Arabic keyboard types its own), spaces around the number do not.
 */
export const parsePageNumber = (text: string, pageCount: number): number | null => {
  const typed = Array.from(text.trim());
  if (typed.length === 0 || typed.length > 9) return null;
  let page = 0;
  for (const character of typed) {
    if (!DECIMAL_DIGIT.test(character)) return null;
    const code = character.codePointAt(0)!;
    // Every script's digits are ten code points in a row, 0 to 9, and sets that touch start a
    // multiple of ten apart, so the distance to the start of the run gives the digit.
    let start = code;
    while (code - start < 60 && DECIMAL_DIGIT.test(String.fromCodePoint(start - 1))) start -= 1;
    page = page * 10 + ((code - start) % 10);
  }
  return page >= 1 && page <= pageCount ? page : null;
};
