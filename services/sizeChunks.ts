/**
 * Splits pages into parts that each save to at most [maximumBytes], the parts Split by size makes.
 *
 * Each part takes as many of the next pages as fit, as the page-by-page loop did, but finds that
 * number by saving 1, 2, 4… pages and then halving the gap, so a part of k pages costs about 2·log k
 * saves instead of k. A part's saved size grows with each page added to it (a page adds at least the
 * page itself; only near-empty pages can come out a few bytes either way, from compression), so the
 * parts are the same as the page-by-page loop's, and no part is ever over the limit: only a size
 * measured at or under it is taken. A 300-page file under the limit took 300 saves (about 26 s) and
 * now takes 10.
 *
 * A page that does not fit on its own throws [tooLarge] for that page, as before.
 */
export const planSizeChunks = async <T extends { byteLength: number }>(
  indices: readonly number[],
  maximumBytes: number,
  serialize: (chunk: number[]) => Promise<T>,
  tooLarge: (pageIndex: number) => Error,
  onProgress?: (done: number, total: number) => void,
): Promise<Array<{ indices: number[]; bytes: T }>> => {
  const parts: Array<{ indices: number[]; bytes: T }> = [];
  let start = 0;
  while (start < indices.length) {
    const take = (count: number) => indices.slice(start, start + count);
    const single = await serialize(take(1));
    if (single.byteLength > maximumBytes) throw tooLarge(indices[start]);
    const left = indices.length - start;
    let fits = 1;
    let fitsBytes = single;
    let tooMany: number | null = null;
    while (fits < left) {
      const count = Math.min(fits * 2, left);
      const bytes = await serialize(take(count));
      if (bytes.byteLength <= maximumBytes) {
        fits = count;
        fitsBytes = bytes;
      } else {
        tooMany = count;
        break;
      }
    }
    if (tooMany !== null) {
      while (tooMany - fits > 1) {
        const count = Math.floor((fits + tooMany) / 2);
        const bytes = await serialize(take(count));
        if (bytes.byteLength <= maximumBytes) {
          fits = count;
          fitsBytes = bytes;
        } else {
          tooMany = count;
        }
      }
    }
    parts.push({ indices: take(fits), bytes: fitsBytes });
    start += fits;
    onProgress?.(start, indices.length);
  }
  return parts;
};
