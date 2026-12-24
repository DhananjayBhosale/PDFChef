/**
 * Where the reader was in each PDF, for this tab only. A person who reads to page 14, opens a tool
 * and comes back, or picks the same file again, is put back on page 14.
 *
 * Nothing here is written to storage: the list lives in memory and is gone when the tab closes, so
 * there is no reading history to find or to clear (Codex review 1, finding 4). The key is the
 * file's size and a SHA-256 of three 64 KB samples (start, middle, end), so the same file is
 * recognised however it was opened (Recent rebuilds the File without its date), no file name is
 * kept, and a large file costs no more than a small one.
 *
 * The key is a sample, not the whole file: two files of the same size that differ only outside the
 * samples share a place. The cost of that is a file that opens on another page than page 1.
 */

const EDGE_BYTES = 64 * 1024;
const MAX_PLACES = 50;
const places = new Map<string, number>();

export const readerPlaceKey = async (file: Blob): Promise<string | null> => {
  try {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle || file.size === 0) return null;
    const middle = Math.floor((file.size - EDGE_BYTES) / 2);
    const samples = file.size <= EDGE_BYTES * 3
      ? await file.arrayBuffer()
      : await new Blob([file.slice(0, EDGE_BYTES), file.slice(middle, middle + EDGE_BYTES), file.slice(file.size - EDGE_BYTES)]).arrayBuffer();
    const digest = new Uint8Array(await subtle.digest('SHA-256', samples));
    return `${file.size}:${Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
  } catch {
    return null;
  }
};

export const recallReaderPlace = (key: string): number | null => places.get(key) ?? null;

export const rememberReaderPlace = (key: string, page: number): void => {
  places.delete(key);
  // Page 1 is where every file opens anyway.
  if (page > 1) places.set(key, page);
  while (places.size > MAX_PLACES) places.delete(places.keys().next().value as string);
};

/** For tests. */
export const forgetReaderPlaces = (): void => places.clear();
