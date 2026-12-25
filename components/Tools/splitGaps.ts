/**
 * Split's page grid shows the files to come: the pages of one file draw together and a gap opens where
 * the next file starts. Only the tiles' offsets change, so the grid itself is never laid out again.
 */

/** Between pages of one file, in px. */
const TIGHT = 3;

export interface TileGap {
  /** How far the tile moves along the row, towards its end when positive. */
  shift: number;
  /** Whether the page before and the page after it are in the same file. */
  prev: boolean;
  next: boolean;
}

/** `pages`: the pages to include, in order. Two tiles are joined when they stand side by side and end in one file. */
export const splitGaps = (count: number, pages: readonly number[], perFile: number, columns: number, gap: number): TileGap[] => {
  const file = new Map(pages.map((page, index) => [page, Math.floor(index / perFile)]));
  const joined = (page: number) => page >= 0 && file.has(page) && file.get(page) === file.get(page + 1);
  const closes = Math.max(0, gap - TIGHT);
  const tiles: TileGap[] = [];
  for (let start = 0; start < count; start += columns) {
    const end = Math.min(count, start + columns);
    let tight = 0;
    for (let page = start; page < end - 1; page += 1) if (joined(page)) tight += 1;
    const open = end - start - 1 - tight;
    // What the pages of a file give up goes to the gaps between files; a row that is all one file stays in the middle.
    const opens = open ? (tight * closes) / open : 0;
    let shift = open ? 0 : (tight * closes) / 2;
    for (let page = start; page < end; page += 1) {
      tiles.push({ shift: Math.round(shift * 10) / 10, prev: joined(page - 1), next: joined(page) });
      shift += joined(page) ? -closes : opens;
    }
  }
  return tiles;
};
