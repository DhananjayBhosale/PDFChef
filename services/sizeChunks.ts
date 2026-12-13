/**
 * Splits pages into parts that each save to at most [maximumBytes], the parts Split by size makes.
 *
 * Each part takes as many of the next pages as fit, as the page-by-page loop did, but finds that
 * number by saving 1, 2, 4… pages and then narrowing the gap, so a part of k pages costs a few
 * times log k saves instead of k. The gap is narrowed by aiming where the limit falls between the
 * two sizes already measured, and by halving on every other try, so an uneven file still takes
 * log steps (at worst about 3·log k). On pages of about the same weight the aimed try lands next to
 * the answer: 500 photo pages into 50 MB parts took 77 saves and 2,175 MB written, and now take 62
 * and 1,521 MB, for the same parts.
 *
 * A part's saved size grows with each page added to it (a page adds at least the page itself), so
 * the parts are the same as the page-by-page loop's, and no part is ever over the limit: only a size
 * measured at or under it is taken. Near-empty pages can come out a few bytes either way, from
 * compression; on a file within those few bytes of the limit, any of these searches can end a part
 * one page earlier or later, still under the limit. A 300-page file under the limit took 300 saves
 * (about 26 s) and now takes 10.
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
    let tooManyBytes = 0;
    while (fits < left) {
      const count = Math.min(fits * 2, left);
      const bytes = await serialize(take(count));
      if (bytes.byteLength <= maximumBytes) {
        fits = count;
        fitsBytes = bytes;
      } else {
        tooMany = count;
        tooManyBytes = bytes.byteLength;
        break;
      }
    }
    if (tooMany !== null) {
      let aim = true;
      while (tooMany - fits > 1) {
        const half = Math.floor((fits + tooMany) / 2);
        const span = tooManyBytes - fitsBytes.byteLength;
        const aimed = span > 0
          ? fits + Math.floor(((tooMany - fits) * (maximumBytes - fitsBytes.byteLength)) / span)
          : half;
        // Never outside the gap, so every try narrows it; never larger than the try that failed.
        const count = aim ? Math.min(tooMany - 1, Math.max(fits + 1, aimed)) : half;
        aim = !aim;
        const bytes = await serialize(take(count));
        if (bytes.byteLength <= maximumBytes) {
          fits = count;
          fitsBytes = bytes;
        } else {
          tooMany = count;
          tooManyBytes = bytes.byteLength;
        }
      }
    }
    parts.push({ indices: take(fits), bytes: fitsBytes });
    start += fits;
    onProgress?.(start, indices.length);
  }
  return parts;
};
